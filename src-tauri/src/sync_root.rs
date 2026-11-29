//! Whether a program of the Hangar family lies in a sync root of Hangar Drive (ADR 0028,
//! "Addendum: sync roots and the sibling environment").
//!
//! A sync root is a folder Hangar Drive keeps in step with the account's other devices. A
//! program inside one, such as a locally built `target\release\hangar-note.exe` in a synced
//! repository folder, can be replaced by any of those devices: one compromised device of the
//! account would get its program started here with one click. So Hangar starts neither Hangar
//! Note nor Hangar Drive from a sync root, and writes its own `install.json` only while its own
//! program lies outside one (`install_file.rs`).
//!
//! Hangar Drive's contract: a folder is a sync root when it holds a **directory** named
//! [`MARKER`]. The program's path is resolved first (`canonicalize`), so a link or junction cannot
//! hide where it really lies; then the program's folder and every folder above it up to the root
//! of its drive or share is looked at. Any failure on the way counts as a sync root: the answer
//! only decides whether Hangar starts something, and "not startable" is the safe side. No
//! running Hangar Drive is needed.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The directory Hangar Drive keeps at the top of every sync root.
pub const MARKER: &str = ".hangar-drive";

/// What the look at a program's folders found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// No folder from the program's own up to the root holds the marker.
    Outside,
    /// A folder above the program holds the marker directory.
    SyncRoot,
    /// The path could not be resolved or a folder could not be looked at.
    CheckFailed,
}

impl Verdict {
    /// Whether a family app at this place may be started (or, for Hangar's own program, named in
    /// `install.json`): only [`Verdict::Outside`].
    pub fn startable(self) -> bool {
        self == Self::Outside
    }
}

/// The two file system questions the check asks, so tests can make either fail.
pub trait Probe {
    /// The path with every link, junction, `.` and `..` resolved.
    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf>;
    /// Whether `folder` holds the marker directory.
    fn holds_marker(&self, folder: &Path) -> io::Result<bool>;
}

/// The real file system.
pub struct FileSystem;

impl Probe for FileSystem {
    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        fs::canonicalize(path)
    }

    fn holds_marker(&self, folder: &Path) -> io::Result<bool> {
        let marker = folder.join(MARKER);
        match fs::symlink_metadata(&marker) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
            Ok(meta) if meta.is_dir() => Ok(true),
            // A link or junction by that name: what it points to decides. A dangling one fails
            // here and so counts as a sync root.
            Ok(meta) if meta.file_type().is_symlink() => fs::metadata(&marker).map(|m| m.is_dir()),
            // A plain file by that name is no marker.
            Ok(_) => Ok(false),
        }
    }
}

/// [`verdict`] with the file system questions answered by `probe`.
///
/// On Windows `canonicalize` gives verbatim paths (`\\?\C:\…`, `\\?\UNC\server\share\…`).
/// `Path::ancestors` stops at the prefix and its root (`\\?\C:\`, `\\?\UNC\server\share\`), which
/// is looked at too, and joining the marker to a verbatim path adds a plain `\`, so no part of it
/// is parsed as `/` or `..`.
pub fn verdict_with(program: &Path, probe: &impl Probe) -> Verdict {
    let Ok(canonical) = probe.canonicalize(program) else {
        return Verdict::CheckFailed;
    };
    // A root is no program; nothing above it can be looked at.
    let Some(folder) = canonical.parent() else {
        return Verdict::CheckFailed;
    };
    for ancestor in folder.ancestors() {
        match probe.holds_marker(ancestor) {
            Ok(true) => return Verdict::SyncRoot,
            Ok(false) => {}
            Err(_) => return Verdict::CheckFailed,
        }
    }
    Verdict::Outside
}

/// Where `program` lies, judged on the real file system.
pub fn verdict(program: &Path) -> Verdict {
    verdict_with(program, &FileSystem)
}

/// Whether `program` may not be started: it lies in a sync root, or the check failed.
pub fn inside(program: &Path) -> bool {
    !verdict(program).startable()
}

/// The real file system, but only folders inside `root` are looked at; every folder above it
/// counts as unmarked. For tests: the repository they run in may itself be a sync root.
#[cfg(test)]
pub struct Below(PathBuf);

#[cfg(test)]
impl Below {
    pub fn new(root: &Path) -> Self {
        Self(fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()))
    }
}

#[cfg(test)]
impl Probe for Below {
    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        FileSystem.canonicalize(path)
    }

    fn holds_marker(&self, folder: &Path) -> io::Result<bool> {
        if folder.starts_with(&self.0) {
            FileSystem.holds_marker(folder)
        } else {
            Ok(false)
        }
    }
}

