//! Sharing the private notes folder with Hangar Note (ADR 0025, contract "notes-shared 1").
//!
//! Hangar and Hangar Note read, change and delete the same notes at the same time. Three things
//! keep that safe:
//! - **Scope lock.** Every read-modify-write of a scope's `folder.json` and `.trash/trash.json`
//!   holds an exclusive OS file lock on `notes/<scope>/.lock` ([`ScopeLock`]). Both apps take it
//!   through the standard library (`File::lock`: `LockFileEx` over the whole file on Windows,
//!   `flock` on Unix), so they exclude each other and every thread of either app. The lock goes
//!   with the handle, also on a crash, so a stale file never blocks anyone. Waiting ends after
//!   [`LOCK_TIMEOUT`] with an error, never with a write without the lock.
//! - **Note versions.** A note's version is the SHA-256 of its bytes ([`version_of`]); the
//!   editor gets it with the text and hands it back on saving. A file whose bytes changed in the
//!   meantime is not overwritten. Modification time and length alone would miss an edit of the
//!   same length within the file system's time resolution.
//! - **Own writes.** The notes watcher (`notes_watch.rs`) reports changes made outside Hangar
//!   only; [`OwnWrites`] remembers what Hangar itself just wrote, renamed or removed.
//!
//! The lock file is never read and never written, so its content means nothing. Before and after
//! opening, an entry that is a link, a folder, any other non-regular file or a file with a second
//! name (a hard link, which could be a name for a file elsewhere) is refused: opening it creates
//! no file outside the scope folder, and locking it holds no foreign file. While Hangar holds it
//! open it may not be renamed or deleted (no delete sharing on Windows), and after locking Hangar
//! opens the name again and checks that it still names the file it locked; a lock on a file that
//! was swapped out under the name would exclude nobody.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use sha2::{Digest, Sha256};

use crate::lock;

/// The scope lock's file name inside `notes/<scope>/`. Not `.md`, so neither app lists it.
pub const LOCK_FILE: &str = ".lock";
/// How long an operation waits for the other app to release the scope lock.
pub const LOCK_TIMEOUT: Duration = Duration::from_secs(2);
const LOCK_PAUSE: Duration = Duration::from_millis(10);
/// How long a rename onto a file the other app holds open is tried again (Windows).
pub const RENAME_BUDGET: Duration = Duration::from_secs(1);
/// Hex digits of a note version: SHA-256.
pub const VERSION_LEN: usize = 64;
/// How long an own write is remembered for the watcher; its events arrive well within this.
const OWN_TTL: Duration = Duration::from_secs(10);
/// Remembered own writes at most; beyond, the oldest go (a spurious refresh at worst).
const MAX_OWN: usize = 4096;

#[derive(Debug, thiserror::Error)]
pub enum LockError {
    #[error("the notes folder is busy in another program")]
    Busy,
    #[error("the lock file is not a regular file with one name")]
    NotRegular,
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// The exclusive lock on one scope; dropping it releases the lock.
#[derive(Debug)]
pub struct ScopeLock {
    _file: File,
}

impl ScopeLock {
    /// Locks `dir` (the scope folder, which must exist), waiting at most `timeout`.
    pub fn acquire(dir: &Path, timeout: Duration) -> Result<Self, LockError> {
        Self::acquire_file(&dir.join(LOCK_FILE), timeout)
    }

