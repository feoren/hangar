//! Workspace and scrollback across a restart of Hangar.
//!
//! Running processes do not survive closing the app (no background service). Only what the
//! frontend needs for restoring is stored:
//! - `workspace.json`: which sessions were open and which one was active ([`Workspace`])
//! - `scrollback/<key>.txt`: the scrollback per session, serialized by the frontend
//!
//! Writing is atomic (temporary file, `sync_all`, then `rename`), so a crash in the middle of
//! saving never leaves half a file behind. Contents are never logged: scrollback may contain
//! secrets (printed tokens, pasted keys). The key shapes the secret guard knows are masked
//! before a scrollback is written ([`Store::save_scrollback`]); others are stored as printed.
//!
//! Permissions: on Unix folders 0700 and files 0600. On Windows the files live in the
//! user profile (`%LOCALAPPDATA%\<identifier>`) and inherit its ACL (user, SYSTEM,
//! Administrators); Hangar sets no ACLs of its own there.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize, Serializer};

use crate::worktree::Worktree;

pub const WORKSPACE_FILE: &str = "workspace.json";
/// Beside `workspace.json`: the pin and the marker icon of each session (ADR 0042). They are not
/// in `workspace.json` itself, because every Hangar up to 0.20 reads that file with
/// `deny_unknown_fields`: one unknown field would make it start empty and overwrite the file.
pub const MARKS_FILE: &str = "session-marks.json";
/// A mark is a key, a flag and an icon id; far below this for [`MAX_SESSIONS`] sessions.
const MAX_MARKS_BYTES: usize = 256 * 1024;
pub const SCROLLBACK_DIR: &str = "scrollback";
const SCROLLBACK_EXT: &str = "txt";
const TEMP_EXT: &str = "tmp";
/// Current schema of `workspace.json`. Any other version is not loaded.
pub const WORKSPACE_VERSION: u32 = 1;
/// Upper limit per scrollback in UTF-8 bytes. Trimming older content is the frontend's job.
pub const MAX_SCROLLBACK_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_SESSIONS: usize = 512;
/// Length of one queued message in UTF-16 units: the editor cuts there (`MAX_QUEUED_CHARS` in
/// `messageQueue.ts`) and counts the way JavaScript does, so every text it accepts is stored and
/// nothing longer is. A prompt that long is pasted from a file anyway.
pub const MAX_QUEUED_MESSAGE_UNITS: usize = 20_000;
/// A queued message's start time is before the year 3000, in milliseconds since the epoch.
pub const MAX_QUEUED_START_AT: u64 = 32_503_680_000_000;
/// Room for the sessions themselves, plus every session's queued message at its longest with
/// each UTF-16 unit escaped as `\uXXXX` (six bytes) and its recap at its longest. A workspace
/// that passes [`validate`] thus always fits, and a crafted file stays bounded.
pub const MAX_WORKSPACE_BYTES: usize = 1024 * 1024
    + MAX_SESSIONS * (MAX_QUEUED_MESSAGE_UNITS * 6 + crate::session_recap::MAX_RECAP_BYTES);
/// One emoji with modifiers and joiners fits; a sentence does not.
pub const MAX_EMOJI_BYTES: usize = 16;
/// Longest icon id of a session marker.
pub const MAX_ICON_BYTES: usize = 32;

/// Content of `workspace.json` (without the marks of [`MARKS_FILE`]) and argument and answer of
/// `save_workspace` and `load_workspace`, which carry them. Unknown fields are tolerated since
/// 0.21.0, so a later version can add some without locking this one out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    /// Must be [`WORKSPACE_VERSION`].
    pub version: u32,
    pub sessions: Vec<SavedSession>,
    /// Key of the last active session; must appear in `sessions`.
    #[serde(default)]
    pub active_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSession {
    /// UUID assigned by the frontend; stays the same across restarts (unlike the session id).
    pub key: String,
    pub profile_id: String,
    pub cwd: PathBuf,
    pub title: String,
    /// Position in the sidebar.
    pub order: u32,
    /// Session marker: `#rrggbb`. Absent in files from before 0.3.0.
    #[serde(default)]
    pub color: Option<String>,
    /// Session marker: at most [`MAX_EMOJI_BYTES`] of UTF-8.
    #[serde(default)]
    pub emoji: Option<String>,
    /// Session marker: the id of a line icon the frontend draws (`markerIcons.tsx`), 1 to
    /// [`MAX_ICON_BYTES`] of `a-z`, `0-9` and `-`. Kept in [`MARKS_FILE`], never in
    /// `workspace.json`. Read leniently: anything else is dropped, the session stays.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_icon"
    )]
    pub icon: Option<String>,
    /// Own worktree of the session, removed when the session is closed.
    #[serde(default)]
    pub worktree: Option<Worktree>,
    /// Conversation id of the agent CLI (`SessionInfo.cliSessionId`), a UUID. Absent in files
    /// from before 0.3.0 and for programs without `session_id_args`.
    #[serde(default)]
    pub cli_session_id: Option<String>,
    /// The sub-agent definition the session runs as (`SessionInfo.subAgent`), started as that
    /// one again on restore. Absent in files from before 0.9.0.
    #[serde(default)]
    pub sub_agent: Option<String>,
    /// The next instruction Hangar sends once the agent is done (`messageQueue.ts`): not blank,
    /// at most [`MAX_QUEUED_MESSAGE_UNITS`]. Absent in files from before 0.14.0 and left out when
    /// there is none, so such a workspace still reads in an older Hangar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queued_message: Option<String>,
    /// When Hangar sends the queued message on its own (ADR 0029, the start at a limit reset), in
    /// milliseconds since the epoch; only with a `queued_message`. Left out when there is none,
    /// so such a workspace still reads in an older Hangar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queued_start_at: Option<u64>,
    /// The model the session started with (`SessionInfo.model`, ADR 0022), started with it again
    /// on restore. Absent in older files and left out when there is none, so such a workspace
    /// still reads in an older Hangar.
    /// An invalid value is dropped on reading, the session stays ([`crate::start_model::lenient_stored`]).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::start_model::lenient_stored"
    )]
    pub model: Option<crate::start_model::StartModel>,
    /// "Where was I?" (ADR 0030): the last task, a question open at the last save and the newest
    /// test run, shown on the row again after a restart. Absent in files from before 0.18.0 and
    /// left out when there is none. Read part by part: a broken part is dropped, the session
    /// stays, and a task that looks like a secret is kept only as hidden
    /// ([`crate::session_recap::lenient_stored`]).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::session_recap::lenient_stored"
    )]
    pub recap: Option<crate::session_recap::SavedRecap>,
    /// The session is pinned to the top of its sidebar group (ADR 0042). Kept in [`MARKS_FILE`],
    /// never in `workspace.json`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum PersistError {
    #[error("Invalid session key: expected a UUID")]
    InvalidKey,
    #[error("Scrollback too large: {size} bytes, at most {max} allowed")]
    TooLarge { size: usize, max: usize },
    #[error("Only the main window may do this")]
    WrongWindow,
    #[error("Invalid workspace: {0}")]
    InvalidWorkspace(&'static str),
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
impl Serialize for PersistError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

fn io_error(path: &Path) -> impl FnOnce(io::Error) -> PersistError + '_ {
    move |source| PersistError::Io {
        path: path.to_path_buf(),
        source,
    }
}

/// Canonical UUID (8-4-4-4-12 hex digits), upper or lower case. Everything else, above all
/// path separators, `..` and drive letters, is rejected. The result is lowercase because
/// Windows file names are case-insensitive.
pub fn normalize_key(key: &str) -> Result<String, PersistError> {
    let bytes = key.as_bytes();
    let valid = bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_hexdigit(),
        });
    if valid {
        Ok(key.to_ascii_lowercase())
    } else {
        Err(PersistError::InvalidKey)
    }
}

/// An icon id: lower-case letters, digits and hyphens, starting with a letter.
pub(crate) fn is_icon_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ICON_BYTES
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Reads the marker icon, dropping a value that is no icon id instead of failing the file.
pub(crate) fn lenient_icon<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = <Option<serde_json::Value> as Deserialize>::deserialize(deserializer)?;
    Ok(match value {
        Some(serde_json::Value::String(id)) if is_icon_id(&id) => Some(id),
        _ => None,
    })
}

/// Checks the contract of [`Workspace`]. Applies on saving and on loading.
pub fn validate(workspace: &Workspace) -> Result<(), PersistError> {
    let invalid = |reason| Err(PersistError::InvalidWorkspace(reason));
    if workspace.version != WORKSPACE_VERSION {
        return invalid("unknown schema version");
    }
    if workspace.sessions.len() > MAX_SESSIONS {
        return invalid("too many sessions");
    }
    let mut keys = std::collections::HashSet::new();
    let mut cli_ids = std::collections::HashSet::new();
    for session in &workspace.sessions {
        let key = normalize_key(&session.key)
            .or(Err(PersistError::InvalidWorkspace("key is not a UUID")))?;
        if !keys.insert(key) {
            return invalid("key appears more than once");
        }
        if session.profile_id.trim().is_empty() {
            return invalid("profileId must not be empty");
        }
        if session.color.as_deref().is_some_and(|c| !is_hex_color(c)) {
            return invalid("color must be #rrggbb");
        }
        if let Some(emoji) = &session.emoji {
            if emoji.is_empty()
                || emoji.len() > MAX_EMOJI_BYTES
                || emoji.chars().any(char::is_control)
            {
                return invalid("emoji must be 1 to 16 bytes without control characters");
            }
        }
        if session.icon.as_deref().is_some_and(|id| !is_icon_id(id)) {
            return invalid("icon must be a short id of lower-case letters, digits and hyphens");
        }
        if let Some(id) = &session.cli_session_id {
            let Ok(id) = normalize_key(id) else {
                return invalid("cliSessionId is not a UUID");
            };
            // Two entries would resume one conversation in two processes.
            if !cli_ids.insert(id) {
                return invalid("cliSessionId appears more than once");
            }
        }
        if let Some(worktree) = &session.worktree {
            if crate::worktree::check_shape(worktree).is_err() {
                return invalid("worktree is not one Hangar created");
            }
        }
        if session
            .sub_agent
            .as_deref()
            .is_some_and(|name| !crate::agent_defs::valid_name(name))
        {
            return invalid("subAgent is no valid sub-agent name");
        }
        if let Some(text) = &session.queued_message {
            if text.trim().is_empty() || text.encode_utf16().count() > MAX_QUEUED_MESSAGE_UNITS {
                return invalid("queuedMessage must be neither blank nor too long");
            }
        }
        if let Some(at) = session.queued_start_at {
            if session.queued_message.is_none() || at == 0 || at > MAX_QUEUED_START_AT {
                return invalid("queuedStartAt needs a queuedMessage and a time before 3000");
            }
        }
        if session
            .recap
            .as_ref()
            .is_some_and(|recap| !recap.is_stored_form())
        {
            return invalid("recap is not in its stored form");
        }
    }
    if let Some(active) = &workspace.active_key {
        let active = normalize_key(active).or(Err(PersistError::InvalidWorkspace(
            "activeKey is not a UUID",
        )))?;
        if !keys.contains(&active) {
            return invalid("activeKey belongs to no session");
        }
    }
    Ok(())
}

/// `#rrggbb` with hex digits in either case.
pub(crate) fn is_hex_color(color: &str) -> bool {
    color.len() == 7
        && color.starts_with('#')
        && color.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
}

