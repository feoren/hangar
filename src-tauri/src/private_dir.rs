//! The app data folder and its `notes/` folder are the user's alone on Linux and macOS (wiki:
//! 0004-notes-per-working-folder, addendum 2026-12-06).
//!
//! Hangar Drive backs up the notes folder only when every level of its path belongs to the user
//! and neither group nor others may write it. Hangar's own writes create folders with 0700
//! (`persist::create_private_dir`), but on Linux Tauri creates `app_local_data_dir` with
//! `create_dir_all` as the webview's data folder when the first window is built, which gives
//! 0775 under `umask 002`; folders of earlier versions may be as open. At start, before any
//! window exists, both folders are created with 0700, and existing ones of this user are pulled
//! to 0700. A link, anything but a folder or a folder of another user is left as it is and only
//! logged. Nothing here ever stops the start.
//!
//! The settings folder gets the same treatment: `profiles.toml` names the commands Hangar starts,
//! its `env` may hold private values, and versions up to 0.23.0 created it as the umask said.

use std::fs;
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

use crate::notes::NOTES_DIR;

/// The only mode these folders keep.
const PRIVATE_MODE: u32 = 0o700;

/// What an entry in place of a private folder is, judged without following a link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Dir,
    Link,
    Other,
}

impl Kind {
    fn of(file_type: fs::FileType) -> Self {
        if file_type.is_symlink() {
            Self::Link
        } else if file_type.is_dir() {
            Self::Dir
        } else {
            Self::Other
        }
    }
}

/// Why an existing entry is left as it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    Link,
    NotDir,
    ForeignOwner,
}

/// What to do with an existing entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// A folder of this user with exactly [`PRIVATE_MODE`].
    Private,
    /// A folder of this user with any other mode: set it to [`PRIVATE_MODE`].
    Tighten,
    Skip(Skip),
}

/// What [`secure_dir`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Created,
    Tightened,
    AlreadyPrivate,
    Skipped(Skip),
}

/// The rule for an existing entry, given its kind, owner and mode and the uid of this process.
pub fn judge(kind: Kind, owner: u32, mode: u32, uid: u32) -> Verdict {
    match kind {
        Kind::Link => Verdict::Skip(Skip::Link),
        Kind::Other => Verdict::Skip(Skip::NotDir),
        Kind::Dir if owner != uid => Verdict::Skip(Skip::ForeignOwner),
        Kind::Dir if mode & 0o7777 == PRIVATE_MODE => Verdict::Private,
        Kind::Dir => Verdict::Tighten,
    }
}