    /// Locks the lock file at `path` (its folder must exist) by the same rules, waiting at most
    /// `timeout`: the shared project notes' `<git common dir>/hangar-notes.lock` (ADR 0036,
    /// contract "shared-vault 1").
    pub fn acquire_file(path: &Path, timeout: Duration) -> Result<Self, LockError> {
        let deadline = Instant::now() + timeout;
        loop {
            let file = open_lock_file(path)?;
            match file.try_lock() {
                Ok(()) => {
                    // The name may have been replaced between opening and locking (the other app
                    // removed and recreated it): then this lock excludes nobody, so start again.
                    if identity(&open_lock_file(path)?)?.same_file(identity(&file)?) {
                        return Ok(Self { _file: file });
                    }
                }
                Err(TryLockError::WouldBlock) => {}
                Err(TryLockError::Error(error)) => return Err(LockError::Io(error)),
            }
            if Instant::now() >= deadline {
                return Err(LockError::Busy);
            }
            std::thread::sleep(LOCK_PAUSE);
        }
    }
}

/// Opens or creates the lock file without following a link at its name and without truncating
/// it. A lock needs an open handle only; nothing is ever read from it or written to it.
fn open_lock_file(path: &Path) -> Result<File, LockError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.file_type().is_file() => return Err(LockError::NotRegular),
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(LockError::Io(error)),
    }
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
        // O_NONBLOCK: a FIFO swapped in after the look above cannot hang the open (as Hangar Note
        // opens it); it has no effect on a regular file.
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        // FILE_SHARE_READ | FILE_SHARE_WRITE: the other app opens it too, but nobody renames or
        // deletes it while Hangar holds it.
        options.share_mode(0x1 | 0x2);
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = match options.open(path) {
        Ok(file) => file,
        #[cfg(unix)]
        Err(error) if error.raw_os_error() == Some(libc::ELOOP) => {
            return Err(LockError::NotRegular)
        }
        Err(error) => return Err(LockError::Io(error)),
    };
    // Checked on the open handle: a link swapped in after the first look is refused as well.
    let meta = file.metadata()?;
    if !meta.is_file() || is_reparse_point(&meta) || identity(&file)?.links > 1 {
        return Err(LockError::NotRegular);
    }
    Ok(file)
}

/// Which file an open handle is (volume and file index, or device and inode) and how many names
/// it has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Identity {
    volume: u64,
    /// 128 bits: ReFS file IDs do not fit the 64-bit index of `GetFileInformationByHandle`.
    index: u128,
    links: u64,
}

impl Identity {
    /// The same file, whatever its number of names.
    fn same_file(self, other: Self) -> bool {
        self.volume == other.volume && self.index == other.index
    }
}

#[cfg(unix)]
fn identity(file: &File) -> Result<Identity, LockError> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok(Identity {
        volume: meta.dev(),
        index: u128::from(meta.ino()),
        links: meta.nlink(),
    })
}

/// The link count from `GetFileInformationByHandle`; volume and file ID from
/// `GetFileInformationByHandleEx(FileIdInfo)` (Windows 8 and later, 128 bits, also unique on
/// ReFS), falling back to the 64-bit index where a file system does not answer it (FAT).
#[cfg(windows)]
fn identity(file: &File) -> Result<Identity, LockError> {
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle as _;
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_ID_INFO,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle is open for the call and `info` is a writable
    // BY_HANDLE_FILE_INFORMATION, which is what the call fills.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(LockError::Io(io::Error::last_os_error()));
    }
    let mut id = FILE_ID_INFO::default();
    let size = u32::try_from(size_of::<FILE_ID_INFO>()).unwrap_or(u32::MAX);
    // SAFETY: the handle is open for the call; `id` is a writable FILE_ID_INFO of exactly
    // `size` bytes, which is what FileIdInfo writes.
    let with_id = unsafe {
        GetFileInformationByHandleEx(file.as_raw_handle(), FileIdInfo, (&raw mut id).cast(), size)
    } != 0;
    let (volume, index) = if with_id {
        (
            id.VolumeSerialNumber,
            u128::from_le_bytes(id.FileId.Identifier),
        )
    } else {
        (
            u64::from(info.dwVolumeSerialNumber),
            u128::from((u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow)),
        )
    };
    Ok(Identity {
        volume,
        index,
        links: u64::from(info.nNumberOfLinks),
    })
}

#[cfg(windows)]
fn is_reparse_point(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_meta: &fs::Metadata) -> bool {
    false
}

/// The version of a note's bytes: lowercase hex SHA-256. Opaque to the editor.
pub fn version_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Whether `text` has the form of a [`version_of`] result.
pub fn is_version(text: &str) -> bool {
    text.len() == VERSION_LEN
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// What Hangar left at a path, compared with what is there when the watcher looks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stamp {
    File {
        len: u64,
        modified: Option<SystemTime>,
    },
    Gone,
}

