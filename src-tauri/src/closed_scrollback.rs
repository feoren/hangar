//! The plain text of closed sessions, kept for the search across sessions (ADR 0034).
//!
//! One file per session, `closed-scrollback/<uuid>.json` in the app's local data folder: the
//! session's [`EntryMeta`] and its text. The window sends the text it joined from the xterm
//! buffer when a session closes or its program ends; before anything is written the text is
//! cleaned of escape sequences and control characters, masked by the secret guard
//! ([`crate::secret_scan::mask`]) and only then cut to [`MAX_ENTRY_BYTES`], so a key is never cut
//! into a part the guard no longer recognizes.
//!
//! Bounds: [`MAX_ENTRY_BYTES`] per session, [`MAX_TOTAL_BYTES`] and [`MAX_ENTRIES`] in all, and
//! [`RETENTION_DAYS`]. Age and order come from a file's modification time, which is its save
//! time, so the cleanup ([`ClosedScrollback::prune`]) parses no file. It runs at start and after
//! every save.
//!
//! The switch (`settings.json` in the same folder) is read by [`ClosedScrollback::save`] itself:
//! only the main window may change it, unlike `localStorage`, which every window shares.
//!
//! Writes use the helpers of `persist.rs` (atomic, private permissions) and contents are never
//! logged.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize, Serializer};

use crate::lock;
use crate::main_store::{validate_recently_closed, ClosedSession};
use crate::persist::{normalize_key, read_limited, remove_if_exists, write_atomic};

pub const DIR: &str = "closed-scrollback";
const ENTRY_EXT: &str = "json";
const SETTINGS_FILE: &str = "settings.json";
/// Current schema of an entry file. Any other version is not read.
pub const FILE_VERSION: u32 = 1;
/// Text kept per session, the newest part: the same bound as the restore scrollback
/// (`persist::MAX_SCROLLBACK_BYTES`), roughly 25 000 lines of 80 columns.
pub const MAX_ENTRY_BYTES: usize = 2 * 1024 * 1024;
/// Text accepted from the window before it is cleaned, masked and cut.
pub const MAX_INPUT_BYTES: usize = 2 * MAX_ENTRY_BYTES;
/// All entry files together. A search reads every file; 100 MiB from the disk cache take well
/// under a second on one thread. The newest stay.
pub const MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;
/// Entries at most, whatever their size.
pub const MAX_ENTRIES: usize = 500;
/// An entry older than this is deleted: a month covers "last week's session" and keeps secrets
/// the guard missed from piling up.
pub const RETENTION_DAYS: u64 = 30;
pub const RETENTION: Duration = Duration::from_secs(RETENTION_DAYS * 24 * 60 * 60);
/// An entry file at most: the text with every byte escaped twice in JSON, and the meta.
const MAX_FILE_BYTES: usize = 2 * MAX_ENTRY_BYTES + 64 * 1024;
/// Hits returned at most, as the open search shows them (`sessionSearch.ts` `SEARCH_LIMIT`).
pub const SEARCH_LIMIT: usize = 200;
/// Hits per entry at most, so one chatty session cannot hide all others (`SESSION_LIMIT`).
pub const ENTRY_LIMIT: usize = 50;
/// Lines searched between two looks at the generation number.
const CANCEL_CHECK_LINES: usize = 2000;
/// Characters of the line before and after a hit sent with it; the dialog shows less.
const EXCERPT_BEFORE_CHARS: usize = 200;
const EXCERPT_AFTER_CHARS: usize = 600;
/// A query longer than this finds nothing anyway; refused before reading anything.
pub const MAX_QUERY_CHARS: usize = 1000;
/// Open sessions the window names to skip at most (`persist::MAX_SESSIONS`).
const MAX_SKIP: usize = crate::persist::MAX_SESSIONS;
/// A temporary file of a write that did not finish, older than this, is left over from a crash.
const STALE_TEMP: Duration = Duration::from_secs(60 * 60);
const MAX_PROFILE_ID_UNITS: usize = 200;
const MAX_FOLDER_UNITS: usize = 4096;

#[derive(Debug, thiserror::Error)]
pub enum ClosedScrollbackError {
    #[error("Invalid session key: expected a UUID")]
    InvalidKey,
    #[error("Invalid history entry: {0}")]
    Invalid(&'static str),
    #[error("History too large: {size} bytes, at most {max} allowed")]
    TooLarge { size: usize, max: usize },
    #[error("Only the main window may do this")]
    WrongWindow,
    #[error("File {path} cannot be read or written: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("Background task aborted: {0}")]
    Task(String),
}

/// Errors reach the frontend as readable text. No error text contains file contents.
impl Serialize for ClosedScrollbackError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

fn io_error(path: &Path) -> impl FnOnce(io::Error) -> ClosedScrollbackError + '_ {
    move |source| ClosedScrollbackError::Io {
        path: path.to_path_buf(),
        source,
    }
}

/// What the window tells about a closed session (`closedScrollback.ts` `ClosedInput`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EntryInput {
    /// The session's workspace key, a UUID.
    pub key: String,
    pub title: String,
    pub cwd: String,
    pub profile_id: String,
    /// What a reopen starts; `None` for sessions that are not reopened (team, worktree,
    /// sub-agent).
    #[serde(default)]
    pub reopen: Option<ClosedSession>,
}