/// File storage in the app data folder. Cheap to clone, so commands can hand the work to a
/// blocking thread.
#[derive(Debug, Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn workspace_path(&self) -> PathBuf {
        self.dir.join(WORKSPACE_FILE)
    }

    fn scrollback_dir(&self) -> PathBuf {
        self.dir.join(SCROLLBACK_DIR)
    }

    fn scrollback_path(&self, key: &str) -> Result<PathBuf, PersistError> {
        let key = normalize_key(key)?;
        Ok(self
            .scrollback_dir()
            .join(format!("{key}.{SCROLLBACK_EXT}")))
    }

    fn marks_path(&self) -> PathBuf {
        self.dir.join(MARKS_FILE)
    }

    /// Writes the marks first, then `workspace.json` in exactly the schema of 0.20 and before (no
    /// `pinned`, no `icon`), so an older Hangar reads it as always. A crash between the two writes
    /// leaves marks of sessions the old file may not list; they are dropped on loading. The marks
    /// are only decoration: when their file cannot be written, `workspace.json` is still written
    /// and the marks' error is returned afterwards, so the window tries again on its next save.
    pub fn save_workspace(&self, workspace: &Workspace) -> Result<(), PersistError> {
        validate(workspace)?;
        let path = self.workspace_path();
        let to_error = |e| io_error(&path)(io::Error::new(io::ErrorKind::InvalidData, e));
        let mut document = serde_json::to_value(workspace).map_err(to_error)?;
        let mut marks = serde_json::Map::new();
        if let Some(sessions) = document
            .get_mut("sessions")
            .and_then(serde_json::Value::as_array_mut)
        {
            for session in sessions {
                let Some(object) = session.as_object_mut() else {
                    continue;
                };
                let pinned = object.remove("pinned");
                let icon = object.remove("icon");
                let mut mark = serde_json::Map::new();
                if let Some(pinned @ serde_json::Value::Bool(true)) = pinned {
                    mark.insert("pinned".into(), pinned);
                }
                if let Some(icon @ serde_json::Value::String(_)) = icon {
                    mark.insert("icon".into(), icon);
                }
                let key = object.get("key").and_then(serde_json::Value::as_str);
                if let (Some(key), false) =
                    (key.and_then(|k| normalize_key(k).ok()), mark.is_empty())
                {
                    marks.insert(key, serde_json::Value::Object(mark));
                }
            }
        }
        let json = serde_json::to_vec_pretty(&document).map_err(to_error)?;
        if json.len() > MAX_WORKSPACE_BYTES {
            return Err(PersistError::InvalidWorkspace("file would be too large"));
        }
        let marks_path = self.marks_path();
        let marks_json = serde_json::to_vec_pretty(&marks)
            .map_err(|e| io_error(&marks_path)(io::Error::new(io::ErrorKind::InvalidData, e)))?;
        let marks_written = write_atomic(&marks_path, &marks_json).map_err(io_error(&marks_path));
        write_atomic(&path, &json).map_err(io_error(&path))?;
        marks_written
    }

    /// The pins and icons by lower-case key. A missing, unreadable or broken file gives none, and
    /// an entry that is no valid mark is dropped alone: the sessions always load.
    fn load_marks(&self) -> std::collections::BTreeMap<String, (bool, Option<String>)> {
        let path = self.marks_path();
        let none = std::collections::BTreeMap::new;
        let bytes = match read_limited(&path, MAX_MARKS_BYTES) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return none(),
            Err(reason) => {
                eprintln!("hangar: ignoring {}: {reason}", path.display());
                return none();
            }
        };
        let Ok(serde_json::Value::Object(map)) = serde_json::from_slice(&bytes) else {
            eprintln!("hangar: ignoring {}: not a JSON object", path.display());
            return none();
        };
        let mut marks = none();
        for (key, value) in map {
            let Ok(key) = normalize_key(&key) else {
                continue;
            };
            let Some(entry) = value.as_object() else {
                continue;
            };
            let pinned = entry.get("pinned") == Some(&serde_json::Value::Bool(true));
            let icon = match entry.get("icon") {
                Some(serde_json::Value::String(id)) if is_icon_id(id) => Some(id.clone()),
                _ => None,
            };
            if pinned || icon.is_some() {
                marks.insert(key, (pinned, icon));
            }
        }
        marks
    }

    /// The keys of the saved sessions, lower case: an empty list without a saved workspace,
    /// `None` when one exists but cannot be read (what belongs to it is then unknown).
    pub fn workspace_keys(&self) -> Option<std::collections::BTreeSet<String>> {
        if !self.workspace_path().exists() {
            return Some(std::collections::BTreeSet::new());
        }
        let workspace = self.load_workspace()?;
        Some(
            workspace
                .sessions
                .iter()
                .filter_map(|session| normalize_key(&session.key).ok())
                .collect(),
        )
    }

    /// `None` if there is no saved workspace or it is unusable. The
    /// reason goes to the log, the content never does (not even excerpts from parser errors).
    pub fn load_workspace(&self) -> Option<Workspace> {
        let path = self.workspace_path();
        let bytes = match read_limited(&path, MAX_WORKSPACE_BYTES) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return None,
            Err(reason) => {
                eprintln!("hangar: ignoring {}: {reason}", path.display());
                return None;
            }
        };
        let workspace: Workspace = match serde_json::from_slice(&bytes) {
            Ok(workspace) => workspace,
            Err(error) => {
                eprintln!(
                    "hangar: ignoring {}: JSON error ({:?}) on line {}, column {}",
                    path.display(),
                    error.classify(),
                    error.line(),
                    error.column()
                );
                return None;
            }
        };
        let mut workspace = workspace;
        // Marks of keys the workspace does not list are orphans and fall away.
        let marks = self.load_marks();
        for session in &mut workspace.sessions {
            let found = normalize_key(&session.key)
                .ok()
                .and_then(|key| marks.get(&key));
            if let Some((pinned, icon)) = found {
                session.pinned = *pinned;
                session.icon.clone_from(icon);
            }
        }
        if let Err(error) = validate(&workspace) {
            eprintln!("hangar: ignoring {}: {error}", path.display());
            return None;
        }
        Some(workspace)
    }

    /// Saves a session's scrollback with every key the secret guard knows masked in place
    /// ([`crate::secret_scan::mask`]): agents print tokens and `.env` files, and the file outlives
    /// the session and lands in backups. The mask keeps the length, so the restored layout stays.
    pub fn save_scrollback(&self, key: &str, data: &str) -> Result<(), PersistError> {
        let path = self.scrollback_path(key)?;
        if data.len() > MAX_SCROLLBACK_BYTES {
            return Err(PersistError::TooLarge {
                size: data.len(),
                max: MAX_SCROLLBACK_BYTES,
            });
        }
        let masked = crate::secret_scan::mask(data);
        write_atomic(&path, masked.as_bytes()).map_err(io_error(&path))
    }

    /// `Ok(None)` if there is no scrollback or the file is unusable (too large, not
    /// UTF-8); the latter goes to the log without content. An invalid key is an error.
    pub fn load_scrollback(&self, key: &str) -> Result<Option<String>, PersistError> {
        let path = self.scrollback_path(key)?;
        let bytes = match read_limited(&path, MAX_SCROLLBACK_BYTES) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return Ok(None),
            Err(reason) => {
                eprintln!("hangar: ignoring {}: {reason}", path.display());
                return Ok(None);
            }
        };
        match String::from_utf8(bytes) {
            Ok(text) => Ok(Some(text)),
            Err(_) => {
                eprintln!("hangar: ignoring {}: not UTF-8", path.display());
                Ok(None)
            }
        }
    }

    /// If the file is already gone, that is not an error.
    pub fn delete_scrollback(&self, key: &str) -> Result<(), PersistError> {
        let path = self.scrollback_path(key)?;
        remove_if_exists(&path).map_err(io_error(&path))
    }

    /// Deletes all scrollback files and leftover temporary files, but nothing else in the
    /// folder. An error on one file does not stop the others; the first one is reported.
    pub fn clear_scrollbacks(&self) -> Result<(), PersistError> {
        let dir = self.scrollback_dir();
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(io_error(&dir)(error)),
        };
        let mut first_error = None;
        for entry in entries {
            let path = match entry {
                Ok(entry) => entry.path(),
                Err(error) => {
                    first_error.get_or_insert_with(|| io_error(&dir)(error));
                    continue;
                }
            };
            if !is_own_scrollback_file(&path) {
                continue;
            }
            if let Err(error) = remove_if_exists(&path) {
                first_error.get_or_insert_with(|| io_error(&path)(error));
            }
        }
        first_error.map_or(Ok(()), Err)
    }
}

/// `<uuid>.txt` or a temporary file from [`write_atomic`].
fn is_own_scrollback_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if name.starts_with('.') && name.ends_with(&format!(".{TEMP_EXT}")) {
        return true;
    }
    name.strip_suffix(&format!(".{SCROLLBACK_EXT}"))
        .is_some_and(|stem| normalize_key(stem).is_ok())
}

pub(crate) fn remove_if_exists(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Opens `path` for reading only if it is a regular file. A link at the last component is not
/// followed: a symbolic link or junction placed in a repository could lead to a device, a FIFO
/// or, on Windows, a network share that receives the user's NTLM credentials. A FIFO does not
/// block the open (`O_NONBLOCK`), and the type is checked on the open handle, so nothing swapped
/// in after an earlier check is read. Others may keep writing, renaming or deleting the file.
pub(crate) fn open_regular(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
        options.share_mode(0x1 | 0x2 | 0x4);
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // On a regular file O_NONBLOCK changes nothing.
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = match options.open(path) {
        Ok(file) => file,
        // O_NOFOLLOW fails the open of a link with ELOOP (Linux, macOS): the same refusal as for
        // any other entry that is no regular file, which callers tell apart from a failed read.
        #[cfg(unix)]
        Err(error) if error.raw_os_error() == Some(libc::ELOOP) => return Err(not_a_regular_file()),
        Err(error) => return Err(error),
    };
    if !file.metadata()?.is_file() {
        return Err(not_a_regular_file());
    }
    #[cfg(windows)]
    let file = windows_reparse::through_placeholder(file, path)?;
    Ok(file)
}

fn not_a_regular_file() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "not a regular file")
}

/// A regular file that is still a reparse point on Windows: a cloud placeholder (OneDrive), a
/// deduplicated, a compressed system or a projected file. Opened as the reparse point itself,
/// its filter driver does not supply the content, so it is opened once more the ordinary way:
/// first through the handle already open (`ReOpenFile`, no second lookup of the path), and only
/// if that fails by its path again, then accepted only if it is still the same file. The tag is
/// read on the first handle and must be one of those content tags; name surrogates (symbolic
/// links, junctions, mount points) and every other tag are refused.
#[cfg(windows)]
mod windows_reparse {
    use std::fs::{File, OpenOptions};
    use std::io;
    use std::mem::size_of;
    use std::os::windows::fs::{MetadataExt as _, OpenOptionsExt as _};
    use std::os::windows::io::AsRawHandle as _;
    use std::path::Path;

    use super::not_a_regular_file;

    use std::os::windows::io::FromRawHandle as _;

