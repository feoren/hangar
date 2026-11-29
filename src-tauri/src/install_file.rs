//! Hangar's own install file (ADR 0028): `install.json` in Hangar's local data folder, so Hangar
//! Note and Hangar Drive find Hangar and start it with one click, the way Hangar finds Hangar Note
//! through its file (`hangar_note.rs`).
//!
//! Contract version 1: `{"version":1,"exe":"<absolute path of Hangar's program>","appVersion":
//! "X.Y.Z"}`, the app version without the build number. Written at
//! every start of a release build, atomically and only when the content changes; a failure is
//! logged and never stops the start. Debug builds (`pnpm tauri dev`, `tauri build --debug`) write
//! nothing: they run next to the installed Hangar (`single_instance.rs`) and would otherwise point
//! the other apps at a `target/debug/hangar.exe`. Neither does a program that lies in a sync root
//! of Hangar Drive (`sync_root.rs`): another device of the account could replace it, and the
//! other apps would start the replacement. A file already there stays as it is. An uninstall
//! leaves the file behind; readers check that the program still exists.

use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::persist::{read_limited, write_atomic};

pub const FILE_NAME: &str = "install.json";
/// The contract version readers check.
pub const VERSION: u64 = 1;
/// The file is about 120 bytes; anything larger is not ours and is replaced without a look.
const MAX_BYTES: usize = 16 * 1024;

/// Whether this build writes the file: release builds only, for the reason in the module docs.
pub const WRITES: bool = writes(cfg!(debug_assertions));

pub const fn writes(debug_build: bool) -> bool {
    !debug_build
}

#[derive(Debug, thiserror::Error)]
pub enum InstallFileError {
    /// Readers refuse a relative program, so writing one would only mislead them.
    #[error("program path is not absolute: {0}")]
    NotAbsolute(PathBuf),
    /// JSON has no form for a path that is not valid Unicode.
    #[error("program path cannot be written as JSON: {0}")]
    Encode(#[from] serde_json::Error),
    #[error("{0}")]
    Io(#[from] io::Error),
}

/// What a call did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Written,
    /// The file already held exactly this content.
    Unchanged,
    /// A debug build: nothing was read or written.
    DebugBuild,
    /// The program lies in a sync root, or the check failed: nothing was read or written.
    SyncRoot,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallOut<'a> {
    version: u64,
    exe: &'a Path,
    app_version: &'a str,
}

/// What `install.json` says about this Hangar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Install<'a> {
    /// The program to start, absolute.
    pub exe: &'a Path,
    /// `X.Y.Z`, see [`app_version`].
    pub app_version: &'a str,
}

/// The app version for the file: the package version without its SemVer build metadata. Release
/// builds carry the build number there (`0.18.0+860`, ADR 0002); readers compare `X.Y.Z`.
pub fn app_version(package: &str) -> &str {
    package
        .split_once('+')
        .map_or(package, |(version, _)| version)
}

/// The file's bytes: compact JSON, `version` first.
pub fn content(install: Install<'_>) -> Result<Vec<u8>, InstallFileError> {
    if !install.exe.is_absolute() {
        return Err(InstallFileError::NotAbsolute(install.exe.to_path_buf()));
    }
    Ok(serde_json::to_vec(&InstallOut {
        version: VERSION,
        exe: install.exe,
        app_version: install.app_version,
    })?)
}

/// The program the other apps should start. Usually `current`, the running executable. A Linux
/// AppImage runs from a mount point (`APPDIR`, under `/tmp/.mount_*`) that is gone once Hangar
/// quits, so there the image file itself (`APPIMAGE`) is the program, but only when `current`
/// lies inside an absolute `APPDIR` other than `/`: only then did this image set the variables,
/// the same check `child_env::appimage_fixes` makes.
pub fn program(
    current: &Path,
    appimage: Option<&Path>,
    appdir: Option<&Path>,
    linux: bool,
) -> PathBuf {
    // `has_root` is `is_absolute` on Linux, the only platform with images, and lets the tests run
    // with the same Unix paths on every platform.
    let image = appimage.zip(appdir).filter(|(image, dir)| {
        linux
            && image.has_root()
            && dir.has_root()
            && dir.parent().is_some()
            && current.starts_with(dir)
    });
    image.map_or_else(|| current.to_path_buf(), |(image, _)| image.to_path_buf())
}

/// Writes `install.json` for `install` into `dir` unless it already holds exactly that content. A
/// missing, unreadable or foreign file is replaced; `write_atomic` creates `dir` when needed and
/// replaces the file through a temporary file and a rename.
pub fn write_if_changed(dir: &Path, install: Install<'_>) -> Result<Outcome, InstallFileError> {
    let bytes = content(install)?;
    let path = dir.join(FILE_NAME);
    if matches!(read_limited(&path, MAX_BYTES), Ok(Some(found)) if found == bytes) {
        return Ok(Outcome::Unchanged);
    }
    write_atomic(&path, &bytes)?;
    Ok(Outcome::Written)
}