/// An entry's description as stored and as the window reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EntryMeta {
    pub key: String,
    pub title: String,
    pub cwd: String,
    pub profile_id: String,
    /// When it was saved, in milliseconds since the Unix epoch (the backend's clock).
    pub closed_at: u64,
    #[serde(default)]
    pub reopen: Option<ClosedSession>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EntryFile {
    version: u32,
    meta: EntryMeta,
    text: String,
}

/// One kept history, for the read-only view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub meta: EntryMeta,
    /// Lines separated by `\n` only.
    pub text: String,
}

/// One hit: the line in the entry and a piece of it around the hit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub key: String,
    /// Line number in the entry's text, 0 for the first (`text.split('\n')`).
    pub line: usize,
    /// The hit's offset in the whole line, in UTF-16 units.
    pub column: usize,
    /// A piece of the line around the hit.
    pub excerpt: String,
    /// The hit's offset in `excerpt`, in UTF-16 units.
    pub start: usize,
    /// The query's length in UTF-16 units.
    pub length: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    /// Entries with hits first by save time, newest first; each entry's hits newest line first.
    pub hits: Vec<Hit>,
    /// The entries the hits belong to, in the same order.
    pub entries: Vec<EntryMeta>,
    /// Some hits were left out by a limit.
    pub truncated: bool,
    /// A newer search started; the hits are incomplete.
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    enabled: bool,
    /// The one notice after the first kept history was answered ([`ClosedScrollback::notice_pending`]).
    /// Absent in files written before the notice existed, which read as not shown yet.
    #[serde(default)]
    notice_seen: bool,
}

/// No file yet: on (ADR 0034), the notice still to come.
const DEFAULT_SETTINGS: Settings = Settings {
    enabled: true,
    notice_seen: false,
};

/// The answer of `closed_scrollback_save`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveOutcome {
    /// The text was kept; `false` when the switch is off.
    pub kept: bool,
    /// The first history was kept: the window tells the person once, now.
    pub notice: bool,
}

/// The store. Cheap to clone; clones share the write lock and the search generation.
#[derive(Debug, Clone)]
pub struct ClosedScrollback {
    dir: PathBuf,
    /// Saves, deletions and the cleanup one at a time; searches read without it.
    writes: Arc<Mutex<()>>,
    /// Bumped by every search; a search whose number is no longer the newest stops.
    generation: Arc<AtomicU64>,
}