    use windows_sys::Win32::Foundation::{GENERIC_READ, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        FileAttributeTagInfo, GetFileInformationByHandle, GetFileInformationByHandleEx, ReOpenFile,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_TAG_INFO, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE,
    };

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    /// IO_REPARSE_TAG_CLOUD with its sixteen subtypes (bits 12 to 15), ntifs.h.
    const TAG_CLOUD: u32 = 0x9000_001A;
    const TAG_CLOUD_MASK: u32 = 0xFFFF_0FFF;
    /// IO_REPARSE_TAG_DEDUP, IO_REPARSE_TAG_WOF, IO_REPARSE_TAG_PROJFS.
    const CONTENT_TAGS: [u32; 3] = [0x8000_0013, 0x8000_0017, 0x9000_001C];

    /// `IsReparseTagNameSurrogate` of winnt.h: the tag names another path.
    pub(super) fn names_another_path(tag: u32) -> bool {
        tag & 0x2000_0000 != 0
    }

    /// A tag whose filter supplies the file's own content (a placeholder, deduplicated,
    /// compressed or projected file), never another path.
    pub(super) fn supplies_content(tag: u32) -> bool {
        !names_another_path(tag)
            && (tag & TAG_CLOUD_MASK == TAG_CLOUD || CONTENT_TAGS.contains(&tag))
    }

    pub(super) fn through_placeholder(file: File, path: &Path) -> io::Result<File> {
        if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
            return Ok(file);
        }
        let tag = reparse_tag(&file)?;
        if !supplies_content(tag) {
            return Err(not_a_regular_file());
        }
        // [UNVERIFIED] whether every content filter supplies the data for a reopened handle as it
        // does for an open by path; where the reopen fails, the path is opened once more.
        if let Ok(content) = reopen(&file) {
            return Ok(content);
        }
        let mut options = OpenOptions::new();
        options.read(true);
        // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
        options.share_mode(0x1 | 0x2 | 0x4);
        let content = options.open(path)?;
        if identity(&content)? != identity(&file)? {
            return Err(not_a_regular_file());
        }
        Ok(content)
    }

    /// The same file opened anew through `file` (`ReOpenFile`), for reading, without
    /// FILE_FLAG_OPEN_REPARSE_POINT; the path is not looked up again.
    pub(super) fn reopen(file: &File) -> io::Result<File> {
        // SAFETY: the handle is open for the call; ReOpenFile does not take it over and
        // returns a new handle or INVALID_HANDLE_VALUE.
        let handle = unsafe {
            ReOpenFile(
                file.as_raw_handle(),
                GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                0,
            )
        };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `handle` is a new, valid handle owned by nobody else; File closes it.
        let reopened = unsafe { File::from_raw_handle(handle) };
        if identity(&reopened)? != identity(file)? || !reopened.metadata()?.is_file() {
            return Err(not_a_regular_file());
        }
        Ok(reopened)
    }

    fn reparse_tag(file: &File) -> io::Result<u32> {
        let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
        let size = u32::try_from(size_of::<FILE_ATTRIBUTE_TAG_INFO>()).unwrap_or(u32::MAX);
        // SAFETY: the handle is open for the call; `info` is a writable FILE_ATTRIBUTE_TAG_INFO
        // of exactly `size` bytes, which is what FileAttributeTagInfo writes.
        let done = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileAttributeTagInfo,
                (&raw mut info).cast(),
                size,
            )
        };
        if done == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(info.ReparseTag)
    }

    /// Volume and file index: the same pair means the same file.
    fn identity(file: &File) -> io::Result<(u32, u32, u32)> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the handle is open for the call and `info` is a writable
        // BY_HANDLE_FILE_INFORMATION.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
        ))
    }
}

/// At most `max` bytes from `reader`, `None` when it holds more. Never reads more than `max + 1`
/// bytes, whatever a size read earlier said.
fn read_up_to(reader: impl io::Read, max: usize) -> io::Result<Option<Vec<u8>>> {
    use std::io::Read as _;
    let mut bytes = Vec::new();
    let limit = u64::try_from(max).unwrap_or(u64::MAX).saturating_add(1);
    reader.take(limit).read_to_end(&mut bytes)?;
    Ok((bytes.len() <= max).then_some(bytes))
}

/// A regular file of at most `max` bytes ([`open_regular`]). `Ok(None)`: the file holds more.
pub(crate) fn read_regular_capped(path: &Path, max: usize) -> io::Result<Option<Vec<u8>>> {
    read_up_to(open_regular(path)?, max)
}