/// Creates `dir` (one level, its parent must exist) with 0700, or brings an existing folder of
/// `uid` to 0700. The change goes through a handle opened with `O_NOFOLLOW | O_DIRECTORY` and is
/// judged again on that handle, so a link swapped in after the first look is never followed.
pub fn secure_dir(dir: &Path, uid: u32) -> io::Result<Outcome> {
    match fs::DirBuilder::new().mode(PRIVATE_MODE).create(dir) {
        Ok(()) => return Ok(Outcome::Created),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let meta = fs::symlink_metadata(dir)?;
    match judge(Kind::of(meta.file_type()), meta.uid(), meta.mode(), uid) {
        Verdict::Private => return Ok(Outcome::AlreadyPrivate),
        Verdict::Skip(skip) => return Ok(Outcome::Skipped(skip)),
        Verdict::Tighten => {}
    }
    let handle = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(dir)
    {
        Ok(handle) => handle,
        // A link or a file took the folder's place since the first look.
        Err(error) if error.raw_os_error() == Some(libc::ELOOP) => {
            return Ok(Outcome::Skipped(Skip::Link));
        }
        Err(error) if error.raw_os_error() == Some(libc::ENOTDIR) => {
            return Ok(Outcome::Skipped(Skip::NotDir));
        }
        Err(error) => return Err(error),
    };
    let meta = handle.metadata()?;
    match judge(Kind::of(meta.file_type()), meta.uid(), meta.mode(), uid) {
        Verdict::Private => Ok(Outcome::AlreadyPrivate),
        Verdict::Skip(skip) => Ok(Outcome::Skipped(skip)),
        Verdict::Tighten => {
            handle.set_permissions(fs::Permissions::from_mode(PRIVATE_MODE))?;
            Ok(Outcome::Tightened)
        }
    }
}

/// Secures `app_dir` and `app_dir/notes`, in that order, for `uid`. The system's data folder
/// above `app_dir` is never changed; when it is missing it is created as the system would
/// (`create_dir_all`, the umask decides). A level that is skipped or fails ends the walk: what
/// lies below it is not this function's to judge. Every result is logged, nothing is returned.
pub fn secure_app_dirs(app_dir: &Path, uid: u32) {
    secure_levels(&[app_dir, &app_dir.join(NOTES_DIR)], uid);
}

/// Secures the settings folder for `uid`, by the rules of [`secure_app_dirs`]. On macOS it is the
/// app data folder, which is private by then.
pub fn secure_config_dir(config_dir: &Path, uid: u32) {
    secure_levels(&[config_dir], uid);
}

/// [`secure_dir`] for every level of `dirs`, outermost first.
fn secure_levels(dirs: &[&Path], uid: u32) {
    if let Some(base) = dirs.first().and_then(|dir| dir.parent()) {
        if let Err(error) = fs::create_dir_all(base) {
            eprintln!("hangar: folder {} not created: {error}", base.display());
            return;
        }
    }
    for dir in dirs {
        match secure_dir(dir, uid) {
            Ok(Outcome::Created | Outcome::AlreadyPrivate) => {}
            Ok(Outcome::Tightened) => {
                eprintln!("hangar: {} set to owner only (0700)", dir.display());
            }
            Ok(Outcome::Skipped(skip)) => {
                eprintln!(
                    "hangar: {} left as it is ({skip:?}); Hangar Drive may refuse it",
                    dir.display()
                );
                return;
            }
            Err(error) => {
                eprintln!("hangar: {} not made private: {error}", dir.display());
                return;
            }
        }
    }
}

/// The plugin, registered right after the single instance plugin: plugins initialize in
/// `Builder::build`, before the windows of the configuration are built and Tauri creates the
/// webview's data folder (Linux, tauri 2.12.5 `manager/webview.rs`).
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("private-dirs")
        .setup(|app, _api| {
            // SAFETY: getuid has no preconditions and cannot fail.
            let uid = unsafe { libc::getuid() };
            match app.path().app_local_data_dir() {
                Ok(dir) => secure_app_dirs(&dir, uid),
                Err(error) => eprintln!("hangar: data folder not made private: {error}"),
            }
            match app.path().app_config_dir() {
                Ok(dir) => secure_config_dir(&dir, uid),
                Err(error) => eprintln!("hangar: settings folder not made private: {error}"),
            }
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn uid() -> u32 {
        // SAFETY: getuid has no preconditions and cannot fail.
        unsafe { libc::getuid() }
    }

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().mode() & 0o7777
    }

    #[test]
    fn only_an_own_folder_is_judged_and_only_an_open_one_is_tightened() {
        let me = 1000;
        assert_eq!(judge(Kind::Dir, me, 0o40700, me), Verdict::Private);
        for open in [0o775, 0o755, 0o750, 0o770, 0o500, 0o2700] {
            assert_eq!(judge(Kind::Dir, me, open, me), Verdict::Tighten, "{open:o}");
        }
        assert_eq!(
            judge(Kind::Dir, 0, 0o775, me),
            Verdict::Skip(Skip::ForeignOwner)
        );
        assert_eq!(
            judge(Kind::Dir, 1001, 0o700, me),
            Verdict::Skip(Skip::ForeignOwner)
        );
        assert_eq!(judge(Kind::Link, me, 0o777, me), Verdict::Skip(Skip::Link));
        assert_eq!(
            judge(Kind::Other, me, 0o644, me),
            Verdict::Skip(Skip::NotDir)
        );
    }

    #[test]
    fn a_missing_app_folder_and_its_notes_are_created_owner_only() {
        let tmp = TempDir::new("private-new");
        let base = tmp.path().join("share");
        let app = base.join("com.example.app");
        secure_app_dirs(&app, uid());
        assert_eq!(mode(&app), 0o700);
        assert_eq!(mode(&app.join(NOTES_DIR)), 0o700);
    }

    #[test]
    fn an_open_settings_folder_is_pulled_to_owner_only_and_keeps_its_files() {
        let tmp = TempDir::new("private-config");
        let config = tmp.path().join("com.example.app");
        fs::create_dir(&config).unwrap();
        fs::set_permissions(&config, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(config.join("profiles.toml"), "# own\n").unwrap();
        secure_config_dir(&config, uid());
        assert_eq!(mode(&config), 0o700);
        assert_eq!(fs::read(config.join("profiles.toml")).unwrap(), b"# own\n");
        assert!(!config.join(NOTES_DIR).exists());
    }

    #[test]
    fn an_open_folder_of_the_user_is_pulled_to_owner_only_and_the_base_stays() {
        let tmp = TempDir::new("private-open");
        let app = tmp.path().join("com.example.app");
        let notes = app.join(NOTES_DIR);
        fs::create_dir_all(&notes).unwrap();
        for dir in [tmp.path(), app.as_path(), notes.as_path()] {
            fs::set_permissions(dir, fs::Permissions::from_mode(0o775)).unwrap();
        }
        assert_eq!(secure_dir(&app, uid()).unwrap(), Outcome::Tightened);
        assert_eq!(secure_dir(&app, uid()).unwrap(), Outcome::AlreadyPrivate);
        fs::set_permissions(&app, fs::Permissions::from_mode(0o775)).unwrap();
        secure_app_dirs(&app, uid());
        assert_eq!(mode(&app), 0o700);
        assert_eq!(mode(&notes), 0o700);
        assert_eq!(
            mode(tmp.path()),
            0o775,
            "the system's data folder is not ours"
        );
    }

    #[test]
    fn a_link_in_place_of_a_folder_is_left_untouched() {
        let tmp = TempDir::new("private-link");
        let target = tmp.path().join("elsewhere");
        fs::create_dir(&target).unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o775)).unwrap();
        let app = tmp.path().join("com.example.app");
        std::os::unix::fs::symlink(&target, &app).unwrap();
        assert_eq!(
            secure_dir(&app, uid()).unwrap(),
            Outcome::Skipped(Skip::Link)
        );
        secure_app_dirs(&app, uid());
        assert_eq!(mode(&target), 0o775);
        assert!(!target.join(NOTES_DIR).exists(), "nothing below a link");
        assert!(fs::symlink_metadata(&app).unwrap().file_type().is_symlink());
    }

    #[test]
    fn a_file_in_place_of_a_folder_is_left_untouched() {
        let tmp = TempDir::new("private-file");
        let app = tmp.path().join("com.example.app");
        fs::write(&app, b"marker").unwrap();
        fs::set_permissions(&app, fs::Permissions::from_mode(0o664)).unwrap();
        assert_eq!(
            secure_dir(&app, uid()).unwrap(),
            Outcome::Skipped(Skip::NotDir)
        );
        assert_eq!(mode(&app), 0o664);
    }

    /// Hands the folder to create to [`fake_umask_002`], which runs in its own process: the
    /// umask belongs to the whole process, and parallel tests must not create files under it.
    const UMASK_DIR: &str = "HANGAR_TEST_PRIVATE_DIR_UMASK";

    /// The test program of [`under_umask_002_new_folders_are_still_owner_only`]: sets the umask to
    /// 002, then creates `plain` as the system would and `app` (with its notes) as Hangar does.
    /// Does nothing in any other run.
    #[test]
    #[ignore = "the test program of the umask test"]
    fn fake_umask_002() {
        let Some(dir) = std::env::var_os(UMASK_DIR) else {
            return;
        };
        let dir = Path::new(&dir);
        // SAFETY: umask has no preconditions and cannot fail; this process runs one test only.
        unsafe { libc::umask(0o002) };
        fs::create_dir_all(dir.join("plain")).unwrap();
        secure_app_dirs(&dir.join("share").join("app"), uid());
    }

    #[test]
    fn under_umask_002_new_folders_are_still_owner_only() {
        let tmp = TempDir::new("private-umask");
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "private_dir::tests::fake_umask_002",
                "--ignored",
                "--test-threads=1",
                "-q",
            ])
            .env(UMASK_DIR, tmp.path())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "{status:?}");
        // The umask took effect: a folder made the usual way is open to the group.
        assert_eq!(mode(&tmp.path().join("plain")), 0o775);
        let app = tmp.path().join("share").join("app");
        assert_eq!(mode(&app), 0o700);
        assert_eq!(mode(&app.join(NOTES_DIR)), 0o700);
    }
}