fn stamp_of(path: &Path) -> Stamp {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_file() => Stamp::File {
            len: meta.len(),
            modified: meta.modified().ok(),
        },
        // A folder or a link is never a note; it counts as unknown below.
        Ok(_) => Stamp::File {
            len: u64::MAX,
            modified: None,
        },
        Err(_) => Stamp::Gone,
    }
}

/// Paths Hangar itself just wrote, renamed or removed in the notes folder, for the watcher.
/// A path counts as Hangar's own only while it still looks the way Hangar left it, so a change
/// by the other app right after Hangar's own is still reported.
#[derive(Debug, Clone, Default)]
pub struct OwnWrites(Arc<Mutex<HashMap<PathBuf, (Stamp, Instant)>>>);

impl OwnWrites {
    /// Hangar just wrote `path` or renamed something to it.
    pub fn wrote(&self, path: &Path) {
        self.remember(path, stamp_of(path));
    }

    /// Hangar just removed `path` or renamed it away.
    pub fn removed(&self, path: &Path) {
        self.remember(path, Stamp::Gone);
    }

    fn remember(&self, path: &Path, stamp: Stamp) {
        let mut map = lock(&self.0);
        let now = Instant::now();
        if map.len() >= MAX_OWN {
            map.retain(|_, (_, at)| now.duration_since(*at) < OWN_TTL);
        }
        if map.len() >= MAX_OWN {
            map.clear();
        }
        map.insert(path.to_path_buf(), (stamp, now));
    }