/// Reads a regular file of at most `max` bytes ([`read_regular_capped`]). `Ok(None)`: file
/// missing. `Err`: reason without content (larger, a link, a folder, a FIFO, a device).
pub(crate) fn read_limited(path: &Path, max: usize) -> Result<Option<Vec<u8>>, String> {
    match read_regular_capped(path, max) {
        Ok(Some(bytes)) => Ok(Some(bytes)),
        Ok(None) => Err(format!("larger than {max} bytes")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// The most bytes of the target's name a temporary file of an atomic write carries (ADR 0025,
/// contract "notes-shared 1", amendment of 2026-11-28, as in Hangar Note). The whole temporary
/// name is then at most 1 + 64 + 1 + 10 (`u32` pid) + 1 + 20 (`u64` counter) + 4 = 101 bytes,
/// far below the 255 every file system allows, also for a target name of 255 bytes. Windows
/// counts that limit in UTF-16 units, and no character takes more UTF-16 units than UTF-8 bytes
/// (1 to 3 bytes give one unit, 4 bytes give two), so 64 bytes are at most 64 units there as well.
pub(crate) const TEMP_NAME_PREFIX_BYTES: usize = 64;

/// The temporary file name `.<name>.<pid>.<n>.tmp` for a write to `name`, with `name` cut to its
/// first [`TEMP_NAME_PREFIX_BYTES`] bytes at a character boundary. Cutting never makes two writes
/// share a temporary file: `<pid>` tells the processes on a machine apart and `<n>` the writes of
/// one process, whatever their names, and the file is created with `create_new`, so even a clash
/// across machines on a shared folder fails instead of mixing two writes.
pub(crate) fn atomic_temp_name(name: &str, pid: u32, n: u64) -> String {
    let mut end = name.len().min(TEMP_NAME_PREFIX_BYTES);
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    format!(".{}.{pid}.{n}.{TEMP_EXT}", &name[..end])
}

/// Writes to a unique temporary file in the same folder first, then renames it.
/// `rename` replaces the target on all platforms; within the same folder it is atomic (Unix) or
/// a single rename operation (Windows). Concurrent calls do not interfere thanks to unique
/// names; the one renamed last wins.
pub(crate) fn write_atomic(path: &Path, data: &[u8]) -> io::Result<()> {
    write_atomic_retrying(path, data, std::time::Duration::ZERO)
}

/// [`write_atomic`] for a file that must not exist yet: fails with `AlreadyExists` and leaves the
/// other one alone ([`rename_no_replace`]). A write that stops half way leaves nothing at `path`.
pub(crate) fn write_atomic_new(path: &Path, data: &[u8]) -> io::Result<()> {
    write_atomic_with(path, data, create_private_file, rename_no_replace)
}

/// [`write_atomic`] whose final rename is tried again for up to `budget` while another program
/// holds the target open ([`rename_retrying`]). The temporary file is removed on a failure, unless
/// the target was there before and is gone: then it stays as the only copy.
pub(crate) fn write_atomic_retrying(
    path: &Path,
    data: &[u8],
    budget: std::time::Duration,
) -> io::Result<()> {
    write_atomic_with(path, data, create_private_file, |from, to| {
        rename_retrying(from, to, budget)
    })
}

/// [`write_atomic`] for a file only its owner may open: 0600 on Unix (as every file
/// [`create_private_file`] makes), and on Windows a protected DACL for the user and SYSTEM with a
/// medium integrity label ([`crate::winsec::create_owner_only`]), which the rename carries over to
/// the target. For the local channel's `endpoint.json`, which holds its tokens (ADR 0035). The
/// rename is tried again for [`OWNER_ONLY_RENAME_BUDGET`] while another program holds the target
/// open ([`rename_retrying`]): Hangar Note may be reading the old file at that moment.
pub(crate) fn write_atomic_owner_only(path: &Path, data: &[u8]) -> io::Result<()> {
    #[cfg(windows)]
    let create: fn(&Path) -> io::Result<File> = crate::winsec::create_owner_only;
    #[cfg(not(windows))]
    let create: fn(&Path) -> io::Result<File> = create_private_file;
    write_atomic_with(path, data, create, |from, to| {
        rename_retrying(from, to, OWNER_ONLY_RENAME_BUDGET)
    })
}

/// How long [`write_atomic_owner_only`] waits for a reader of the old file: a reader holds it for
/// milliseconds, and the start must not wait long for it.
const OWNER_ONLY_RENAME_BUDGET: std::time::Duration = std::time::Duration::from_millis(500);

/// Replaces the existing `path` with `data` if `unchanged` still says so right before every
/// try; `false` leaves the file alone. The file keeps its own permissions: on Windows
/// `ReplaceFileW` carries its access list over (a rename would give it the folder's), on Unix
/// its mode is copied.
pub(crate) fn rewrite_if(
    path: &Path,
    data: &[u8],
    unchanged: impl FnMut() -> bool,
) -> io::Result<bool> {
    rewrite_if_with(path, data, unchanged, replace_keeping_permissions)
}

/// [`rewrite_if`] with the replacing step (`from`, `to`, `backup`) exchangeable for tests.
fn rewrite_if_with(
    path: &Path,
    data: &[u8],
    mut unchanged: impl FnMut() -> bool,
    mut replace: impl FnMut(&Path, &Path, &Path) -> io::Result<()>,
) -> io::Result<bool> {
    let mut changed = false;
    let result = write_atomic_with(path, data, create_private_file, |from, to| {
        let deadline = std::time::Instant::now() + REPLACE_BUDGET;
        let mut tried = false;
        loop {
            if !unchanged() {
                changed = true;
                // Nothing was replaced yet, so a target that is gone was removed by another
                // program: the new copy, which may hold secrets, is not the last one of ours.
                if !tried {
                    let _ = fs::remove_file(from);
                }
                return Err(io::ErrorKind::Interrupted.into());
            }
            let backup = unused_backup(to)?;
            tried = true;
            let Err(error) = replace(from, to, &backup) else {
                // The backup is the old file itself, with its own permissions; it may hold
                // secrets and does not stay.
                remove_retrying(&backup);
                return Ok(());
            };
            // A failed `ReplaceFileW` may have moved the old file to the backup name (error
            // 1177): it goes back, never over a file that appeared meanwhile.
            if is_missing(to) && !is_missing(&backup) {
                rename_no_replace_retrying(&backup, to, REPLACE_BUDGET)?;
            }
            if !held_open(&error) || std::time::Instant::now() >= deadline {
                return Err(error);
            }
            std::thread::sleep(RENAME_PAUSE);
        }
    });
    match result {
        Err(_) if changed => Ok(false),
        other => other.map(|()| true),
    }
}

const REPLACE_BUDGET: std::time::Duration = std::time::Duration::from_millis(500);

fn is_missing(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(error) if error.kind() == io::ErrorKind::NotFound)
}

/// A name next to `path` that nothing has: `ReplaceFileW` would overwrite an existing backup.
fn unused_backup(path: &Path) -> io::Result<PathBuf> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    for _ in 0..100 {
        let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let backup = path.with_file_name(format!(
            "{}.bak",
            atomic_temp_name(&name, std::process::id(), n)
        ));
        if is_missing(&backup) {
            return Ok(backup);
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

/// Best effort: the new file is in place, so a backup that stays held is no failed write.
fn remove_retrying(path: &Path) {
    let deadline = std::time::Instant::now() + REPLACE_BUDGET;
    while let Err(error) = fs::remove_file(path) {
        if !held_open(&error) || std::time::Instant::now() >= deadline {
            return;
        }
        std::thread::sleep(RENAME_PAUSE);
    }
}

/// `ReplaceFileW` with a backup name: without one, error 1176 can leave no file at `to` at all
/// (Microsoft's documentation of the function).
#[cfg(windows)]
fn replace_keeping_permissions(from: &Path, to: &Path, backup: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;

    let wide = |path: &Path| -> Vec<u16> { path.as_os_str().encode_wide().chain([0]).collect() };
    let (from, to, backup) = (wide(from), wide(to), wide(backup));
    // SAFETY: the three paths are NUL-terminated and outlive the call; the two reserved
    // pointers must be null.
    let done = unsafe {
        ReplaceFileW(
            to.as_ptr(),
            from.as_ptr(),
            backup.as_ptr(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if done == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// A rename replaces in one step, so no backup is made.
#[cfg(not(windows))]
fn replace_keeping_permissions(from: &Path, to: &Path, _backup: &Path) -> io::Result<()> {
    fs::set_permissions(from, fs::metadata(to)?.permissions())?;
    fs::rename(from, to)
}

fn write_atomic_with(
    path: &Path,
    data: &[u8],
    create: fn(&Path) -> io::Result<File>,
    rename: impl FnOnce(&Path, &Path) -> io::Result<()>,
) -> io::Result<()> {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "path without folder or file name",
        ));
    };
    create_private_dir(dir)?;
    let temp = dir.join(atomic_temp_name(
        &name.to_string_lossy(),
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::Relaxed),
    ));
    let existed = !is_missing(path);
    let result = (|| {
        let mut file = create(&temp)?;
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        rename(&temp, path)
    })();
    // A target that was there and is gone leaves the temporary file as the only new copy.
    if result.is_err() && !(existed && is_missing(path)) {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Pause between two tries of [`rename_retrying`].
const RENAME_PAUSE: std::time::Duration = std::time::Duration::from_millis(25);

/// `fs::rename`, tried again for up to `budget` when Windows refuses it because another program
/// holds the source or target open without sharing delete (access denied, sharing or lock
/// violation). Another app that reads the same notes folder does that for a moment while it reads
/// a file. Every other error, and every error on Unix (where a rename never waits for readers),
/// is returned at once.
pub(crate) fn rename_retrying(
    from: &Path,
    to: &Path,
    budget: std::time::Duration,
) -> io::Result<()> {
    let deadline = std::time::Instant::now() + budget;
    loop {
        match fs::rename(from, to) {
            Err(error) if held_open(&error) && std::time::Instant::now() < deadline => {
                std::thread::sleep(RENAME_PAUSE);
            }
            other => return other,
        }
    }
}

/// ERROR_ACCESS_DENIED (5), ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33), winerror.h.
fn held_open(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

/// [`rename_no_replace`], tried again for up to `budget` while Windows refuses it because another
/// program holds the file open ([`rename_retrying`]).
pub(crate) fn rename_no_replace_retrying(
    from: &Path,
    to: &Path,
    budget: std::time::Duration,
) -> io::Result<()> {
    let deadline = std::time::Instant::now() + budget;
    loop {
        match rename_no_replace(from, to) {
            Err(error) if held_open(&error) && std::time::Instant::now() < deadline => {
                std::thread::sleep(RENAME_PAUSE);
            }
            other => return other,
        }
    }
}

/// Renames `from` to `to` and fails with `AlreadyExists` instead of replacing a file at `to`,
/// in one operation where the platform has one, so a file another program creates there between
/// a check and the rename is never overwritten. The same rule as Hangar Note's
/// `rename_no_replace`, so both apps move notes alike:
/// - Windows: `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING`. A change of case only renames
///   the file itself.
/// - Unix: `hard_link` (fails if `to` exists), then `remove_file(from)`. A change of case only on
///   a file system that ignores case finds `to` taken by the file itself and renames it in place.
///   Without hard links (FAT, some shares) a check and `rename` remain, the one short window.
pub(crate) fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
        let from_wide = wide_verbatim(from)?;
        let to_wide = wide_verbatim(to)?;
        // SAFETY: both buffers are NUL-terminated UTF-16 strings that live until the call
        // returns; flags 0 means: fail if the target exists, never copy across volumes.
        let moved = unsafe { MoveFileExW(from_wide.as_ptr(), to_wide.as_ptr(), 0) };
        if moved == 0 {
            let error = io::Error::last_os_error();
            // ERROR_FILE_EXISTS (80), ERROR_ALREADY_EXISTS (183).
            if matches!(error.raw_os_error(), Some(80 | 183)) {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            return Err(error);
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        // Only a regular file is moved: `hard_link` of a symbolic link would give its target a
        // second name on some systems, and a folder cannot be hard linked anyway.
        if !fs::symlink_metadata(from)?.file_type().is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "not a regular file",
            ));
        }
        match fs::hard_link(from, to) {
            Ok(()) => {
                if let Err(error) = fs::remove_file(from) {
                    // Undo the second name, so the note is not listed twice.
                    let _ = fs::remove_file(to);
                    return Err(error);
                }
                Ok(())
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if only_case_differs(from, to) && same_file(from, to)? {
                    fs::rename(from, to)
                } else {
                    Err(error)
                }
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::Unsupported | io::ErrorKind::PermissionDenied
                ) =>
            {
                if fs::symlink_metadata(to).is_ok() {
                    return Err(io::ErrorKind::AlreadyExists.into());
                }
                fs::rename(from, to)
            }
            Err(error) => Err(error),
        }
    }
}

/// `path` as a NUL-terminated verbatim path (`\\?\C:\...`, `\\?\UNC\server\share\...`), which
/// `MoveFileExW` takes beyond 260 characters; made absolute first, since a verbatim path is used
/// exactly as written.
#[cfg(windows)]
fn wide_verbatim(path: &Path) -> io::Result<Vec<u16>> {
    use std::os::windows::ffi::OsStrExt;
    let full = std::path::absolute(path)?;
    let wide: Vec<u16> = full.as_os_str().encode_wide().collect();
    if wide.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "path with a NUL character",
        ));
    }
    let utf16 = |text: &str| text.encode_utf16().collect::<Vec<u16>>();
    let (prefix, rest) = if wide.starts_with(&utf16(r"\\?\")) || wide.starts_with(&utf16(r"\\.\")) {
        (Vec::new(), &wide[..])
    } else if wide.starts_with(&utf16(r"\\")) {
        (utf16(r"\\?\UNC\"), &wide[2..])
    } else {
        (utf16(r"\\?\"), &wide[..])
    };
    let mut out = Vec::with_capacity(prefix.len() + rest.len() + 1);
    out.extend_from_slice(&prefix);
    out.extend_from_slice(rest);
    out.push(0);
    Ok(out)
}

/// Same folder, and the names differ in case only.
#[cfg(not(windows))]
fn only_case_differs(from: &Path, to: &Path) -> bool {
    let name = |path: &Path| path.file_name().map(|n| n.to_string_lossy().to_lowercase());
    from.parent() == to.parent() && from != to && name(from).is_some() && name(from) == name(to)
}

/// Whether both names lead to the same file, without following a link.
#[cfg(not(windows))]
fn same_file(a: &Path, b: &Path) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    let (a, b) = (fs::symlink_metadata(a)?, fs::symlink_metadata(b)?);
    Ok(a.dev() == b.dev() && a.ino() == b.ino())
}

pub(crate) fn create_private_dir(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(dir)
}

pub(crate) fn create_private_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session_recap::{
        OpenQuestion, RecapTask, SavedRecap, SavedTestRun, TestTool, TestVerdict,
    };
    use crate::test_support::TempDir;

    /// The files in `dir`, by name.
    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_replace_that_moved_the_old_file_away_puts_it_back() {
        let dir = TempDir::new("replace-1177");
        let path = dir.path().join("config.toml");
        fs::write(&path, "old").unwrap();
        // ERROR_UNABLE_TO_MOVE_REPLACEMENT_2: the old file is under the backup name.
        let result = rewrite_if_with(
            &path,
            b"new",
            || true,
            |_, to, backup| {
                fs::rename(to, backup)?;
                Err(io::Error::from_raw_os_error(1177))
            },
        );
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "old");
        assert_eq!(names(dir.path()), ["config.toml"]);
    }

    #[test]
    fn a_replace_that_lost_the_target_keeps_the_new_content() {
        let dir = TempDir::new("replace-gone");
        let path = dir.path().join("config.toml");
        fs::write(&path, "old").unwrap();
        let result = rewrite_if_with(
            &path,
            b"new",
            || true,
            |_, to, _| {
                fs::remove_file(to)?;
                Err(io::Error::from_raw_os_error(1176))
            },
        );
        assert!(result.is_err());
        let left = names(dir.path());
        assert_eq!(left.len(), 1, "{left:?}");
        assert_eq!(
            fs::read_to_string(dir.path().join(&left[0])).unwrap(),
            "new"
        );
    }

    #[test]
    fn a_rewrite_leaves_neither_backup_nor_temporary_file() {
        let dir = TempDir::new("replace-clean");
        let path = dir.path().join("config.toml");
        fs::write(&path, "old").unwrap();
        assert!(rewrite_if(&path, b"new", || true).unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        assert_eq!(names(dir.path()), ["config.toml"]);
    }

    #[test]
    fn a_target_another_program_removed_leaves_no_temporary_file() {
        let dir = TempDir::new("replace-removed");
        let path = dir.path().join("config.toml");
        fs::write(&path, "old").unwrap();
        let written = rewrite_if_with(
            &path,
            b"new",
            || {
                fs::remove_file(&path).unwrap();
                false
            },
            |_, _, _| panic!("nothing may be replaced"),
        );
        assert!(!written.unwrap());
        assert!(names(dir.path()).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn a_rewrite_asks_again_before_every_try() {
        let dir = TempDir::new("replace-asks");
        let path = dir.path().join("config.toml");
        fs::write(&path, "old").unwrap();
        let mut asked = 0;
        let mut tries = 0;
        let written = rewrite_if_with(
            &path,
            b"new",
            || {
                asked += 1;
                asked == 1
            },
            |_, _, _| {
                tries += 1;
                Err(io::Error::from_raw_os_error(32))
            },
        );
        assert!(!written.unwrap());
        assert_eq!((asked, tries), (2, 1));
        assert_eq!(fs::read_to_string(&path).unwrap(), "old");
        assert_eq!(names(dir.path()), ["config.toml"]);
    }

    /// Counts what the caller pulled, to prove the limit holds whatever the source holds.
    struct Counting<R> {
        inner: R,
        read: std::rc::Rc<std::cell::Cell<usize>>,
    }

    impl<R: io::Read> io::Read for Counting<R> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let n = self.inner.read(buf)?;
            self.read.set(self.read.get() + n);
            Ok(n)
        }
    }

    /// Contract "notes-shared 1", amendment of 2026-11-28 (N5), with Hangar Note's vectors: the
    /// temporary name carries at most the first 64 bytes of the target's name, cut at a character
    /// boundary, so it stays far below 255 bytes.
    #[test]
    fn temp_names_carry_at_most_64_bytes_of_the_name() {
        let suffix = format!(".{}.{}.{TEMP_EXT}", u32::MAX, u64::MAX);
        assert_eq!(atomic_temp_name("Plan.md", 4711, 3), ".Plan.md.4711.3.tmp");
        let exact = "a".repeat(TEMP_NAME_PREFIX_BYTES);
        assert_eq!(
            atomic_temp_name(&exact, 1, 0),
            format!(".{exact}.1.0.{TEMP_EXT}")
        );
        // ASCII, then an umlaut (2 bytes), a CJK character (3 bytes) and an emoji (4 bytes) that
        // straddle byte 64: each is dropped whole, never split.
        for (filler, wide) in [
            (63, "\u{E4}"),
            (62, "\u{6F22}"),
            (61, "\u{1F600}"),
            (60, "\u{1F600}"),
        ] {
            let name = format!("{}{}{}.md", "x".repeat(filler), wide, "y".repeat(200));
            let temp = atomic_temp_name(&name, u32::MAX, u64::MAX);
            let kept = temp
                .strip_prefix('.')
                .and_then(|t| t.strip_suffix(&suffix))
                .unwrap();
            assert!(kept.len() <= TEMP_NAME_PREFIX_BYTES, "{temp}");
            assert!(name.starts_with(kept), "{temp}");
            let whole = filler + wide.len() <= TEMP_NAME_PREFIX_BYTES;
            assert_eq!(kept.ends_with(wide), whole, "{temp}");
            assert!(temp.len() <= 1 + TEMP_NAME_PREFIX_BYTES + suffix.len());
            assert!(temp.len() <= 255);
        }
        // Two names with the same first 64 bytes: the pid and the counter keep their temporary
        // files apart.
        let long_a = format!("{}a.md", "p".repeat(80));
        let long_b = format!("{}b.md", "p".repeat(80));
        assert_ne!(
            atomic_temp_name(&long_a, 7, 0),
            atomic_temp_name(&long_b, 7, 1)
        );
        assert_ne!(
            atomic_temp_name(&long_a, 7, 0),
            atomic_temp_name(&long_b, 8, 0)
        );
    }

    /// N5: a target whose name is close to 255 bytes, with umlauts and emoji, is written; before
    /// the cut its temporary name grew beyond 255 bytes and every save failed.
    #[test]
    fn a_name_close_to_255_bytes_is_written_atomically() {
        let dir = TempDir::new("persist-long-name");
        // Mostly ASCII, so the name is close to 255 in UTF-16 units too, which Windows counts.
        let stem = format!("Gr\u{F6}\u{DF}e \u{1F600} {}", "z".repeat(239));
        let name = format!("{stem}.md");
        assert_eq!(name.len(), 255);
        assert_eq!(name.encode_utf16().count(), 251);
        let target = dir.path().join(&name);
        write_atomic(&target, b"marker-long-1").unwrap();
        write_atomic(&target, b"marker-long-2").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"marker-long-2");
        let names: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, [name]);
    }

    #[test]
    fn capped_reads_stop_one_byte_past_the_limit() {
        let read = std::rc::Rc::new(std::cell::Cell::new(0));
        let endless = Counting {
            inner: io::repeat(b'x'),
            read: read.clone(),
        };
        assert_eq!(read_up_to(endless, 4096).unwrap(), None);
        assert_eq!(read.get(), 4097);
        assert_eq!(
            read_up_to(&b"exact"[..], 5).unwrap().as_deref(),
            Some(&b"exact"[..])
        );
        assert_eq!(read_up_to(&b"longer"[..], 5).unwrap(), None);
    }

    #[test]
    fn read_limited_refuses_large_files_folders_and_links() {
        let dir = TempDir::new("persist-read-limited");
        let big = dir.path().join(".git");
        fs::write(&big, vec![b'x'; 10 * 1024 * 1024]).unwrap();
        assert!(read_limited(&big, 4096).is_err());
        assert_eq!(read_regular_capped(&big, 4096).unwrap(), None);
        assert_eq!(read_limited(&dir.path().join("missing"), 64), Ok(None));
        assert!(read_limited(dir.path(), 64).is_err());
        let small = dir.path().join("HEAD");
        fs::write(&small, "ref: refs/heads/main\n").unwrap();
        assert_eq!(
            read_limited(&small, 64).unwrap().as_deref(),
            Some(&b"ref: refs/heads/main\n"[..])
        );
        let link = dir.path().join("link");
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&small, &link);
        // File symbolic links need Developer Mode or an elevated process on Windows.
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(&small, &link);
        match made {
            Ok(()) => {
                assert!(read_limited(&link, 64).is_err(), "a link was followed");
                // Refused as no regular file on every platform, not as a failed read.
                let refused = open_regular(&link).map(drop);
                assert_eq!(
                    refused.as_ref().map_err(io::Error::kind),
                    Err(io::ErrorKind::InvalidInput),
                    "{refused:?}"
                );
            }
            Err(error) => eprintln!("symbolic link not possible here, link case skipped: {error}"),
        }
    }

    /// Placeholders and other reparse points that name no other path are read through their
    /// filter; links are not.
    #[cfg(windows)]
    #[test]
    fn only_reparse_points_that_name_no_path_are_read_through() {
        use windows_reparse::names_another_path;
        assert!(names_another_path(0xA000_000C), "symbolic link");
        assert!(names_another_path(0xA000_0003), "junction or mount point");
        assert!(!names_another_path(0x9000_001A), "OneDrive placeholder");
        assert!(!names_another_path(0x9000_401A), "OneDrive placeholder");
        assert!(!names_another_path(0x8000_0013), "deduplicated file");
        assert!(!names_another_path(0x8000_0017), "compressed system file");

        use windows_reparse::supplies_content;
        for tag in [
            0x9000_001A,
            0x9000_401A,
            0x9000_F01A,
            0x8000_0013,
            0x8000_0017,
        ] {
            assert!(supplies_content(tag), "{tag:#x}");
        }
        // Links, an app execution alias, a Unix socket and an unknown tag are refused.
        for tag in [
            0xA000_000C,
            0xA000_0003,
            0x8000_001B,
            0x8000_0023,
            0x0000_0001,
        ] {
            assert!(!supplies_content(tag), "{tag:#x}");
        }
    }

    /// The second open goes through the handle already open: same file, readable content.
    #[cfg(windows)]
    #[test]
    fn reopening_through_the_handle_reads_the_same_file() {
        use std::io::Read as _;
        let dir = TempDir::new("persist-reopen");
        let path = dir.path().join("plain.txt");
        fs::write(&path, "same content").unwrap();
        let first = open_regular(&path).unwrap();
        let mut again = windows_reparse::reopen(&first).unwrap();
        let mut text = String::new();
        again.read_to_string(&mut text).unwrap();
        assert_eq!(text, "same content");
        // Replaced by name after the first open: the reopen still reads the first file.
        let first = open_regular(&path).unwrap();
        fs::rename(&path, dir.path().join("moved.txt")).unwrap();
        fs::write(&path, "swapped in").unwrap();
        let mut again = windows_reparse::reopen(&first).unwrap();
        let mut text = String::new();
        again.read_to_string(&mut text).unwrap();
        assert_eq!(text, "same content");
    }

    /// Runs `read` on a thread; a read that blocks fails the test instead of hanging it.
    #[cfg(unix)]
    fn finishes_quickly(path: PathBuf) -> Result<Option<Vec<u8>>, String> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(read_limited(&path, 4096));
        });
        rx.recv_timeout(std::time::Duration::from_secs(2))
            .expect("the read blocked")
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_or_a_link_to_a_device_is_refused_at_once() {
        use std::os::unix::ffi::OsStrExt;
        let dir = TempDir::new("persist-read-fifo");
        let fifo = dir.path().join("HEAD");
        let name = std::ffi::CString::new(fifo.as_os_str().as_bytes()).unwrap();
        // SAFETY: `name` is a valid NUL-terminated path that lives for the call.
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        assert!(finishes_quickly(fifo).is_err());
        let zero = dir.path().join("commondir");
        std::os::unix::fs::symlink("/dev/zero", &zero).unwrap();
        assert!(finishes_quickly(zero).is_err());
        // Not even the device itself, named directly.
        assert!(finishes_quickly(PathBuf::from("/dev/zero")).is_err());
    }

    const KEY: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const KEY2: &str = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

    /// The folder is removed when the [`TempDir`] drops.
    struct TempStore(Store, #[allow(dead_code)] TempDir);

    impl TempStore {
        fn new(name: &str) -> Self {
            let dir = TempDir::new(&format!("persist-{name}"));
            Self(Store::new(dir.path().to_path_buf()), dir)
        }
    }

    fn session(key: &str, order: u32) -> SavedSession {
        SavedSession {
            key: key.into(),
            profile_id: "claude".into(),
            cwd: PathBuf::from(r"C:\Users\Test User\project"),
            title: "Claude Code".into(),
            order,
            color: None,
            emoji: None,
            icon: None,
            worktree: None,
            cli_session_id: None,
            sub_agent: None,
            queued_message: None,
            queued_start_at: None,
            model: None,
            recap: None,
            pinned: false,
        }
    }

    /// Absolute on every platform, in the shape `worktree::create` produces.
    fn sample_worktree() -> Worktree {
        let (root, base) = if cfg!(windows) {
            (
                PathBuf::from(r"C:\Users\Test User\repo"),
                PathBuf::from(r"C:\Users\Test User\AppData\Local\x\worktrees"),
            )
        } else {
            (
                PathBuf::from("/home/test user/repo"),
                PathBuf::from("/home/test user/.local/share/x/worktrees"),
            )
        };
        Worktree {
            path: base
                .join(crate::worktree::repo_dir_name(&root))
                .join("fix-1a2b3c"),
            branch: "hangar/fix-1a2b3c".into(),
            repo_root: root,
        }
    }

    fn workspace() -> Workspace {
        Workspace {
            version: WORKSPACE_VERSION,
            sessions: vec![session(KEY, 0), session(KEY2, 1)],
            active_key: Some(KEY2.into()),
        }
    }

    #[test]
    fn the_model_round_trips_and_is_checked() {
        use crate::start_model::{ModelSource, StartModel};
        let store = TempStore::new("model");
        let mut workspace = workspace();
        workspace.sessions[0].model = Some(StartModel {
            source: ModelSource::Ollama,
            id: "qwen3:8b".into(),
            effort: None,
        });
        store.0.save_workspace(&workspace).unwrap();
        assert_eq!(store.0.load_workspace(), Some(workspace.clone()));
        let json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(store.0.dir().join(WORKSPACE_FILE)).unwrap())
                .unwrap();
        assert_eq!(
            json["sessions"][0]["model"],
            serde_json::json!({ "source": "ollama", "id": "qwen3:8b" })
        );
        // Without a model the field is left out, so an older Hangar still reads the file.
        assert!(json["sessions"][1].get("model").is_none());
        // A reasoning effort is kept with the model; without one the field is left out.
        workspace.sessions[1].model = Some(StartModel {
            source: ModelSource::Provider,
            id: "opus".into(),
            effort: Some("high".into()),
        });
        store.0.save_workspace(&workspace).unwrap();
        assert_eq!(store.0.load_workspace(), Some(workspace.clone()));
        let json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(store.0.dir().join(WORKSPACE_FILE)).unwrap())
                .unwrap();
        assert_eq!(
            json["sessions"][1]["model"],
            serde_json::json!({ "source": "provider", "id": "opus", "effort": "high" })
        );
        assert!(json["sessions"][0]["model"].get("effort").is_none());
    }

    #[test]
    fn an_invalid_model_costs_only_the_model() {
        let store = TempStore::new("model-invalid");
        let mut workspace = workspace();
        workspace.sessions[0].model = Some(crate::start_model::StartModel {
            source: crate::start_model::ModelSource::Ollama,
            id: "qwen3:8b".into(),
            effort: None,
        });
        store.0.save_workspace(&workspace).unwrap();
        let path = store.0.dir().join(WORKSPACE_FILE);
        let mut json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        // A bad id, a source this Hangar does not know, an extra field, a wrong type.
        for bad in [
            serde_json::json!({ "source": "provider", "id": "-rf" }),
            serde_json::json!({ "source": "cloud", "id": "x" }),
            serde_json::json!({ "source": "ollama", "id": "x", "extra": 1 }),
            serde_json::json!("opus"),
        ] {
            json["sessions"][0]["model"] = bad;
            json["sessions"][1]["model"] = serde_json::Value::Null;
            std::fs::write(&path, serde_json::to_vec(&json).unwrap()).unwrap();
            let loaded = store
                .0
                .load_workspace()
                .expect("the workspace stays readable");
            assert_eq!(loaded.sessions.len(), workspace.sessions.len());
            assert_eq!(loaded.sessions[0].model, None);
            assert_eq!(loaded.sessions[0].key, workspace.sessions[0].key);
            assert_eq!(loaded.sessions[1].model, None);
        }
    }

    #[test]
    fn sub_agent_names_are_checked() {
        let mut workspace = workspace();
        workspace.sessions[0].sub_agent = Some("backend".into());
        assert!(validate(&workspace).is_ok());
        workspace.sessions[0].sub_agent = Some("a & b".into());
        assert!(matches!(
            validate(&workspace),
            Err(PersistError::InvalidWorkspace(_))
        ));
    }

    #[test]
    fn key_must_be_uuid() {
        assert_eq!(normalize_key(KEY).unwrap(), KEY);
        assert_eq!(normalize_key(&KEY.to_uppercase()).unwrap(), KEY);
        for bad in [
            "",
            "abc",
            "../../etc/passwd",
            "..\\..\\x",
            "C:\\x",
            "0f8fad5b-d9cb-469f-a165-70867728950",
            "0f8fad5b-d9cb-469f-a165-70867728950e0",
            "0f8fad5b/d9cb-469f-a165-70867728950e",
            "0f8fad5b-d9cb-469f-a165-70867728950g",
            "0f8fad5bxd9cbx469fxa165x70867728950e",
            "0f8fad5b-d9cb-469f-a165-7086772895.e",
            " 0f8fad5b-d9cb-469f-a165-70867728950",
        ] {
            assert!(
                matches!(normalize_key(bad), Err(PersistError::InvalidKey)),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn workspace_round_trip_in_contract_format() {
        let store = TempStore::new("ws");
        assert_eq!(store.0.load_workspace(), None);
        store.0.save_workspace(&workspace()).unwrap();
        assert_eq!(store.0.load_workspace(), Some(workspace()));

        let json: serde_json::Value =
            serde_json::from_slice(&fs::read(store.0.dir().join(WORKSPACE_FILE)).unwrap()).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(json["activeKey"], KEY2);
        assert_eq!(json["sessions"][0]["key"], KEY);
        assert_eq!(json["sessions"][0]["profileId"], "claude");
        assert_eq!(json["sessions"][1]["order"], 1);
        assert!(json["sessions"][0]["cwd"].is_string());
        assert!(json["sessions"][0]["title"].is_string());

        // Overwriting replaces completely and leaves no temporary files behind.
        let mut smaller = workspace();
        smaller.sessions.pop();
        smaller.active_key = None;
        store.0.save_workspace(&smaller).unwrap();
        assert_eq!(store.0.load_workspace(), Some(smaller));
        let mut names: Vec<_> = fs::read_dir(store.0.dir())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        names.sort();
        assert_eq!(names, [MARKS_FILE, WORKSPACE_FILE]);
    }

    #[test]
    fn invalid_workspaces_are_not_saved() {
        let store = TempStore::new("ws-invalid");
        let mut cases = Vec::new();
        let mut w = workspace();
        w.version = 2;
        cases.push(w);
        let mut w = workspace();
        w.sessions[1].key = KEY.to_uppercase();
        cases.push(w);
        let mut w = workspace();
        w.sessions[0].key = "../x".into();
        cases.push(w);
        let mut w = workspace();
        w.active_key = Some("7c9e6679-7425-40de-944b-000000000000".into());
        cases.push(w);
        let mut w = workspace();
        w.sessions[0].profile_id = " ".into();
        cases.push(w);
        for id in ["", "x", "../0f8fad5b-d9cb-469f-a165-70867728950e"] {
            let mut w = workspace();
            w.sessions[0].cli_session_id = Some(id.into());
            cases.push(w);
        }
        let mut w = workspace();
        w.sessions[0].cli_session_id = Some(KEY.into());
        w.sessions[1].cli_session_id = Some(KEY.to_uppercase());
        cases.push(w);
        for w in cases {
            assert!(
                matches!(
                    store.0.save_workspace(&w),
                    Err(PersistError::InvalidWorkspace(_))
                ),
                "{w:?}"
            );
        }
        assert!(!store.0.dir().join(WORKSPACE_FILE).exists());
    }

    #[test]
    fn markers_and_worktree_round_trip() {
        let store = TempStore::new("ws-markers");
        let mut w = workspace();
        w.sessions[0].color = Some("#1a2B3c".into());
        w.sessions[0].emoji = Some("\u{1F468}\u{200D}\u{1F4BB}".into());
        w.sessions[0].worktree = Some(sample_worktree());
        w.sessions[0].cli_session_id = Some(KEY2.into());
        store.0.save_workspace(&w).unwrap();
        assert_eq!(store.0.load_workspace(), Some(w));
        let json: serde_json::Value =
            serde_json::from_slice(&fs::read(store.0.dir().join(WORKSPACE_FILE)).unwrap()).unwrap();
        assert_eq!(json["sessions"][0]["color"], "#1a2B3c");
        assert_eq!(
            json["sessions"][0]["worktree"]["branch"],
            "hangar/fix-1a2b3c"
        );
        assert!(json["sessions"][0]["worktree"]["repoRoot"].is_string());
        assert!(json["sessions"][1]["color"].is_null());
        assert!(json["sessions"][1]["worktree"].is_null());
        assert_eq!(json["sessions"][0]["cliSessionId"], KEY2);
        assert!(json["sessions"][1]["cliSessionId"].is_null());
    }

    #[test]
    fn old_files_without_markers_still_load() {
        let store = TempStore::new("ws-old");
        fs::create_dir_all(store.0.dir()).unwrap();
        let old = format!(
            r#"{{"version":1,"sessions":[
                {{"key":"{KEY}","profileId":"claude","cwd":"c","title":"t","order":0}},
                {{"key":"{KEY2}","profileId":"claude","cwd":"c","title":"t","order":1,
                  "color":null,"emoji":null,"worktree":null}}]}}"#
        );
        fs::write(store.0.dir().join(WORKSPACE_FILE), old).unwrap();
        let loaded = store.0.load_workspace().unwrap();
        assert_eq!(loaded.sessions.len(), 2);
        assert!(loaded.sessions.iter().all(|s| s.color.is_none()
            && s.emoji.is_none()
            && s.worktree.is_none()
            && s.cli_session_id.is_none()
            && s.queued_message.is_none()));
    }

    #[test]
    fn queued_messages_round_trip_and_stay_out_when_absent() {
        let store = TempStore::new("ws-queued");
        let mut w = workspace();
        w.sessions[0].queued_message = Some("run the tests\nthen commit \u{1F680}".into());
        store.0.save_workspace(&w).unwrap();
        assert_eq!(store.0.load_workspace(), Some(w));
        let json: serde_json::Value =
            serde_json::from_slice(&fs::read(store.0.dir().join(WORKSPACE_FILE)).unwrap()).unwrap();
        assert_eq!(
            json["sessions"][0]["queuedMessage"],
            "run the tests\nthen commit \u{1F680}"
        );
        // Without a message the file looks as before, so an older Hangar still reads it.
        assert!(json["sessions"][1].get("queuedMessage").is_none());
    }

    #[test]
    fn a_queued_start_time_round_trips_only_with_its_message() {
        let store = TempStore::new("ws-queued-start");
        let mut w = workspace();
        w.sessions[0].queued_message = Some("go on".into());
        w.sessions[0].queued_start_at = Some(1_800_000_120_000);
        store.0.save_workspace(&w).unwrap();
        assert_eq!(store.0.load_workspace(), Some(w.clone()));
        let json: serde_json::Value =
            serde_json::from_slice(&fs::read(store.0.dir().join(WORKSPACE_FILE)).unwrap()).unwrap();
        assert_eq!(json["sessions"][0]["queuedStartAt"], 1_800_000_120_000_u64);
        assert!(json["sessions"][1].get("queuedStartAt").is_none());
        for (message, at) in [
            (None, Some(1_800_000_120_000)),
            (Some("go on"), Some(0)),
            (Some("go on"), Some(MAX_QUEUED_START_AT + 1)),
        ] {
            let mut bad = w.clone();
            bad.sessions[0].queued_message = message.map(str::to_owned);
            bad.sessions[0].queued_start_at = at;
            assert!(matches!(
                store.0.save_workspace(&bad),
                Err(PersistError::InvalidWorkspace(_))
            ));
        }
    }

    #[test]
    fn queued_message_limit_holds_on_saving_and_loading() {
        let store = TempStore::new("ws-queued-limit");
        let at_limit = "a".repeat(MAX_QUEUED_MESSAGE_UNITS);
        // An astral character is two UTF-16 units, as the editor counts it.
        let over_in_units = "\u{1F600}".repeat(MAX_QUEUED_MESSAGE_UNITS / 2 + 1);
        let mut w = workspace();
        w.sessions[0].queued_message = Some(at_limit);
        assert!(validate(&w).is_ok());
        for text in [
            String::new(),
            " \n\t".into(),
            "a".repeat(MAX_QUEUED_MESSAGE_UNITS + 1),
            over_in_units,
        ] {
            let mut w = workspace();
            w.sessions[0].queued_message = Some(text);
            assert!(matches!(
                store.0.save_workspace(&w),
                Err(PersistError::InvalidWorkspace(_))
            ));
        }
        assert!(!store.0.dir().join(WORKSPACE_FILE).exists());

        // A file written by hand with a message over the limit is not loaded either.
        fs::create_dir_all(store.0.dir()).unwrap();
        let long = "a".repeat(MAX_QUEUED_MESSAGE_UNITS + 1);
        let file = format!(
            r#"{{"version":1,"sessions":[{{"key":"{KEY}","profileId":"claude","cwd":"c",
                "title":"t","order":0,"queuedMessage":"{long}"}}]}}"#
        );
        fs::write(store.0.dir().join(WORKSPACE_FILE), file).unwrap();
        assert_eq!(store.0.load_workspace(), None);
    }

    /// A recap at its longest: a task of characters that JSON may escape as surrogate pairs.
    fn longest_recap() -> SavedRecap {
        SavedRecap {
            task: Some(RecapTask::Shown {
                text: "\u{1F680}".repeat(crate::session_recap::MAX_RECAP_TASK_CHARS),
            }),
            question: Some(OpenQuestion::Permission),
            tests: Some(SavedTestRun {
                tool: TestTool::Nextest,
                verdict: TestVerdict::Failed,
                failed: 1_000_000_000,
                passed: Some(1_000_000_000),
                at: (1 << 53) - 1,
            }),
        }
    }

    /// The structures of `workspace.json` as Hangar 0.20 and before read them (copied from the
    /// commit before ADR 0042), with `deny_unknown_fields`: a field this version adds to the
    /// file would make such a Hangar start empty and overwrite the file.
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    #[allow(dead_code)]
    struct Legacy020Workspace {
        version: u32,
        sessions: Vec<Legacy020Session>,
        #[serde(default)]
        active_key: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    #[allow(dead_code)]
    struct Legacy020Session {
        key: String,
        profile_id: String,
        cwd: PathBuf,
        title: String,
        order: u32,
        #[serde(default)]
        color: Option<String>,
        #[serde(default)]
        emoji: Option<String>,
        #[serde(default)]
        worktree: Option<serde_json::Value>,
        #[serde(default)]
        cli_session_id: Option<String>,
        #[serde(default)]
        sub_agent: Option<String>,
        #[serde(default)]
        queued_message: Option<String>,
        #[serde(default)]
        queued_start_at: Option<u64>,
        #[serde(default)]
        model: Option<serde_json::Value>,
        #[serde(default)]
        recap: Option<serde_json::Value>,
    }

    fn marked_workspace() -> Workspace {
        let mut w = workspace();
        w.sessions[0].pinned = true;
        w.sessions[0].icon = Some("rocket".into());
        w.sessions[1].icon = Some("bolt-2".into());
        w
    }

    #[test]
    fn workspace_json_stays_readable_for_hangar_0_20_whatever_the_marks() {
        let store = TempStore::new("ws-legacy");
        // Every optional field filled, so the nested parts are written too.
        let mut w = marked_workspace();
        let full = &mut w.sessions[0];
        full.color = Some("#1a2b3c".into());
        full.emoji = Some("\u{1F680}".into());
        full.worktree = Some(sample_worktree());
        full.cli_session_id = Some(KEY2.into());
        full.sub_agent = Some("backend".into());
        full.queued_message = Some("go on".into());
        full.queued_start_at = Some(1_800_000_120_000);
        full.model = Some(crate::start_model::StartModel {
            source: crate::start_model::ModelSource::Ollama,
            id: "qwen3:8b".into(),
            effort: None,
        });
        full.recap = Some(SavedRecap {
            task: None,
            question: Some(OpenQuestion::Permission),
            tests: None,
        });
        store.0.save_workspace(&w).unwrap();
        let bytes = fs::read(store.0.dir().join(WORKSPACE_FILE)).unwrap();
        let legacy: Legacy020Workspace = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(legacy.sessions.len(), 2);
        // The nested types are unchanged since 0.20; their own strict reading must pass as well.
        let nested = &legacy.sessions[0];
        serde_json::from_value::<Worktree>(nested.worktree.clone().unwrap()).unwrap();
        serde_json::from_value::<crate::start_model::StartModel>(nested.model.clone().unwrap())
            .unwrap();
        // No new name at any depth.
        let text = String::from_utf8(bytes).unwrap();
        assert!(!text.contains("pinned") && !text.contains("icon"));
        assert_eq!(store.0.load_workspace(), Some(w));
    }

    #[test]
    fn a_companion_file_that_cannot_be_written_never_costs_the_sessions() {
        let store = TempStore::new("ws-marks-unwritable");
        // A folder in the companion's place makes every write of it fail.
        fs::create_dir_all(store.0.dir().join(MARKS_FILE).join("blocker")).unwrap();
        let w = marked_workspace();
        assert!(matches!(
            store.0.save_workspace(&w),
            Err(PersistError::Io { .. })
        ));
        let loaded = store.0.load_workspace().unwrap();
        assert_eq!(loaded.sessions.len(), 2);
        assert!(loaded
            .sessions
            .iter()
            .all(|s| !s.pinned && s.icon.is_none()));
    }

    #[test]
    fn pins_and_icons_round_trip_through_the_companion_file() {
        let store = TempStore::new("ws-marks");
        let w = marked_workspace();
        store.0.save_workspace(&w).unwrap();
        let marks: serde_json::Value =
            serde_json::from_slice(&fs::read(store.0.dir().join(MARKS_FILE)).unwrap()).unwrap();
        assert_eq!(marks[KEY]["pinned"], true);
        assert_eq!(marks[KEY]["icon"], "rocket");
        assert!(marks[KEY2].get("pinned").is_none());
        assert_eq!(store.0.load_workspace(), Some(w));
    }

    #[test]
    fn without_a_usable_companion_file_the_sessions_load_unmarked() {
        let store = TempStore::new("ws-marks-broken");
        store.0.save_workspace(&marked_workspace()).unwrap();
        let unmarked = {
            let mut w = marked_workspace();
            for s in &mut w.sessions {
                s.pinned = false;
                s.icon = None;
            }
            w
        };
        let marks = store.0.dir().join(MARKS_FILE);
        for broken in [&b"{ not json"[..], b"[1, 2]", b"\xff\xfe", b""] {
            fs::write(&marks, broken).unwrap();
            assert_eq!(store.0.load_workspace(), Some(unmarked.clone()));
        }
        fs::remove_file(&marks).unwrap();
        assert_eq!(store.0.load_workspace(), Some(unmarked));
    }

    #[test]
    fn a_bad_mark_costs_only_itself() {
        let store = TempStore::new("ws-marks-lenient");
        store.0.save_workspace(&workspace()).unwrap();
        let marks = serde_json::json!({
            KEY: {"pinned": "yes", "icon": "Not An Id"},
            (KEY2.to_uppercase()): {"pinned": true, "icon": "bolt"},
            "not-a-key": {"pinned": true},
        });
        fs::write(store.0.dir().join(MARKS_FILE), marks.to_string()).unwrap();
        let loaded = store.0.load_workspace().unwrap();
        assert!(!loaded.sessions[0].pinned && loaded.sessions[0].icon.is_none());
        assert!(loaded.sessions[1].pinned);
        assert_eq!(loaded.sessions[1].icon.as_deref(), Some("bolt"));
    }

    #[test]
    fn marks_of_sessions_that_are_gone_fall_away() {
        let store = TempStore::new("ws-marks-orphans");
        store.0.save_workspace(&marked_workspace()).unwrap();
        let mut smaller = marked_workspace();
        smaller.sessions.remove(0);
        smaller.active_key = Some(KEY2.into());
        store.0.save_workspace(&smaller).unwrap();
        let marks: serde_json::Value =
            serde_json::from_slice(&fs::read(store.0.dir().join(MARKS_FILE)).unwrap()).unwrap();
        assert!(marks.get(KEY).is_none());
        assert_eq!(marks[KEY2]["icon"], "bolt-2");
        // A mark left behind for a key the workspace lacks is not carried into it.
        let mut stale = marks.as_object().unwrap().clone();
        stale.insert(KEY.into(), serde_json::json!({"pinned": true}));
        fs::write(
            store.0.dir().join(MARKS_FILE),
            serde_json::Value::Object(stale).to_string(),
        )
        .unwrap();
        assert_eq!(store.0.load_workspace(), Some(smaller));
    }

    #[test]
    fn an_old_workspace_with_a_companion_file_gets_its_marks_back() {
        let store = TempStore::new("ws-marks-old");
        // As Hangar 0.20 wrote it: no marks in the file.
        let old = serde_json::json!({
            "version": 1,
            "sessions": [
                {"key": KEY, "profileId": "claude", "cwd": "p", "title": "t", "order": 0},
                {"key": KEY2, "profileId": "claude", "cwd": "p", "title": "t", "order": 1},
            ],
        });
        fs::write(store.0.dir().join(WORKSPACE_FILE), old.to_string()).unwrap();
        let loaded = store.0.load_workspace().unwrap();
        assert!(loaded
            .sessions
            .iter()
            .all(|s| !s.pinned && s.icon.is_none()));
        let marks = serde_json::json!({KEY2: {"pinned": true, "icon": "star"}});
        fs::write(store.0.dir().join(MARKS_FILE), marks.to_string()).unwrap();
        let loaded = store.0.load_workspace().unwrap();
        assert!(!loaded.sessions[0].pinned);
        assert!(loaded.sessions[1].pinned);
        assert_eq!(loaded.sessions[1].icon.as_deref(), Some("star"));
    }

    #[test]
    fn unknown_fields_of_a_later_version_are_tolerated() {
        let store = TempStore::new("ws-future");
        let future = serde_json::json!({
            "version": 1, "future": 1,
            "sessions": [{"key": KEY, "profileId": "claude", "cwd": "p", "title": "t",
                          "order": 0, "later": true}],
        });
        fs::write(store.0.dir().join(WORKSPACE_FILE), future.to_string()).unwrap();
        assert_eq!(store.0.load_workspace().unwrap().sessions.len(), 1);
    }

    #[test]
    fn an_icon_built_by_hand_must_be_an_id() {
        let mut w = workspace();
        w.sessions[0].icon = Some("../x".into());
        assert!(validate(&w).is_err());
        w.sessions[0].icon = Some("a".repeat(MAX_ICON_BYTES + 1));
        assert!(validate(&w).is_err());
        w.sessions[0].icon = Some("bolt-2".into());
        assert!(validate(&w).is_ok());
    }

    #[test]
    fn recaps_round_trip_and_stay_out_when_absent() {
        let store = TempStore::new("ws-recap");
        let mut w = workspace();
        w.sessions[0].recap = Some(longest_recap());
        store.0.save_workspace(&w).unwrap();
        let json: serde_json::Value =
            serde_json::from_slice(&fs::read(store.0.dir().join(WORKSPACE_FILE)).unwrap()).unwrap();
        assert_eq!(json["sessions"][0]["recap"]["question"], "permission");
        assert!(json["sessions"][1].get("recap").is_none());
        assert_eq!(store.0.load_workspace(), Some(w));
    }

    #[test]
    fn a_broken_recap_costs_only_itself_on_loading() {
        let store = TempStore::new("ws-recap-broken");
        let json = format!(
            r#"{{"version":1,"sessions":[{{"key":"{KEY}","profileId":"claude","cwd":"C:\\x",
            "title":"t","order":0,"recap":{{"question":"question","tests":{{"tool":"mocha"}}}}}},
            {{"key":"{KEY2}","profileId":"claude","cwd":"C:\\x","title":"t","order":1,
            "recap":{{"tests":{{"tool":"go","verdict":"passed","failed":3,"at":1}}}}}}]}}"#
        );
        fs::write(store.0.dir().join(WORKSPACE_FILE), json).unwrap();
        let loaded = store.0.load_workspace().unwrap();
        assert_eq!(loaded.sessions.len(), 2);
        assert_eq!(
            loaded.sessions[0].recap,
            Some(SavedRecap {
                task: None,
                question: Some(OpenQuestion::Question),
                tests: None,
            })
        );
        assert_eq!(loaded.sessions[1].recap, None);
    }

    #[test]
    fn a_recap_built_by_hand_is_saved_only_in_its_stored_form() {
        let store = TempStore::new("ws-recap-invalid");
        let mut w = workspace();
        w.sessions[0].recap = Some(SavedRecap {
            task: Some(RecapTask::Shown { text: "  ".into() }),
            question: None,
            tests: None,
        });
        assert!(matches!(
            store.0.save_workspace(&w),
            Err(PersistError::InvalidWorkspace(_))
        ));
    }

    #[test]
    fn the_largest_valid_workspace_fits_the_file_limit() {
        // Control characters are escaped to six bytes each, the worst case for the file size.
        let text = "\u{1}".repeat(MAX_QUEUED_MESSAGE_UNITS);
        let sessions = (0..MAX_SESSIONS)
            .map(|i| {
                let mut s = session(&format!("00000000-0000-4000-8000-{i:012x}"), i as u32);
                s.queued_message = Some(format!("x{}", &text[1..]));
                s.recap = Some(longest_recap());
                s
            })
            .collect();
        let w = Workspace {
            version: WORKSPACE_VERSION,
            sessions,
            active_key: None,
        };
        assert!(validate(&w).is_ok());
        assert!(serde_json::to_vec_pretty(&w).unwrap().len() <= MAX_WORKSPACE_BYTES);
    }

    #[test]
    fn invalid_markers_are_not_saved() {
        let store = TempStore::new("ws-markers-invalid");
        let mut cases = Vec::new();
        for color in ["", "red", "#12345", "#1234567", "#12345g", "123456#"] {
            let mut w = workspace();
            w.sessions[0].color = Some(color.into());
            cases.push(w);
        }
        for emoji in ["", "\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}", "a\nb"] {
            let mut w = workspace();
            w.sessions[0].emoji = Some(emoji.into());
            cases.push(w);
        }
        let good = sample_worktree();
        let variants = [
            Worktree {
                branch: "hangar/other-1a2b3c".into(),
                ..good.clone()
            },
            Worktree {
                branch: " ".into(),
                ..good.clone()
            },
            Worktree {
                path: "".into(),
                ..good.clone()
            },
            Worktree {
                repo_root: "".into(),
                ..good.clone()
            },
            Worktree {
                repo_root: good.repo_root.join("elsewhere"),
                ..good
            },
        ];
        for worktree in variants {
            let mut w = workspace();
            w.sessions[0].worktree = Some(worktree);
            cases.push(w);
        }
        for w in cases {
            assert!(
                matches!(
                    store.0.save_workspace(&w),
                    Err(PersistError::InvalidWorkspace(_))
                ),
                "{w:?}"
            );
        }
        // Exactly 16 bytes is allowed.
        let mut w = workspace();
        w.sessions[0].emoji = Some("\u{1F600}\u{1F600}\u{1F600}\u{1F600}".into());
        store.0.save_workspace(&w).unwrap();
    }

    #[test]
    fn workspace_keys_tell_missing_from_unreadable() {
        let store = TempStore::new("ws-keys");
        assert_eq!(store.0.workspace_keys(), Some(Default::default()));
        fs::create_dir_all(store.0.dir()).unwrap();
        let path = store.0.dir().join(WORKSPACE_FILE);
        fs::write(&path, "{").unwrap();
        assert_eq!(store.0.workspace_keys(), None);
        let key = "0F8FAD5B-D9CB-469F-A165-70867728950E";
        fs::write(
            &path,
            format!(
                r#"{{"version":1,"sessions":[{{"key":"{key}","profileId":"a","cwd":"c","title":"t","order":0}}]}}"#
            ),
        )
        .unwrap();
        assert_eq!(
            store.0.workspace_keys(),
            Some(std::collections::BTreeSet::from([key.to_ascii_lowercase()]))
        );
    }

    #[test]
    fn broken_file_means_no_workspace() {
        let store = TempStore::new("ws-broken");
        fs::create_dir_all(store.0.dir()).unwrap();
        let path = store.0.dir().join(WORKSPACE_FILE);
        for content in [
            "",
            "{",
            "not json",
            r#"{"version":2,"sessions":[]}"#,
            r#"{"version":1,"sessions":[{"key":"x","profileId":"a","cwd":"c","title":"t","order":0}]}"#,
        ] {
            fs::write(&path, content).unwrap();
            assert_eq!(store.0.load_workspace(), None, "{content:?}");
        }
        fs::write(&path, r#"{"version":1,"sessions":[]}"#).unwrap();
        assert_eq!(
            store.0.load_workspace(),
            Some(Workspace {
                version: 1,
                sessions: Vec::new(),
                active_key: None
            })
        );
    }

    #[test]
    fn scrollback_save_load_delete() {
        let store = TempStore::new("sb");
        assert_eq!(store.0.load_scrollback(KEY).unwrap(), None);
        let text = "PS C:\\> echo äöü 😀\r\n\x1b[31mred\x1b[0m\r\n";
        store.0.save_scrollback(KEY, text).unwrap();
        assert_eq!(store.0.load_scrollback(KEY).unwrap().as_deref(), Some(text));
        // An upper-case key hits the same file.
        assert_eq!(
            store
                .0
                .load_scrollback(&KEY.to_uppercase())
                .unwrap()
                .as_deref(),
            Some(text)
        );
        store.0.save_scrollback(KEY, "new").unwrap();
        assert_eq!(
            store.0.load_scrollback(KEY).unwrap().as_deref(),
            Some("new")
        );
        store.0.delete_scrollback(KEY).unwrap();
        assert_eq!(store.0.load_scrollback(KEY).unwrap(), None);
        // Deleting twice is not an error.
        store.0.delete_scrollback(KEY).unwrap();
    }

    #[test]
    fn scrollback_key_and_size_are_checked() {
        let store = TempStore::new("sb-limits");
        for bad in ["../workspace", "..", "a/b", ""] {
            assert!(matches!(
                store.0.save_scrollback(bad, "x"),
                Err(PersistError::InvalidKey)
            ));
            assert!(matches!(
                store.0.load_scrollback(bad),
                Err(PersistError::InvalidKey)
            ));
            assert!(matches!(
                store.0.delete_scrollback(bad),
                Err(PersistError::InvalidKey)
            ));
        }
        let max = "x".repeat(MAX_SCROLLBACK_BYTES);
        store.0.save_scrollback(KEY, &max).unwrap();
        assert_eq!(
            store.0.load_scrollback(KEY).unwrap().map(|s| s.len()),
            Some(MAX_SCROLLBACK_BYTES)
        );
        let too_big = "x".repeat(MAX_SCROLLBACK_BYTES + 1);
        assert!(matches!(
            store.0.save_scrollback(KEY, &too_big),
            Err(PersistError::TooLarge { .. })
        ));
        // The old state survives the rejection.
        assert_eq!(
            store.0.load_scrollback(KEY).unwrap().map(|s| s.len()),
            Some(MAX_SCROLLBACK_BYTES)
        );
        // Files enlarged from outside or broken files are ignored, not loaded.
        let path = store.0.scrollback_path(KEY).unwrap();
        fs::write(&path, &too_big).unwrap();
        assert_eq!(store.0.load_scrollback(KEY).unwrap(), None);
        fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(store.0.load_scrollback(KEY).unwrap(), None);
    }

    #[test]
    fn clear_scrollbacks_deletes_only_own_files() {
        let store = TempStore::new("sb-clear");
        store.0.clear_scrollbacks().unwrap();
        store.0.save_scrollback(KEY, "a").unwrap();
        store.0.save_scrollback(KEY2, "b").unwrap();
        let dir = store.0.dir().join(SCROLLBACK_DIR);
        fs::write(dir.join(format!(".{KEY}.txt.1.2.tmp")), "rest").unwrap();
        fs::write(dir.join("foreign.txt"), "stays").unwrap();
        store.0.save_workspace(&workspace()).unwrap();
        store.0.clear_scrollbacks().unwrap();
        let names: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, ["foreign.txt"]);
        // The workspace stays.
        assert!(store.0.load_workspace().is_some());
    }

    /// Keys an agent printed do not reach the disk: every shape the secret guard knows is masked
    /// in place, the terminal sequences around it and the rest of the text stay as they were.
    #[test]
    fn printed_keys_are_masked_before_the_scrollback_is_saved() {
        let store = TempStore::new("sb-masked");
        let (hits, _) = crate::secret_scan::tests::vectors();
        for vector in hits {
            let text = format!(
                "\x1b[32m$ cat .env\x1b[0m\r\n{}\r\nhangar-test-marker",
                vector.text
            );
            store.0.save_scrollback(KEY, &text).unwrap();
            let on_disk = fs::read_to_string(store.0.scrollback_path(KEY).unwrap()).unwrap();
            assert_eq!(on_disk.len(), text.len(), "{}", vector.name);
            assert!(
                crate::secret_scan::scan(&on_disk).is_empty(),
                "{}",
                vector.name
            );
            assert!(on_disk.starts_with("\x1b[32m$ cat .env\x1b[0m\r\n"));
            assert!(on_disk.ends_with("\r\nhangar-test-marker"));
            assert_eq!(
                store.0.load_scrollback(KEY).unwrap().as_deref(),
                Some(on_disk.as_str())
            );
        }
        // Text without a key is stored byte for byte.
        let (_, misses) = crate::secret_scan::tests::vectors();
        for vector in misses {
            store.0.save_scrollback(KEY, &vector.text).unwrap();
            assert_eq!(
                store.0.load_scrollback(KEY).unwrap().as_deref(),
                Some(vector.text.as_str()),
                "{}",
                vector.name
            );
        }
    }

    #[test]
    fn errors_contain_no_content() {
        let secret = "sk-secret-key";
        let too_big = format!("{secret}{}", "x".repeat(MAX_SCROLLBACK_BYTES));
        let store = TempStore::new("sb-secret");
        let error = store.0.save_scrollback(KEY, &too_big).unwrap_err();
        assert!(!error.to_string().contains(secret));
        let json = serde_json::to_string(&error).unwrap();
        assert!(!json.contains(secret));
    }

    #[cfg(unix)]
    #[test]
    fn unix_permissions_only_for_owner() {
        use std::os::unix::fs::PermissionsExt;
        let store = TempStore::new("sb-mode");
        store.0.save_scrollback(KEY, "x").unwrap();
        store.0.save_workspace(&workspace()).unwrap();
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&store.0.scrollback_path(KEY).unwrap()), 0o600);
        assert_eq!(mode(&store.0.dir().join(WORKSPACE_FILE)), 0o600);
        assert_eq!(mode(&store.0.dir().join(SCROLLBACK_DIR)), 0o700);
    }

    #[test]
    fn a_new_file_never_replaces_another_and_leaves_nothing_behind() {
        let store = TempStore::new("atomic-new");
        fs::create_dir_all(store.0.dir()).unwrap();
        let path = store.0.dir().join("vault.json");
        write_atomic_new(&path, b"first").unwrap();
        let error = write_atomic_new(&path, b"second").unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&path).unwrap(), b"first");
        assert_eq!(fs::read_dir(store.0.dir()).unwrap().count(), 1);
    }

    #[test]
    fn concurrent_saves_leave_a_whole_file() {
        let store = TempStore::new("sb-race");
        let threads: Vec<_> = (0..8)
            .map(|i| {
                let store = store.0.clone();
                std::thread::spawn(move || {
                    let text = i.to_string().repeat(10_000);
                    for _ in 0..5 {
                        // On Windows rename may fail while another thread is replacing the target
                        // at that moment; the previous complete state then remains.
                        let _ = store.save_scrollback(KEY, &text);
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let text = store.0.load_scrollback(KEY).unwrap().unwrap();
        assert_eq!(text.len(), 10_000);
        let first = text.chars().next().unwrap();
        assert!(text.chars().all(|c| c == first));
    }
}
