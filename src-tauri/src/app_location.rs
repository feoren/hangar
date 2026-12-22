//! Whether the running app can be replaced by an update (macOS, ADR 0017).
//!
//! The updater swaps `Hangar.app` for the new one with a rename next to it. That fails on a
//! read-only volume, which is where a user's app lies when it is started straight from the
//! `.dmg`, or when Gatekeeper's App Translocation runs a quarantined download from a random
//! read-only mount. The download would run to the end and then fail with a file system error;
//! the window asks first and says what to do instead. A standard user's `/Applications` is not
//! read-only: the updater asks for an administrator there on its own.

use std::path::Path;

/// The folder name in the path of a translocated app.
const TRANSLOCATION: &str = "AppTranslocation";

/// `exe` is the running program, `read_only` whether its volume takes no writes.
pub fn blocks_update(exe: &Path, read_only: bool) -> bool {
    read_only
        || exe
            .components()
            .any(|part| part.as_os_str() == TRANSLOCATION)
}

/// [`blocks_update`] for this process; `false` on Windows and Linux, and when the system does
/// not say (the updater then reports its own error).
#[cfg(target_os = "macos")]
pub fn update_blocked() -> bool {
    std::env::current_exe().is_ok_and(|exe| blocks_update(&exe, read_only_volume(&exe)))
}

#[cfg(not(target_os = "macos"))]
pub fn update_blocked() -> bool {
    false
}

#[cfg(target_os = "macos")]
fn read_only_volume(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt as _;

    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: An all-zero statvfs is a valid value of the plain struct.
    let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `path` is NUL-terminated and `stats` a live statvfs the call fills in.
    let status = unsafe { libc::statvfs(path.as_ptr(), &mut stats) };
    status == 0 && stats.f_flag & libc::ST_RDONLY != 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_translocated_or_read_only_app_takes_no_update() {
        let installed = Path::new("/Applications/Hangar.app/Contents/MacOS/hangar");
        assert!(!blocks_update(installed, false));
        // Started from the mounted .dmg.
        let on_image = Path::new("/Volumes/Hangar/Hangar.app/Contents/MacOS/hangar");
        assert!(blocks_update(on_image, true));
        // A writable external disk is fine.
        assert!(!blocks_update(on_image, false));
        let translocated = Path::new(
            "/private/var/folders/x/T/AppTranslocation/1234/d/Hangar.app/Contents/MacOS/hangar",
        );
        assert!(blocks_update(translocated, false));
    }
}