    /// Whether `path` is as Hangar left it within the last [`OWN_TTL`].
    pub fn is_own(&self, path: &Path) -> bool {
        let map = lock(&self.0);
        map.get(path)
            .is_some_and(|(stamp, at)| at.elapsed() < OWN_TTL && *stamp == stamp_of(path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    #[test]
    fn versions_are_sha256_hex() {
        // SHA-256 of the empty input (FIPS 180-4 test vector).
        assert_eq!(
            version_of(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_ne!(version_of(b"a"), version_of(b"b"));
        assert!(is_version(&version_of(b"x")));
        for bad in ["", "abc", &"A".repeat(64), &"g".repeat(64), &"0".repeat(65)] {
            assert!(!is_version(bad), "{bad}");
        }
    }

    #[test]
    fn the_lock_excludes_a_second_holder_until_released() {
        let dir = TempDir::new("lock-excl");
        let first = ScopeLock::acquire(dir.path(), LOCK_TIMEOUT).unwrap();
        let started = Instant::now();
        let second = ScopeLock::acquire(dir.path(), Duration::from_millis(100));
        assert!(matches!(second, Err(LockError::Busy)), "{second:?}");
        assert!(started.elapsed() >= Duration::from_millis(100));
        drop(first);
        assert!(ScopeLock::acquire(dir.path(), Duration::ZERO).is_ok());
        // Nothing was ever written into it.
        assert_eq!(fs::metadata(dir.path().join(LOCK_FILE)).unwrap().len(), 0);
    }

    #[test]
    fn a_waiting_holder_gets_the_lock_once_it_is_free() {
        let dir = TempDir::new("lock-wait");
        let first = ScopeLock::acquire(dir.path(), LOCK_TIMEOUT).unwrap();
        let path = dir.path().to_path_buf();
        let waiter = std::thread::spawn(move || ScopeLock::acquire(&path, LOCK_TIMEOUT).is_ok());
        std::thread::sleep(Duration::from_millis(150));
        drop(first);
        assert!(waiter.join().unwrap());
    }

    #[test]
    fn the_lock_file_keeps_foreign_content_and_is_never_trusted() {
        let dir = TempDir::new("lock-content");
        fs::write(dir.path().join(LOCK_FILE), "anything at all").unwrap();
        let held = ScopeLock::acquire(dir.path(), LOCK_TIMEOUT).unwrap();
        drop(held);
        assert_eq!(
            fs::read_to_string(dir.path().join(LOCK_FILE)).unwrap(),
            "anything at all"
        );
    }

    #[test]
    fn a_lock_entry_that_is_no_regular_file_is_refused() {
        let dir = TempDir::new("lock-folder");
        fs::create_dir(dir.path().join(LOCK_FILE)).unwrap();
        assert!(matches!(
            ScopeLock::acquire(dir.path(), Duration::ZERO),
            Err(LockError::NotRegular)
        ));
    }

    /// A link named `.lock` must neither be followed nor create its target.
    #[cfg(unix)]
    #[test]
    fn a_linked_lock_file_is_refused_and_creates_nothing() {
        let dir = TempDir::new("lock-link");
        let target = dir.path().join("outside.txt");
        std::os::unix::fs::symlink(&target, dir.path().join(LOCK_FILE)).unwrap();
        assert!(matches!(
            ScopeLock::acquire(dir.path(), Duration::ZERO),
            Err(LockError::NotRegular)
        ));
        assert!(!target.exists());
    }

    /// The same on Windows, where a file symlink needs developer mode or an elevated token; the
    /// test is skipped (and says so) where the link cannot be made.
    #[cfg(windows)]
    #[test]
    fn a_linked_lock_file_is_refused_and_creates_nothing() {
        let dir = TempDir::new("lock-link");
        let target = dir.path().join("outside.txt");
        if std::os::windows::fs::symlink_file(&target, dir.path().join(LOCK_FILE)).is_err() {
            eprintln!("skipped: no right to create symbolic links");
            return;
        }
        assert!(matches!(
            ScopeLock::acquire(dir.path(), Duration::ZERO),
            Err(LockError::NotRegular)
        ));
        assert!(!target.exists());
    }

    #[test]
    fn own_writes_count_only_while_the_file_is_as_left() {
        let dir = TempDir::new("lock-own");
        let own = OwnWrites::default();
        let path = dir.path().join("a.md");
        fs::write(&path, "mine").unwrap();
        own.wrote(&path);
        assert!(own.is_own(&path));
        // Another program writes something of another length: no longer Hangar's own.
        fs::write(&path, "theirs, longer").unwrap();
        assert!(!own.is_own(&path));
        let gone = dir.path().join("b.md");
        own.removed(&gone);
        assert!(own.is_own(&gone));
        fs::write(&gone, "back").unwrap();
        assert!(!own.is_own(&gone));
        assert!(!own.is_own(&dir.path().join("never.md")));
    }

    /// A `.lock` that is a second name of another file is refused: locking it would hold that
    /// file, and the other app's lock on its own name would not meet it.
    #[test]
    fn a_hard_linked_lock_file_is_refused() {
        let dir = TempDir::new("lock-hardlink");
        let elsewhere = dir.path().join("elsewhere.txt");
        fs::write(&elsewhere, "foreign").unwrap();
        fs::hard_link(&elsewhere, dir.path().join(LOCK_FILE)).unwrap();
        assert!(matches!(
            ScopeLock::acquire(dir.path(), Duration::ZERO),
            Err(LockError::NotRegular)
        ));
        assert_eq!(fs::read_to_string(&elsewhere).unwrap(), "foreign");
    }

    /// While Hangar holds the lock, the name cannot be deleted or replaced under it (Windows has
    /// no delete sharing on the handle); once released, it can.
    #[cfg(windows)]
    #[test]
    fn a_held_lock_file_cannot_be_deleted() {
        let dir = TempDir::new("lock-nodelete");
        let held = ScopeLock::acquire(dir.path(), LOCK_TIMEOUT).unwrap();
        assert!(fs::remove_file(dir.path().join(LOCK_FILE)).is_err());
        drop(held);
        fs::remove_file(dir.path().join(LOCK_FILE)).unwrap();
    }

    #[test]
    fn identity_tells_files_apart() {
        let dir = TempDir::new("lock-identity");
        let a = open_lock_file(&dir.path().join("a")).unwrap();
        let again = open_lock_file(&dir.path().join("a")).unwrap();
        let b = open_lock_file(&dir.path().join("b")).unwrap();
        assert!(identity(&a).unwrap().same_file(identity(&again).unwrap()));
        assert!(!identity(&a).unwrap().same_file(identity(&b).unwrap()));
        assert_eq!(identity(&a).unwrap().links, 1);
    }
}
