//! Watches the private notes folder for changes made outside Hangar (Hangar Note, a text editor,
//! a sync client) and tells the main window once per burst (ADR 0022, contract "notes-shared 1").
//!
//! - **Only foreign changes.** Temporary files of atomic writes (`.<name>.<pid>.<n>.tmp`), the
//!   scope locks, folders, everything outside the scope folders (Hangar Note's writer lock, the
//!   shared notes' trash) and every path Hangar itself just left as it is ([`OwnWrites`]) are
//!   ignored, so Hangar's own saves never come back as a refresh and two apps cannot drive each
//!   other in a loop.
//! - **Bounded.** The event handler only adds paths to one set of at most [`MAX_PENDING`] (beyond,
//!   the burst simply counts as foreign); a worker waits until the folder is quiet for [`QUIET`]
//!   (at most [`MAX_WAIT`] after the first event) and signals at most once per [`MIN_GAP`]. A
//!   flood of file events therefore costs one set and at most two signals a second, never one
//!   per event. The signal carries no payload: the window reads the notes again itself.
//! - Links are not followed. Without a watcher (it could not start) the window still reads the
//!   notes again on focus.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher as _};

use crate::lock;
use crate::notes::is_folder_key;
use crate::notes_lock::{OwnWrites, LOCK_FILE};

/// The event the main window gets; it reloads the notes list and an unedited open note.
pub const EVENT: &str = "notes-changed-outside";
/// Paths kept per burst at most.
const MAX_PENDING: usize = 512;
/// The folder must be quiet this long before a burst is looked at.
const QUIET: Duration = Duration::from_millis(250);
/// A burst is looked at this long after its first event at the latest.
const MAX_WAIT: Duration = Duration::from_secs(1);
/// Two signals are at least this far apart.
const MIN_GAP: Duration = Duration::from_millis(500);

#[derive(Default)]
struct Pending {
    paths: HashSet<PathBuf>,
    /// More paths than [`MAX_PENDING`], or the watcher asked for a rescan: counts as foreign.
    overflow: bool,
    first: Option<Instant>,
    last: Option<Instant>,
}

#[derive(Default)]
struct Shared {
    pending: Mutex<Pending>,
    wake: Condvar,
}

impl Shared {
    fn add(&self, paths: impl IntoIterator<Item = PathBuf>, rescan: bool) {
        let mut pending = lock(&self.pending);
        let now = Instant::now();
        pending.first.get_or_insert(now);
        pending.last = Some(now);
        pending.overflow |= rescan;
        for path in paths {
            if pending.paths.len() >= MAX_PENDING {
                pending.overflow = true;
                break;
            }
            pending.paths.insert(path);
        }
        self.wake.notify_one();
    }
}

/// The running watcher; dropping it stops the events (the worker then waits forever, idle).
pub struct NotesWatch {
    // In a mutex so the app can keep it as managed state, which must be `Sync`.
    _watcher: Mutex<notify::RecommendedWatcher>,
}

/// Starts watching `root` (created if missing). `signal` runs on the worker thread once per
/// burst of foreign changes.
pub fn start(
    root: &Path,
    own: OwnWrites,
    signal: impl Fn() + Send + 'static,
) -> notify::Result<NotesWatch> {
    crate::persist::create_private_dir(root).map_err(notify::Error::io)?;
    let shared = Arc::new(Shared::default());
    let handler_shared = shared.clone();
    let handler = move |event: notify::Result<notify::Event>| match event {
        Ok(event) => {
            let rescan = event.need_rescan();
            handler_shared.add(event.paths, rescan);
        }
        Err(_) => handler_shared.add(std::iter::empty(), true),
    };
    let config = notify::Config::default().with_follow_symlinks(false);
    let mut watcher = notify::RecommendedWatcher::new(handler, config)?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    let root = root.to_path_buf();
    std::thread::Builder::new()
        .name("notes-watch".into())
        .spawn(move || run(&shared, &root, &own, &signal))
        .map_err(notify::Error::io)?;
    Ok(NotesWatch {
        _watcher: Mutex::new(watcher),
    })
}

fn run(shared: &Shared, root: &Path, own: &OwnWrites, signal: &dyn Fn()) {
    let mut last_signal: Option<Instant> = None;
    loop {
        let (paths, overflow) = next_burst(shared);
        if overflow || paths.iter().any(|path| is_foreign(root, own, path)) {
            if let Some(at) = last_signal {
                let since = at.elapsed();
                if since < MIN_GAP {
                    std::thread::sleep(MIN_GAP - since);
                }
            }
            signal();
            last_signal = Some(Instant::now());
        }
    }
}