/// [`write_if_changed`] when `writes` holds ([`WRITES`] in the app) and `in_sync_root` says the
/// program lies outside every sync root (`sync_root::inside` in the app), else nothing at all.
pub fn record(
    writes: bool,
    in_sync_root: impl FnOnce(&Path) -> bool,
    dir: &Path,
    install: Install<'_>,
) -> Result<Outcome, InstallFileError> {
    if !writes {
        return Ok(Outcome::DebugBuild);
    }
    if in_sync_root(install.exe) {
        return Ok(Outcome::SyncRoot);
    }
    write_if_changed(dir, install)
}

/// The start's call: Hangar's own program and `package_version` (Tauri's package version), written
/// into `dir` (Tauri's `app_local_data_dir`, so the identifier comes from the configuration).
/// Every failure is logged and nothing more.
pub fn record_at_start(dir: Option<&Path>, package_version: &str) {
    if !WRITES {
        return;
    }
    let Some(dir) = dir else {
        eprintln!("hangar: install file not written: no local data folder");
        return;
    };
    let current = match std::env::current_exe() {
        Ok(current) => current,
        Err(error) => {
            eprintln!("hangar: install file not written: {error}");
            return;
        }
    };
    let appimage = std::env::var_os("APPIMAGE").map(PathBuf::from);
    let appdir = std::env::var_os("APPDIR").map(PathBuf::from);
    let exe = program(
        &current,
        appimage.as_deref(),
        appdir.as_deref(),
        cfg!(target_os = "linux"),
    );
    let install = Install {
        exe: &exe,
        app_version: app_version(package_version),
    };
    match record(WRITES, crate::sync_root::inside, dir, install) {
        Ok(Outcome::SyncRoot) => eprintln!(
            "hangar: install file not written: {} lies in a sync root",
            exe.display()
        ),
        Ok(_) => {}
        Err(error) => eprintln!(
            "hangar: install file {} not written: {error}",
            dir.join(FILE_NAME).display()
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;
    use std::fs;

    /// An absolute program path on this platform.
    fn exe(name: &str) -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(format!(r"C:\Program Files\Hangar\{name}"))
        } else {
            PathBuf::from(format!("/opt/Hangar/{name}"))
        }
    }

    fn install(exe: &Path) -> Install<'_> {
        Install {
            exe,
            app_version: "0.18.0",
        }
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn the_content_is_version_1_and_the_absolute_program() {
        let program = exe("hangar.exe");
        let bytes = content(install(&program)).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "version": 1,
                "exe": program.to_str().unwrap(),
                "appVersion": "0.18.0",
            })
        );
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.starts_with(r#"{"version":1,"exe":""#), "{text}");
    }

    #[test]
    fn the_app_version_drops_the_build_number() {
        assert_eq!(app_version("0.18.0+860"), "0.18.0");
        assert_eq!(app_version("0.18.0"), "0.18.0");
        assert_eq!(app_version("1.0.0-rc.1+12"), "1.0.0-rc.1");
    }

    #[test]
    fn a_new_app_version_is_written() {
        let dir = TempDir::new("install-ver");
        let program = exe("hangar.exe");
        write_if_changed(dir.path(), install(&program)).unwrap();
        let newer = Install {
            exe: &program,
            app_version: "0.19.0",
        };
        assert_eq!(
            write_if_changed(dir.path(), newer).unwrap(),
            Outcome::Written
        );
        assert_eq!(
            fs::read(dir.path().join(FILE_NAME)).unwrap(),
            content(newer).unwrap()
        );
    }

    #[test]
    fn a_relative_program_is_refused_and_nothing_is_written() {
        let dir = TempDir::new("install-rel");
        let error = write_if_changed(dir.path(), install(Path::new("hangar.exe"))).unwrap_err();
        assert!(matches!(error, InstallFileError::NotAbsolute(_)), "{error}");
        assert!(entries(dir.path()).is_empty());
    }

    #[test]
    fn the_file_is_written_atomically_into_a_new_folder() {
        let root = TempDir::new("install-new");
        let dir = root.path().join("com.feoren.hangar");
        let program = exe("hangar.exe");
        assert_eq!(
            write_if_changed(&dir, install(&program)).unwrap(),
            Outcome::Written
        );
        assert_eq!(
            fs::read(dir.join(FILE_NAME)).unwrap(),
            content(install(&program)).unwrap()
        );
        // No temporary file is left next to it.
        assert_eq!(entries(&dir), [FILE_NAME]);
    }

    #[test]
    fn the_same_content_is_not_written_again() {
        let dir = TempDir::new("install-same");
        let program = exe("hangar.exe");
        write_if_changed(dir.path(), install(&program)).unwrap();
        let path = dir.path().join(FILE_NAME);
        let before = fs::metadata(&path).unwrap().modified().unwrap();
        // A write would replace the file through a rename and give it a new modification time.
        std::thread::sleep(std::time::Duration::from_millis(20));
        assert_eq!(
            write_if_changed(dir.path(), install(&program)).unwrap(),
            Outcome::Unchanged
        );
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), before);
        assert_eq!(entries(dir.path()), [FILE_NAME]);
    }

    #[test]
    fn another_program_or_a_foreign_file_is_replaced() {
        let dir = TempDir::new("install-diff");
        let path = dir.path().join(FILE_NAME);
        fs::write(&path, b"not json").unwrap();
        let first = exe("hangar.exe");
        assert_eq!(
            write_if_changed(dir.path(), install(&first)).unwrap(),
            Outcome::Written
        );
        let moved = exe("hangar-new.exe");
        assert_eq!(
            write_if_changed(dir.path(), install(&moved)).unwrap(),
            Outcome::Written
        );
        assert_eq!(fs::read(&path).unwrap(), content(install(&moved)).unwrap());
        assert_eq!(entries(dir.path()), [FILE_NAME]);
    }

    #[test]
    fn a_file_too_large_to_be_ours_is_replaced() {
        let dir = TempDir::new("install-big");
        let path = dir.path().join(FILE_NAME);
        fs::write(&path, vec![b' '; MAX_BYTES + 1]).unwrap();
        let program = exe("hangar.exe");
        assert_eq!(
            write_if_changed(dir.path(), install(&program)).unwrap(),
            Outcome::Written
        );
        assert_eq!(
            fs::read(&path).unwrap(),
            content(install(&program)).unwrap()
        );
    }

    #[test]
    fn a_debug_build_writes_nothing() {
        assert!(!writes(true));
        assert!(writes(false));
        assert_eq!(WRITES, !cfg!(debug_assertions));
        let root = TempDir::new("install-dbg");
        let dir = root.path().join("com.feoren.hangar");
        assert_eq!(
            record(false, |_| false, &dir, install(&exe("hangar.exe"))).unwrap(),
            Outcome::DebugBuild
        );
        assert!(!dir.exists());
        assert_eq!(
            record(true, |_| false, &dir, install(&exe("hangar.exe"))).unwrap(),
            Outcome::Written
        );
    }

    /// A release build in a sync root neither creates the file nor changes one already there.
    #[test]
    fn a_program_in_a_sync_root_writes_nothing() {
        let root = TempDir::new("install-sync");
        let repo = root.path().join("repo");
        fs::create_dir_all(repo.join(crate::sync_root::MARKER)).unwrap();
        let release = repo.join("target").join("release");
        fs::create_dir_all(&release).unwrap();
        let program = release.join("hangar.exe");
        fs::write(&program, b"").unwrap();
        let dir = root.path().join("com.feoren.hangar");
        // Only the test's own folders count: the repository may itself be a sync root.
        let in_sync_root = crate::sync_root::inside_below(root.path());

        assert_eq!(
            record(true, &in_sync_root, &dir, install(&program)).unwrap(),
            Outcome::SyncRoot
        );
        assert!(!dir.exists());

        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(FILE_NAME), b"left by the installed Hangar").unwrap();
        assert_eq!(
            record(true, &in_sync_root, &dir, install(&program)).unwrap(),
            Outcome::SyncRoot
        );
        assert_eq!(
            fs::read(dir.join(FILE_NAME)).unwrap(),
            b"left by the installed Hangar"
        );

        // The same program outside a sync root is written.
        fs::remove_dir(repo.join(crate::sync_root::MARKER)).unwrap();
        assert_eq!(
            record(true, &in_sync_root, &dir, install(&program)).unwrap(),
            Outcome::Written
        );
    }

    #[test]
    fn the_program_is_the_running_executable() {
        let current = Path::new("/usr/bin/hangar");
        assert_eq!(program(current, None, None, true), current);
        assert_eq!(
            program(
                Path::new("/Applications/Hangar.app/Contents/MacOS/hangar"),
                None,
                None,
                false
            ),
            Path::new("/Applications/Hangar.app/Contents/MacOS/hangar")
        );
    }

    #[test]
    fn an_appimage_names_the_image_file_not_its_mount_point() {
        let image = Path::new("/home/x/Apps/Hangar.AppImage");
        let mount = Path::new("/tmp/.mount_HangarAb12");
        let inside = Path::new("/tmp/.mount_HangarAb12/usr/bin/hangar");
        assert_eq!(program(inside, Some(image), Some(mount), true), image);
        // Variables inherited from another program's image, or not Linux: the executable.
        let installed = Path::new("/usr/bin/hangar");
        assert_eq!(
            program(installed, Some(image), Some(mount), true),
            installed
        );
        assert_eq!(program(inside, Some(image), Some(mount), false), inside);
        assert_eq!(
            program(inside, Some(image), Some(Path::new("/")), true),
            inside
        );
        assert_eq!(program(inside, Some(image), None, true), inside);
        assert_eq!(
            program(
                inside,
                Some(Path::new("Hangar.AppImage")),
                Some(mount),
                true
            ),
            inside
        );
    }
}