/// [`inside`] as [`Below`] judges it, for tests of the callers.
#[cfg(test)]
pub fn inside_below(root: &Path) -> impl Fn(&Path) -> bool {
    let below = Below::new(root);
    move |program| !verdict_with(program, &below).startable()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;
    use std::cell::RefCell;

    fn program_in(folder: &Path) -> PathBuf {
        fs::create_dir_all(folder).unwrap();
        let program = folder.join("hangar-note.exe");
        fs::write(&program, b"").unwrap();
        program
    }

    /// The real file system below `dir`: the repository the tests run in may itself be a sync
    /// root (Hangar Drive backs up project folders), so the folders above a test's own folder
    /// are not looked at.
    fn judge(dir: &TempDir, program: &Path) -> Verdict {
        verdict_with(program, &Below::new(dir.path()))
    }

    #[test]
    fn a_marker_directory_next_to_the_program_makes_a_sync_root() {
        let dir = TempDir::new("sync-dir");
        fs::create_dir(dir.path().join(MARKER)).unwrap();
        let program = program_in(dir.path());
        assert_eq!(judge(&dir, &program), Verdict::SyncRoot);
        assert!(inside(&program));
    }

    #[test]
    fn a_marker_two_levels_up_makes_a_sync_root() {
        let dir = TempDir::new("sync-up");
        fs::create_dir(dir.path().join(MARKER)).unwrap();
        let program = program_in(&dir.path().join("target").join("release"));
        assert_eq!(judge(&dir, &program), Verdict::SyncRoot);
        assert!(inside(&program));
    }

    #[test]
    fn a_marker_file_is_no_sync_root() {
        let dir = TempDir::new("sync-file");
        fs::write(dir.path().join(MARKER), b"").unwrap();
        let program = program_in(&dir.path().join("bin"));
        assert_eq!(judge(&dir, &program), Verdict::Outside);
    }

    #[test]
    fn without_a_marker_the_program_is_outside() {
        let dir = TempDir::new("sync-none");
        let program = program_in(&dir.path().join("a").join("b"));
        assert_eq!(judge(&dir, &program), Verdict::Outside);
    }

    #[test]
    fn a_missing_program_is_not_startable() {
        let dir = TempDir::new("sync-missing");
        let gone = dir.path().join("gone.exe");
        assert_eq!(judge(&dir, &gone), Verdict::CheckFailed);
        assert_eq!(verdict(&gone), Verdict::CheckFailed);
    }

    /// A folder link (a junction on Windows, which needs no privilege; a symlink elsewhere)
    /// from outside into a sync root: the resolved path decides, not the one the link shows.
    #[test]
    fn a_link_into_a_sync_root_does_not_hide_it() {
        let dir = TempDir::new("sync-link");
        let root = dir.path().join("synced");
        fs::create_dir_all(root.join(MARKER)).unwrap();
        program_in(&root.join("release"));
        let outside = dir.path().join("outside");
        fs::create_dir(&outside).unwrap();
        let link = outside.join("release");
        folder_link(&link, &root.join("release"));
        assert_eq!(
            judge(&dir, &link.join("hangar-note.exe")),
            Verdict::SyncRoot
        );
        // Without the marker the same link leads outside.
        fs::remove_dir(root.join(MARKER)).unwrap();
        assert_eq!(judge(&dir, &link.join("hangar-note.exe")), Verdict::Outside);
    }

    /// A marker that is a link to a directory counts as one; a dangling one counts as a failure.
    #[test]
    fn a_linked_marker_counts_and_a_dangling_one_fails() {
        let dir = TempDir::new("sync-mlink");
        let target = dir.path().join("elsewhere");
        fs::create_dir(&target).unwrap();
        let root = dir.path().join("root");
        fs::create_dir(&root).unwrap();
        folder_link(&root.join(MARKER), &target);
        let program = program_in(&root.join("bin"));
        assert_eq!(judge(&dir, &program), Verdict::SyncRoot);
        fs::remove_dir(&target).unwrap();
        assert_eq!(judge(&dir, &program), Verdict::CheckFailed);
    }

    fn folder_link(link: &Path, to: &Path) {
        #[cfg(windows)]
        {
            let status = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(to)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "mklink /J failed");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, link).unwrap();
    }

    /// Answers from a table and records every folder it was asked about.
    struct Fake {
        canonical: io::Result<PathBuf>,
        marker_at: Option<PathBuf>,
        fails_at: Option<PathBuf>,
        asked: RefCell<Vec<PathBuf>>,
    }

    impl Fake {
        fn new(canonical: &str) -> Self {
            Self {
                canonical: Ok(PathBuf::from(canonical)),
                marker_at: None,
                fails_at: None,
                asked: RefCell::new(Vec::new()),
            }
        }

        fn asked(&self) -> Vec<PathBuf> {
            self.asked.borrow().clone()
        }
    }

    impl Probe for Fake {
        fn canonicalize(&self, _path: &Path) -> io::Result<PathBuf> {
            match &self.canonical {
                Ok(path) => Ok(path.clone()),
                Err(error) => Err(io::Error::new(error.kind(), "fake")),
            }
        }

        fn holds_marker(&self, folder: &Path) -> io::Result<bool> {
            self.asked.borrow_mut().push(folder.to_path_buf());
            if self.fails_at.as_deref() == Some(folder) {
                return Err(io::Error::from(io::ErrorKind::PermissionDenied));
            }
            Ok(self.marker_at.as_deref() == Some(folder))
        }
    }

    #[test]
    fn a_failure_while_looking_counts_as_a_sync_root() {
        let program = if cfg!(windows) {
            r"\\?\C:\Apps\Note\hangar-note.exe"
        } else {
            "/opt/apps/note/hangar-note"
        };
        let mut fake = Fake::new(program);
        fake.fails_at = Path::new(program)
            .parent()
            .and_then(Path::parent)
            .map(Path::to_path_buf);
        assert_eq!(verdict_with(Path::new("x"), &fake), Verdict::CheckFailed);
        assert!(!Verdict::CheckFailed.startable());

        let mut unresolved = Fake::new(program);
        unresolved.canonical = Err(io::Error::from(io::ErrorKind::PermissionDenied));
        assert_eq!(
            verdict_with(Path::new("x"), &unresolved),
            Verdict::CheckFailed
        );
        assert!(unresolved.asked().is_empty());
    }

    #[test]
    fn every_folder_up_to_the_root_is_looked_at() {
        let (program, expected): (&str, &[&str]) = if cfg!(windows) {
            (
                r"\\?\C:\Users\x\app\hangar-note.exe",
                &[
                    r"\\?\C:\Users\x\app",
                    r"\\?\C:\Users\x",
                    r"\\?\C:\Users",
                    r"\\?\C:\",
                ],
            )
        } else {
            (
                "/home/x/app/hangar-note",
                &["/home/x/app", "/home/x", "/home", "/"],
            )
        };
        let fake = Fake::new(program);
        assert_eq!(verdict_with(Path::new("x"), &fake), Verdict::Outside);
        let expected: Vec<PathBuf> = expected.iter().map(PathBuf::from).collect();
        assert_eq!(fake.asked(), expected);
    }

    /// The marker at the very root of the drive or share counts as well.
    #[test]
    fn a_marker_at_the_root_counts() {
        let (program, root) = if cfg!(windows) {
            (r"\\?\D:\hangar-note.exe", r"\\?\D:\")
        } else {
            ("/hangar-note", "/")
        };
        let mut fake = Fake::new(program);
        fake.marker_at = Some(PathBuf::from(root));
        assert_eq!(verdict_with(Path::new("x"), &fake), Verdict::SyncRoot);
    }

    /// A program on a share comes back from `canonicalize` as `\\?\UNC\server\share\…`; its root
    /// is the share, never `\\?\UNC` or the server alone.
    #[cfg(windows)]
    #[test]
    fn a_share_is_looked_at_up_to_the_share() {
        let fake = Fake::new(r"\\?\UNC\server\share\apps\hangar-note.exe");
        assert_eq!(verdict_with(Path::new("x"), &fake), Verdict::Outside);
        assert_eq!(
            fake.asked(),
            [
                PathBuf::from(r"\\?\UNC\server\share\apps"),
                PathBuf::from(r"\\?\UNC\server\share\"),
            ]
        );
        let mut marked = Fake::new(r"\\?\UNC\server\share\apps\hangar-note.exe");
        marked.marker_at = Some(PathBuf::from(r"\\?\UNC\server\share\"));
        assert_eq!(verdict_with(Path::new("x"), &marked), Verdict::SyncRoot);
    }

    /// The marker joined to a verbatim path is a verbatim path with a plain separator.
    #[cfg(windows)]
    #[test]
    fn the_marker_joins_a_verbatim_path_with_a_backslash() {
        assert_eq!(
            Path::new(r"\\?\C:\").join(MARKER),
            Path::new(r"\\?\C:\.hangar-drive")
        );
        assert_eq!(
            Path::new(r"\\?\UNC\server\share\").join(MARKER),
            Path::new(r"\\?\UNC\server\share\.hangar-drive")
        );
    }

    #[test]
    fn a_root_is_no_program() {
        let fake = Fake::new(if cfg!(windows) { r"\\?\C:\" } else { "/" });
        assert_eq!(verdict_with(Path::new("x"), &fake), Verdict::CheckFailed);
    }
}