impl ClosedScrollback {
    /// `local_dir` is the app's local data folder; the store uses [`DIR`] below it.
    pub fn new(local_dir: &Path) -> Self {
        Self {
            dir: local_dir.join(DIR),
            writes: Arc::new(Mutex::new(())),
            generation: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn entry_path(&self, key: &str) -> Result<PathBuf, ClosedScrollbackError> {
        let key = normalize_key(key).map_err(|_| ClosedScrollbackError::InvalidKey)?;
        Ok(self.dir.join(format!("{key}.{ENTRY_EXT}")))
    }

    fn settings_path(&self) -> PathBuf {
        self.dir.join(SETTINGS_FILE)
    }

    /// The stored switch and notice. An unreadable file counts as off with the notice shown, so a
    /// damaged file never starts keeping text the person turned off.
    fn settings(&self) -> Settings {
        let damaged = Settings {
            enabled: false,
            notice_seen: true,
        };
        let path = self.settings_path();
        match read_limited(&path, 1024) {
            Ok(None) => DEFAULT_SETTINGS,
            Ok(Some(bytes)) => serde_json::from_slice::<Settings>(&bytes).unwrap_or(damaged),
            Err(reason) => {
                eprintln!("hangar: {}: {reason}", path.display());
                damaged
            }
        }
    }

    /// The caller holds the write lock.
    fn write_settings(&self, settings: Settings) -> Result<(), ClosedScrollbackError> {
        let path = self.settings_path();
        let json = serde_json::to_vec(&settings)
            .map_err(|e| io_error(&path)(io::Error::new(io::ErrorKind::InvalidData, e)))?;
        write_atomic(&path, &json).map_err(io_error(&path))
    }

    /// On unless it was switched off (ADR 0034: on by default).
    pub fn enabled(&self) -> bool {
        self.settings().enabled
    }

    /// Off deletes every kept history. Either way the person decided, so the notice after the
    /// first kept history does not come any more.
    pub fn set_enabled(&self, enabled: bool) -> Result<(), ClosedScrollbackError> {
        {
            let _guard = lock(&self.writes);
            self.write_settings(Settings {
                enabled,
                notice_seen: true,
            })?;
        }
        if enabled {
            Ok(())
        } else {
            self.clear()
        }
    }

    /// The notice after a kept history is still owed: the switch is on and the person has not
    /// answered it. It counts as answered only by a choice (`set_enabled`, which "Keep" and "Turn
    /// off and delete" call), not by being reported: a window that reloads or quits before the
    /// person read it would otherwise lose it for good. Until then every kept history reports it
    /// again; the window shows one notice however many come. It also reaches people who update
    /// from a version without the notice.
    pub fn notice_pending(&self) -> bool {
        let settings = self.settings();
        settings.enabled && !settings.notice_seen
    }

    /// Keeps a closed session's text, replacing an earlier entry of the same session. `Ok(false)`
    /// when the switch is off and nothing was written; `now` is the save time.
    pub fn save(
        &self,
        input: &EntryInput,
        text: &str,
        now: SystemTime,
    ) -> Result<bool, ClosedScrollbackError> {
        validate_input(input)?;
        if text.len() > MAX_INPUT_BYTES {
            return Err(ClosedScrollbackError::TooLarge {
                size: text.len(),
                max: MAX_INPUT_BYTES,
            });
        }
        if !self.enabled() {
            return Ok(false);
        }
        let path = self.entry_path(&input.key)?;
        let cleaned = plain_text(text);
        // Masked on the whole text first: a cut through a key would leave a part the guard no
        // longer recognizes.
        let masked = crate::secret_scan::mask(&cleaned);
        let kept = newest_part(&masked, MAX_ENTRY_BYTES);
        let file = EntryFile {
            version: FILE_VERSION,
            meta: EntryMeta {
                key: input.key.to_ascii_lowercase(),
                title: input.title.clone(),
                cwd: input.cwd.clone(),
                profile_id: input.profile_id.clone(),
                closed_at: millis(now),
                reopen: input.reopen.clone(),
            },
            text: kept.to_owned(),
        };
        let json = serde_json::to_vec(&file)
            .map_err(|e| io_error(&path)(io::Error::new(io::ErrorKind::InvalidData, e)))?;
        {
            let _guard = lock(&self.writes);
            // Asked again under the lock: a switch to off with its deletion may have run while
            // this text was cleaned and masked, and nothing may be written after it.
            if !self.enabled() {
                return Ok(false);
            }
            write_atomic(&path, &json).map_err(io_error(&path))?;
        }
        self.prune(now);
        Ok(true)
    }

    /// `Ok(None)` if there is no such entry or its file is unusable (reason in the log, without
    /// content).
    pub fn load(&self, key: &str) -> Result<Option<Entry>, ClosedScrollbackError> {
        let key = normalize_key(key).map_err(|_| ClosedScrollbackError::InvalidKey)?;
        let path = self.entry_path(&key)?;
        Ok(read_entry(&path, &key).map(|file| Entry {
            meta: file.meta,
            text: file.text,
        }))
    }

    /// Deletes every entry and leftover temporary file, but not the switch. An error on one file
    /// does not stop the others; the first one is reported.
    pub fn clear(&self) -> Result<(), ClosedScrollbackError> {
        let _guard = lock(&self.writes);
        let mut first_error = None;
        for file in self.own_files() {
            if let Err(error) = remove_if_exists(&file.path) {
                first_error.get_or_insert_with(|| io_error(&file.path)(error));
            }
        }
        first_error.map_or(Ok(()), Err)
    }

    /// Deletes entries older than [`RETENTION`] at `now`, then the oldest beyond
    /// [`MAX_ENTRIES`] or [`MAX_TOTAL_BYTES`], and temporary files of writes that never finished.
    /// Errors only cost this round; the next save or start tries again.
    pub fn prune(&self, now: SystemTime) {
        let _guard = lock(&self.writes);
        let oldest = now.checked_sub(RETENTION).unwrap_or(UNIX_EPOCH);
        let mut entries = Vec::new();
        for file in self.own_files() {
            if file.temp {
                if now.duration_since(file.modified).unwrap_or_default() > STALE_TEMP {
                    let _ = remove_if_exists(&file.path);
                }
                continue;
            }
            if file.modified < oldest {
                let _ = remove_if_exists(&file.path);
                continue;
            }
            entries.push(file);
        }
        entries.sort_by_key(|file| std::cmp::Reverse(file.modified));
        let mut total = 0u64;
        for (index, file) in entries.iter().enumerate() {
            total = total.saturating_add(file.size);
            if index >= MAX_ENTRIES || total > MAX_TOTAL_BYTES {
                let _ = remove_if_exists(&file.path);
            }
        }
    }

    /// A new search number; every older search stops at its next check.
    pub fn begin_search(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn is_current(&self, generation: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == generation
    }

    /// Finds `query` in every entry except those named in `skip` (open sessions), newest entry
    /// first, each from its newest line up, one hit per line, at most `limit` hits (capped by
    /// [`SEARCH_LIMIT`]) and [`ENTRY_LIMIT`] per entry. Stops when `generation` is no longer
    /// the newest ([`Self::begin_search`]).
    pub fn search(
        &self,
        query: &str,
        case_sensitive: bool,
        skip: &[String],
        limit: usize,
        generation: u64,
    ) -> Result<SearchResult, ClosedScrollbackError> {
        if query.chars().count() > MAX_QUERY_CHARS {
            return Err(ClosedScrollbackError::Invalid("query too long"));
        }
        if skip.len() > MAX_SKIP {
            return Err(ClosedScrollbackError::Invalid("too many sessions to skip"));
        }
        let limit = limit.clamp(1, SEARCH_LIMIT);
        let mut result = SearchResult {
            hits: Vec::new(),
            entries: Vec::new(),
            truncated: false,
            cancelled: false,
        };
        if query.trim().is_empty() {
            return Ok(result);
        }
        let skip: HashSet<String> = skip
            .iter()
            .filter_map(|key| normalize_key(key).ok())
            .collect();
        let needle = if case_sensitive {
            query.to_owned()
        } else {
            fold_case(query)
        };
        let length = query.encode_utf16().count();
        let mut files: Vec<OwnFile> = self.own_files().into_iter().filter(|f| !f.temp).collect();
        files.sort_by_key(|file| std::cmp::Reverse(file.modified));
        // The caps of `prune` hold for a search too, whatever was put into the folder since.
        let mut read_bytes = 0u64;
        for (index, file) in files.into_iter().enumerate() {
            read_bytes = read_bytes.saturating_add(file.size);
            if index >= MAX_ENTRIES || read_bytes > MAX_TOTAL_BYTES {
                break;
            }
            if !self.is_current(generation) {
                result.cancelled = true;
                return Ok(result);
            }
            let Some(key) = file.key.as_deref() else {
                continue;
            };
            if skip.contains(key) {
                continue;
            }
            let Some(entry) = read_entry(&file.path, key) else {
                continue;
            };
            let mut found = 0;
            let lines: Vec<&str> = entry.text.split('\n').collect();
            for (checked, (index, line)) in lines.iter().enumerate().rev().enumerate() {
                if checked % CANCEL_CHECK_LINES == CANCEL_CHECK_LINES - 1
                    && !self.is_current(generation)
                {
                    result.cancelled = true;
                    return Ok(result);
                }
                let Some(at) = find_in_line(line, &needle, case_sensitive) else {
                    continue;
                };
                if result.hits.len() >= limit || found >= ENTRY_LIMIT {
                    result.truncated = true;
                    break;
                }
                result
                    .hits
                    .push(hit(&entry.meta.key, index, line, at, length));
                found += 1;
            }
            if found > 0 {
                result.entries.push(entry.meta);
            }
            if result.hits.len() >= limit && result.truncated {
                return Ok(result);
            }
        }
        Ok(result)
    }

    /// The entry and temporary files in the folder; anything else there is left alone.
    fn own_files(&self) -> Vec<OwnFile> {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                let name = path.file_name()?.to_str()?.to_owned();
                let temp = name.starts_with('.') && name.ends_with(".tmp");
                let key = name
                    .strip_suffix(&format!(".{ENTRY_EXT}"))
                    .and_then(|stem| normalize_key(stem).ok());
                if !temp && key.is_none() {
                    return None;
                }
                let metadata = entry.metadata().ok()?;
                if !metadata.is_file() {
                    return None;
                }
                Some(OwnFile {
                    path,
                    key,
                    temp,
                    size: metadata.len(),
                    modified: metadata.modified().unwrap_or(UNIX_EPOCH),
                })
            })
            .collect()
    }
}

struct OwnFile {
    path: PathBuf,
    /// The key of an entry file; `None` for a temporary file.
    key: Option<String>,
    temp: bool,
    size: u64,
    modified: SystemTime,
}

fn millis(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn has_control(text: &str) -> bool {
    text.chars().any(char::is_control)
}

/// The bounds of a session as the workspace keeps them, and a reopen as the recently opened
/// sessions keep it.
fn validate_input(input: &EntryInput) -> Result<(), ClosedScrollbackError> {
    normalize_key(&input.key).map_err(|_| ClosedScrollbackError::InvalidKey)?;
    let invalid = |reason| Err(ClosedScrollbackError::Invalid(reason));
    if input.title.trim().is_empty()
        || has_control(&input.title)
        || input.title.chars().count() > crate::manager::MAX_TITLE_CHARS
    {
        return invalid("title");
    }
    if input.cwd.trim().is_empty()
        || has_control(&input.cwd)
        || input.cwd.encode_utf16().count() > MAX_FOLDER_UNITS
    {
        return invalid("folder");
    }
    if input.profile_id.trim().is_empty()
        || has_control(&input.profile_id)
        || input.profile_id.encode_utf16().count() > MAX_PROFILE_ID_UNITS
    {
        return invalid("program");
    }
    if let Some(reopen) = &input.reopen {
        if validate_recently_closed(std::slice::from_ref(reopen)).is_err() {
            return invalid("reopen");
        }
    }
    Ok(())
}

/// `None` for a missing or unusable file; the reason goes to the log, the content never does.
/// Usable means: the current version, the key of its file name (`key`, normalized) and no more
/// text than a save keeps, so a file put there by hand cannot pose as another session or grow the
/// view and the search beyond the caps.
fn read_entry(path: &Path, key: &str) -> Option<EntryFile> {
    let bytes = match read_limited(path, MAX_FILE_BYTES) {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return None,
        Err(reason) => {
            eprintln!("hangar: ignoring {}: {reason}", path.display());
            return None;
        }
    };
    match serde_json::from_slice::<EntryFile>(&bytes) {
        Ok(file)
            if file.version == FILE_VERSION
                && file.meta.key == key
                && file.text.len() <= MAX_ENTRY_BYTES =>
        {
            Some(file)
        }
        Ok(_) => {
            eprintln!(
                "hangar: ignoring {}: unknown version, other key or too much text",
                path.display()
            );
            None
        }
        Err(error) => {
            eprintln!(
                "hangar: ignoring {}: JSON error ({:?})",
                path.display(),
                error.classify()
            );
            None
        }
    }
}

/// Text without terminal escape sequences and control characters: `\r\n` and a lone `\r`
/// become `\n`, tabs stay. CSI and OSC sequences go whole, any other `ESC x` goes with `x`.
pub fn plain_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\n' | '\t' => out.push(c),
            '\r' => {
                if chars.peek() != Some(&'\n') {
                    out.push('\n');
                }
            }
            '\u{1b}' => match chars.next() {
                // Intermediates (a charset choice such as `ESC ( B`), then one final character.
                Some(next) if ('\u{20}'..='\u{2f}').contains(&next) => {
                    while chars
                        .peek()
                        .is_some_and(|c| ('\u{20}'..='\u{2f}').contains(c))
                    {
                        chars.next();
                    }
                    chars.next();
                }
                Some('[') => {
                    // Parameters and intermediates, then one final byte 0x40 to 0x7E.
                    for next in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    // Ends at BEL or ST (ESC \).
                    while let Some(next) = chars.next() {
                        if next == '\u{7}' {
                            break;
                        }
                        if next == '\u{1b}' {
                            if chars.peek() == Some(&'\\') {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                _ => {}
            },
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// The newest part of `text` that fits `max` bytes, starting at a line start where there is one.
pub fn newest_part(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut start = text.len() - max;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    // The line the cut went through would start in the middle: it goes too, unless it is the
    // only one.
    if start > 0 && text.as_bytes()[start - 1] != b'\n' {
        if let Some(newline) = text[start..].find('\n') {
            start += newline + 1;
        }
    }
    &text[start..]
}

/// One character lowercased only where that keeps its UTF-16 length, as `foldCase` in
/// `sessionSearch.ts` does, so an offset in the folded text is the same offset in the text.
fn fold_char(c: char) -> char {
    let mut lower = c.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some(small), None) if small.len_utf16() == c.len_utf16() => small,
        _ => c,
    }
}

pub fn fold_case(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.chars().map(fold_char).collect()
}

/// The char index of the first hit of `needle` (already folded unless case sensitive).
fn find_in_line(line: &str, needle: &str, case_sensitive: bool) -> Option<usize> {
    if needle.is_empty() {
        return None;
    }
    if case_sensitive {
        let at = line.find(needle)?;
        return Some(line[..at].chars().count());
    }
    let folded = fold_case(line);
    let at = folded.find(needle)?;
    Some(folded[..at].chars().count())
}

/// The hit at char index `at` of `line`, with an excerpt around it.
fn hit(key: &str, index: usize, line: &str, at: usize, length: usize) -> Hit {
    let byte_of = |chars: usize| {
        line.char_indices()
            .nth(chars)
            .map_or(line.len(), |(byte, _)| byte)
    };
    let hit_byte = byte_of(at);
    let from = byte_of(at.saturating_sub(EXCERPT_BEFORE_CHARS));
    let query_chars = line[hit_byte..]
        .char_indices()
        .scan(0usize, |units, (_, c)| {
            if *units >= length {
                return None;
            }
            *units += c.len_utf16();
            Some(())
        })
        .count();
    let to = byte_of(at + query_chars + EXCERPT_AFTER_CHARS);
    Hit {
        key: key.to_owned(),
        line: index,
        column: line[..hit_byte].encode_utf16().count(),
        excerpt: line[from..to].to_owned(),
        start: line[from..hit_byte].encode_utf16().count(),
        length,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    const KEY_A: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const KEY_B: &str = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    const KEY_C: &str = "16fd2706-8baf-433b-82eb-8c7fada847da";

    fn input(key: &str) -> EntryInput {
        EntryInput {
            key: key.to_owned(),
            title: "Claude Code".to_owned(),
            cwd: "C:\\Projects\\My App".to_owned(),
            profile_id: "claude".to_owned(),
            reopen: None,
        }
    }

    fn at(seconds: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(seconds)
    }

    /// Now, in whole seconds: files written by the test carry the real clock's time, so the
    /// moved clock starts there.
    fn base() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    fn set_modified(store: &ClosedScrollback, key: &str, time: SystemTime) {
        let file = fs::OpenOptions::new()
            .write(true)
            .open(store.entry_path(key).unwrap())
            .unwrap();
        file.set_modified(time).unwrap();
    }

    #[test]
    fn saving_masks_secrets_and_strips_escapes() {
        let t0 = base();
        let dir = TempDir::new("closed-mask");
        let store = ClosedScrollback::new(dir.path());
        // A GitHub token shape: prefix plus 36 alphanumerics.
        let token = format!("ghp_{}", "a1B2c3D4e5".repeat(4).get(..36).unwrap());
        let text = format!(
            "\u{1b}[31mred\u{1b}[0m line\r\ntoken {token} here\r\n\u{1b}]0;title\u{7}done\n"
        );
        assert!(store.save(&input(KEY_A), &text, at(t0)).unwrap());
        let entry = store.load(KEY_A).unwrap().unwrap();
        assert_eq!(entry.meta.closed_at, t0 * 1000);
        assert!(!entry.text.contains(&token), "the token must not be stored");
        assert!(entry.text.contains("token ghp_****"));
        assert!(entry.text.starts_with("red line\n"));
        assert!(entry.text.ends_with("here\ndone\n"));
        assert!(!entry.text.contains('\u{1b}'));
        // The file on disk holds no token either.
        let raw = fs::read_to_string(store.entry_path(KEY_A).unwrap()).unwrap();
        assert!(!raw.contains(&token));
    }

    #[test]
    fn masks_before_cutting_so_no_part_of_a_key_survives() {
        let t0 = base();
        // At least ten different characters: fewer count as a placeholder, not a key.
        let token = "ghp_a1B2c3D4e5F6g7H8i9J0kLmNoPqRsTuVwXyZ";
        // One line, so the cut stays inside it, 10 bytes into the token: masked first, the rest
        // of the token is stars, not 30 readable characters of it.
        let filler = "x".repeat(MAX_ENTRY_BYTES - 31);
        let text = format!("{token} {filler}");
        assert_eq!(text.len(), MAX_ENTRY_BYTES + 10);
        let dir = TempDir::new("closed-cut");
        let store = ClosedScrollback::new(dir.path());
        store.save(&input(KEY_A), &text, at(t0)).unwrap();
        let entry = store.load(KEY_A).unwrap().unwrap();
        assert!(!entry.text.contains("kLmN"));
        assert!(entry.text.starts_with("******"));
        assert_eq!(entry.text.len(), MAX_ENTRY_BYTES);
    }

    #[test]
    fn newest_part_starts_at_a_line() {
        assert_eq!(newest_part("one\ntwo\nthree\n", 100), "one\ntwo\nthree\n");
        assert_eq!(newest_part("one\ntwo\nthree\n", 9), "three\n");
        assert_eq!(newest_part("one\ntwo\nthree\n", 10), "two\nthree\n");
        assert_eq!(newest_part("one\ntwo\nthree\n", 6), "three\n");
        // One long line: the cut stays inside it, at a character boundary.
        assert_eq!(newest_part("€€€€", 5), "€");
    }

    #[test]
    fn too_large_input_and_bad_meta_are_refused() {
        let t0 = base();
        let dir = TempDir::new("closed-refuse");
        let store = ClosedScrollback::new(dir.path());
        let big = "x".repeat(MAX_INPUT_BYTES + 1);
        assert!(matches!(
            store.save(&input(KEY_A), &big, at(t0)),
            Err(ClosedScrollbackError::TooLarge { .. })
        ));
        assert!(matches!(
            store.save(&input("../escape"), "x", at(t0)),
            Err(ClosedScrollbackError::InvalidKey)
        ));
        let mut bad = input(KEY_A);
        bad.title = "line\nbreak".to_owned();
        assert!(store.save(&bad, "x", at(t0)).is_err());
        assert!(store.load("..\\x").is_err());
    }

    #[test]
    fn switched_off_keeps_nothing_and_deletes_what_was_kept() {
        let t0 = base();
        let dir = TempDir::new("closed-switch");
        let store = ClosedScrollback::new(dir.path());
        assert!(store.enabled(), "on by default");
        store.save(&input(KEY_A), "kept\n", at(t0)).unwrap();
        store.set_enabled(false).unwrap();
        assert!(!store.enabled());
        assert_eq!(store.load(KEY_A).unwrap(), None);
        assert!(!store.save(&input(KEY_B), "not kept\n", at(t0)).unwrap());
        assert_eq!(store.load(KEY_B).unwrap(), None);
        store.set_enabled(true).unwrap();
        assert!(store.save(&input(KEY_B), "kept\n", at(t0)).unwrap());
    }

    #[test]
    fn the_notice_stays_owed_until_the_person_answers_it() {
        let t0 = base();
        let dir = TempDir::new("closed-notice");
        let store = ClosedScrollback::new(dir.path());
        assert!(store.save(&input(KEY_A), "kept\n", at(t0)).unwrap());
        assert!(store.notice_pending());
        // Reported is not answered: a quit before the click brings it again on the next start.
        assert!(ClosedScrollback::new(dir.path()).notice_pending());
        // "Keep" answers it for good.
        store.set_enabled(true).unwrap();
        assert!(store.save(&input(KEY_B), "kept\n", at(t0)).unwrap());
        assert!(!store.notice_pending());
        assert!(!ClosedScrollback::new(dir.path()).notice_pending());
        assert!(store.enabled());
    }

    #[test]
    fn switching_off_from_the_notice_deletes_everything_and_ends_the_notice() {
        let t0 = base();
        let dir = TempDir::new("closed-notice-off");
        let store = ClosedScrollback::new(dir.path());
        store.save(&input(KEY_A), "kept\n", at(t0)).unwrap();
        store.set_enabled(false).unwrap();
        assert_eq!(store.load(KEY_A).unwrap(), None);
        assert!(!store.notice_pending());
        store.set_enabled(true).unwrap();
        assert!(!store.notice_pending(), "switched on by hand: no notice");
    }

    #[test]
    fn the_settings_file_reads_with_and_without_the_notice_field() {
        let dir = TempDir::new("closed-settings");
        let store = ClosedScrollback::new(dir.path());
        fs::create_dir_all(store.dir()).unwrap();
        // Written before the notice existed: on, the notice still to come.
        fs::write(store.settings_path(), r#"{"enabled":true}"#).unwrap();
        assert!(store.enabled());
        assert!(store.notice_pending());
        store.set_enabled(true).unwrap();
        let written = fs::read_to_string(store.settings_path()).unwrap();
        assert_eq!(written, r#"{"enabled":true,"noticeSeen":true}"#);
        fs::write(
            store.settings_path(),
            r#"{"enabled":false,"noticeSeen":false}"#,
        )
        .unwrap();
        assert!(!store.enabled());
        assert!(!store.notice_pending(), "off: no notice");
        // Unknown or broken content counts as off.
        fs::write(store.settings_path(), r#"{"enabled":true,"other":1}"#).unwrap();
        assert!(!store.enabled());
        fs::write(store.settings_path(), "{").unwrap();
        assert!(!store.enabled());
    }

    #[test]
    fn clear_deletes_entries_but_not_the_switch_or_other_files() {
        let t0 = base();
        let dir = TempDir::new("closed-clear");
        let store = ClosedScrollback::new(dir.path());
        store.save(&input(KEY_A), "a\n", at(t0)).unwrap();
        store.save(&input(KEY_B), "b\n", at(t0)).unwrap();
        fs::write(store.dir().join("notes.txt"), "other").unwrap();
        store.set_enabled(true).unwrap();
        store.clear().unwrap();
        assert_eq!(store.load(KEY_A).unwrap(), None);
        assert_eq!(store.load(KEY_B).unwrap(), None);
        assert!(store.dir().join("notes.txt").exists());
        assert!(store.settings_path().exists());
    }

    #[test]
    fn prune_drops_entries_past_the_retention() {
        let t0 = base();
        let dir = TempDir::new("closed-age");
        let store = ClosedScrollback::new(dir.path());
        store.save(&input(KEY_A), "old\n", at(t0)).unwrap();
        store.save(&input(KEY_B), "new\n", at(t0)).unwrap();
        set_modified(&store, KEY_A, at(t0));
        set_modified(&store, KEY_B, at(t0 + 10 * 24 * 3600));
        // 29 days later both stay; one day past the retention of the first, only it goes.
        store.prune(at(t0 + 29 * 24 * 3600));
        assert!(store.load(KEY_A).unwrap().is_some());
        store.prune(at(t0 + 31 * 24 * 3600));
        assert_eq!(store.load(KEY_A).unwrap(), None);
        assert!(store.load(KEY_B).unwrap().is_some());
    }

    #[test]
    fn prune_keeps_the_newest_within_the_total() {
        let t0 = base();
        let dir = TempDir::new("closed-total");
        let store = ClosedScrollback::new(dir.path());
        // One line just below the cap: 50 files with their JSON fit 100 MiB, 51 do not.
        let text = "y".repeat(2_080_000);
        // 51 entries are more than 100 MiB: the oldest goes, the newest stay.
        let keys: Vec<String> = (0..51)
            .map(|n| format!("00000000-0000-4000-8000-{n:012}"))
            .collect();
        for (n, key) in keys.iter().enumerate() {
            store.save(&input(key), &text, at(t0)).unwrap();
            // Older than every file the next saves write, in the order of the keys.
            set_modified(&store, key, at(t0 - 100 + n as u64));
        }
        store.prune(at(t0));
        assert_eq!(store.load(&keys[0]).unwrap(), None);
        assert!(store.load(&keys[1]).unwrap().is_some());
        assert!(store.load(&keys[50]).unwrap().is_some());
    }

    #[test]
    fn prune_removes_stale_temporary_files_only() {
        let t0 = base();
        let dir = TempDir::new("closed-temp");
        let store = ClosedScrollback::new(dir.path());
        fs::create_dir_all(store.dir()).unwrap();
        let stale = store.dir().join(".x.json.1.1.tmp");
        let fresh = store.dir().join(".x.json.1.2.tmp");
        fs::write(&stale, "").unwrap();
        fs::write(&fresh, "").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&stale)
            .unwrap()
            .set_modified(at(t0))
            .unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&fresh)
            .unwrap()
            .set_modified(at(t0 + 3590 + 3600))
            .unwrap();
        store.prune(at(t0 + 2 * 3600));
        assert!(!stale.exists());
        assert!(fresh.exists());
    }

    fn numbered(lines: usize, word: &str) -> String {
        (0..lines).map(|n| format!("line {n} {word}\n")).collect()
    }

    #[test]
    fn search_finds_newest_first_with_limits() {
        let t0 = base();
        let dir = TempDir::new("closed-search");
        let store = ClosedScrollback::new(dir.path());
        store
            .save(&input(KEY_A), &numbered(80, "Needle"), at(t0))
            .unwrap();
        store
            .save(&input(KEY_B), &numbered(3, "needle"), at(t0))
            .unwrap();
        set_modified(&store, KEY_A, at(t0));
        set_modified(&store, KEY_B, at(t0 + 5));
        let generation = store.begin_search();
        let result = store.search("NEEDLE", false, &[], 200, generation).unwrap();
        assert!(!result.cancelled);
        // B is newer, so it comes first; its newest line first.
        assert_eq!(result.entries[0].key, KEY_B);
        assert_eq!(result.hits[0].key, KEY_B);
        assert_eq!(result.hits[0].line, 2);
        assert_eq!(result.hits[0].excerpt, "line 2 needle");
        assert_eq!((result.hits[0].start, result.hits[0].length), (7, 6));
        // A is capped at ENTRY_LIMIT.
        assert_eq!(result.hits.len(), 3 + ENTRY_LIMIT);
        assert!(result.truncated);
        // The overall limit.
        let limited = store
            .search("needle", false, &[], 2, store.begin_search())
            .unwrap();
        assert_eq!(limited.hits.len(), 2);
        assert!(limited.truncated);
        assert_eq!(limited.entries.len(), 1);
        // Case sensitive finds only A's spelling.
        let exact = store
            .search("Needle", true, &[], 200, store.begin_search())
            .unwrap();
        assert!(exact.hits.iter().all(|hit| hit.key == KEY_A));
    }

    #[test]
    fn search_skips_open_sessions_and_blank_queries() {
        let t0 = base();
        let dir = TempDir::new("closed-skip");
        let store = ClosedScrollback::new(dir.path());
        store.save(&input(KEY_A), "alpha\n", at(t0)).unwrap();
        store.save(&input(KEY_C), "alpha\n", at(t0)).unwrap();
        let result = store
            .search(
                "alpha",
                false,
                &[KEY_A.to_uppercase()],
                200,
                store.begin_search(),
            )
            .unwrap();
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].key, KEY_C);
        let blank = store
            .search("  ", false, &[], 200, store.begin_search())
            .unwrap();
        assert!(blank.hits.is_empty());
    }

    #[test]
    fn a_newer_search_cancels_an_older_one() {
        let t0 = base();
        let dir = TempDir::new("closed-cancel");
        let store = ClosedScrollback::new(dir.path());
        store
            .save(&input(KEY_A), &numbered(10, "x"), at(t0))
            .unwrap();
        let old = store.begin_search();
        let _newer = store.begin_search();
        let result = store.search("x", false, &[], 200, old).unwrap();
        assert!(result.cancelled);
        assert!(result.hits.is_empty());
    }

    #[test]
    fn offsets_are_utf16_and_keep_wide_and_astral_characters() {
        // "😀" takes two UTF-16 units, "İ" stays as it is when folded (its lowercase grows).
        let line = "😀 İx Fund";
        let at = find_in_line(line, &fold_case("fund"), false).unwrap();
        let found = hit(KEY_A, 0, line, at, 4);
        assert_eq!(found.column, 6);
        assert_eq!(found.start, 6);
        assert_eq!(fold_case("İ").chars().count(), 1);
        let long = format!("{}needle{}", "a".repeat(1000), "b".repeat(1000));
        let at = find_in_line(&long, "needle", false).unwrap();
        let found = hit(KEY_A, 0, &long, at, 6);
        assert_eq!(found.column, 1000);
        assert_eq!(found.start, EXCERPT_BEFORE_CHARS);
        assert_eq!(
            found.excerpt.chars().count(),
            EXCERPT_BEFORE_CHARS + 6 + EXCERPT_AFTER_CHARS
        );
    }

    #[test]
    fn plain_text_drops_controls_and_keeps_tabs() {
        assert_eq!(plain_text("a\tb\u{7}c\u{0}\r\nd\re"), "a\tbc\nd\ne");
        assert_eq!(plain_text("x\u{1b}[?25lz\u{1b}(By"), "xzy");
        assert_eq!(
            plain_text("\u{1b}]8;;https://example.org\u{1b}\\link\u{1b}]8;;\u{1b}\\"),
            "link"
        );
    }

    /// An entry file written by hand, past `save` and its cleanup.
    fn write_raw(store: &ClosedScrollback, file_key: &str, meta_key: &str, text: &str) {
        fs::create_dir_all(store.dir()).unwrap();
        let file = EntryFile {
            version: FILE_VERSION,
            meta: EntryMeta {
                key: meta_key.to_owned(),
                title: "Planted".to_owned(),
                cwd: "C:\\Projects".to_owned(),
                profile_id: "claude".to_owned(),
                closed_at: 1,
                reopen: None,
            },
            text: text.to_owned(),
        };
        fs::write(
            store.entry_path(file_key).unwrap(),
            serde_json::to_vec(&file).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn a_file_posing_as_another_session_or_holding_too_much_is_ignored() {
        let dir = TempDir::new("closed-planted");
        let store = ClosedScrollback::new(dir.path());
        write_raw(&store, KEY_A, KEY_B, "marker\n");
        write_raw(
            &store,
            KEY_C,
            KEY_C,
            &"marker ".repeat(MAX_ENTRY_BYTES / 7 + 1),
        );
        assert_eq!(store.load(KEY_A).unwrap(), None);
        assert_eq!(store.load(KEY_C).unwrap(), None);
        let result = store
            .search("marker", false, &[], 200, store.begin_search())
            .unwrap();
        assert!(result.hits.is_empty());
        assert!(result.entries.is_empty());
    }

    #[test]
    fn search_reads_no_more_entries_than_the_cap() {
        let t0 = base();
        let dir = TempDir::new("closed-many");
        let store = ClosedScrollback::new(dir.path());
        let keys: Vec<String> = (0..=MAX_ENTRIES)
            .map(|n| format!("00000000-0000-4000-8000-{n:012}"))
            .collect();
        for (n, key) in keys.iter().enumerate() {
            // Only the oldest holds the word; it is one past the cap.
            write_raw(
                &store,
                key,
                key,
                if n == 0 { "marker\n" } else { "other\n" },
            );
            set_modified(&store, key, at(t0 - 10_000 + n as u64));
        }
        let result = store
            .search("marker", false, &[], 200, store.begin_search())
            .unwrap();
        assert!(result.hits.is_empty());
        let newest = store
            .search("other", false, &[], 200, store.begin_search())
            .unwrap();
        assert_eq!(newest.entries[0].key, keys[MAX_ENTRIES]);
    }

    #[test]
    fn unusable_files_are_ignored() {
        let dir = TempDir::new("closed-broken");
        let store = ClosedScrollback::new(dir.path());
        fs::create_dir_all(store.dir()).unwrap();
        fs::write(store.entry_path(KEY_A).unwrap(), "{not json").unwrap();
        assert_eq!(store.load(KEY_A).unwrap(), None);
        let result = store
            .search("not", false, &[], 200, store.begin_search())
            .unwrap();
        assert!(result.hits.is_empty());
    }
}