/// Waits for events, then for the folder to be quiet, and takes the burst.
fn next_burst(shared: &Shared) -> (HashSet<PathBuf>, bool) {
    let mut pending = lock(&shared.pending);
    loop {
        match (pending.first, pending.last) {
            (Some(first), Some(last)) => {
                let now = Instant::now();
                let quiet_at = last + QUIET;
                let latest = first + MAX_WAIT;
                let due = quiet_at.min(latest);
                if now >= due {
                    let taken = std::mem::take(&mut *pending);
                    return (taken.paths, taken.overflow);
                }
                pending = shared
                    .wake
                    .wait_timeout(pending, due - now)
                    .map(|(guard, _)| guard)
                    .unwrap_or_else(|poisoned| poisoned.into_inner().0);
            }
            _ => {
                pending = shared
                    .wake
                    .wait(pending)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
        }
    }
}

/// Whether a changed `path` is a change to the notes made outside Hangar.
fn is_foreign(root: &Path, own: &OwnWrites, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let mut parts = relative.components();
    let Some(Component::Normal(scope)) = parts.next() else {
        return false;
    };
    if !scope.to_str().is_some_and(is_folder_key) {
        return false;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if name == LOCK_FILE || (name.starts_with('.') && name.ends_with(".tmp")) {
        return false;
    }
    // A folder appearing or changing is followed by events for the files in it that matter.
    if std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir()) {
        return false;
    }
    !own.is_own(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn only_foreign_note_files_count() {
        let dir = TempDir::new("watch-foreign");
        let root = dir.path();
        let own = OwnWrites::default();
        let scope = root.join("general");
        std::fs::create_dir_all(scope.join(".trash")).unwrap();
        let note = scope.join("a.md");
        std::fs::write(&note, "x").unwrap();
        assert!(is_foreign(root, &own, &note));
        own.wrote(&note);
        assert!(!is_foreign(root, &own, &note));
        for ignored in [
            scope.join(LOCK_FILE),
            scope.join(".a.md.42.0.tmp"),
            scope.join(".trash"),
            root.join(".writer.lock"),
            root.join("shared").join("x.md"),
            root.join("not-a-scope").join("x.md"),
            PathBuf::from("elsewhere/general/x.md"),
        ] {
            assert!(!is_foreign(root, &own, &ignored), "{}", ignored.display());
        }
        assert!(is_foreign(root, &own, &scope.join(".trash").join("1-a.md")));
        assert!(is_foreign(root, &own, &scope.join("folder.json")));
    }

    #[test]
    fn a_flood_of_events_stays_bounded() {
        let shared = Shared::default();
        shared.add((0..10_000).map(|n| PathBuf::from(format!("{n}.md"))), false);
        let pending = lock(&shared.pending);
        assert_eq!(pending.paths.len(), MAX_PENDING);
        assert!(pending.overflow);
    }

    /// End to end with real files: a foreign write signals once per burst, Hangar's own write
    /// (recorded in [`OwnWrites`]) does not signal at all.
    #[test]
    fn foreign_changes_signal_once_and_own_writes_never() {
        let dir = TempDir::new("watch-live");
        let root = dir.path().join("notes");
        let scope = root.join("general");
        std::fs::create_dir_all(&scope).unwrap();
        let own = OwnWrites::default();
        let count = Arc::new(AtomicUsize::new(0));
        let seen = count.clone();
        let _watch = start(&root, own.clone(), move || {
            seen.fetch_add(1, Ordering::SeqCst);
        })
        .unwrap();
        let wait_for = |want: usize| {
            let deadline = Instant::now() + Duration::from_secs(5);
            while count.load(Ordering::SeqCst) < want && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(20));
            }
            count.load(Ordering::SeqCst)
        };

        // Hangar's own write: temporary file, rename, remembered.
        let mine = scope.join("mine.md");
        crate::persist::write_atomic(&mine, b"mine").unwrap();
        own.wrote(&mine);
        std::thread::sleep(MAX_WAIT + MIN_GAP);
        assert_eq!(count.load(Ordering::SeqCst), 0);

        // A burst of foreign writes: one signal.
        for n in 0..20 {
            std::fs::write(scope.join(format!("theirs {n}.md")), "x").unwrap();
        }
        assert_eq!(wait_for(1), 1);
        std::thread::sleep(MAX_WAIT + MIN_GAP);
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }
}
