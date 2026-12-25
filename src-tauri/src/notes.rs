//! Notes per working folder (ADR 0004).
//!
//! Notes belong to a session's working folder, not to the session itself; on top of that there
//! is the General area without a folder. They are stored as real `.md` files in the app data
//! folder, never in the project:
//!
//! ```text
//! notes/
//!   general/                   the General area, without a folder
//!   <32 hex from SHA-256>/     per working folder, key from the normalized path
//!     folder.json              original path, title, order and stable IDs
//!     <title>.md               the notes, readable in Explorer as well
//!     .trash/                  deleted notes (moved, not deleted)
//!       trash.json             ID, title and time of each deleted note, for restoring
//! ```
//!
//! A note's ID is stored only in `folder.json`, so the file name can follow the title.
//! If a file is missing, its entry is dropped; a `.md` file added from outside is adopted with
//! an ID derived from its scope and name ([`stable_id`], the same one Hangar Note derives).
//! Contents are never logged. Permissions as for scrollback (persist.rs).
//!
//! **Shared with Hangar Note** (ADR 0025, contract "notes-shared 1"). Hangar Note reads and
//! writes the same folders at the same time. Every operation that may write a scope holds its
//! scope lock (`notes_lock.rs`) from reading `folder.json` and `trash.json` until it wrote them;
//! files are replaced atomically (temporary file `.<name>.<pid>.<n>.tmp` with `<name>` cut to its
//! first 64 bytes, never listed, then a
//! rename tried again while the other app holds the target open); a note is overwritten only at
//! the version the editor read ([`NotesStore::write_note_checked`]). Fields Hangar does not know
//! are kept when it writes an index back. An index Hangar cannot use (another version, not
//! JSON-shaped as expected, too large, not a regular file) is never rewritten: the scope is then
//! read from its files and every change is refused. Only a file that is not JSON at all is set
//! aside as before (`folder.json.broken-<millis>`). Scope folders, the trash and note files are
//! never followed through a symbolic link or junction.

use std::collections::HashSet;
use std::fs;
use std::io::{self, Read as _};
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize, Serializer};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::lock;
use crate::notes_lock::{
    is_version, version_of, LockError, OwnWrites, ScopeLock, LOCK_TIMEOUT, RENAME_BUDGET,
};
use crate::persist::{
    create_private_dir, create_private_file, normalize_key, open_regular, read_limited,
    rename_no_replace, rename_no_replace_retrying, write_atomic_retrying,
};

/// Fields of an index entry Hangar does not know, kept as they are when it writes the index back.
type Extra = serde_json::Map<String, serde_json::Value>;

pub const NOTES_DIR: &str = "notes";
pub const GENERAL_KEY: &str = "general";
const META_FILE: &str = "folder.json";
pub const TRASH_DIR: &str = ".trash";
/// Folder names before the English localization; [`NotesStore::migrate_legacy_layout`] moves them.
const LEGACY_GENERAL_KEY: &str = "allgemein";
const LEGACY_TRASH_DIR: &str = ".papierkorb";
const META_VERSION: u32 = 1;
pub const MAX_NOTE_BYTES: usize = 1024 * 1024;
const MAX_META_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_TITLE_CHARS: usize = 200;
/// Short enough that even deep profile paths on Windows stay below 260 characters.
const MAX_STEM_CHARS: usize = 80;
/// A stem in UTF-8 bytes at most: with ` (n).md` and the trash's `<millis>-` prefix a name stays
/// within [`MAX_NAME_BYTES`].
const MAX_STEM_BYTES: usize = 200;
/// A file name in UTF-8 bytes at most, as Hangar Note accepts it in an index (contract
/// "notes-shared 1"); most file systems allow 255 as well.
const MAX_NAME_BYTES: usize = 255;
const FALLBACK_STEM: &str = "Note";
const TRASH_META_FILE: &str = "trash.json";
const TRASH_META_VERSION: u32 = 1;
/// At most this many notes in one scope's `folder.json` and records in its `trash.json`, as
/// Hangar Note holds them (ADR 0025, "Reading the shared folder"): files beyond it are not
/// adopted, and a new note, a restore or a delete into a full index is refused before anything
/// moves.
const MAX_SCOPE_NOTES: usize = 5000;
/// At most this many entries of one folder listing are looked at before sorting, so a folder
/// flooded with files cannot make a sync unbounded; Hangar Note's limit, so both adopt the same.
const MAX_DIR_ENTRIES: usize = 4 * MAX_SCOPE_NOTES;
/// At most this many scope folders are listed, searched and migrated, as in Hangar Note; the
/// rest are left out. General always counts; the others are the first by name among the
/// [`MAX_DIR_ENTRIES`] entries the listing looked at.
const MAX_SCOPES: usize = 1000;
/// Bytes kept free in an index on top of the estimates of [`entry_bytes`]: the brackets of a
/// list that was empty, and a ` (n)` suffix a free name may add to a trash file.
const INDEX_SLACK: usize = 32;
/// A temporary file of an atomic write older than this is left over from a crash (of either app)
/// and is removed when its scope is opened for writing.
const STALE_TEMP: std::time::Duration = std::time::Duration::from_secs(10 * 60);
/// At most this many hits per search; title hits first, then the newest notes.
pub const MAX_SEARCH_RESULTS: usize = 50;
/// IDs one reorder may name, checked before any is read: no folder holds that many notes, and
/// every ID is compared with every note.
pub const MAX_REORDER_IDS: usize = 10_000;
pub const MAX_QUERY_CHARS: usize = 200;
/// A search reads at most this many note files, so a huge notes folder cannot stall it.
const MAX_SEARCH_FILES: usize = 5000;
/// A search reads at most this many bytes of note content in total.
const MAX_SEARCH_BYTES: usize = 64 * 1024 * 1024;
/// Characters of context before a hit in the excerpt.
const EXCERPT_CONTEXT: usize = 60;
const EXCERPT_MAX_CHARS: usize = 160;
const FORBIDDEN_CHARS: &str = "<>:\"/\\|?*";

/// Argument `folder` of all note commands: `{ "path": "C:\\..." }` or `{ "path": null }` for
/// the General area.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoteFolder {
    #[serde(default)]
    pub path: Option<PathBuf>,
    /// The project's shared notes in the repository (project_notes.rs, ADR 0006) instead of
    /// the private ones of this folder.
    #[serde(default)]
    pub shared: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub folder_key: String,
    /// `null` for the General area.
    pub path: Option<PathBuf>,
    pub note_count: usize,
    /// Unix time in milliseconds of the newest note; `null` without notes.
    pub updated_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInfo {
    pub id: String,
    pub title: String,
    /// Unix time in milliseconds (modification time of the file).
    pub updated_at: Option<u64>,
    pub order: u32,
    /// A shared team note sealed with a key older than the team's newest one: written by
    /// someone who held that key, possibly after leaving the team (ADR 0006, "Old keys").
    /// Never set for private notes; left out of the JSON when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub old_key: bool,
}

/// A hit of [`NotesStore::search`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub folder_key: String,
    /// The scope's working folder, `null` for the General area.
    pub path: Option<PathBuf>,
    pub id: String,
    pub title: String,
    /// Text around the first hit in the content (whitespace collapsed), or the start of the
    /// content when only the title matches.
    pub excerpt: String,
    pub updated_at: Option<u64>,
    /// A shared note of the project (then `path` is the repository's main worktree).
    pub shared: bool,
}

/// A deleted note in the scope's trash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashInfo {
    pub id: String,
    pub title: String,
    /// Unix time in milliseconds of the deletion.
    pub deleted_at: Option<u64>,
}

/// A note's text with the version it was read at ([`crate::notes_lock::version_of`]); `None`
/// for stores without versions (the shared project notes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteText {
    pub content: String,
    pub version: Option<String>,
}

/// The answer of a checked save.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NoteWrite {
    /// Written (or already on disk as given); `version` is the file's version now.
    Saved { version: Option<String> },
    /// The file is no longer at the version the editor read: nothing was written. `version` is
    /// the version on disk, `None` when the note is gone (deleted elsewhere).
    Changed { version: Option<String> },
    /// Shared project notes only (ADR 0036, contract "shared-vault 1"): the file was no longer at
    /// the version the editor read, so the text was saved as a new note `id` titled `title`, at
    /// `version`, next to the other version, which stays as it is.
    Copied {
        id: String,
        title: String,
        version: Option<String>,
    },
}

/// The answer of a checked rename.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NoteRename {
    /// Renamed (or already so named); `version` is the file's version now, `None` for notes whose
    /// title is not in their file (the private notes).
    Renamed { version: Option<String> },
    /// A shared note's file changed since the editor read it: nothing was renamed.
    Changed,
}

/// The answer of a checked delete.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NoteDelete {
    Deleted,
    /// The file changed since the editor read it: it stays where it is.
    Changed,
}

// The index structures accept fields they do not know and keep them (`extra`): Hangar Note may
// add some, and Hangar must not drop them when it writes the index back.

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashMeta {
    version: u32,
    items: Vec<TrashEntry>,
    #[serde(flatten)]
    extra: Extra,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashEntry {
    id: String,
    title: String,
    /// File name inside `.trash/`.
    file: String,
    deleted_at: Option<u64>,
    #[serde(flatten)]
    extra: Extra,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FolderMeta {
    version: u32,
    path: Option<PathBuf>,
    notes: Vec<NoteEntry>,
    #[serde(flatten)]
    extra: Extra,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteEntry {
    id: String,
    title: String,
    /// Only the file name, without folder.
    file: String,
    order: u32,
    #[serde(flatten)]
    extra: Extra,
}

/// What reading an index file (`folder.json`, `trash.json`) found.
#[derive(Debug)]
enum IndexRead<T> {
    Missing,
    Usable(T),
    /// Not JSON at all (a cut or garbled file): set aside and rebuilt from the files.
    Broken,
    /// JSON of another version or shape, too large, a link or unreadable: left exactly as it
    /// is, and the scope is not written while it stays so.
    Unusable,
}

impl<T> IndexRead<T> {
    fn usable(self) -> Option<T> {
        match self {
            Self::Usable(value) => Some(value),
            _ => None,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum NotesError {
    #[error("Invalid title: {0}")]
    InvalidTitle(&'static str),
    #[error("Invalid note ID: expected a UUID")]
    InvalidId,
    #[error("Note not found")]
    UnknownNote,
    #[error("Invalid folder: {0}")]
    InvalidFolder(&'static str),
    #[error("Note too large: {size} bytes, at most {max} allowed")]
    TooLarge { size: usize, max: usize },
    #[error("The note file is not UTF-8 text")]
    NotText,
    #[error("Invalid search: {0}")]
    InvalidQuery(&'static str),
    #[error(transparent)]
    Export(#[from] crate::export::ExportError),
    #[error("File {path} cannot be read or written: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error(transparent)]
    Shared(#[from] crate::project_notes::ProjectNotesError),
    // Coded (`[code] `) so the window shows these in its own words (backendError.ts).
    #[error(
        "[notes_busy] The notes are busy in another program (Hangar Note); try again in a moment"
    )]
    Busy,
    #[error(
        "[notes_index_unusable] This folder's notes index has a format Hangar cannot change; it is left as it is"
    )]
    IndexUnusable,
    /// The scope or its trash holds [`MAX_SCOPE_NOTES`] already, or its index would grow larger
    /// than both apps read back ([`MAX_META_BYTES`]): nothing was moved or written.
    #[error(
        "[notes_index_full] This folder holds as many notes as it can ({0}); delete some first"
    )]
    IndexFull(&'static str),
    #[error("Invalid note version")]
    InvalidVersion,
    #[error(
        "[notes_lock_not_regular] The notes folder holds a lock entry that is not a regular file"
    )]
    LockNotRegular,
}

impl NotesError {
    fn of_lock(path: &Path, error: LockError) -> Self {
        match error {
            LockError::Busy => Self::Busy,
            LockError::NotRegular => Self::LockNotRegular,
            LockError::Io(source) => Self::Io {
                path: path.to_path_buf(),
                source,
            },
        }
    }
}

/// The window gets no path: a note's file name is its title, and the folder names the person.
/// It gets the kind of file instead; the log keeps the full text.
impl Serialize for NotesError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Io { path, source } => serializer.serialize_str(&format!(
                "{} cannot be read or written: {source}",
                file_kind(path)
            )),
            other => serializer.serialize_str(&other.to_string()),
        }
    }
}

/// What a path in the notes folder is, for an error the window shows.
fn file_kind(path: &Path) -> &'static str {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if name == META_FILE {
        "The notes index"
    } else if name == TRASH_META_FILE {
        "The trash index"
    } else if name == crate::notes_lock::LOCK_FILE {
        "The notes lock"
    } else if is_markdown(&name) {
        "The note file"
    } else {
        "A file in the notes folder"
    }
}

fn io_error(path: &Path) -> impl FnOnce(io::Error) -> NotesError + '_ {
    move |source| NotesError::Io {
        path: path.to_path_buf(),
        source,
    }
}

/// Path in comparison form: separators unified, `.` and doubled separators removed, no
/// trailing separator, `\\?\C:\` like `C:\`. On Windows also lowercased, because NTFS is
/// case-insensitive by default and dialogs, shells and user input
/// spell the same folder differently. `..` stays as is (no resolving without the
/// file system, symbolic links would make it wrong), and nothing is canonicalized either, because
/// the folder may be missing or sit on a slow network drive.
pub fn normalize_path(path: &Path) -> String {
    let windows = cfg!(windows);
    let separator = if windows { "\\" } else { "/" };
    let mut prefix = String::new();
    let mut rooted = false;
    let mut parts: Vec<String> = Vec::new();
    for component in path.components() {
        match component {
            Component::Prefix(p) => {
                prefix = match p.kind() {
                    Prefix::Disk(d) | Prefix::VerbatimDisk(d) => format!("{}:", char::from(d)),
                    Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => format!(
                        "\\\\{}\\{}",
                        server.to_string_lossy(),
                        share.to_string_lossy()
                    ),
                    _ => p.as_os_str().to_string_lossy().into_owned(),
                }
            }
            Component::RootDir => rooted = true,
            Component::CurDir => {}
            Component::ParentDir => parts.push("..".into()),
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
        }
    }
    let mut text = prefix;
    if rooted {
        text.push_str(separator);
    }
    text.push_str(&parts.join(separator));
    if windows {
        text.to_lowercase()
    } else {
        text
    }
}

/// Folder key: `general` or 32 hex digits (128 bits) from SHA-256 of the normalized
/// path. Stable across versions and machines, without path parts in the folder name.
pub fn folder_key(folder: &NoteFolder) -> Result<String, NotesError> {
    let Some(path) = &folder.path else {
        return Ok(GENERAL_KEY.to_owned());
    };
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return Err(NotesError::InvalidFolder("path must be absolute"));
    }
    let digest = Sha256::digest(normalize_path(path).as_bytes());
    Ok(digest.iter().take(16).map(|b| format!("{b:02x}")).collect())
}

pub fn is_folder_key(name: &str) -> bool {
    name == GENERAL_KEY || (name.len() == 32 && name.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// The scope folder names under `root`: General first if present, then the other keys sorted,
/// at most [`MAX_SCOPES`] in all, from at most [`MAX_DIR_ENTRIES`] entries of the listing, so a
/// root flooded with folders cannot make a listing unbounded. The same rule as Hangar Note's
/// `scope_keys`. Names only; callers still check that each one is a plain folder.
fn scope_keys(root: &Path) -> io::Result<Vec<String>> {
    scope_keys_capped(root, MAX_DIR_ENTRIES, MAX_SCOPES)
}

fn scope_keys_capped(
    root: &Path,
    max_entries: usize,
    max_scopes: usize,
) -> io::Result<Vec<String>> {
    let mut keys: Vec<String> = fs::read_dir(root)?
        .take(max_entries)
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|key| key != GENERAL_KEY && is_folder_key(key))
        .collect();
    keys.sort();
    // Looked up by name, so a flooded listing never pushes the General area out.
    if fs::symlink_metadata(root.join(GENERAL_KEY)).is_ok() {
        keys.insert(0, GENERAL_KEY.to_owned());
    }
    keys.truncate(max_scopes);
    Ok(keys)
}

/// Check and clean up a display title: invisible characters ([`crate::text::without_invisible`],
/// the direction marks among them, while emoji sequences and Persian or Indic spelling keep their
/// joiners) and outer whitespace are dropped, as they could reorder or hide what the list shows.
/// A control character inside, the line and paragraph separators U+2028 and U+2029 among them
/// ([`crate::text::is_title_control`]), refuses it. Hangar Note's rule, which titles read from
/// the shared folder go through as well ([`normalize_titles`]), so both apps show the same title.
pub fn validate_title(title: &str) -> Result<String, NotesError> {
    validate_title_wiped(title).map(|title| title.as_str().to_owned())
}

/// [`validate_title`] for a title that is a secret (a shared note's, ADR 0036): every copy it
/// makes is wiped when dropped, the result included.
pub fn validate_title_wiped(title: &str) -> Result<Zeroizing<String>, NotesError> {
    let visible = Zeroizing::new(crate::text::without_invisible(title));
    let title = visible.trim();
    if title.is_empty() {
        return Err(NotesError::InvalidTitle("must not be empty"));
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(NotesError::InvalidTitle("too long"));
    }
    if title.chars().any(crate::text::is_title_control) {
        return Err(NotesError::InvalidTitle("contains control characters"));
    }
    Ok(Zeroizing::new(title.to_owned()))
}

/// File name (without `.md`) from a title, safe on all platforms: no path parts and no
/// forbidden characters, no dot or space at the end (Windows strips them), no
/// dot at the start (hidden, and `.trash` stays unambiguous), no reserved
/// device names, limited length.
pub fn file_stem(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if crate::text::is_title_control(c) || FORBIDDEN_CHARS.contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(MAX_STEM_CHARS)
        .collect();
    let cleaned = cut_bytes(&cleaned, MAX_STEM_BYTES);
    let mut stem = cleaned.trim_start().trim_end_matches(['.', ' ']).to_owned();
    if stem.starts_with('.') {
        stem.insert(0, '_');
    }
    if stem.is_empty() {
        return FALLBACK_STEM.to_owned();
    }
    if crate::text::is_reserved_on_windows(&stem) {
        stem.insert(0, '_');
    }
    stem
}

/// A plain `.md` file name: a single path component, no folder, no `..`. Metadata on disk
/// (`folder.json`, `trash.json`) is a file like any other; an entry naming anything else must
/// never make the store read, rename or write outside its folder.
///
/// These are the entry rules both apps share (contract "notes-shared 1"): Hangar Note drops an
/// entry that breaks one, so Hangar never writes such a name and never adopts such a file. No
/// character Windows refuses (`:` names an NTFS stream), no control character, no leading dot
/// (hidden, and the temporary files of atomic writes), no device name, at most
/// [`MAX_NAME_BYTES`] bytes.
fn plain_markdown_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    let single = matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(part)), None) if part == name
    );
    single
        && name.len() <= MAX_NAME_BYTES
        && !name.starts_with('.')
        && !name
            .chars()
            .any(|c| c.is_control() || FORBIDDEN_CHARS.contains(c))
        && !crate::text::is_reserved_on_windows(name)
        && is_markdown(name)
}

/// An entry already in an index of Hangar's: one plain `.md` name in the folder, no character
/// Windows refuses, no control character. Looser than [`plain_markdown_name`] only for names
/// written before the shared rules (a dotfile adopted then, a long title in four-byte characters),
/// so such a note stays listed in Hangar; renaming it gives it a name both apps accept.
fn trusted_entry_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    let single = matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(part)), None) if part == name
    );
    single
        && !name
            .chars()
            .any(|c| c.is_control() || FORBIDDEN_CHARS.contains(c))
        && is_markdown(name)
}

/// The longest start of `text` of at most `max` UTF-8 bytes, cut on a character.
fn cut_bytes(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// The name a note's file gets in the trash: `<millis>-<file>`, its stem shortened where needed
/// so the name stays within [`MAX_NAME_BYTES`].
fn trash_file_name(stamp: u64, file: &str) -> String {
    let prefix = format!("{stamp}-");
    let path = Path::new(file);
    let stem = path
        .file_stem()
        .map_or_else(|| file.to_owned(), |s| s.to_string_lossy().into_owned());
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    // Room for the prefix, the extension and a ` (nn)` that `free_name` may add.
    let room = MAX_NAME_BYTES.saturating_sub(prefix.len() + ext.len() + 8);
    format!(
        "{prefix}{}{ext}",
        cut_bytes(&stem, room).trim_end_matches(['.', ' '])
    )
}

/// Reads at most `max` bytes from an open file instead of trusting a size read earlier.
/// `Ok(None)`: the file is larger than `max`. Only regular files, and no link at the last
/// component: a FIFO or device named like a note could block or never end, and a link in a
/// shared notes folder could lead to any file of the user ([`crate::persist::open_regular`]).
fn read_capped(path: &Path, max: usize) -> io::Result<Option<Vec<u8>>> {
    crate::persist::read_regular_capped(path, max)
}

fn is_markdown(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("md"))
}

fn millis(time: SystemTime) -> Option<u64> {
    time.duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
}

fn modified(path: &Path) -> Option<u64> {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(millis)
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn check_id(id: &str) -> Result<String, NotesError> {
    normalize_key(id).map_err(|_| NotesError::InvalidId)
}

/// The ID of an adopted file (one without an entry): the same for the same scope and file name,
/// so a note keeps its ID while its index cannot be written, and Hangar and Hangar Note adopting
/// the same file at the same time give it the same ID. A UUID v4 in form (version 4, RFC 4122
/// variant). Derived exactly as Hangar Note's `stable_id`.
fn stable_id(scope: &str, file: &str) -> String {
    let digest = Sha256::digest(format!("{scope}\n{}", file.to_lowercase()).as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    uuid::Builder::from_random_bytes(bytes)
        .into_uuid()
        .to_string()
}

/// [`stable_id`], or the next of a fixed sequence when an entry already holds it.
fn free_stable_id(scope: &str, file: &str, taken: &HashSet<String>) -> String {
    let first = stable_id(scope, file);
    if !taken.contains(&first) {
        return first;
    }
    (1u32..)
        .map(|n| stable_id(scope, &format!("{file}\n{n}")))
        .find(|id| !taken.contains(id))
        .unwrap_or_else(new_id)
}

/// A regular file at `path`, not followed through a link.
fn is_plain_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file())
}

/// A real folder at `path`: a symbolic link or junction (`is_symlink` covers both on Windows)
/// counts as none, so the store never reads or writes through one out of the notes folder.
fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_dir())
}

/// Anything at `path`, a dangling link included.
fn entry_exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// Hashed in front of the first bytes of a file above [`MAX_NOTE_BYTES`], so its version never
/// equals the version of any note that can be read.
const TOO_LARGE_DOMAIN: &[u8] = b"hangar note too large
";

/// The version of the file at `path` now; `None` when it is gone. A link or another
/// non-regular entry is an error. Reads at most [`MAX_NOTE_BYTES`] + 1 bytes: a larger file gets
/// a version of its own that no read of a note ever hands out (a read of it fails as too large),
/// so a save with the editor's version is refused as changed.
fn file_version(path: &Path) -> io::Result<Option<String>> {
    let file = match open_regular(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let limit = u64::try_from(MAX_NOTE_BYTES)
        .unwrap_or(u64::MAX)
        .saturating_add(1);
    let mut bytes = Vec::new();
    file.take(limit).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_NOTE_BYTES {
        let mut marked = TOO_LARGE_DOMAIN.to_vec();
        marked.extend_from_slice(&bytes);
        return Ok(Some(version_of(&marked)));
    }
    Ok(Some(version_of(&bytes)))
}

/// How many entries an index may hold and how large it may be written: [`MAX_SCOPE_NOTES`] and
/// [`MAX_META_BYTES`], smaller in tests.
#[derive(Debug, Clone, Copy)]
struct Limits {
    notes: usize,
    index_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            notes: MAX_SCOPE_NOTES,
            index_bytes: MAX_META_BYTES,
        }
    }
}

/// The JSON of an index file as it is written, refused when it is larger than both apps read
/// back ([`MAX_META_BYTES`]): written, it would lock the scope out of every change from the next
/// read on. Nothing is written then.
fn index_json<T: Serialize>(path: &Path, value: &T, max: usize) -> Result<Vec<u8>, NotesError> {
    let json = serde_json::to_vec_pretty(value)
        .map_err(|e| io_error(path)(io::Error::new(io::ErrorKind::InvalidData, e)))?;
    if json.len() > max {
        eprintln!(
            "hangar: not writing {}: {} bytes, larger than the read limit",
            path.display(),
            json.len()
        );
        return Err(NotesError::IndexFull("larger than the read limit"));
    }
    Ok(json)
}

/// The bytes of `value` written pretty, as [`index_json`] writes it.
fn pretty_len<T: Serialize>(value: &T) -> usize {
    serde_json::to_vec_pretty(value).map_or(usize::MAX, |json| json.len())
}

/// An upper bound of the bytes `entry` adds to its index written pretty: the entry on its own,
/// each of its lines indented four more (it sits two levels deep), and the separator. One entry
/// is serialized, never the whole index again, so adopting n files stays linear.
fn entry_bytes<T: Serialize>(entry: &T) -> usize {
    serde_json::to_vec_pretty(entry).map_or(usize::MAX, |json| {
        let lines = json.iter().filter(|b| **b == b'\n').count() + 1;
        json.len() + 4 * lines + 2
    })
}

/// An entry of `folder.json` or a record of `trash.json`, for [`unique_entries`] and
/// [`normalize_titles`].
trait IndexEntry {
    fn id(&self) -> &str;
    fn file(&self) -> &str;
    fn title_mut(&mut self) -> &mut String;
    /// The title the entry's file would be adopted with, for an unusable own title.
    fn title_from_file(&self) -> String;
}

impl IndexEntry for NoteEntry {
    fn id(&self) -> &str {
        &self.id
    }
    fn file(&self) -> &str {
        &self.file
    }
    fn title_mut(&mut self) -> &mut String {
        &mut self.title
    }
    fn title_from_file(&self) -> String {
        adopted_title(&self.file)
    }
}

impl IndexEntry for TrashEntry {
    fn id(&self) -> &str {
        &self.id
    }
    fn file(&self) -> &str {
        &self.file
    }
    fn title_mut(&mut self) -> &mut String {
        &mut self.title
    }
    fn title_from_file(&self) -> String {
        trash_title(&self.file).0
    }
}

/// The title of a note file adopted without an entry: its stem cleaned up like a typed title,
/// else [`FALLBACK_STEM`].
fn adopted_title(file: &str) -> String {
    let stem = Path::new(file)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    validate_title(&stem).unwrap_or_else(|_| FALLBACK_STEM.to_owned())
}

/// Drops every entry with the ID or the file (compared without case, as Windows and macOS do) of
/// an earlier one: two entries for one note would give it two editors. The first wins, as in
/// Hangar Note. The number dropped is logged against `path` once, never their content.
fn unique_entries<T: IndexEntry>(path: &Path, entries: &mut Vec<T>) {
    let before = entries.len();
    let mut ids: HashSet<String> = HashSet::new();
    let mut files: HashSet<String> = HashSet::new();
    entries.retain(|entry| {
        let new_id = !ids.contains(entry.id());
        let new_file = !files.contains(&entry.file().to_lowercase());
        if new_id && new_file {
            ids.insert(entry.id().to_owned());
            files.insert(entry.file().to_lowercase());
        }
        new_id && new_file
    });
    if entries.len() < before {
        let cause = format!("{} duplicate entries skipped", before - entries.len());
        log_once(path, "duplicates", &cause);
    }
}

/// Replaces every title of `entries` that [`validate_title`] changes or refuses by the title
/// cleaned up, else the one its file name gives ([`IndexEntry::title_from_file`]). In memory only:
/// reading alone never rewrites an index, the next change writes the cleaned titles. The entry
/// keeps its ID, so the note keeps its color and sticky place in Hangar Note.
fn normalize_titles<T: IndexEntry>(path: &Path, entries: &mut [T]) {
    let mut changed = 0usize;
    for entry in entries.iter_mut() {
        let shown = validate_title(entry.title_mut()).unwrap_or_else(|_| entry.title_from_file());
        if shown != *entry.title_mut() {
            *entry.title_mut() = shown;
            changed += 1;
        }
    }
    if changed > 0 {
        log_once(
            path,
            "titles",
            &format!("{changed} unusable titles replaced"),
        );
    }
}

/// Logs a finding about an index file once per file, `kind` of finding and process: the index is
/// read on every list, and the same finding would otherwise fill the log every second. Never a
/// title. Returns whether it logged.
fn log_once(index: &Path, kind: &'static str, cause: &str) -> bool {
    static LOGGED: Mutex<Option<HashSet<(PathBuf, &'static str)>>> = Mutex::new(None);
    let mut logged = lock(&LOGGED);
    let first = logged
        .get_or_insert_with(HashSet::new)
        .insert((index.to_path_buf(), kind));
    if first {
        eprintln!("hangar: {}: {cause}", index.display());
    }
    first
}

/// Storage of all notes. The scope lock keeps every operation on a scope apart, Hangar's own
/// threads as well as Hangar Note (each open handle locks on its own), so waiting for one scope
/// never holds up another. `guard` only keeps the read-only overviews and the startup migration
/// apart. It is independent of the session lock.
#[derive(Debug, Clone)]
pub struct NotesStore {
    root: PathBuf,
    guard: Arc<Mutex<()>>,
    own: OwnWrites,
    limits: Limits,
}

/// An opened scope. While it lives, the scope lock is held.
struct Folder {
    key: String,
    dir: PathBuf,
    meta: FolderMeta,
    /// `false` while the scope's `folder.json` is [`IndexRead::Unusable`]: nothing is written.
    writable: bool,
    own: OwnWrites,
    limits: Limits,
    _lock: ScopeLock,
}

impl Folder {
    fn entry(&self, id: &str) -> Result<&NoteEntry, NotesError> {
        let id = check_id(id)?;
        self.meta
            .notes
            .iter()
            .find(|n| n.id == id)
            .ok_or(NotesError::UnknownNote)
    }

    fn file(&self, entry: &NoteEntry) -> PathBuf {
        self.dir.join(&entry.file)
    }

    /// Free file name for `title`; `except` is the note's own name when renaming.
    fn free_file_name(&self, title: &str, except: Option<&str>) -> String {
        let stem = file_stem(title);
        let taken: HashSet<String> = self
            .meta
            .notes
            .iter()
            .map(|n| n.file.to_lowercase())
            .filter(|f| except.is_none_or(|e| e.to_lowercase() != *f))
            .collect();
        let is_free = |name: &str| {
            let lower = name.to_lowercase();
            if except.is_some_and(|e| e.to_lowercase() == lower) {
                return true;
            }
            !taken.contains(&lower) && !entry_exists(&self.dir.join(name))
        };
        let mut candidate = format!("{stem}.md");
        let mut n = 2;
        while !is_free(&candidate) {
            candidate = format!("{stem} ({n}).md");
            n += 1;
        }
        candidate
    }

    fn next_order(&self) -> u32 {
        self.meta
            .notes
            .iter()
            .map(|n| n.order.saturating_add(1))
            .max()
            .unwrap_or(0)
    }

    fn save(&self) -> Result<(), NotesError> {
        let json = self.encode(&self.meta)?;
        self.write_index(&json)
    }

    /// The bytes `meta` is written as, refused while the index is unusable or when they would
    /// not fit its limit. A change that moves a file encodes first, so a refused index never
    /// leaves the file moved without its entry.
    fn encode(&self, meta: &FolderMeta) -> Result<Vec<u8>, NotesError> {
        if !self.writable {
            return Err(NotesError::IndexUnusable);
        }
        index_json(&self.dir.join(META_FILE), meta, self.limits.index_bytes)
    }

    fn write_index(&self, json: &[u8]) -> Result<(), NotesError> {
        write_file(&self.own, &self.dir.join(META_FILE), json)
    }

    /// Refuses a new entry once the scope holds [`MAX_SCOPE_NOTES`], before anything moves.
    fn check_room(&self) -> Result<(), NotesError> {
        if self.meta.notes.len() >= self.limits.notes {
            return Err(NotesError::IndexFull("too many notes"));
        }
        Ok(())
    }

    /// Fails before anything moves when the scope's index cannot be written back afterwards.
    fn check_writable(&self) -> Result<(), NotesError> {
        if self.writable {
            Ok(())
        } else {
            Err(NotesError::IndexUnusable)
        }
    }

    /// Sync with the folder: missing files are dropped, foreign `.md` files are added under their
    /// [`stable_id`] until the scope holds [`MAX_SCOPE_NOTES`] or its index would grow too large to
    /// write, as Hangar Note does. The files left out are the last by name among the
    /// [`MAX_DIR_ENTRIES`] entries looked at, logged once by number; they stay on disk untouched.
    fn sync(&mut self) -> Result<bool, NotesError> {
        let before = self.meta.notes.len();
        let dir = self.dir.clone();
        // A link named like a note is dropped like a missing file: it may lead out of the folder.
        self.meta
            .notes
            .retain(|n| is_plain_file(&dir.join(&n.file)));
        let mut changed = self.meta.notes.len() != before;
        let known: HashSet<String> = self
            .meta
            .notes
            .iter()
            .map(|n| n.file.to_lowercase())
            .collect();
        let mut found: Vec<String> = Vec::new();
        let listing = fs::read_dir(&self.dir).map_err(io_error(&self.dir))?;
        for entry in listing.take(MAX_DIR_ENTRIES) {
            let Ok(entry) = entry else { continue };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let is_file = entry.file_type().is_ok_and(|t| t.is_file());
            if is_file && plain_markdown_name(&name) && !known.contains(&name.to_lowercase()) {
                found.push(name);
            }
        }
        found.sort();
        let index = self.dir.join(META_FILE);
        let room = self.limits.notes.saturating_sub(self.meta.notes.len());
        if found.len() > room {
            log_index_full(&index, found.len() - room);
            found.truncate(room);
        }
        if found.is_empty() {
            return Ok(changed);
        }
        // Adopted only while the index written back stays below its limit, so the save after a
        // read never fails for size, and deleting a note can always shrink the scope again.
        let mut bytes = pretty_len(&self.meta);
        let mut ids: HashSet<String> = self.meta.notes.iter().map(|n| n.id.clone()).collect();
        let mut order = self.next_order();
        let total = found.len();
        for (adopted, name) in found.into_iter().enumerate() {
            let entry = NoteEntry {
                id: free_stable_id(&self.key, &name, &ids),
                title: adopted_title(&name),
                file: name,
                order,
                extra: Extra::new(),
            };
            let size = entry_bytes(&entry);
            if bytes.saturating_add(size).saturating_add(INDEX_SLACK) > self.limits.index_bytes {
                log_index_full(&index, total - adopted);
                break;
            }
            bytes += size;
            ids.insert(entry.id.clone());
            self.meta.notes.push(entry);
            order = order.saturating_add(1);
            changed = true;
        }
        Ok(changed)
    }
}

/// Writes `path` atomically, trying the final rename again while the other app holds the file
/// open, and remembers the write as Hangar's own for the watcher.
fn write_file(own: &OwnWrites, path: &Path, data: &[u8]) -> Result<(), NotesError> {
    write_atomic_retrying(path, data, RENAME_BUDGET).map_err(io_error(path))?;
    own.wrote(path);
    Ok(())
}

/// Moves `from` to `to`, which must not exist yet: a file the other app put there meanwhile is
/// never replaced, in one operation (`persist::rename_no_replace`). A change of case only (the
/// same file on Windows and macOS) renames the file itself.
fn move_file(own: &OwnWrites, from: &Path, to: &Path) -> Result<(), NotesError> {
    rename_no_replace_retrying(from, to, RENAME_BUDGET).map_err(io_error(to))?;
    own.removed(from);
    own.wrote(to);
    Ok(())
}

/// Logs that an index is full and `left_out` files were not adopted into it, once ([`log_once`]).
fn log_index_full(index: &Path, left_out: usize) {
    log_once(
        index,
        "full",
        &format!("full, {left_out} note files not adopted"),
    );
}

/// Moves an index that is not JSON at all aside as `<name>.broken-<millis>` (a counter keeps two
/// in one millisecond apart), never over a file already there.
fn set_aside(own: &OwnWrites, path: &Path) -> Result<(), NotesError> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stamp = millis(SystemTime::now()).unwrap_or(0);
    let mut last = None;
    for attempt in 0..100u32 {
        let suffix = if attempt == 0 {
            String::new()
        } else {
            format!("-{attempt}")
        };
        match move_file(
            own,
            path,
            &path.with_file_name(format!("{name}.broken-{stamp}{suffix}")),
        ) {
            Err(NotesError::Io { source, .. }) if source.kind() == io::ErrorKind::AlreadyExists => {
                last = Some(source);
            }
            other => return other,
        }
    }
    Err(io_error(path)(
        last.unwrap_or_else(|| io::ErrorKind::AlreadyExists.into()),
    ))
}

/// Removes temporary files of atomic writes (`.<name>.<pid>.<n>.tmp`, either app's) older than
/// [`STALE_TEMP`] from `dir`: a crash left them; a write in progress is seconds old at most. Only
/// plain files, never through a link; failures are ignored (the next opening tries again).
fn remove_stale_temps(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.take(MAX_DIR_ENTRIES).flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !is_temp_name(&name) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        let old = meta
            .modified()
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age > STALE_TEMP);
        if meta.file_type().is_file() && old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// `.<name>.<pid>.<n>.tmp`: the temporary name both apps write with, `<name>` the target's
/// whole name (written before the amendment of 2026-11-28) or its first 64 bytes
/// ([`crate::persist::atomic_temp_name`]); the pattern is the same.
fn is_temp_name(name: &str) -> bool {
    let Some(inner) = name.strip_prefix('.').and_then(|n| n.strip_suffix(".tmp")) else {
        return false;
    };
    let mut parts = inner.rsplitn(3, '.');
    let counter = parts.next().unwrap_or_default();
    let pid = parts.next().unwrap_or_default();
    let base = parts.next().unwrap_or_default();
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    !base.is_empty() && digits(pid) && digits(counter)
}

fn log_migration_error(path: &Path, error: &io::Error) {
    eprintln!(
        "hangar: notes in {} were not moved to the new folder names: {error}",
        path.display()
    );
}

/// `name` in `dir` if free, otherwise `stem (2).ext`, `stem (3).ext` and so on.
fn free_name(dir: &Path, name: &str) -> String {
    if !entry_exists(&dir.join(name)) {
        return name.to_owned();
    }
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .map_or_else(|| name.to_owned(), |s| s.to_string_lossy().into_owned());
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    (2u32..)
        .map(|n| format!("{stem} ({n}){ext}"))
        .find(|candidate| !entry_exists(&dir.join(candidate)))
        .unwrap_or_else(|| name.to_owned())
}

/// How often a move looks for another free name after the one it found was taken in between.
const MAX_MOVE_ATTEMPTS: usize = 16;

/// Moves `from` into `dir` under the name `pick` returns, never over a file that is already
/// there: a name found free can be taken before the rename, and `fs::rename` would replace that
/// file on Windows. On [`io::ErrorKind::AlreadyExists`] `pick` is asked again (it sees the new
/// file), at most [`MAX_MOVE_ATTEMPTS`] times. The same rule as Hangar Note's migration.
fn move_to_free_name(
    from: &Path,
    dir: &Path,
    mut pick: impl FnMut() -> String,
) -> io::Result<String> {
    for _ in 0..MAX_MOVE_ATTEMPTS {
        let name = pick();
        match rename_no_replace(from, &dir.join(&name)) {
            Ok(()) => return Ok(name),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "no free file name",
    ))
}

fn log_link(path: &Path) {
    eprintln!(
        "hangar: skipping a link in the notes folder: {}",
        path.display()
    );
}

/// A symbolic link or junction at `path` (`is_symlink` covers both on Windows), logged.
fn is_link(path: &Path) -> bool {
    let link = fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink());
    if link {
        log_link(path);
    }
    link
}

/// Whether `old` may be moved to `new` at all: `old` is a real folder and `new` is not a link.
/// A link on either side is skipped, so the migration never reads or writes through one.
fn movable(old: &Path, new: &Path) -> bool {
    !is_link(old) && is_real_dir(old) && !is_link(new)
}

fn lock_io(error: LockError) -> io::Error {
    match error {
        LockError::Io(error) => error,
        other => io::Error::other(other),
    }
}

/// Moves the entries of `old` into the existing folder `new` without overwriting anything.
/// Subfolders are merged the same way. Returns the moved files as (old name, new name). Names
/// that are not valid UTF-8, the names in `skip` and links stay in `old`.
fn merge_dir(old: &Path, new: &Path, skip: &[&str]) -> io::Result<Vec<(String, String)>> {
    let mut names: Vec<String> = fs::read_dir(old)?
        .take(MAX_DIR_ENTRIES)
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| !skip.contains(&n.as_str()))
        .collect();
    names.sort();
    let mut moved = Vec::new();
    for name in names {
        let from = old.join(&name);
        // Without following links: a link stays where it is, its target is never touched.
        let kind = fs::symlink_metadata(&from)?.file_type();
        if kind.is_symlink() {
            log_link(&from);
            continue;
        }
        if kind.is_dir() {
            move_dir(&from, &new.join(&name))?;
            continue;
        }
        let target = move_to_free_name(&from, new, || free_name(new, &name))?;
        moved.push((name, target));
    }
    Ok(moved)
}

/// Renames `old` to `new`, or merges it into `new` if that already exists. Missing `old` is
/// not an error. `old` is removed only once it is empty; `remove_dir` never deletes contents.
fn move_dir(old: &Path, new: &Path) -> io::Result<()> {
    if !movable(old, new) {
        return Ok(());
    }
    if !entry_exists(new) {
        return fs::rename(old, new);
    }
    merge_dir(old, new, &[])?;
    let _ = fs::remove_dir(old);
    Ok(())
}

/// Like [`move_dir`], but on a merge the entries of the old `folder.json` move along, so the
/// moved notes keep their IDs, titles and relative order. An unreadable old `folder.json`, or
/// an unreadable one in `new`, stays untouched; the moved `.md` files are then adopted with a
/// new ID on the next sync, as for files added from outside.
///
/// A merge reads and rewrites the new `folder.json`, so it runs under the scope lock of `new`
/// (contract "notes-shared 1"), taken before anything moves and held until the old index is
/// gone. When the lock cannot be had, its error is returned and nothing is changed; the next
/// start tries again.
fn migrate_general(old: &Path, new: &Path) -> io::Result<()> {
    if !movable(old, new) {
        return Ok(());
    }
    if !entry_exists(new) {
        return fs::rename(old, new);
    }
    let _lock = ScopeLock::acquire(new, LOCK_TIMEOUT).map_err(lock_io)?;
    let moved = merge_dir(old, new, &[META_FILE])?;
    let old_meta_path = old.join(META_FILE);
    let new_meta_path = new.join(META_FILE);
    let old_meta = NotesStore::read_meta(old).usable();
    let new_meta = match NotesStore::read_meta(new) {
        IndexRead::Missing => Some(FolderMeta {
            version: META_VERSION,
            path: None,
            notes: Vec::new(),
            extra: Extra::new(),
        }),
        read => read.usable(),
    };
    if let (Some(mut old_meta), Some(mut meta)) = (old_meta, new_meta) {
        let mut ids: HashSet<String> = meta.notes.iter().map(|n| n.id.clone()).collect();
        let mut order = meta
            .notes
            .iter()
            .map(|n| n.order.saturating_add(1))
            .max()
            .unwrap_or(0);
        old_meta.notes.sort_by_key(|n| n.order);
        for entry in old_meta.notes {
            let Some((_, file)) = moved.iter().find(|(from, _)| *from == entry.file) else {
                continue;
            };
            let id = if ids.insert(entry.id.clone()) {
                entry.id
            } else {
                let id = new_id();
                ids.insert(id.clone());
                id
            };
            meta.notes.push(NoteEntry {
                id,
                title: entry.title,
                file: file.clone(),
                order,
                extra: entry.extra,
            });
            order = order.saturating_add(1);
        }
        let json = index_json(&new_meta_path, &meta, MAX_META_BYTES)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        write_atomic_retrying(&new_meta_path, &json, RENAME_BUDGET)?;
        // Everything it described is now in the new folder.json.
        fs::remove_file(&old_meta_path)?;
    }
    let _ = fs::remove_dir(old);
    Ok(())
}

/// Search text: trimmed, not longer than [`MAX_QUERY_CHARS`], no control characters. `None`
/// for an empty query, which finds nothing.
pub fn validate_query(query: &str) -> Result<Option<String>, NotesError> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(None);
    }
    if query.chars().count() > MAX_QUERY_CHARS {
        return Err(NotesError::InvalidQuery("too long"));
    }
    if query.chars().any(char::is_control) {
        return Err(NotesError::InvalidQuery("contains control characters"));
    }
    Ok(Some(query.to_lowercase()))
}

/// Byte offset in `text` of the character at which `lower_pos` (an offset in
/// `text.to_lowercase()`) starts. Lowercasing can change byte lengths, so offsets differ.
fn original_offset(text: &str, lower_pos: usize) -> usize {
    let mut lowered = 0;
    for (index, c) in text.char_indices() {
        if lowered >= lower_pos {
            return index;
        }
        lowered += c.to_lowercase().map(char::len_utf8).sum::<usize>();
    }
    text.len()
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Up to [`EXCERPT_MAX_CHARS`] characters around the first match of `query_lower` in
/// `content`, whitespace collapsed; `…` marks a cut. Without a match the start of the content.
pub fn excerpt(content: &str, query_lower: &str) -> String {
    let lower = content.to_lowercase();
    let start = lower.find(query_lower).map_or(0, |pos| {
        let at = original_offset(content, pos);
        content[..at]
            .char_indices()
            .rev()
            .nth(EXCERPT_CONTEXT.saturating_sub(1))
            .map_or(0, |(index, _)| index)
    });
    let window: String = content[start..]
        .chars()
        .take(EXCERPT_MAX_CHARS * 2)
        .collect();
    let mut text: String = collapse_whitespace(&window)
        .chars()
        .take(EXCERPT_MAX_CHARS)
        .collect();
    let cut_end = content[start..].chars().count() > EXCERPT_MAX_CHARS
        && collapse_whitespace(&content[start..]).chars().count() > EXCERPT_MAX_CHARS;
    if cut_end {
        text.push('…');
    }
    if start > 0 && !content[..start].trim().is_empty() {
        text.insert(0, '…');
    }
    text
}

/// The private hits of [`NotesStore::search`] together with shared ones (`(title hit, hit)`), in
/// the same order: title hits first, then the newest, at most [`MAX_SEARCH_RESULTS`].
pub fn merge_hits(
    query: &str,
    private: Vec<SearchHit>,
    shared: Vec<(bool, SearchHit)>,
) -> Vec<SearchHit> {
    if shared.is_empty() {
        return private;
    }
    let query = validate_query(query).ok().flatten().unwrap_or_default();
    let mut hits: Vec<(bool, SearchHit)> = private
        .into_iter()
        .map(|hit| (hit.title.to_lowercase().contains(&query), hit))
        .chain(shared)
        .collect();
    hits.sort_by(|(a_title, a), (b_title, b)| {
        b_title
            .cmp(a_title)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    hits.into_iter()
        .take(MAX_SEARCH_RESULTS)
        .map(|(_, hit)| hit)
        .collect()
}

/// How an index that does not parse is treated: a file that is not JSON at all (cut short or
/// garbled) can only be set aside; valid JSON of another shape may be a newer format and is left
/// as it is.
fn index_error<T>(error: &serde_json::Error) -> IndexRead<T> {
    match error.classify() {
        serde_json::error::Category::Syntax | serde_json::error::Category::Eof => IndexRead::Broken,
        serde_json::error::Category::Data | serde_json::error::Category::Io => IndexRead::Unusable,
    }
}

/// Title of a trash file without a record: `<millis>-<file>.md` back to `<file>`.
fn trash_title(file: &str) -> (String, Option<u64>) {
    let stem = Path::new(file)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (stamp, rest) = match stem.split_once('-') {
        Some((digits, rest))
            if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) =>
        {
            (digits.parse().ok(), rest.to_owned())
        }
        _ => (None, stem.clone()),
    };
    let title = validate_title(&rest).unwrap_or_else(|_| FALLBACK_STEM.to_owned());
    (title, stamp)
}

impl NotesStore {
    /// `root` is the app data folder; the notes live below it in `notes/`.
    pub fn new(app_dir: &Path) -> Self {
        Self {
            root: app_dir.join(NOTES_DIR),
            guard: Arc::default(),
            own: OwnWrites::default(),
            limits: Limits::default(),
        }
    }

    /// The same store with smaller limits, so a test can fill a scope or an index.
    #[cfg(test)]
    fn with_limits(mut self, notes: usize, index_bytes: usize) -> Self {
        self.limits = Limits { notes, index_bytes };
        self
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// What Hangar itself just wrote in the notes folder, for the notes watcher.
    pub fn own_writes(&self) -> OwnWrites {
        self.own.clone()
    }

    fn read_meta(dir: &Path) -> IndexRead<FolderMeta> {
        let path = dir.join(META_FILE);
        let bytes = match read_limited(&path, MAX_META_BYTES) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return IndexRead::Missing,
            Err(reason) => {
                eprintln!("hangar: leaving {} as it is: {reason}", path.display());
                return IndexRead::Unusable;
            }
        };
        match serde_json::from_slice::<FolderMeta>(&bytes) {
            Ok(mut meta) if meta.version == META_VERSION => {
                // An entry pointing elsewhere is dropped; a plain `.md` file of the folder comes
                // back on the next sync under its stable ID. Then the rules both apps read by:
                // the first of two entries for one note wins, a title is cleaned up.
                meta.notes.retain(|n| {
                    trusted_entry_name(&n.file) && check_id(&n.id).is_ok_and(|id| id == n.id)
                });
                unique_entries(&path, &mut meta.notes);
                normalize_titles(&path, &mut meta.notes);
                IndexRead::Usable(meta)
            }
            Ok(_) => {
                eprintln!(
                    "hangar: {} has an unknown version; left as it is",
                    path.display()
                );
                IndexRead::Unusable
            }
            Err(error) => {
                eprintln!(
                    "hangar: {}: JSON error ({:?}) on line {}",
                    path.display(),
                    error.classify(),
                    error.line()
                );
                index_error(&error)
            }
        }
    }

    /// Opens the scope and holds its lock until the returned [`Folder`] drops. With `create` it
    /// is created; otherwise the result is `None` if it is missing (a link where the scope folder
    /// belongs counts as missing and is never followed). A `folder.json` that is not JSON at all
    /// is set aside and rebuilt from the files; an unusable one is left as it is and the scope
    /// is read from its files only.
    fn open(&self, folder: &NoteFolder, create: bool) -> Result<Option<Folder>, NotesError> {
        let key = folder_key(folder)?;
        let dir = self.root.join(&key);
        if !is_real_dir(&dir) {
            if !create {
                return Ok(None);
            }
            Self::ensure_scope_dir(&dir)?;
        }
        let lock = ScopeLock::acquire(&dir, LOCK_TIMEOUT)
            .map_err(|error| NotesError::of_lock(&dir.join(crate::notes_lock::LOCK_FILE), error))?;
        // Looked at again under the lock: the folder may have been swapped for a link meanwhile.
        if !is_real_dir(&dir) {
            return Err(NotesError::InvalidFolder("not a plain folder"));
        }
        let meta_path = dir.join(META_FILE);
        let empty = || FolderMeta {
            version: META_VERSION,
            path: folder.path.clone(),
            notes: Vec::new(),
            extra: Extra::new(),
        };
        let (meta, writable, mut changed) = match Self::read_meta(&dir) {
            IndexRead::Usable(meta) => (meta, true, false),
            IndexRead::Unusable => (empty(), false, false),
            IndexRead::Missing => (empty(), true, true),
            IndexRead::Broken => {
                set_aside(&self.own, &meta_path)?;
                (empty(), true, true)
            }
        };
        if writable {
            remove_stale_temps(&dir);
            // Never through a linked trash: its target lies outside the notes folder.
            let trash = dir.join(TRASH_DIR);
            if is_real_dir(&trash) {
                remove_stale_temps(&trash);
            }
        }
        let mut opened = Folder {
            key,
            dir,
            meta,
            writable,
            own: self.own.clone(),
            limits: self.limits,
            _lock: lock,
        };
        changed |= opened.sync()?;
        if changed && opened.writable {
            opened.save()?;
        }
        Ok(Some(opened))
    }

    fn opened(&self, folder: &NoteFolder) -> Result<Folder, NotesError> {
        self.open(folder, false)?.ok_or(NotesError::UnknownNote)
    }

    /// All scopes with notes; the General area always comes first, even without notes.
    pub fn list_folders(&self) -> Result<Vec<FolderInfo>, NotesError> {
        let _guard = lock(&self.guard);
        let mut general = FolderInfo {
            folder_key: GENERAL_KEY.to_owned(),
            path: None,
            note_count: 0,
            updated_at: None,
        };
        let mut others = Vec::new();
        let keys = match scope_keys(&self.root) {
            Ok(keys) => keys,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(vec![general]),
            Err(error) => return Err(io_error(&self.root)(error)),
        };
        for key in keys {
            let dir = self.root.join(&key);
            if !is_real_dir(&dir) {
                continue;
            }
            // Read only: an overview must not rewrite anything. Without a readable folder.json the
            // original path is unknown; the scope shows up as soon as it is opened again.
            let Some(meta) = Self::read_meta(&dir).usable() else {
                continue;
            };
            let files: Vec<PathBuf> = meta
                .notes
                .iter()
                .map(|n| dir.join(&n.file))
                .filter(|p| is_plain_file(p))
                .collect();
            let info = FolderInfo {
                folder_key: key.clone(),
                path: meta.path,
                note_count: files.len(),
                updated_at: files.iter().filter_map(|p| modified(p)).max(),
            };
            if key == GENERAL_KEY {
                general = FolderInfo { path: None, ..info };
            } else if info.note_count > 0 {
                others.push(info);
            }
        }
        others.sort_by_key(|info| std::cmp::Reverse(info.updated_at));
        let mut list = vec![general];
        list.extend(others);
        Ok(list)
    }

    pub fn list_notes(&self, folder: &NoteFolder) -> Result<Vec<NoteInfo>, NotesError> {
        let Some(opened) = self.open(folder, false)? else {
            return Ok(Vec::new());
        };
        let mut notes: Vec<NoteInfo> = opened
            .meta
            .notes
            .iter()
            .map(|n| NoteInfo {
                id: n.id.clone(),
                title: n.title.clone(),
                updated_at: modified(&opened.file(n)),
                order: n.order,
                old_key: false,
            })
            .collect();
        notes.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.title.cmp(&b.title)));
        Ok(notes)
    }

    pub fn read_note(&self, folder: &NoteFolder, id: &str) -> Result<String, NotesError> {
        self.read_note_versioned(folder, id)
            .map(|text| text.content)
    }

    /// The text of a note with its version, which the editor hands back on saving
    /// ([`Self::write_note_checked`]). Text and version come from the same bytes.
    pub fn read_note_versioned(
        &self,
        folder: &NoteFolder,
        id: &str,
    ) -> Result<NoteText, NotesError> {
        let opened = self.opened(folder)?;
        let path = opened.file(opened.entry(id)?);
        let Some(bytes) = read_capped(&path, MAX_NOTE_BYTES).map_err(io_error(&path))? else {
            // The size only names the problem; the content was never read past the limit.
            let size = fs::metadata(&path)
                .ok()
                .and_then(|m| usize::try_from(m.len()).ok())
                .unwrap_or(MAX_NOTE_BYTES + 1);
            return Err(NotesError::TooLarge {
                size,
                max: MAX_NOTE_BYTES,
            });
        };
        let version = version_of(&bytes);
        let content = String::from_utf8(bytes).map_err(|_| NotesError::NotText)?;
        Ok(NoteText {
            content,
            version: Some(version),
        })
    }

    /// Writes a note without a version check. Tests only: every write in the app either checks
    /// the version it read ([`Self::write_note_checked`]) or creates the note with its text under
    /// one lock ([`Self::create_note_with`]), so a save from Hangar Note is never overwritten.
    #[cfg(test)]
    pub fn write_note(
        &self,
        folder: &NoteFolder,
        id: &str,
        content: &str,
    ) -> Result<(), NotesError> {
        self.write_note_checked(folder, id, content, None)
            .map(|_| ())
    }

    /// Writes a note. With `expected` (the version the editor read) only while the file is still
    /// at that version: otherwise nothing is written and the answer is [`NoteWrite::Changed`]
    /// with the version on disk, or `None` when the note is gone. Comparing and writing happen
    /// under the scope lock, so Hangar Note cannot write in between when it takes the lock too.
    /// A text already on disk as given is not written again.
    pub fn write_note_checked(
        &self,
        folder: &NoteFolder,
        id: &str,
        content: &str,
        expected: Option<&str>,
    ) -> Result<NoteWrite, NotesError> {
        if content.len() > MAX_NOTE_BYTES {
            return Err(NotesError::TooLarge {
                size: content.len(),
                max: MAX_NOTE_BYTES,
            });
        }
        if expected.is_some_and(|version| !is_version(version)) {
            return Err(NotesError::InvalidVersion);
        }
        let gone = NoteWrite::Changed { version: None };
        let opened = match self.opened(folder) {
            Err(NotesError::UnknownNote) if expected.is_some() => return Ok(gone),
            other => other?,
        };
        let entry = match opened.entry(id) {
            Err(NotesError::UnknownNote) if expected.is_some() => return Ok(gone),
            other => other?,
        };
        opened.check_writable()?;
        let path = opened.file(entry);
        let version = version_of(content.as_bytes());
        if let Some(expected) = expected {
            match file_version(&path).map_err(io_error(&path))? {
                None => return Ok(gone),
                Some(current) if current == version => {
                    return Ok(NoteWrite::Saved {
                        version: Some(current),
                    })
                }
                Some(current) if current != expected => {
                    return Ok(NoteWrite::Changed {
                        version: Some(current),
                    })
                }
                Some(_) => {}
            }
        }
        write_file(&self.own, &path, content.as_bytes())?;
        Ok(NoteWrite::Saved {
            version: Some(version),
        })
    }

    /// Creates an empty note and returns its ID.
    pub fn create_note(&self, folder: &NoteFolder, title: &str) -> Result<String, NotesError> {
        self.create_note_with(folder, title, "")
    }

    /// Creates a note holding `body` and returns its ID. File, text and index entry are made
    /// under one scope lock, so Hangar Note cannot save into the new note before its text is in
    /// (a move once created the note and wrote the text in two lock phases).
    pub fn create_note_with(
        &self,
        folder: &NoteFolder,
        title: &str,
        body: &str,
    ) -> Result<String, NotesError> {
        if body.len() > MAX_NOTE_BYTES {
            return Err(NotesError::TooLarge {
                size: body.len(),
                max: MAX_NOTE_BYTES,
            });
        }
        let title = validate_title(title)?;
        let mut opened = self
            .open(folder, true)?
            .ok_or(NotesError::InvalidFolder("cannot be created"))?;
        opened.check_writable()?;
        opened.check_room()?;
        let file = opened.free_file_name(&title, None);
        let path = opened.dir.join(&file);
        // Created new, never over a file that appeared under this name meanwhile.
        create_private_file(&path).map_err(io_error(&path))?;
        self.own.wrote(&path);
        if !body.is_empty() {
            if let Err(error) = write_file(&self.own, &path, body.as_bytes()) {
                let _ = fs::remove_file(&path);
                return Err(error);
            }
        }
        let id = new_id();
        let order = opened.next_order();
        opened.meta.notes.push(NoteEntry {
            id: id.clone(),
            title,
            file,
            order,
            extra: Extra::new(),
        });
        if let Err(error) = opened.save() {
            // The file made above has no entry now; while it still holds only the text written
            // here nobody else wrote into it, so it goes again instead of showing up as an
            // adopted note.
            let untouched = fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file())
                && fs::read(&path).is_ok_and(|data| data == body.as_bytes());
            if untouched {
                let _ = fs::remove_file(&path);
            }
            return Err(error);
        }
        Ok(id)
    }

    /// New title; the file is renamed along with it, the ID stays.
    pub fn rename_note(
        &self,
        folder: &NoteFolder,
        id: &str,
        title: &str,
    ) -> Result<(), NotesError> {
        let title = validate_title(title)?;
        let mut opened = self.opened(folder)?;
        opened.check_writable()?;
        let entry = opened.entry(id)?.clone();
        let file = opened.free_file_name(&title, Some(&entry.file));
        let mut meta = opened.meta.clone();
        if let Some(note) = meta.notes.iter_mut().find(|n| n.id == entry.id) {
            note.title = title;
            note.file.clone_from(&file);
        }
        // Refused before the file moves, so a too large index never loses the note's entry.
        let json = opened.encode(&meta)?;
        if file != entry.file {
            move_file(
                &self.own,
                &opened.dir.join(&entry.file),
                &opened.dir.join(&file),
            )?;
        }
        opened.meta = meta;
        opened.write_index(&json)
    }

    /// Moves the file to `.trash/`; nothing is ever deleted for good.
    pub fn delete_note(&self, folder: &NoteFolder, id: &str) -> Result<(), NotesError> {
        self.delete_note_checked(folder, id, None).map(|_| ())
    }

    /// [`Self::delete_note`]; with `expected` only while the file is still at that version, so
    /// dropping an empty note never takes text Hangar Note wrote into it meanwhile.
    pub fn delete_note_checked(
        &self,
        folder: &NoteFolder,
        id: &str,
        expected: Option<&str>,
    ) -> Result<NoteDelete, NotesError> {
        if expected.is_some_and(|version| !is_version(version)) {
            return Err(NotesError::InvalidVersion);
        }
        let mut opened = self.opened(folder)?;
        opened.check_writable()?;
        let entry = opened.entry(id)?.clone();
        let from = opened.file(&entry);
        if let Some(expected) = expected {
            if file_version(&from).map_err(io_error(&from))?.as_deref() != Some(expected) {
                return Ok(NoteDelete::Changed);
            }
        }
        let trash = opened.dir.join(TRASH_DIR);
        Self::ensure_trash(&trash)?;
        let stamp = millis(SystemTime::now()).unwrap_or(0);
        let file = free_name(&trash, &trash_file_name(stamp, &entry.file));
        // Without the record the file is still adopted by `list_trash`, only under its stable ID.
        let record = TrashEntry {
            id: entry.id.clone(),
            title: entry.title.clone(),
            file: file.clone(),
            deleted_at: Some(stamp),
            extra: Extra::new(),
        };
        // Read under the scope lock `opened` holds and checked before anything moves: a record
        // the trash cannot take refuses the delete, so the note stays in its list instead of going
        // without a record. An unusable trash.json is left as it is; the note goes without one.
        let index = match Self::load_trash(&trash, &self.own) {
            Ok(Some(meta)) => {
                let bytes = pretty_len(&meta)
                    .saturating_add(entry_bytes(&record))
                    .saturating_add(INDEX_SLACK);
                if meta.items.len() >= self.limits.notes || bytes > self.limits.index_bytes {
                    return Err(NotesError::IndexFull("the trash is full"));
                }
                Some(meta)
            }
            Ok(None) => {
                eprintln!("hangar: trash record not saved: trash.json left as it is");
                None
            }
            Err(error) => {
                eprintln!("hangar: trash record not saved: {error}");
                None
            }
        };
        move_file(&self.own, &from, &trash.join(&file))?;
        opened.meta.notes.retain(|n| n.id != entry.id);
        opened.save()?;
        if let Some(mut meta) = index {
            meta.items.push(record);
            if let Err(error) = self.save_trash(&trash, &meta) {
                eprintln!("hangar: trash record not saved: {error}");
            }
        }
        Ok(NoteDelete::Deleted)
    }

    /// The scope's folder, created if needed; a link or a file in its place is refused. Existence
    /// comes first: asked the other way round, a folder another app creates in between counted as
    /// "exists, but was no folder a moment ago" and was refused.
    fn ensure_scope_dir(dir: &Path) -> Result<(), NotesError> {
        if entry_exists(dir) && !is_real_dir(dir) {
            return Err(NotesError::InvalidFolder("not a plain folder"));
        }
        create_private_dir(dir).map_err(io_error(dir))
    }

    /// The scope's trash folder, created if needed; a link in its place is refused.
    fn ensure_trash(trash: &Path) -> Result<(), NotesError> {
        if entry_exists(trash) && !is_real_dir(trash) {
            return Err(NotesError::InvalidFolder("the trash is not a plain folder"));
        }
        create_private_dir(trash).map_err(io_error(trash))
    }

    /// A record names a plain `.md` file inside `.trash/` and carries a valid ID. `trash.json` is
    /// a file on disk like any other: a record pointing elsewhere (`../x.md`) must never move a
    /// foreign file into the notes. A dropped record's file is adopted again by
    /// [`Self::synced_trash`] under its stable ID. The title is not checked here: an unusable one
    /// is replaced on reading ([`normalize_titles`]), so the record keeps its ID.
    fn trusted_entry(entry: &TrashEntry) -> bool {
        trusted_entry_name(&entry.file) && check_id(&entry.id).is_ok_and(|id| id == entry.id)
    }

    fn read_trash(trash: &Path) -> IndexRead<TrashMeta> {
        let path = trash.join(TRASH_META_FILE);
        let bytes = match read_limited(&path, MAX_META_BYTES) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return IndexRead::Missing,
            Err(reason) => {
                eprintln!("hangar: leaving {} as it is: {reason}", path.display());
                return IndexRead::Unusable;
            }
        };
        match serde_json::from_slice::<TrashMeta>(&bytes) {
            Ok(mut meta) if meta.version == TRASH_META_VERSION => {
                meta.items.retain(Self::trusted_entry);
                unique_entries(&path, &mut meta.items);
                normalize_titles(&path, &mut meta.items);
                IndexRead::Usable(meta)
            }
            Ok(_) => {
                eprintln!(
                    "hangar: {} has an unknown version; left as it is",
                    path.display()
                );
                IndexRead::Unusable
            }
            Err(error) => {
                eprintln!(
                    "hangar: {}: JSON error ({:?})",
                    path.display(),
                    error.classify()
                );
                index_error(&error)
            }
        }
    }

    /// The trash index to change, under the scope lock: a missing one is empty, one that is not
    /// JSON at all is set aside first. `None` while it is unusable: it is then left as it is.
    fn load_trash(trash: &Path, own: &OwnWrites) -> Result<Option<TrashMeta>, NotesError> {
        let empty = TrashMeta {
            version: TRASH_META_VERSION,
            items: Vec::new(),
            extra: Extra::new(),
        };
        match Self::read_trash(trash) {
            IndexRead::Usable(meta) => Ok(Some(meta)),
            IndexRead::Unusable => Ok(None),
            IndexRead::Missing => Ok(Some(empty)),
            IndexRead::Broken => {
                set_aside(own, &trash.join(TRASH_META_FILE))?;
                Ok(Some(empty))
            }
        }
    }

    fn save_trash(&self, trash: &Path, meta: &TrashMeta) -> Result<(), NotesError> {
        let path = trash.join(TRASH_META_FILE);
        let json = index_json(&path, meta, self.limits.index_bytes)?;
        write_file(&self.own, &path, &json)
    }

    /// The trash records matched with the files, under the scope lock: records without a file
    /// are dropped, `.md` files without a record (deleted before records existed, or by a store
    /// that could not write the record) are adopted under their stable ID, as in a scope only
    /// until the trash holds [`MAX_SCOPE_NOTES`] records or its index would grow too large to
    /// write. Saved when that changed something and the index is usable; the flag says whether
    /// it is.
    fn synced_trash(&self, key: &str, trash: &Path) -> Result<(TrashMeta, bool), NotesError> {
        let loaded = Self::load_trash(trash, &self.own)?;
        let writable = loaded.is_some();
        let mut meta = loaded.unwrap_or_else(|| TrashMeta {
            version: TRASH_META_VERSION,
            items: Vec::new(),
            extra: Extra::new(),
        });
        let before = meta.items.clone();
        meta.items
            .retain(|item| is_plain_file(&trash.join(&item.file)));
        let known: HashSet<String> = meta.items.iter().map(|i| i.file.to_lowercase()).collect();
        let mut found: Vec<String> = fs::read_dir(trash)
            .map_err(io_error(trash))?
            .take(MAX_DIR_ENTRIES)
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|name| plain_markdown_name(name) && !known.contains(&name.to_lowercase()))
            .collect();
        found.sort();
        let index = trash.join(TRASH_META_FILE);
        let room = self.limits.notes.saturating_sub(meta.items.len());
        if found.len() > room {
            log_index_full(&index, found.len() - room);
            found.truncate(room);
        }
        let scope = format!("{key}/{TRASH_DIR}");
        // The same byte budget as in a scope.
        let mut bytes = if found.is_empty() {
            0
        } else {
            pretty_len(&meta)
        };
        let mut ids: HashSet<String> = meta.items.iter().map(|item| item.id.clone()).collect();
        let total = found.len();
        for (adopted, file) in found.into_iter().enumerate() {
            let (title, stamp) = trash_title(&file);
            let deleted_at = stamp.or_else(|| modified(&trash.join(&file)));
            let item = TrashEntry {
                id: free_stable_id(&scope, &file, &ids),
                title,
                file,
                deleted_at,
                extra: Extra::new(),
            };
            let size = entry_bytes(&item);
            if bytes.saturating_add(size).saturating_add(INDEX_SLACK) > self.limits.index_bytes {
                log_index_full(&index, total - adopted);
                break;
            }
            bytes += size;
            ids.insert(item.id.clone());
            meta.items.push(item);
        }
        if writable && meta.items != before {
            self.save_trash(trash, &meta)?;
        }
        Ok((meta, writable))
    }

    /// Deleted notes of the scope, the most recently deleted first; `[]` without a trash.
    pub fn list_trash(&self, folder: &NoteFolder) -> Result<Vec<TrashInfo>, NotesError> {
        let key = folder_key(folder)?;
        let dir = self.root.join(&key);
        let trash = dir.join(TRASH_DIR);
        if !is_real_dir(&dir) || !is_real_dir(&trash) {
            return Ok(Vec::new());
        }
        let _lock = ScopeLock::acquire(&dir, LOCK_TIMEOUT)
            .map_err(|error| NotesError::of_lock(&dir.join(crate::notes_lock::LOCK_FILE), error))?;
        if !is_real_dir(&dir) || !is_real_dir(&trash) {
            return Ok(Vec::new());
        }
        let mut list: Vec<TrashInfo> = self
            .synced_trash(&key, &trash)?
            .0
            .items
            .into_iter()
            .map(|item| TrashInfo {
                id: item.id,
                title: item.title,
                deleted_at: item.deleted_at,
            })
            .collect();
        list.sort_by_key(|item| std::cmp::Reverse(item.deleted_at));
        Ok(list)
    }

    /// Moves a deleted note back to the end of the scope's list and returns its ID: the old
    /// one, unless a note with that ID exists again.
    pub fn restore_note(&self, folder: &NoteFolder, id: &str) -> Result<String, NotesError> {
        let id = check_id(id)?;
        let mut opened = self.opened(folder)?;
        opened.check_writable()?;
        let trash = opened.dir.join(TRASH_DIR);
        if !is_real_dir(&trash) {
            return Err(NotesError::UnknownNote);
        }
        opened.check_room()?;
        let (mut meta, trash_writable) = self.synced_trash(&opened.key, &trash)?;
        let index = meta
            .items
            .iter()
            .position(|item| item.id == id)
            .ok_or(NotesError::UnknownNote)?;
        let item = meta.items.remove(index);
        let file = opened.free_file_name(&item.title, None);
        let restored = if opened.meta.notes.iter().any(|n| n.id == item.id) {
            new_id()
        } else {
            item.id
        };
        let mut notes = opened.meta.clone();
        notes.notes.push(NoteEntry {
            id: restored.clone(),
            title: item.title,
            file: file.clone(),
            order: opened.next_order(),
            extra: Extra::new(),
        });
        // Refused before the file leaves the trash, so it keeps the note and its record.
        let json = opened.encode(&notes)?;
        move_file(&self.own, &trash.join(&item.file), &opened.dir.join(&file))?;
        opened.meta = notes;
        opened.write_index(&json)?;
        if trash_writable {
            self.save_trash(&trash, &meta)?;
        }
        Ok(restored)
    }

    /// Title and content of a note, for exporting it.
    pub fn note_for_export(
        &self,
        folder: &NoteFolder,
        id: &str,
    ) -> Result<(String, String), NotesError> {
        let content = self.read_note(folder, id)?;
        let opened = self.opened(folder)?;
        let title = opened.entry(id)?.title.clone();
        Ok((title, content))
    }

    /// Full path of the note's file, for showing it in the file manager.
    pub fn note_path(&self, folder: &NoteFolder, id: &str) -> Result<PathBuf, NotesError> {
        let opened = self.opened(folder)?;
        Ok(opened.file(opened.entry(id)?))
    }

    /// Selects the note's file in Explorer or Finder (Linux: opens its folder). The path comes
    /// from our own storage only; it starts as argv without a shell.
    pub fn reveal_note(&self, folder: &NoteFolder, id: &str) -> Result<(), NotesError> {
        let path = self.note_path(folder, id)?;
        crate::desktop::reveal(&path).map_err(io_error(&path))
    }

    /// Case-insensitive substring search in titles and contents of all scopes, read only (no
    /// folder is synced or rewritten). Files above [`MAX_NOTE_BYTES`] or not UTF-8 are skipped.
    /// Title hits come first, then by modification time, newest first.
    pub fn search(&self, query: &str) -> Result<Vec<SearchHit>, NotesError> {
        let Some(query) = validate_query(query)? else {
            return Ok(Vec::new());
        };
        // Only the metadata is read under the lock; the files are read afterwards, so a long
        // search never blocks saving a note.
        let scopes = {
            let _guard = lock(&self.guard);
            let keys = match scope_keys(&self.root) {
                Ok(keys) => keys,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(io_error(&self.root)(error)),
            };
            keys.into_iter()
                .filter_map(|key| {
                    let dir = self.root.join(&key);
                    if !is_real_dir(&dir) {
                        return None;
                    }
                    let meta = Self::read_meta(&dir).usable()?;
                    let path = if key == GENERAL_KEY { None } else { meta.path };
                    Some((key, dir, path, meta.notes))
                })
                .collect::<Vec<_>>()
        };
        let mut hits: Vec<(bool, SearchHit)> = Vec::new();
        let mut files = 0usize;
        let mut budget = MAX_SEARCH_BYTES;
        'scopes: for (key, dir, path, notes) in scopes {
            for note in notes {
                if files >= MAX_SEARCH_FILES || budget == 0 {
                    break 'scopes;
                }
                files += 1;
                let file = dir.join(&note.file);
                let Ok(Some(bytes)) = read_capped(&file, MAX_NOTE_BYTES.min(budget)) else {
                    continue;
                };
                budget -= bytes.len();
                let Ok(content) = String::from_utf8(bytes) else {
                    continue;
                };
                let in_title = note.title.to_lowercase().contains(&query);
                if !in_title && !content.to_lowercase().contains(&query) {
                    continue;
                }
                hits.push((
                    in_title,
                    SearchHit {
                        folder_key: key.clone(),
                        path: path.clone(),
                        id: note.id,
                        title: note.title,
                        excerpt: excerpt(&content, &query),
                        updated_at: modified(&file),
                        shared: false,
                    },
                ));
            }
        }
        hits.sort_by(|(a_title, a), (b_title, b)| {
            b_title
                .cmp(a_title)
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        });
        Ok(hits
            .into_iter()
            .take(MAX_SEARCH_RESULTS)
            .map(|(_, hit)| hit)
            .collect())
    }

    /// The given IDs move to the front in this order, all others keep their
    /// order behind them. Unknown IDs are an error.
    pub fn reorder_notes(&self, folder: &NoteFolder, ids: &[String]) -> Result<(), NotesError> {
        if ids.len() > MAX_REORDER_IDS {
            return Err(NotesError::UnknownNote);
        }
        let ids: Vec<String> = ids
            .iter()
            .map(|id| check_id(id))
            .collect::<Result<_, _>>()?;
        let mut opened = self.opened(folder)?;
        // More IDs than notes means repeats: the order names every note once at most.
        if ids.len() > opened.meta.notes.len()
            || ids
                .iter()
                .any(|id| opened.meta.notes.iter().all(|n| &n.id != id))
        {
            return Err(NotesError::UnknownNote);
        }
        let mut rest: Vec<&mut NoteEntry> = Vec::new();
        let mut position = 0u32;
        let mut ordered: Vec<(usize, &mut NoteEntry)> = Vec::new();
        for note in opened.meta.notes.iter_mut() {
            match ids.iter().position(|id| *id == note.id) {
                Some(index) => ordered.push((index, note)),
                None => rest.push(note),
            }
        }
        ordered.sort_by_key(|(index, _)| *index);
        rest.sort_by_key(|n| n.order);
        for note in ordered.into_iter().map(|(_, n)| n).chain(rest) {
            note.order = position;
            position += 1;
        }
        opened.save()
    }

    /// Folder of the scope (created if needed), for example to open it in the file manager.
    pub fn folder_dir(&self, folder: &NoteFolder) -> Result<PathBuf, NotesError> {
        let opened = self
            .open(folder, true)?
            .ok_or(NotesError::InvalidFolder("cannot be created"))?;
        Ok(opened.dir)
    }

    /// One-time move from the German folder names (`allgemein/`, `.papierkorb/`) to the
    /// current ones. Runs at startup and is idempotent. Every step is a rename within the notes
    /// folder, nothing is overwritten, and only folders that are empty afterwards are removed. If
    /// both names exist, the contents are merged; a file whose name is taken keeps both versions,
    /// the moved one gets a suffix (the file already there stays, because `folder.json` refers to
    /// it by name). Errors are logged and never stop the app: whatever could not be moved stays in
    /// the old folder.
    pub fn migrate_legacy_layout(&self) {
        let _guard = lock(&self.guard);
        let Ok(mut names) = scope_keys(&self.root) else {
            return;
        };
        names.push(LEGACY_GENERAL_KEY.to_owned());
        let dirs: Vec<(bool, PathBuf)> = names
            .into_iter()
            .map(|name| (name != LEGACY_GENERAL_KEY, self.root.join(name)))
            .filter(|(_, dir)| !is_link(dir) && is_real_dir(dir))
            .collect();
        // Trash first, so that merging the General area below already finds `.trash` on both sides.
        // A scope's trash moves under that scope's lock (contract "notes-shared 1"); a scope whose
        // lock cannot be had is skipped and tried again on the next start. The legacy General
        // folder is no scope of the contract: nobody but a migration writes there.
        for (is_scope, dir) in dirs {
            let old = dir.join(LEGACY_TRASH_DIR);
            if !entry_exists(&old) {
                continue;
            }
            let held = if is_scope {
                match ScopeLock::acquire(&dir, LOCK_TIMEOUT) {
                    Ok(held) => Some(held),
                    Err(error) => {
                        log_migration_error(&dir, &lock_io(error));
                        continue;
                    }
                }
            } else {
                None
            };
            if let Err(error) = move_dir(&old, &dir.join(TRASH_DIR)) {
                log_migration_error(&old, &error);
            }
            drop(held);
        }
        let old = self.root.join(LEGACY_GENERAL_KEY);
        if let Err(error) = migrate_general(&old, &self.root.join(GENERAL_KEY)) {
            log_migration_error(&old, &error);
        }
    }

    /// Opens the folder in the system's file manager. The path only ever comes from our own
    /// storage, never directly from the frontend; it starts as argv without a shell.
    pub fn reveal(&self, folder: &NoteFolder) -> Result<(), NotesError> {
        let dir = self.folder_dir(folder)?;
        crate::desktop::open_folder(&dir).map_err(io_error(&dir))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempNotes(NotesStore, PathBuf);

    impl TempNotes {
        fn new(name: &str) -> Self {
            let dir = crate::test_support::new_dir(&format!("notes-{name}"));
            Self(NotesStore::new(&dir), dir)
        }
    }

    impl Drop for TempNotes {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.1);
        }
    }

    fn project() -> NoteFolder {
        let path = if cfg!(windows) {
            r"C:\Users\Test User\Project"
        } else {
            "/home/test/Project"
        };
        NoteFolder {
            path: Some(PathBuf::from(path)),
            ..NoteFolder::default()
        }
    }

    fn general() -> NoteFolder {
        NoteFolder {
            path: None,
            ..NoteFolder::default()
        }
    }

    #[test]
    fn folder_key_is_stable_and_normalized() {
        assert_eq!(folder_key(&general()).unwrap(), GENERAL_KEY);
        let key = folder_key(&project()).unwrap();
        assert_eq!(key.len(), 32);
        assert!(key.bytes().all(|b| b.is_ascii_hexdigit()));
        let same = |p: &str| {
            folder_key(&NoteFolder {
                path: Some(p.into()),
                ..NoteFolder::default()
            })
            .unwrap()
        };
        if cfg!(windows) {
            let base = same(r"C:\Users\Test User\Project");
            for variant in [
                r"c:\users\test user\project",
                r"C:\Users\Test User\Project\",
                "C:/Users/Test User/Project",
                r"C:\Users\.\Test User\\Project",
                r"\\?\C:\Users\Test User\Project",
            ] {
                assert_eq!(same(variant), base, "{variant}");
            }
            assert_ne!(same(r"C:\Users\Test User\Project2"), base);
            assert_ne!(same(r"D:\Users\Test User\Project"), base);
            assert_eq!(same(r"\\Server\Share\x"), same(r"\\?\UNC\server\share\X"));
        } else {
            let base = same("/home/test/Project");
            assert_eq!(same("/home/test/Project/"), base);
            assert_eq!(same("/home//test/./Project"), base);
            // Unix is case-sensitive.
            assert_ne!(same("/home/test/project"), base);
        }
        // Known value: the key must never change between versions.
        let fixed = if cfg!(windows) { r"C:\x" } else { "/x" };
        let expected: String = Sha256::digest(normalize_path(Path::new(fixed)).as_bytes())
            .iter()
            .take(16)
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(same(fixed), expected);
        assert_eq!(
            normalize_path(Path::new(fixed)),
            if cfg!(windows) { r"c:\x" } else { "/x" }
        );
        for bad in ["", "relative\\folder", "relative/folder"] {
            assert!(matches!(
                folder_key(&NoteFolder {
                    path: Some(bad.into()),
                    ..NoteFolder::default()
                }),
                Err(NotesError::InvalidFolder(_))
            ));
        }
    }

    #[test]
    fn titles_become_safe_file_names() {
        assert_eq!(file_stem("Ideas"), "Ideas");
        assert_eq!(file_stem("a/b\\c:d*e?f\"g<h>i|j"), "a_b_c_d_e_f_g_h_i_j");
        assert_eq!(file_stem("../../etc/passwd"), "_.._.._etc_passwd");
        assert_eq!(file_stem("..."), FALLBACK_STEM);
        assert_eq!(file_stem("End. . "), "End");
        assert_eq!(file_stem(".hidden"), "_.hidden");
        assert_eq!(file_stem("CON"), "_CON");
        assert_eq!(file_stem("nul.txt"), "_nul.txt");
        assert_eq!(file_stem("Com1 "), "_Com1");
        assert_eq!(file_stem("CONSOLE"), "CONSOLE");
        // Hangar Note's device names (contract "notes-shared 1", amendment of 2026-11-28, N6).
        for device in [
            "COM0",
            "lpt0",
            "COM\u{B9}",
            "lpt\u{B3}",
            "CONIN$",
            "conout$.txt",
        ] {
            assert_eq!(file_stem(device), format!("_{device}"), "{device}");
            assert!(!plain_markdown_name(&format!("{device}.md")), "{device}");
        }
        assert_eq!(file_stem("COM10"), "COM10");
        assert!(plain_markdown_name("COM10.md"));
        assert_eq!(file_stem("line\ttwo"), "line_two");
        assert_eq!(file_stem(&"ä".repeat(300)).chars().count(), MAX_STEM_CHARS);
        assert_eq!(file_stem("Café äöü 😀"), "Café äöü 😀");
        assert!(validate_title("  ").is_err());
        assert!(validate_title("a\nb").is_err());
        assert!(validate_title(&"x".repeat(MAX_TITLE_CHARS + 1)).is_err());
        assert_eq!(validate_title("  Title ").unwrap(), "Title");
    }

    #[test]
    fn a_note_is_created_with_its_text_in_one_step() {
        let t = TempNotes::new("create-with");
        let folder = project();
        let text = "moved text marker\n";
        let id = t.0.create_note_with(&folder, "Moved", text).unwrap();
        assert_eq!(t.0.read_note(&folder, &id).unwrap(), text);
        let dir = t.0.root().join(folder_key(&folder).unwrap());
        assert_eq!(fs::read_to_string(dir.join("Moved.md")).unwrap(), text);

        // Too large: refused before anything is created.
        let big = "x".repeat(MAX_NOTE_BYTES + 1);
        assert!(matches!(
            t.0.create_note_with(&folder, "Big", &big),
            Err(NotesError::TooLarge { .. })
        ));
        assert_eq!(t.0.list_notes(&folder).unwrap().len(), 1);
        assert!(!dir.join("Big.md").exists());
    }

    #[test]
    fn create_write_read_rename_delete() {
        let t = TempNotes::new("crud");
        let folder = project();
        assert!(t.0.list_notes(&folder).unwrap().is_empty());
        let id = t.0.create_note(&folder, "Ideas").unwrap();
        assert!(normalize_key(&id).is_ok());
        let text = "# Ideas\n\n- äöü 😀\r\n";
        t.0.write_note(&folder, &id, text).unwrap();
        assert_eq!(t.0.read_note(&folder, &id).unwrap(), text);

        let dir = t.0.root().join(folder_key(&folder).unwrap());
        assert_eq!(fs::read_to_string(dir.join("Ideas.md")).unwrap(), text);

        // The same title gets its own file name, even with different casing.
        let second = t.0.create_note(&folder, "ideas").unwrap();
        assert!(dir.join("ideas (2).md").is_file());

        t.0.rename_note(&folder, &id, "Plan: Q4/2026").unwrap();
        assert!(!dir.join("Ideas.md").exists());
        assert!(dir.join("Plan_ Q4_2026.md").is_file());
        assert_eq!(t.0.read_note(&folder, &id).unwrap(), text);
        // Changing only the case works on Windows as well.
        t.0.rename_note(&folder, &second, "IDEAS (2)").unwrap();

        let notes = t.0.list_notes(&folder).unwrap();
        assert_eq!(notes.len(), 2);
        assert_eq!(notes[0].id, id);
        assert_eq!(notes[0].title, "Plan: Q4/2026");
        assert_eq!(notes[1].title, "IDEAS (2)");
        assert!(notes[0].updated_at.is_some());

        t.0.delete_note(&folder, &id).unwrap();
        assert!(matches!(
            t.0.read_note(&folder, &id),
            Err(NotesError::UnknownNote)
        ));
        let trash: Vec<_> = fs::read_dir(dir.join(TRASH_DIR))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|name| name != TRASH_META_FILE)
            .collect();
        assert_eq!(trash.len(), 1);
        assert!(trash[0].ends_with("-Plan_ Q4_2026.md"));
        // The trash does not show up as a note.
        assert_eq!(t.0.list_notes(&folder).unwrap().len(), 1);
    }

    #[test]
    fn limits_and_errors() {
        let t = TempNotes::new("limits");
        let folder = general();
        let id = t.0.create_note(&folder, "a").unwrap();
        let max = "x".repeat(MAX_NOTE_BYTES);
        t.0.write_note(&folder, &id, &max).unwrap();
        assert!(matches!(
            t.0.write_note(&folder, &id, &format!("{max}x")),
            Err(NotesError::TooLarge { .. })
        ));
        assert_eq!(t.0.read_note(&folder, &id).unwrap().len(), MAX_NOTE_BYTES);
        for bad in ["", "../folder", "x"] {
            assert!(matches!(
                t.0.read_note(&folder, bad),
                Err(NotesError::InvalidId)
            ));
        }
        let unknown = new_id();
        assert!(matches!(
            t.0.write_note(&folder, &unknown, "x"),
            Err(NotesError::UnknownNote)
        ));
        // Scope without notes: reading reports "not found", listing returns nothing.
        assert!(t.0.list_notes(&project()).unwrap().is_empty());
        assert!(matches!(
            t.0.read_note(&project(), &unknown),
            Err(NotesError::UnknownNote)
        ));
        assert!(matches!(
            t.0.create_note(&folder, " "),
            Err(NotesError::InvalidTitle(_))
        ));
        // Error texts never contain the content.
        let secret = "sk-secret";
        let error =
            t.0.write_note(&folder, &id, &format!("{secret}{max}"))
                .unwrap_err();
        assert!(!error.to_string().contains(secret));
    }

    #[test]
    fn reorder_and_append() {
        let t = TempNotes::new("order");
        let folder = general();
        let a = t.0.create_note(&folder, "a").unwrap();
        let b = t.0.create_note(&folder, "b").unwrap();
        let c = t.0.create_note(&folder, "c").unwrap();
        t.0.reorder_notes(&folder, &[c.clone(), a.clone()]).unwrap();
        let ids: Vec<String> =
            t.0.list_notes(&folder)
                .unwrap()
                .into_iter()
                .map(|n| n.id)
                .collect();
        assert_eq!(ids, [c.clone(), a.clone(), b.clone()]);
        let orders: Vec<u32> =
            t.0.list_notes(&folder)
                .unwrap()
                .iter()
                .map(|n| n.order)
                .collect();
        assert_eq!(orders, [0, 1, 2]);
        assert!(matches!(
            t.0.reorder_notes(&folder, &[new_id()]),
            Err(NotesError::UnknownNote)
        ));
        // More IDs than notes (repeats), and far too many, are refused before anything changes.
        let repeated = vec![a.clone(), a.clone(), b.clone(), c.clone()];
        assert!(matches!(
            t.0.reorder_notes(&folder, &repeated),
            Err(NotesError::UnknownNote)
        ));
        let flood = vec![a.clone(); MAX_REORDER_IDS + 1];
        assert!(matches!(
            t.0.reorder_notes(&folder, &flood),
            Err(NotesError::UnknownNote)
        ));
        // New notes go to the end.
        let d = t.0.create_note(&folder, "d").unwrap();
        assert_eq!(t.0.list_notes(&folder).unwrap().last().unwrap().id, d);
    }

    #[test]
    fn sync_with_files_added_from_outside() {
        let t = TempNotes::new("sync");
        let folder = project();
        let id = t.0.create_note(&folder, "own").unwrap();
        let dir = t.0.root().join(folder_key(&folder).unwrap());
        fs::write(dir.join("From outside.md"), "hello").unwrap();
        fs::write(dir.join("not-markdown.txt"), "x").unwrap();
        fs::remove_file(dir.join("own.md")).unwrap();
        let notes = t.0.list_notes(&folder).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].title, "From outside");
        assert_ne!(notes[0].id, id);
        // The adopted ID stays stable.
        assert_eq!(t.0.list_notes(&folder).unwrap()[0].id, notes[0].id);
        assert_eq!(t.0.read_note(&folder, &notes[0].id).unwrap(), "hello");
    }

    #[test]
    fn broken_metadata_loses_no_notes() {
        let t = TempNotes::new("broken");
        let folder = project();
        let id = t.0.create_note(&folder, "important").unwrap();
        t.0.write_note(&folder, &id, "content").unwrap();
        let dir = t.0.root().join(folder_key(&folder).unwrap());
        fs::write(dir.join(META_FILE), "{ broken").unwrap();
        let notes = t.0.list_notes(&folder).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].title, "important");
        assert_eq!(t.0.read_note(&folder, &notes[0].id).unwrap(), "content");
        let aside = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .any(|n| n.starts_with("folder.json.broken-"));
        assert!(aside);
    }

    #[test]
    fn folder_overview() {
        let t = TempNotes::new("folders");
        let list = t.0.list_folders().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].folder_key, GENERAL_KEY);
        assert_eq!(list[0].path, None);
        assert_eq!(list[0].note_count, 0);

        t.0.create_note(&project(), "x").unwrap();
        t.0.create_note(&project(), "y").unwrap();
        t.0.create_note(&general(), "z").unwrap();
        // A scope without notes does not show up.
        let empty = NoteFolder {
            path: Some(t.1.join("empty")),
            ..NoteFolder::default()
        };
        let gone = t.0.create_note(&empty, "gone").unwrap();
        t.0.delete_note(&empty, &gone).unwrap();

        let list = t.0.list_folders().unwrap();
        assert_eq!(list.len(), 2, "{list:?}");
        assert_eq!(list[0].folder_key, GENERAL_KEY);
        assert_eq!(list[0].note_count, 1);
        assert_eq!(list[1].path, project().path);
        assert_eq!(list[1].note_count, 2);
        assert!(list[1].updated_at.is_some());
        let json = serde_json::to_value(&list[1]).unwrap();
        assert!(json["folderKey"].is_string());
        assert!(json["noteCount"].is_number());
        assert!(json.get("updatedAt").is_some());
    }

    /// Turns the current layout into the one written before the English folder names.
    fn make_legacy(root: &Path) {
        for entry in fs::read_dir(root).unwrap() {
            let dir = entry.unwrap().path();
            if dir.join(TRASH_DIR).is_dir() {
                fs::rename(dir.join(TRASH_DIR), dir.join(LEGACY_TRASH_DIR)).unwrap();
            }
        }
        fs::rename(root.join(GENERAL_KEY), root.join(LEGACY_GENERAL_KEY)).unwrap();
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn migration_on_fresh_install_changes_nothing() {
        let t = TempNotes::new("migrate-fresh");
        t.0.migrate_legacy_layout();
        assert!(!t.0.root().exists());
        let id = t.0.create_note(&general(), "x").unwrap();
        t.0.migrate_legacy_layout();
        assert_eq!(names(t.0.root()), [GENERAL_KEY]);
        assert_eq!(t.0.list_notes(&general()).unwrap()[0].id, id);
    }

    #[test]
    fn migration_moves_the_old_layout() {
        let t = TempNotes::new("migrate-old");
        let id = t.0.create_note(&general(), "Plan: Q4/2026").unwrap();
        t.0.write_note(&general(), &id, "content").unwrap();
        let gone = t.0.create_note(&general(), "gone").unwrap();
        t.0.delete_note(&general(), &gone).unwrap();
        let project_id = t.0.create_note(&project(), "p").unwrap();
        let gone = t.0.create_note(&project(), "q").unwrap();
        t.0.delete_note(&project(), &gone).unwrap();
        make_legacy(t.0.root());
        let project_key = folder_key(&project()).unwrap();
        assert!(t.0.root().join(LEGACY_GENERAL_KEY).is_dir());

        t.0.migrate_legacy_layout();

        let mut expected = vec![GENERAL_KEY.to_owned(), project_key.clone()];
        expected.sort();
        assert_eq!(names(t.0.root()), expected);
        let notes = t.0.list_notes(&general()).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].id, id);
        assert_eq!(notes[0].title, "Plan: Q4/2026");
        assert_eq!(t.0.read_note(&general(), &id).unwrap(), "content");
        for key in [GENERAL_KEY, project_key.as_str()] {
            let dir = t.0.root().join(key);
            let notes: Vec<String> = names(&dir.join(TRASH_DIR))
                .into_iter()
                .filter(|name| is_markdown(name))
                .collect();
            assert_eq!(notes.len(), 1, "{key}");
            assert!(!dir.join(LEGACY_TRASH_DIR).exists(), "{key}");
        }
        assert_eq!(t.0.list_notes(&project()).unwrap()[0].id, project_id);
    }

    #[test]
    fn migration_merges_both_layouts_without_losing_notes() {
        let t = TempNotes::new("migrate-both");
        let old_id = t.0.create_note(&general(), "same").unwrap();
        t.0.write_note(&general(), &old_id, "old").unwrap();
        let titled = t.0.create_note(&general(), "Plan: A").unwrap();
        make_legacy(t.0.root());
        let legacy = t.0.root().join(LEGACY_GENERAL_KEY);
        fs::create_dir_all(legacy.join(LEGACY_TRASH_DIR)).unwrap();
        fs::write(legacy.join(LEGACY_TRASH_DIR).join("1-x.md"), "old trash").unwrap();

        let new_id = t.0.create_note(&general(), "same").unwrap();
        t.0.write_note(&general(), &new_id, "new").unwrap();
        let dir = t.0.root().join(GENERAL_KEY);
        fs::create_dir_all(dir.join(TRASH_DIR)).unwrap();
        fs::write(dir.join(TRASH_DIR).join("1-x.md"), "new trash").unwrap();

        t.0.migrate_legacy_layout();

        assert!(!legacy.exists());
        let notes = t.0.list_notes(&general()).unwrap();
        assert_eq!(notes.len(), 3, "{notes:?}");
        // The note already in the new folder keeps its file; the moved one gets a suffix but
        // keeps its ID and title.
        assert_eq!(notes[0].id, new_id);
        assert_eq!(t.0.read_note(&general(), &new_id).unwrap(), "new");
        assert_eq!(t.0.read_note(&general(), &old_id).unwrap(), "old");
        assert_eq!(fs::read_to_string(dir.join("same.md")).unwrap(), "new");
        assert_eq!(fs::read_to_string(dir.join("same (2).md")).unwrap(), "old");
        assert!(notes.iter().any(|n| n.id == old_id && n.title == "same"));
        assert!(notes.iter().any(|n| n.id == titled && n.title == "Plan: A"));
        let trash = dir.join(TRASH_DIR);
        assert_eq!(names(&trash), ["1-x (2).md", "1-x.md"]);
        assert_eq!(
            fs::read_to_string(trash.join("1-x.md")).unwrap(),
            "new trash"
        );
        assert_eq!(
            fs::read_to_string(trash.join("1-x (2).md")).unwrap(),
            "old trash"
        );
    }

    #[test]
    fn migration_keeps_unreadable_legacy_metadata() {
        let t = TempNotes::new("migrate-broken");
        t.0.create_note(&general(), "a").unwrap();
        make_legacy(t.0.root());
        let legacy = t.0.root().join(LEGACY_GENERAL_KEY);
        fs::write(legacy.join(META_FILE), "{ broken").unwrap();
        t.0.create_note(&general(), "b").unwrap();

        t.0.migrate_legacy_layout();

        // The note moved and is adopted; the metadata that could not be merged stays behind,
        // and with it the old folder.
        assert_eq!(names(&legacy), [META_FILE]);
        let titles: Vec<String> =
            t.0.list_notes(&general())
                .unwrap()
                .into_iter()
                .map(|n| n.title)
                .collect();
        assert_eq!(titles, ["b", "a"]);
    }

    #[test]
    fn migration_is_idempotent() {
        let t = TempNotes::new("migrate-repeat");
        let id = t.0.create_note(&general(), "x").unwrap();
        let gone = t.0.create_note(&general(), "y").unwrap();
        t.0.delete_note(&general(), &gone).unwrap();
        make_legacy(t.0.root());

        t.0.migrate_legacy_layout();
        let first = t.0.list_notes(&general()).unwrap();
        let trash = names(&t.0.root().join(GENERAL_KEY).join(TRASH_DIR));
        t.0.migrate_legacy_layout();

        assert_eq!(t.0.list_notes(&general()).unwrap(), first);
        assert_eq!(first[0].id, id);
        assert_eq!(names(t.0.root()), [GENERAL_KEY]);
        assert_eq!(names(&t.0.root().join(GENERAL_KEY).join(TRASH_DIR)), trash);
    }

    /// Security review N3: the legacy migration never follows a link. A legacy trash that is a
    /// link and a legacy General area that is one stay as they are, and nothing of their targets
    /// moves into the notes.
    #[test]
    fn migration_never_follows_a_linked_legacy_folder() {
        let t = TempNotes::new("migrate-links");
        let folder = project();
        let gone = t.0.create_note(&folder, "gone").unwrap();
        t.0.delete_note(&folder, &gone).unwrap();
        t.0.create_note(&general(), "own").unwrap();
        let (trash_target, general_target) = (t.1.join("outside-a"), t.1.join("outside-b"));
        for target in [&trash_target, &general_target] {
            fs::create_dir_all(target).unwrap();
            fs::write(target.join("1-x.md"), "marker-outside-3c1").unwrap();
        }
        let before = (
            snapshot_except(&trash_target, &[]),
            snapshot_except(&general_target, &[]),
        );
        let scope = scope_dir(&t, &folder);
        if !link_dir(&trash_target, &scope.join(LEGACY_TRASH_DIR)) {
            eprintln!("skipped: no folder link could be made");
            return;
        }
        let legacy = t.0.root().join(LEGACY_GENERAL_KEY);
        assert!(link_dir(&general_target, &legacy));

        t.0.migrate_legacy_layout();

        let after = (
            snapshot_except(&trash_target, &[]),
            snapshot_except(&general_target, &[]),
        );
        assert_eq!(after, before);
        assert!(!scope.join(TRASH_DIR).join("1-x.md").exists());
        assert!(!scope_dir(&t, &general()).join("1-x.md").exists());
        assert_eq!(t.0.list_notes(&general()).unwrap().len(), 1);
        assert_eq!(t.0.list_trash(&folder).unwrap().len(), 1);
        assert!(
            entry_exists(&scope.join(LEGACY_TRASH_DIR)),
            "the link stays"
        );
        assert!(entry_exists(&legacy), "the link stays");
    }

    /// Security review N3: the legacy migration changes `folder.json` and the trash only under
    /// the scope lock, as Hangar Note does; a scope whose lock is held is skipped and migrated on
    /// a later start.
    #[test]
    fn migration_skips_a_scope_whose_lock_is_held() {
        let lock = crate::notes_lock::LOCK_FILE;
        let t = TempNotes::new("migrate-locked");
        let old_id = t.0.create_note(&general(), "old").unwrap();
        let gone = t.0.create_note(&project(), "gone").unwrap();
        t.0.delete_note(&project(), &gone).unwrap();
        make_legacy(t.0.root());
        t.0.create_note(&general(), "new").unwrap();
        let general_dir = scope_dir(&t, &general());
        let project_dir = scope_dir(&t, &project());
        let legacy = t.0.root().join(LEGACY_GENERAL_KEY);

        let held = (
            ScopeLock::acquire(&general_dir, LOCK_TIMEOUT).unwrap(),
            ScopeLock::acquire(&project_dir, LOCK_TIMEOUT).unwrap(),
        );
        let before = snapshot_except(t.0.root(), &[lock]);
        t.0.migrate_legacy_layout();
        assert_eq!(
            snapshot_except(t.0.root(), &[lock]),
            before,
            "nothing moved under a held lock"
        );
        assert!(project_dir.join(LEGACY_TRASH_DIR).is_dir());
        assert!(legacy.is_dir());

        drop(held);
        t.0.migrate_legacy_layout();
        assert!(!legacy.exists());
        assert!(!project_dir.join(LEGACY_TRASH_DIR).exists());
        assert!(project_dir.join(TRASH_DIR).is_dir());
        let notes = t.0.list_notes(&general()).unwrap();
        assert!(notes.iter().any(|n| n.id == old_id), "{notes:?}");
    }

    /// Security review N3: a migration move never replaces a file that took the free name
    /// between the check and the rename; it looks for the next free name instead.
    #[test]
    fn a_migration_move_never_replaces_a_file_that_took_its_name() {
        let t = TempNotes::new("merge-race");
        let (old, new) = (t.1.join("old"), t.1.join("new"));
        fs::create_dir_all(&old).unwrap();
        fs::create_dir_all(&new).unwrap();
        fs::write(old.join("a.md"), "moved").unwrap();
        fs::write(new.join("a.md"), "already there").unwrap();
        // The first pick names the taken file, as a name found free and taken meanwhile would.
        let mut picks = vec!["a (2).md", "a.md"];
        let name =
            move_to_free_name(&old.join("a.md"), &new, || picks.pop().unwrap().to_owned()).unwrap();
        assert_eq!(name, "a (2).md");
        assert_eq!(
            fs::read_to_string(new.join("a.md")).unwrap(),
            "already there"
        );
        assert_eq!(fs::read_to_string(new.join("a (2).md")).unwrap(), "moved");
        assert!(!old.join("a.md").exists());
    }

    /// Security review N4: the scopes listed, searched and migrated are bounded and the same on
    /// every pass; General is never pushed out. The same test as Hangar Note's.
    #[test]
    fn scope_listings_are_bounded_and_keep_general() {
        let t = TempNotes::new("scope-cap");
        let root = t.0.root();
        let keys: Vec<String> = (0..5).map(|n| format!("{n:032x}")).collect();
        for key in keys.iter().rev().chain([&GENERAL_KEY.to_owned()]) {
            fs::create_dir_all(root.join(key)).unwrap();
        }
        fs::create_dir_all(root.join("not a scope")).unwrap();
        let capped = scope_keys_capped(root, 100, 3).unwrap();
        assert_eq!(capped, [GENERAL_KEY, keys[0].as_str(), keys[1].as_str()]);
        assert_eq!(scope_keys_capped(root, 100, 3).unwrap(), capped);
        // A listing cut short still finds General by its name.
        let cut = scope_keys_capped(root, 1, 10).unwrap();
        assert_eq!(cut[0], GENERAL_KEY);
        assert!(cut.len() <= 2, "{cut:?}");
        assert_eq!(scope_keys(root).unwrap().len(), 6);
    }

    #[test]
    fn search_across_folders() {
        let t = TempNotes::new("search");
        let a = t.0.create_note(&project(), "Deploy plan").unwrap();
        t.0.write_note(&project(), &a, "Steps:\n\n1. Build\n2. Ship it")
            .unwrap();
        let b = t.0.create_note(&general(), "Groceries").unwrap();
        t.0.write_note(&general(), &b, "Milk, bread\nand the DEPLOY checklist")
            .unwrap();
        let c = t.0.create_note(&general(), "Other").unwrap();
        t.0.write_note(&general(), &c, "nothing here").unwrap();

        let hits = t.0.search("deploy").unwrap();
        assert_eq!(hits.len(), 2, "{hits:?}");
        // The title hit comes first.
        assert_eq!(hits[0].id, a);
        assert_eq!(hits[0].path, project().path);
        assert_eq!(hits[0].folder_key, folder_key(&project()).unwrap());
        assert!(
            hits[0].excerpt.starts_with("Steps: 1. Build"),
            "{:?}",
            hits[0].excerpt
        );
        assert_eq!(hits[1].id, b);
        assert_eq!(hits[1].path, None);
        assert_eq!(hits[1].folder_key, GENERAL_KEY);
        assert!(hits[1].excerpt.contains("the DEPLOY checklist"));
        assert!(hits[1].updated_at.is_some());
        let json = serde_json::to_value(&hits[1]).unwrap();
        for field in ["folderKey", "path", "id", "title", "excerpt", "updatedAt"] {
            assert!(json.get(field).is_some(), "{field}");
        }

        // Case-insensitive beyond ASCII; regex characters are plain text.
        t.0.write_note(&general(), &c, "Größe ÄRGER (a+b)*")
            .unwrap();
        assert_eq!(t.0.search("ärger").unwrap()[0].id, c);
        assert_eq!(t.0.search("(a+b)*").unwrap()[0].id, c);
        assert!(t.0.search(".*").unwrap().is_empty());
        // Empty finds nothing; too long or with control characters is an error.
        assert!(t.0.search("   ").unwrap().is_empty());
        assert!(matches!(
            t.0.search(&"x".repeat(MAX_QUERY_CHARS + 1)),
            Err(NotesError::InvalidQuery(_))
        ));
        assert!(matches!(
            t.0.search("a\nb"),
            Err(NotesError::InvalidQuery(_))
        ));
        // A file above the size limit is skipped, not an error.
        let dir = t.0.root().join(GENERAL_KEY);
        fs::write(
            dir.join("Groceries.md"),
            "deploy ".repeat(MAX_NOTE_BYTES / 6),
        )
        .unwrap();
        let hits = t.0.search("deploy").unwrap();
        assert_eq!(hits.len(), 1);
        // A search changes nothing on disk.
        assert!(!dir.join(TRASH_DIR).exists());
    }

    #[test]
    fn metadata_naming_other_files_is_not_trusted() {
        let t = TempNotes::new("trusted");
        let folder = general();
        let id = t.0.create_note(&folder, "own").unwrap();
        let dir = t.0.root().join(GENERAL_KEY);
        fs::write(t.0.root().join("outside.md"), "foreign").unwrap();
        let mut meta: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join(META_FILE)).unwrap()).unwrap();
        let notes = meta["notes"].as_array_mut().unwrap();
        for (n, file) in ["../outside.md", "sub/x.md", "x.txt", "C:\\x.md"]
            .iter()
            .enumerate()
        {
            notes.push(serde_json::json!({
                "id": format!("00000000-0000-4000-8000-00000000000{n}"),
                "title": "evil",
                "file": file,
                "order": 9
            }));
        }
        fs::write(dir.join(META_FILE), meta.to_string()).unwrap();
        let listed = t.0.list_notes(&folder).unwrap();
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert_eq!(listed[0].id, id);
        for n in 0..4 {
            let foreign = format!("00000000-0000-4000-8000-00000000000{n}");
            assert!(t.0.read_note(&folder, &foreign).is_err());
        }
        assert!(t.0.search("foreign").unwrap().is_empty());
        assert!(plain_markdown_name("a b.md"));
        assert!(!plain_markdown_name(".."));
        assert!(!plain_markdown_name("a/b.md"));
        assert!(!plain_markdown_name("a\\b.md"));
    }

    #[test]
    fn capped_read_never_reads_past_the_limit() {
        let t = TempNotes::new("capped");
        let id = t.0.create_note(&general(), "big").unwrap();
        let path = t.0.note_path(&general(), &id).unwrap();
        fs::write(&path, "x".repeat(MAX_NOTE_BYTES + 1)).unwrap();
        assert!(matches!(
            t.0.read_note(&general(), &id),
            Err(NotesError::TooLarge { .. })
        ));
        assert_eq!(read_capped(&path, MAX_NOTE_BYTES).unwrap(), None);
        // A folder named like a note is never opened for reading.
        let folder = path.with_file_name("folder.md");
        fs::create_dir_all(&folder).unwrap();
        assert!(read_capped(&folder, MAX_NOTE_BYTES).is_err());
        assert_eq!(
            read_capped(&path, MAX_NOTE_BYTES + 1)
                .unwrap()
                .map(|b| b.len()),
            Some(MAX_NOTE_BYTES + 1)
        );
    }

    #[test]
    fn search_limits_results() {
        let t = TempNotes::new("search-limit");
        for n in 0..(MAX_SEARCH_RESULTS + 5) {
            t.0.create_note(&general(), &format!("hit {n}")).unwrap();
        }
        assert_eq!(t.0.search("HIT").unwrap().len(), MAX_SEARCH_RESULTS);
        assert!(t.0.search("hit").is_ok());
        assert!(NotesStore::new(&t.1.join("missing"))
            .search("x")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn excerpts_cut_on_characters() {
        let long = format!("{}needle{}", "ä ".repeat(100), "ö".repeat(400));
        let text = excerpt(&long, "needle");
        assert!(text.starts_with('…'));
        assert!(text.ends_with('…'));
        assert!(text.contains("needle"));
        assert!(text.chars().count() <= EXCERPT_MAX_CHARS + 2);
        // Lowercasing that changes byte lengths does not shift the cut (İ lowercases to two chars).
        let tricky = format!("{}Needle", "İ".repeat(80));
        assert!(excerpt(&tricky, "needle").contains("Needle"));
        assert_eq!(excerpt("short\n\ttext", "zzz"), "short text");
    }

    #[test]
    fn trash_lists_and_restores() {
        let t = TempNotes::new("trash");
        let folder = project();
        assert!(t.0.list_trash(&folder).unwrap().is_empty());
        let id = t.0.create_note(&folder, "Plan: Q4/2026").unwrap();
        t.0.write_note(&folder, &id, "content").unwrap();
        let other = t.0.create_note(&folder, "stays").unwrap();
        t.0.delete_note(&folder, &id).unwrap();

        let trash = t.0.list_trash(&folder).unwrap();
        assert_eq!(trash.len(), 1);
        assert_eq!(trash[0].id, id);
        assert_eq!(trash[0].title, "Plan: Q4/2026");
        assert!(trash[0].deleted_at.is_some());
        let json = serde_json::to_value(&trash[0]).unwrap();
        assert!(json.get("deletedAt").is_some());

        // A new note took the file name meanwhile: the restored one gets its own.
        let squatter = t.0.create_note(&folder, "Plan: Q4/2026").unwrap();
        let restored = t.0.restore_note(&folder, &id).unwrap();
        assert_eq!(restored, id);
        assert_eq!(t.0.read_note(&folder, &id).unwrap(), "content");
        let notes = t.0.list_notes(&folder).unwrap();
        let ids: Vec<&str> = notes.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(ids, [other.as_str(), squatter.as_str(), id.as_str()]);
        assert!(t.0.list_trash(&folder).unwrap().is_empty());
        assert!(matches!(
            t.0.restore_note(&folder, &id),
            Err(NotesError::UnknownNote)
        ));
        assert!(matches!(
            t.0.restore_note(&folder, "../x"),
            Err(NotesError::InvalidId)
        ));
    }

    #[test]
    fn trash_adopts_files_without_record() {
        let t = TempNotes::new("trash-adopt");
        let folder = general();
        t.0.create_note(&folder, "keep").unwrap();
        let trash = t.0.root().join(GENERAL_KEY).join(TRASH_DIR);
        fs::create_dir_all(&trash).unwrap();
        // As written before trash.json existed.
        fs::write(trash.join("1700000000000-Old idea.md"), "old").unwrap();
        fs::write(trash.join("not a note.txt"), "x").unwrap();
        let list = t.0.list_trash(&folder).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "Old idea");
        assert_eq!(list[0].deleted_at, Some(1_700_000_000_000));
        // The adopted ID stays stable and can be restored.
        assert_eq!(t.0.list_trash(&folder).unwrap()[0].id, list[0].id);
        let id = t.0.restore_note(&folder, &list[0].id).unwrap();
        assert_eq!(t.0.read_note(&folder, &id).unwrap(), "old");
        assert!(t.0.root().join(GENERAL_KEY).join("Old idea.md").is_file());
        // A broken record does not hide the files.
        let gone = t.0.create_note(&folder, "gone").unwrap();
        t.0.delete_note(&folder, &gone).unwrap();
        fs::write(trash.join(TRASH_META_FILE), "{ broken").unwrap();
        assert_eq!(t.0.list_trash(&folder).unwrap()[0].title, "gone");
    }

    #[test]
    fn trash_records_pointing_elsewhere_are_ignored() {
        let t = TempNotes::new("trash-outside");
        let folder = general();
        t.0.create_note(&folder, "keep").unwrap();
        let dir = t.0.root().join(GENERAL_KEY);
        let trash = dir.join(TRASH_DIR);
        fs::create_dir_all(&trash).unwrap();
        // A file next to the scope that a forged record tries to pull into the notes.
        fs::write(t.0.root().join("outside.md"), "foreign").unwrap();
        let forged = new_id();
        let sep = std::path::MAIN_SEPARATOR;
        let record = serde_json::json!({
            "version": TRASH_META_VERSION,
            "items": [
                { "id": forged, "title": "x", "file": format!("..{sep}..{sep}outside.md"), "deletedAt": 1 },
                { "id": "not-an-id", "title": "y", "file": "y.md", "deletedAt": 2 },
            ]
        });
        fs::write(trash.join(TRASH_META_FILE), record.to_string()).unwrap();
        fs::write(trash.join("y.md"), "kept").unwrap();
        let list = t.0.list_trash(&folder).unwrap();
        // Only the real file in the trash remains, adopted under a fresh ID.
        assert_eq!(list.len(), 1, "{list:?}");
        assert_ne!(list[0].id, "not-an-id");
        assert!(matches!(
            t.0.restore_note(&folder, &forged),
            Err(NotesError::UnknownNote)
        ));
        assert!(t.0.root().join("outside.md").is_file());
    }

    #[test]
    fn export_and_path_of_a_note() {
        let t = TempNotes::new("export");
        let id = t.0.create_note(&general(), "a/b").unwrap();
        t.0.write_note(&general(), &id, "text").unwrap();
        assert_eq!(
            t.0.note_for_export(&general(), &id).unwrap(),
            ("a/b".to_owned(), "text".to_owned())
        );
        let path = t.0.note_path(&general(), &id).unwrap();
        assert!(path.is_file());
        assert!(path.starts_with(t.0.root()));
        assert!(matches!(
            t.0.note_path(&general(), &new_id()),
            Err(NotesError::UnknownNote)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn unix_permissions_only_for_owner() {
        use std::os::unix::fs::PermissionsExt;
        let t = TempNotes::new("mode");
        let id = t.0.create_note(&general(), "x").unwrap();
        t.0.write_note(&general(), &id, "y").unwrap();
        let dir = t.0.root().join(GENERAL_KEY);
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join("x.md")), 0o600);
        assert_eq!(mode(&dir.join(META_FILE)), 0o600);
    }

    // Contract "notes-shared 1" (ADR 0025): Hangar Note writes the same folder at the same time.

    fn scope_dir(t: &TempNotes, folder: &NoteFolder) -> PathBuf {
        t.0.root().join(folder_key(folder).unwrap())
    }

    fn json_of(path: &Path) -> serde_json::Value {
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn a_save_never_overwrites_a_change_made_elsewhere() {
        let t = TempNotes::new("conflict");
        let folder = project();
        let id = t.0.create_note(&folder, "Plan").unwrap();
        t.0.write_note(&folder, &id, "first").unwrap();
        let read = t.0.read_note_versioned(&folder, &id).unwrap();
        assert_eq!(read.content, "first");
        let base = read.version.unwrap();
        assert_eq!(base, version_of(b"first"));

        // Hangar Note writes the same note, same length as Hangar's text below.
        let path = t.0.note_path(&folder, &id).unwrap();
        fs::write(&path, "other").unwrap();
        let answer =
            t.0.write_note_checked(&folder, &id, "mine!", Some(&base))
                .unwrap();
        assert_eq!(
            answer,
            NoteWrite::Changed {
                version: Some(version_of(b"other"))
            }
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "other");

        // With the version on disk the save goes through and answers the new version.
        let answer =
            t.0.write_note_checked(&folder, &id, "mine!", Some(&version_of(b"other")))
                .unwrap();
        assert_eq!(
            answer,
            NoteWrite::Saved {
                version: Some(version_of(b"mine!"))
            }
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "mine!");
        // The text already on disk is no conflict, whatever version the editor holds.
        assert_eq!(
            t.0.write_note_checked(&folder, &id, "mine!", Some(&base))
                .unwrap(),
            NoteWrite::Saved {
                version: Some(version_of(b"mine!"))
            }
        );
        // Deleted elsewhere: a conflict without version, and nothing is created.
        fs::remove_file(&path).unwrap();
        assert_eq!(
            t.0.write_note_checked(&folder, &id, "late", Some(&base))
                .unwrap(),
            NoteWrite::Changed { version: None }
        );
        assert!(!path.exists());
        // A version that is not one is refused before anything is read.
        assert!(matches!(
            t.0.write_note_checked(&folder, &id, "x", Some("../../x")),
            Err(NotesError::InvalidVersion)
        ));
        let json = serde_json::to_value(NoteWrite::Changed { version: None }).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "kind": "changed", "version": null })
        );
    }

    #[test]
    fn a_checked_delete_keeps_a_note_written_elsewhere() {
        let t = TempNotes::new("delete-checked");
        let folder = general();
        let id = t.0.create_note(&folder, "Empty").unwrap();
        let empty =
            t.0.read_note_versioned(&folder, &id)
                .unwrap()
                .version
                .unwrap();
        let path = t.0.note_path(&folder, &id).unwrap();
        fs::write(&path, "typed in Hangar Note").unwrap();
        assert_eq!(
            t.0.delete_note_checked(&folder, &id, Some(&empty)).unwrap(),
            NoteDelete::Changed
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "typed in Hangar Note");
        let now = version_of(b"typed in Hangar Note");
        assert_eq!(
            t.0.delete_note_checked(&folder, &id, Some(&now)).unwrap(),
            NoteDelete::Deleted
        );
        assert!(!path.exists());
        assert_eq!(t.0.list_trash(&folder).unwrap().len(), 1);
    }

    #[test]
    fn unknown_fields_survive_every_rewrite() {
        let t = TempNotes::new("extra-fields");
        let folder = project();
        let id = t.0.create_note(&folder, "Kept").unwrap();
        let other = t.0.create_note(&folder, "Gone").unwrap();
        let dir = scope_dir(&t, &folder);
        let meta_path = dir.join(META_FILE);
        let mut meta = json_of(&meta_path);
        meta["colorNames"] = serde_json::json!({ "red": "Urgent" });
        for note in meta["notes"].as_array_mut().unwrap() {
            note["color"] = serde_json::json!("red");
            note["sticky"] = serde_json::json!({ "x": 10, "y": 20 });
        }
        fs::write(&meta_path, meta.to_string()).unwrap();

        // Every kind of rewrite: rename, reorder, a new note, a delete.
        t.0.rename_note(&folder, &id, "Kept, renamed").unwrap();
        t.0.reorder_notes(&folder, std::slice::from_ref(&other))
            .unwrap();
        t.0.create_note(&folder, "New").unwrap();
        t.0.delete_note(&folder, &other).unwrap();

        let meta = json_of(&meta_path);
        assert_eq!(meta["colorNames"]["red"], "Urgent");
        let kept = meta["notes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == id.as_str())
            .unwrap();
        assert_eq!(kept["title"], "Kept, renamed");
        assert_eq!(kept["color"], "red");
        assert_eq!(kept["sticky"]["y"], 20);

        // The trash index keeps its unknown fields too.
        let trash_path = dir.join(TRASH_DIR).join(TRASH_META_FILE);
        let mut trash = json_of(&trash_path);
        trash["by"] = serde_json::json!("hangar-note");
        trash["items"][0]["color"] = serde_json::json!("blue");
        fs::write(&trash_path, trash.to_string()).unwrap();
        let again = t.0.create_note(&folder, "Again").unwrap();
        t.0.delete_note(&folder, &again).unwrap();
        let trash = json_of(&trash_path);
        assert_eq!(trash["by"], "hangar-note");
        assert_eq!(trash["items"].as_array().unwrap().len(), 2);
        assert!(trash["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["color"] == "blue"));
    }

    #[test]
    fn an_index_hangar_cannot_use_is_never_rewritten() {
        let t = TempNotes::new("unusable");
        let folder = general();
        let id = t.0.create_note(&folder, "Note").unwrap();
        t.0.write_note(&folder, &id, "text").unwrap();
        let dir = scope_dir(&t, &folder);
        let meta_path = dir.join(META_FILE);
        // A newer format, and valid JSON of an unexpected shape.
        let newer = r#"{"version":2,"path":null,"notes":{"layout":"new"}}"#;
        let shaped = r#"{"version":1,"path":null,"notes":"not a list"}"#;
        for text in [newer, shaped] {
            fs::write(&meta_path, text).unwrap();
            // Listed and read from the files, under a stable ID.
            let listed = t.0.list_notes(&folder).unwrap();
            assert_eq!(listed.len(), 1, "{text}");
            assert_eq!(t.0.list_notes(&folder).unwrap()[0].id, listed[0].id);
            assert_eq!(t.0.read_note(&folder, &listed[0].id).unwrap(), "text");
            // Every change is refused; nothing is set aside or written.
            assert!(matches!(
                t.0.create_note(&folder, "x"),
                Err(NotesError::IndexUnusable)
            ));
            assert!(matches!(
                t.0.write_note(&folder, &listed[0].id, "changed"),
                Err(NotesError::IndexUnusable)
            ));
            assert!(matches!(
                t.0.delete_note(&folder, &listed[0].id),
                Err(NotesError::IndexUnusable)
            ));
            assert_eq!(fs::read_to_string(&meta_path).unwrap(), text);
            assert_eq!(fs::read_to_string(dir.join("Note.md")).unwrap(), "text");
            assert!(!names(&dir).iter().any(|n| n.contains(".broken-")));
        }
    }

    #[test]
    fn a_broken_trash_index_is_set_aside_not_overwritten() {
        let t = TempNotes::new("trash-broken");
        let folder = general();
        let id = t.0.create_note(&folder, "a").unwrap();
        t.0.delete_note(&folder, &id).unwrap();
        let trash = scope_dir(&t, &folder).join(TRASH_DIR);
        fs::write(trash.join(TRASH_META_FILE), "{ cut sho").unwrap();
        assert_eq!(t.0.list_trash(&folder).unwrap().len(), 1);
        let aside: Vec<String> = names(&trash)
            .into_iter()
            .filter(|n| n.starts_with("trash.json.broken-"))
            .collect();
        assert_eq!(aside.len(), 1);
        assert_eq!(
            fs::read_to_string(trash.join(&aside[0])).unwrap(),
            "{ cut sho"
        );
        // A trash index of a newer version stays exactly as it is.
        let newer = r#"{"version":9,"items":[]}"#;
        fs::write(trash.join(TRASH_META_FILE), newer).unwrap();
        let other = t.0.create_note(&folder, "b").unwrap();
        t.0.delete_note(&folder, &other).unwrap();
        assert_eq!(t.0.list_trash(&folder).unwrap().len(), 2);
        assert_eq!(
            fs::read_to_string(trash.join(TRASH_META_FILE)).unwrap(),
            newer
        );
    }

    #[test]
    fn adopted_files_get_the_id_hangar_note_derives() {
        let id = stable_id("general", "Idea.md");
        assert_eq!(id, stable_id("general", "idea.MD"));
        assert_ne!(id, stable_id("0123456789abcdef0123456789abcdef", "Idea.md"));
        let parsed = uuid::Uuid::parse_str(&id).unwrap();
        assert_eq!(parsed.get_version_num(), 4);
        assert_eq!(check_id(&id).unwrap(), id);
        // Fixed value: Hangar Note derives the same (SHA-256 of "general\nidea.md", first 16
        // bytes, version and variant bits set as for a random UUID).
        let digest = Sha256::digest(b"general\nidea.md");
        let mut bytes = [0u8; 16];
        bytes.copy_from_slice(&digest[..16]);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        assert_eq!(id, uuid::Uuid::from_bytes(bytes).to_string());
        let taken: HashSet<String> = [id.clone()].into();
        assert_ne!(free_stable_id("general", "Idea.md", &taken), id);
    }

    #[test]
    fn temporary_files_and_the_lock_are_never_notes() {
        let t = TempNotes::new("temp-names");
        let folder = general();
        let id = t.0.create_note(&folder, "Real").unwrap();
        t.0.write_note(&folder, &id, "x").unwrap();
        let dir = scope_dir(&t, &folder);
        // As Hangar Note leaves them after a crash in the middle of a write.
        fs::write(dir.join(".Real.md.4711.3.tmp"), "half").unwrap();
        fs::write(dir.join(".folder.json.4711.4.tmp"), "{").unwrap();
        let listed = t.0.list_notes(&folder).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(dir.join(crate::notes_lock::LOCK_FILE).is_file());
        // Hangar's own writes leave no temporary file behind.
        let own_temp = names(&dir)
            .into_iter()
            .filter(|n| n.ends_with(".tmp") && !n.contains("4711"))
            .count();
        assert_eq!(own_temp, 0);
    }

    #[test]
    fn a_scope_held_by_the_other_app_answers_busy() {
        let t = TempNotes::new("busy");
        let folder = general();
        let id = t.0.create_note(&folder, "a").unwrap();
        let held = ScopeLock::acquire(&scope_dir(&t, &folder), LOCK_TIMEOUT).unwrap();
        let started = std::time::Instant::now();
        assert!(matches!(
            t.0.rename_note(&folder, &id, "b"),
            Err(NotesError::Busy)
        ));
        assert!(started.elapsed() >= LOCK_TIMEOUT);
        drop(held);
        t.0.rename_note(&folder, &id, "b").unwrap();
    }

    /// The window translates these by their code (backendError.ts).
    #[test]
    fn sharing_errors_carry_a_stable_code_for_the_window() {
        for (error, code) in [
            (NotesError::Busy, "[notes_busy] "),
            (NotesError::IndexUnusable, "[notes_index_unusable] "),
            (NotesError::LockNotRegular, "[notes_lock_not_regular] "),
            (
                NotesError::IndexFull("too many notes"),
                "[notes_index_full] ",
            ),
        ] {
            let text = serde_json::to_value(&error).unwrap();
            assert!(text.as_str().unwrap().starts_with(code), "{text}");
        }
    }

    /// Two stores on one folder (two apps, each with its own in-process guard) create notes at
    /// the same time: without the scope lock one would write `folder.json` from a stale copy and
    /// lose the other's entries.
    ///
    /// Each writer pauses between two notes, as a person between two clicks. The scope lock is
    /// not fair: a writer that takes it again at once keeps it for its whole run while the other
    /// polls every 10 ms, so without the pause the notes landed as 25 of one writer, then 25 of
    /// the other (no interleaving tested at all), and under a fully loaded test run the waiting
    /// writer ran out of its 2 s and failed with "busy".
    #[test]
    fn parallel_writers_lose_no_entry() {
        let t = TempNotes::new("parallel");
        let folder = general();
        let other = NotesStore::new(&t.1);
        const EACH: usize = 25;
        // Longer than the lock's 10 ms poll, so the other writer gets its turn.
        const BETWEEN: std::time::Duration = std::time::Duration::from_millis(25);
        let writer = |store: NotesStore, folder: NoteFolder, prefix: &'static str| {
            std::thread::spawn(move || {
                (0..EACH)
                    .map(|n| {
                        let id = store
                            .create_note(&folder, &format!("{prefix} {n}"))
                            .unwrap();
                        std::thread::sleep(BETWEEN);
                        id
                    })
                    .collect::<Vec<_>>()
            })
        };
        let one = writer(t.0.clone(), folder.clone(), "A");
        let two = writer(other.clone(), folder.clone(), "B");
        let mut ids = one.join().unwrap();
        ids.extend(two.join().unwrap());
        let mut rows = t.0.list_notes(&folder).unwrap();
        // The two writers really took turns on the index, so a stale copy would have lost entries.
        rows.sort_by_key(|n| n.order);
        let turns = rows
            .windows(2)
            .filter(|pair| pair[0].title[..1] != pair[1].title[..1])
            .count();
        assert!(turns >= 2, "the writers never interleaved");
        let listed: HashSet<String> = rows.into_iter().map(|n| n.id).collect();
        assert_eq!(listed.len(), 2 * EACH);
        assert!(ids.iter().all(|id| listed.contains(id)));
        // Every entry kept the ID its creator handed out, so no file was adopted anew.
        let meta = json_of(&scope_dir(&t, &folder).join(META_FILE));
        assert_eq!(meta["notes"].as_array().unwrap().len(), 2 * EACH);
    }

    /// Two apps that write the first note of a scope at the same moment both create its folder.
    /// The one that comes second must use it, not report "not a plain folder".
    #[test]
    fn a_scope_folder_created_meanwhile_is_used() {
        const ROUNDS: usize = 2000;
        let t = TempNotes::new("first-note");
        let start = Arc::new(std::sync::Barrier::new(2));
        let writers = [(); 2].map(|()| {
            let (root, start) = (t.1.clone(), Arc::clone(&start));
            std::thread::spawn(move || {
                (0..ROUNDS)
                    .filter(|round| {
                        start.wait();
                        NotesStore::ensure_scope_dir(&root.join(round.to_string())).is_err()
                    })
                    .count()
            })
        });
        assert_eq!(writers.map(|writer| writer.join().unwrap()), [0, 0]);
    }

    const CHILD_ROOT: &str = "HANGAR_TEST_NOTES_CHILD_ROOT";
    const CHILD_PREFIX: &str = "HANGAR_TEST_NOTES_CHILD_PREFIX";
    const CHILD_NOTES: usize = 15;

    /// The other process of [`separate_processes_lose_no_entry`]; does nothing on its own.
    #[test]
    fn child_writer() {
        let (Some(root), Some(prefix)) = (
            std::env::var_os(CHILD_ROOT),
            std::env::var(CHILD_PREFIX).ok(),
        ) else {
            return;
        };
        let store = NotesStore::new(Path::new(&root));
        for n in 0..CHILD_NOTES {
            let id = store
                .create_note(&general(), &format!("{prefix} {n}"))
                .unwrap();
            store
                .write_note(&general(), &id, &format!("{prefix} {n}"))
                .unwrap();
        }
    }

    /// Two real processes and this one write the same `folder.json`: the OS lock keeps them
    /// apart (the in-process guard cannot).
    #[test]
    fn separate_processes_lose_no_entry() {
        let t = TempNotes::new("processes");
        // The scope exists before the children start, so all three race on the same index.
        t.0.create_note(&general(), "Start").unwrap();
        let exe = std::env::current_exe().unwrap();
        let children: Vec<std::process::Child> = ["P", "Q"]
            .iter()
            .map(|prefix| {
                std::process::Command::new(&exe)
                    .args(["notes::tests::child_writer", "--exact", "--test-threads=1"])
                    .env(CHILD_ROOT, &t.1)
                    .env(CHILD_PREFIX, prefix)
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .unwrap()
            })
            .collect();
        for n in 0..CHILD_NOTES {
            t.0.create_note(&general(), &format!("R {n}")).unwrap();
        }
        // Every child is waited for before any check: a failed check would otherwise remove the
        // test folder while a child still writes, which recreates it and leaves it behind.
        let statuses: Vec<_> = children.into_iter().map(|mut c| c.wait()).collect();
        for status in statuses {
            assert!(status.unwrap().success());
        }
        let titles: HashSet<String> =
            t.0.list_notes(&general())
                .unwrap()
                .into_iter()
                .map(|n| n.title)
                .collect();
        assert_eq!(titles.len(), 3 * CHILD_NOTES + 1, "{titles:?}");
        for prefix in ["P", "Q", "R"] {
            for n in 0..CHILD_NOTES {
                assert!(titles.contains(&format!("{prefix} {n}")), "{prefix} {n}");
            }
        }
        let p =
            t.0.list_notes(&general())
                .unwrap()
                .into_iter()
                .find(|n| n.title == "P 3")
                .unwrap();
        assert_eq!(t.0.read_note(&general(), &p.id).unwrap(), "P 3");
    }

    /// Windows refuses a rename onto a file another program holds open without sharing delete;
    /// the save waits for it briefly and then succeeds, or fails cleanly after the budget.
    #[cfg(windows)]
    #[test]
    fn a_save_waits_briefly_for_a_file_held_open() {
        use std::os::windows::fs::OpenOptionsExt;
        let t = TempNotes::new("held-open");
        let folder = general();
        let id = t.0.create_note(&folder, "Held").unwrap();
        let path = t.0.note_path(&folder, &id).unwrap();
        let open_exclusive = |path: &Path| {
            fs::OpenOptions::new()
                .read(true)
                .share_mode(0x1) // FILE_SHARE_READ only
                .open(path)
                .unwrap()
        };
        let held = open_exclusive(&path);
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            drop(held);
        });
        t.0.write_note(&folder, &id, "after the wait").unwrap();
        releaser.join().unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "after the wait");

        let held = open_exclusive(&path);
        let error = t.0.write_note(&folder, &id, "too long").unwrap_err();
        drop(held);
        assert!(matches!(error, NotesError::Io { .. }), "{error}");
        assert_eq!(fs::read_to_string(&path).unwrap(), "after the wait");
        let dir = scope_dir(&t, &folder);
        assert!(!names(&dir).iter().any(|n| n.ends_with(".tmp")));
    }

    /// Makes `link` point to the folder `target`: a symbolic link where allowed, else a junction
    /// on Windows (no right needed). `false` when neither can be made here.
    fn link_dir(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).is_ok()
        }
        #[cfg(windows)]
        {
            if std::os::windows::fs::symlink_dir(target, link).is_ok() {
                return true;
            }
            std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|status| status.success())
        }
    }

    #[test]
    fn linked_scope_and_trash_folders_are_never_followed() {
        let t = TempNotes::new("links");
        let outside = t.1.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.md"), "outside the notes").unwrap();
        fs::create_dir_all(t.0.root()).unwrap();
        let scope = t.0.root().join(GENERAL_KEY);
        if !link_dir(&outside, &scope) {
            eprintln!("skipped: no folder link could be made");
            return;
        }
        assert!(t.0.list_notes(&general()).unwrap().is_empty());
        assert!(t.0.search("outside").unwrap().is_empty());
        assert!(matches!(
            t.0.create_note(&general(), "x"),
            Err(NotesError::InvalidFolder(_))
        ));
        assert_eq!(t.0.list_folders().unwrap()[0].note_count, 0);
        assert_eq!(names(&outside), ["secret.md"]);

        // A linked trash inside a real scope: deleting refuses, listing shows nothing.
        let folder = project();
        let id = t.0.create_note(&folder, "Mine").unwrap();
        let trash = scope_dir(&t, &folder).join(TRASH_DIR);
        assert!(link_dir(&outside, &trash));
        assert!(t.0.list_trash(&folder).unwrap().is_empty());
        assert!(matches!(
            t.0.delete_note(&folder, &id),
            Err(NotesError::InvalidFolder(_))
        ));
        assert_eq!(names(&outside), ["secret.md"]);
        assert_eq!(t.0.list_notes(&folder).unwrap().len(), 1);
    }

    #[test]
    fn entries_naming_streams_or_control_characters_are_not_trusted() {
        assert!(!plain_markdown_name("note:stream.md"));
        assert!(!plain_markdown_name("a\u{7}b.md"));
        assert!(!plain_markdown_name("a?.md"));
        assert!(plain_markdown_name("Plan_ Q4.md"));
        let t = TempNotes::new("streams");
        let folder = general();
        t.0.create_note(&folder, "own").unwrap();
        let meta_path = scope_dir(&t, &folder).join(META_FILE);
        let mut meta = json_of(&meta_path);
        meta["notes"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "id": "00000000-0000-4000-8000-000000000001",
                "title": "stream",
                "file": "own.md:hidden.md",
                "order": 5
            }));
        fs::write(&meta_path, meta.to_string()).unwrap();
        assert_eq!(t.0.list_notes(&folder).unwrap().len(), 1);
    }

    /// A file grown above the limit elsewhere is never read whole for its version, and a save
    /// with the editor's version is refused; reading it then answers "too large".
    #[test]
    fn a_note_grown_too_large_elsewhere_is_a_conflict() {
        let t = TempNotes::new("grown");
        let folder = general();
        let id = t.0.create_note(&folder, "Big").unwrap();
        let base =
            t.0.read_note_versioned(&folder, &id)
                .unwrap()
                .version
                .unwrap();
        let path = t.0.note_path(&folder, &id).unwrap();
        fs::write(&path, "x".repeat(MAX_NOTE_BYTES + 10)).unwrap();
        let answer =
            t.0.write_note_checked(&folder, &id, "mine", Some(&base))
                .unwrap();
        let NoteWrite::Changed {
            version: Some(version),
        } = answer
        else {
            panic!("{answer:?}");
        };
        assert!(is_version(&version));
        assert_ne!(version, version_of("x".repeat(MAX_NOTE_BYTES).as_bytes()));
        assert_eq!(
            fs::metadata(&path).unwrap().len(),
            (MAX_NOTE_BYTES + 10) as u64
        );
        assert!(matches!(
            t.0.read_note(&folder, &id),
            Err(NotesError::TooLarge { .. })
        ));
    }

    /// A move never replaces a file another program put at the target, in one operation.
    #[test]
    fn a_move_never_replaces_a_file_at_the_target() {
        let t = TempNotes::new("no-replace");
        let dir = t.1.join("plain");
        fs::create_dir_all(&dir).unwrap();
        let own = OwnWrites::default();
        fs::write(dir.join("a.md"), "mine").unwrap();
        fs::write(dir.join("b.md"), "theirs").unwrap();
        let error = move_file(&own, &dir.join("a.md"), &dir.join("b.md")).unwrap_err();
        assert!(
            matches!(&error, NotesError::Io { source, .. } if source.kind() == io::ErrorKind::AlreadyExists),
            "{error}"
        );
        assert_eq!(fs::read_to_string(dir.join("a.md")).unwrap(), "mine");
        assert_eq!(fs::read_to_string(dir.join("b.md")).unwrap(), "theirs");
        move_file(&own, &dir.join("a.md"), &dir.join("c.md")).unwrap();
        assert_eq!(fs::read_to_string(dir.join("c.md")).unwrap(), "mine");
        // A change of case only renames the file itself.
        move_file(&own, &dir.join("c.md"), &dir.join("C.md")).unwrap();
        assert!(names(&dir).contains(&"C.md".to_owned()));
        // Two broken indexes in one millisecond get two names.
        fs::write(dir.join(META_FILE), "{").unwrap();
        set_aside(&own, &dir.join(META_FILE)).unwrap();
        fs::write(dir.join(META_FILE), "{ again").unwrap();
        set_aside(&own, &dir.join(META_FILE)).unwrap();
        let aside = names(&dir)
            .into_iter()
            .filter(|n| n.starts_with("folder.json.broken-"))
            .count();
        assert_eq!(aside, 2);
    }

    /// The other app holding one scope never holds up work on another.
    #[test]
    fn a_busy_scope_does_not_hold_up_another() {
        let t = TempNotes::new("busy-other");
        t.0.create_note(&general(), "a").unwrap();
        let held = ScopeLock::acquire(&scope_dir(&t, &general()), LOCK_TIMEOUT).unwrap();
        let store = t.0.clone();
        let blocked = std::thread::spawn(move || store.create_note(&general(), "waits"));
        std::thread::sleep(std::time::Duration::from_millis(50));
        let started = std::time::Instant::now();
        t.0.create_note(&project(), "free").unwrap();
        t.0.list_notes(&project()).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_millis(1000));
        drop(held);
        blocked.join().unwrap().unwrap();
    }

    #[test]
    fn adopted_files_get_distinct_orders() {
        let t = TempNotes::new("adopt-order");
        let folder = general();
        t.0.create_note(&folder, "own").unwrap();
        let dir = scope_dir(&t, &folder);
        for n in 0..5 {
            fs::write(dir.join(format!("outside {n}.md")), "x").unwrap();
        }
        let orders: HashSet<u32> =
            t.0.list_notes(&folder)
                .unwrap()
                .into_iter()
                .map(|n| n.order)
                .collect();
        assert_eq!(orders.len(), 6);
    }

    /// The window never gets a path: the folder names the person, the file name is the title.
    #[test]
    fn errors_reach_the_window_without_a_path() {
        let error = NotesError::Io {
            path: PathBuf::from(r"C:\Users\Someone\AppData\notes\general\Secret plan.md"),
            source: io::Error::from(io::ErrorKind::PermissionDenied),
        };
        let shown = serde_json::to_value(&error).unwrap();
        let shown = shown.as_str().unwrap();
        assert!(
            shown.starts_with("The note file cannot be read or written"),
            "{shown}"
        );
        assert!(
            !shown.contains("Someone") && !shown.contains("Secret"),
            "{shown}"
        );
        assert!(error.to_string().contains("Secret plan.md"));
    }

    #[test]
    fn stale_temporary_files_are_removed_on_opening() {
        let t = TempNotes::new("stale-temp");
        let folder = general();
        t.0.create_note(&folder, "a").unwrap();
        let dir = scope_dir(&t, &folder);
        let old = dir.join(".a.md.4711.1.tmp");
        let fresh = dir.join(".a.md.4711.2.tmp");
        let other = dir.join(".not-ours.tmp");
        for path in [&old, &fresh, &other] {
            fs::write(path, "half").unwrap();
        }
        let long_ago = SystemTime::now() - STALE_TEMP - std::time::Duration::from_secs(60);
        fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(long_ago)
            .unwrap();
        t.0.list_notes(&folder).unwrap();
        assert!(!old.exists());
        assert!(fresh.exists());
        assert!(other.exists());
        assert!(is_temp_name(".folder.json.12.0.tmp"));
        assert!(!is_temp_name(".x.tmp"));
        assert!(!is_temp_name("a.md.1.2.tmp"));
    }

    /// The shared test vector of ADR 0025: Hangar Note checks the same three values.
    #[test]
    fn stable_ids_match_the_shared_test_vector() {
        assert_eq!(
            stable_id("general", "Idea.md"),
            "ac27f523-b8fe-4881-8d5d-7d91b6d8f214"
        );
        assert_eq!(
            stable_id("0123456789abcdef0123456789abcdef", "Plan (2).md"),
            "4d02da19-af23-46b3-ae54-9be992402315"
        );
        assert_eq!(
            stable_id("general/.trash", "1700000000000-Old idea.md"),
            "f73a68fe-c535-43ce-871c-cdb806e41527"
        );
    }

    /// Hangar Note's entry rules as it reported them (contract "notes-shared 1"), written out
    /// independently of Hangar's own check: it drops an entry that breaks one.
    fn hangar_note_accepts(file: &str, id: &str) -> bool {
        let canonical_id = id.len() == 36
            && id.bytes().enumerate().all(|(i, b)| match i {
                8 | 13 | 18 | 23 => b == b'-',
                _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
            });
        // Hangar Note's device names, amendment of 2026-11-28 (N6) included.
        let device = file
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end_matches([' ', '.'])
            .to_ascii_uppercase();
        let port = |prefix: &str| {
            device.strip_prefix(prefix).is_some_and(|rest| {
                [
                    "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³",
                ]
                .contains(&rest)
            })
        };
        let reserved = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&device.as_str())
            || port("COM")
            || port("LPT");
        canonical_id
            && !file.is_empty()
            && file.len() <= 255
            && file != ".."
            && !file.starts_with('.')
            && !file.contains(['/', '\\'])
            && !file
                .chars()
                .any(|c| c.is_control() || "<>:\"|?*".contains(c))
            && !reserved
    }

    #[test]
    fn every_name_and_id_hangar_writes_passes_hangar_notes_rules() {
        let t = TempNotes::new("shared-rules");
        let folder = general();
        let titles = [
            "Plan".to_owned(),
            ".hidden".to_owned(),
            "CON".to_owned(),
            "COM0".to_owned(),
            "conin$".to_owned(),
            "LPT\u{B9}.md".to_owned(),
            "a/b\\c:d".to_owned(),
            "😀".repeat(MAX_TITLE_CHARS),
            "ä".repeat(MAX_TITLE_CHARS),
            "x".repeat(MAX_TITLE_CHARS),
            "End. . ".to_owned(),
        ];
        let mut ids = Vec::new();
        for title in &titles {
            // Twice, so the second gets a ` (2)` name.
            ids.push(t.0.create_note(&folder, title).unwrap());
            ids.push(t.0.create_note(&folder, title).unwrap());
        }
        let dir = scope_dir(&t, &folder);
        fs::write(dir.join("From outside.md"), "x").unwrap();
        fs::write(dir.join(".dotfile.md"), "x").unwrap();
        t.0.list_notes(&folder).unwrap();
        for id in ids.iter().take(6) {
            t.0.delete_note(&folder, id).unwrap();
        }
        t.0.list_trash(&folder).unwrap();

        let meta = json_of(&dir.join(META_FILE));
        let notes = meta["notes"].as_array().unwrap();
        assert_eq!(notes.len(), 2 * titles.len() - 6 + 1, "{notes:?}");
        for note in notes {
            let (file, id) = (note["file"].as_str().unwrap(), note["id"].as_str().unwrap());
            assert!(hangar_note_accepts(file, id), "{file} {id}");
        }
        // The dotfile is not adopted: Hangar Note skips every dotfile.
        assert!(!notes.iter().any(|n| n["file"] == ".dotfile.md"));
        let trash = json_of(&dir.join(TRASH_DIR).join(TRASH_META_FILE));
        let items = trash["items"].as_array().unwrap();
        assert_eq!(items.len(), 6);
        for item in items {
            let (file, id) = (item["file"].as_str().unwrap(), item["id"].as_str().unwrap());
            assert!(hangar_note_accepts(file, id), "{file} {id}");
        }
        assert!(hangar_note_accepts("a.md", &new_id()));
        assert!(hangar_note_accepts("a.md", &stable_id("general", "A.md")));
        // A name taken from a very long title still fits the trash prefix.
        let long = format!("{}.md", "😀".repeat(MAX_STEM_CHARS));
        assert!(trash_file_name(1_700_000_000_000, &long).len() <= 255 - 8);
    }

    /// The same version rule in both apps: lowercase hex SHA-256 of the bytes, an empty file the
    /// hash of the empty input. Sizes as in Hangar Note: 1 MiB per note, 4 MiB per index.
    #[test]
    fn versions_and_limits_match_hangar_note() {
        let t = TempNotes::new("shared-version");
        let id = t.0.create_note(&general(), "empty").unwrap();
        assert_eq!(
            t.0.read_note_versioned(&general(), &id)
                .unwrap()
                .version
                .unwrap(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(MAX_NOTE_BYTES, 1024 * 1024);
        assert_eq!(MAX_META_BYTES, 4 * 1024 * 1024);
    }

    /// Cleaning up stale temporary files never reaches through a linked trash: a file of the
    /// temporary name in the link's target, however old, stays.
    #[test]
    fn stale_temp_cleanup_never_follows_a_linked_trash() {
        let t = TempNotes::new("stale-link");
        let folder = general();
        t.0.create_note(&folder, "a").unwrap();
        let outside = t.1.join("outside");
        fs::create_dir_all(&outside).unwrap();
        let victim = outside.join(".important.md.4711.1.tmp");
        fs::write(&victim, "not ours").unwrap();
        let long_ago = SystemTime::now() - STALE_TEMP - std::time::Duration::from_secs(60);
        fs::File::options()
            .write(true)
            .open(&victim)
            .unwrap()
            .set_modified(long_ago)
            .unwrap();
        if !link_dir(&outside, &scope_dir(&t, &folder).join(TRASH_DIR)) {
            eprintln!("skipped: no folder link could be made");
            return;
        }
        t.0.list_notes(&folder).unwrap();
        assert_eq!(fs::read_to_string(&victim).unwrap(), "not ours");
    }

    /// On Unix a move takes regular files only, never a link (its target would get a name).
    #[cfg(unix)]
    #[test]
    fn a_move_refuses_a_link() {
        let t = TempNotes::new("move-link");
        let dir = t.1.join("plain");
        fs::create_dir_all(&dir).unwrap();
        fs::write(t.1.join("target.md"), "elsewhere").unwrap();
        std::os::unix::fs::symlink(t.1.join("target.md"), dir.join("a.md")).unwrap();
        assert!(move_file(&OwnWrites::default(), &dir.join("a.md"), &dir.join("b.md")).is_err());
        assert!(!dir.join("b.md").exists());
    }

    // Reading the shared folder as Hangar Note does (its ADR 0005, security review of
    // 2026-11-27): the same tests, so both apps show the same list for the same folder.

    /// Adds raw entries to a scope's `folder.json`, as another program could write them.
    fn push_entries(dir: &Path, entries: &[serde_json::Value]) {
        let path = dir.join(META_FILE);
        let mut meta = json_of(&path);
        meta["notes"]
            .as_array_mut()
            .unwrap()
            .extend(entries.iter().cloned());
        fs::write(&path, meta.to_string()).unwrap();
    }

    /// Every file below `dir` with its bytes, the names in `except` left out.
    fn snapshot_except(dir: &Path, except: &[&str]) -> Vec<(PathBuf, Vec<u8>)> {
        let mut found = Vec::new();
        let mut open = vec![dir.to_path_buf()];
        while let Some(next) = open.pop() {
            for entry in fs::read_dir(&next).unwrap().flatten() {
                let path = entry.path();
                if except.iter().any(|name| entry.file_name() == *name) {
                    continue;
                }
                if path.is_dir() {
                    open.push(path);
                } else {
                    found.push((path.clone(), fs::read(&path).unwrap()));
                }
            }
        }
        found.sort();
        found
    }

    #[test]
    fn a_typed_title_loses_its_invisible_characters() {
        assert_eq!(validate_title(" a\u{202E}b\u{200B} ").unwrap(), "ab");
        assert_eq!(
            validate_title("Plan \u{1F468}\u{200D}\u{1F4BB}").unwrap(),
            "Plan \u{1F468}\u{200D}\u{1F4BB}"
        );
        assert!(validate_title("\u{202E}\u{200B}").is_err());
    }

    /// A title from `folder.json` is cleaned up on reading like a typed one, so no direction
    /// override or overlong title reaches the list or the search, and deleting the note keeps its
    /// ID in the trash record instead of losing it there.
    #[test]
    fn foreign_titles_are_normalized_and_the_note_keeps_its_id() {
        let t = TempNotes::new("foreign-titles");
        let folder = general();
        t.0.create_note(&folder, "own").unwrap();
        let dir = scope_dir(&t, &folder);
        fs::write(dir.join("Bidi.md"), "marker-bidi-1e4").unwrap();
        fs::write(dir.join("Long.md"), "marker-long-7c9").unwrap();
        let bidi = "00000000-0000-4000-8000-000000000201";
        let long = "00000000-0000-4000-8000-000000000202";
        let overlong = "x".repeat(MAX_TITLE_CHARS + 1);
        push_entries(
            &dir,
            &[
                serde_json::json!({ "id": bidi, "title": "abc\u{202E}gpj.md", "file": "Bidi.md", "order": 1 }),
                serde_json::json!({ "id": long, "title": overlong, "file": "Long.md", "order": 2 }),
            ],
        );
        let before = fs::read(dir.join(META_FILE)).unwrap();

        let listed = t.0.list_notes(&folder).unwrap();
        let title = |id: &str| listed.iter().find(|n| n.id == id).unwrap().title.clone();
        assert_eq!(title(bidi), "abcgpj.md");
        assert_eq!(title(long), "Long", "the file's stem stands in");
        for note in &listed {
            assert!(validate_title(&note.title).is_ok_and(|ok| ok == note.title));
        }
        let hits = t.0.search("marker-bidi").unwrap();
        assert_eq!(hits[0].title, "abcgpj.md");
        assert_eq!(
            fs::read(dir.join(META_FILE)).unwrap(),
            before,
            "reading alone rewrites nothing"
        );

        t.0.delete_note(&folder, bidi).unwrap();
        t.0.delete_note(&folder, long).unwrap();
        // A trash record another program wrote with such a title keeps its ID too.
        let trash_meta = dir.join(TRASH_DIR).join(TRASH_META_FILE);
        let mut records = json_of(&trash_meta);
        for item in records["items"].as_array_mut().unwrap() {
            if item["id"] == bidi {
                item["title"] = serde_json::Value::from("x\u{202E}y\u{7}");
            }
        }
        fs::write(&trash_meta, records.to_string()).unwrap();
        let trashed = t.0.list_trash(&folder).unwrap();
        let ids: HashSet<&str> = trashed.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(ids, HashSet::from([bidi, long]), "{trashed:?}");
        for record in &trashed {
            assert!(validate_title(&record.title).is_ok_and(|ok| ok == record.title));
        }
        assert_eq!(t.0.restore_note(&folder, bidi).unwrap(), bidi);
    }

    /// Contract "notes-shared 1", amendment of 2026-11-28 (H1), Hangar Note's test: the line and
    /// paragraph separators U+2028 and U+2029 count as control characters on every way a title
    /// takes. A typed title or a rename with one is refused, a new file name gets `_` for it, an
    /// index entry with one is shown under its file's name, and a file name with one gives the
    /// fallback title.
    #[test]
    fn line_and_paragraph_separators_never_reach_a_title() {
        for separator in ['\u{2028}', '\u{2029}'] {
            let title = format!("Plan{separator}B");
            assert!(validate_title(&title).is_err(), "{title:?}");
            assert_eq!(file_stem(&title), "Plan_B");
            // At the ends they are white space and trimmed away, as a line break is.
            assert_eq!(
                validate_title(&format!("{separator}Plan{separator}")).unwrap(),
                "Plan"
            );
        }

        let t = TempNotes::new("title-separators");
        let folder = general();
        let own = t.0.create_note(&folder, "own").unwrap();
        assert!(matches!(
            t.0.rename_note(&folder, &own, "a\u{2029}b"),
            Err(NotesError::InvalidTitle(_))
        ));
        assert!(matches!(
            t.0.create_note(&folder, "a\u{2028}b"),
            Err(NotesError::InvalidTitle(_))
        ));
        let title = |listed: &[NoteInfo], id: &str| {
            listed.iter().find(|n| n.id == id).unwrap().title.clone()
        };
        assert_eq!(title(&t.0.list_notes(&folder).unwrap(), &own), "own");

        let dir = scope_dir(&t, &folder);
        fs::write(dir.join("Line\u{2028}Break.md"), "marker-zl-3b1").unwrap();
        fs::write(dir.join("Entry.md"), "marker-zp-8d2").unwrap();
        let entry = "00000000-0000-4000-8000-000000000301";
        push_entries(
            &dir,
            &[
                serde_json::json!({ "id": entry, "title": "x\u{2029}y", "file": "Entry.md", "order": 1 }),
            ],
        );
        let listed = t.0.list_notes(&folder).unwrap();
        let by_text = |marker: &str| {
            listed
                .iter()
                .find(|n| t.0.read_note(&folder, &n.id).unwrap() == marker)
                .unwrap()
                .title
                .clone()
        };
        assert_eq!(by_text("marker-zl-3b1"), FALLBACK_STEM);
        assert_eq!(
            by_text("marker-zp-8d2"),
            "Entry",
            "the file's stem stands in"
        );
        assert_eq!(title(&listed, entry), "Entry", "the entry keeps its id");
        for note in &listed {
            assert!(
                !note.title.chars().any(crate::text::is_title_control),
                "{:?}",
                note.title
            );
        }
    }

    /// Contract "notes-shared 1", amendment of 2026-11-28 (N5), Hangar Note's test: a note whose
    /// file name is close to 255 bytes, written by another program with umlauts and emoji, is
    /// adopted and saved.
    #[test]
    fn a_note_with_a_name_close_to_255_bytes_saves() {
        let t = TempNotes::new("long-file-name");
        let folder = general();
        t.0.create_note(&folder, "own").unwrap();
        // Mostly ASCII, so the name is close to 255 in UTF-16 units too, which Windows counts.
        let stem = format!("Gr\u{F6}\u{DF}e \u{1F600} {}", "z".repeat(239));
        let name = format!("{stem}.md");
        assert_eq!(name.len(), MAX_NAME_BYTES);
        assert_eq!(name.encode_utf16().count(), 251);
        let dir = scope_dir(&t, &folder);
        fs::write(dir.join(&name), "marker-long-name-1").unwrap();
        let listed = t.0.list_notes(&folder).unwrap();
        // Longer than a title may be, so it is listed under the fallback title.
        let note = listed
            .iter()
            .find(|n| t.0.read_note(&folder, &n.id).unwrap() == "marker-long-name-1")
            .unwrap();
        assert_eq!(note.title, FALLBACK_STEM);
        t.0.write_note(&folder, &note.id, "marker-long-name-2")
            .unwrap();
        assert_eq!(
            t.0.read_note(&folder, &note.id).unwrap(),
            "marker-long-name-2"
        );
        assert_eq!(
            fs::read_to_string(dir.join(&name)).unwrap(),
            "marker-long-name-2"
        );
        let left: Vec<String> = names(&dir)
            .into_iter()
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
    }

    /// N5: the stale temporary file sweep recognizes old full names and new cut ones alike, and
    /// nothing else (Hangar Note's `only_exact_atomic_temp_names_match`).
    #[test]
    fn only_exact_temp_names_match_old_and_cut_alike() {
        for name in [
            ".Plan.md.4711.3.tmp",
            ".folder.json.1.0.tmp",
            ".a.b.c.md.12.345.tmp",
        ] {
            assert!(is_temp_name(name), "{name}");
        }
        for name in [
            "Plan.md.4711.3.tmp",
            ".Plan.md.4711.tmp",
            ".Plan.md.x.3.tmp",
            ".Plan.md.4711.3x.tmp",
            "..4711.3.tmp",
            ".Plan.md.4711.3.TMP.bak",
            ".Plan.md.-1.3.tmp",
            ".lock",
            "Old.tmp",
        ] {
            assert!(!is_temp_name(name), "{name}");
        }
        let long = format!("{}\u{1F600}{}.md", "x".repeat(61), "y".repeat(200));
        let old = format!(".{long}.4711.3.tmp");
        let cut = crate::persist::atomic_temp_name(&long, 4711, 3);
        assert_ne!(old, cut);
        assert!(is_temp_name(&old), "{old}");
        assert!(is_temp_name(&cut), "{cut}");
    }

    /// Two entries for one note (the same ID, or the same file in another case) would give it two
    /// editors; the first entry wins, the others are dropped.
    #[test]
    fn duplicate_index_entries_are_dropped_and_the_first_wins() {
        let t = TempNotes::new("duplicate-entries");
        let folder = general();
        let own = t.0.create_note(&folder, "own").unwrap();
        let dir = scope_dir(&t, &folder);
        fs::write(dir.join("other.md"), "marker-other-3d1").unwrap();
        let second = "00000000-0000-4000-8000-000000000301";
        push_entries(
            &dir,
            &[
                serde_json::json!({ "id": second, "title": "again", "file": "OWN.md", "order": 5 }),
                serde_json::json!({ "id": own, "title": "same id", "file": "other.md", "order": 6 }),
            ],
        );
        let listed = t.0.list_notes(&folder).unwrap();
        assert_eq!(listed.len(), 2, "{listed:?}");
        assert_eq!(listed[0].id, own);
        assert_eq!(listed[0].title, "own");
        // The duplicate ID's file comes back as a note of its own, under its derived ID.
        assert_eq!(listed[1].id, stable_id(GENERAL_KEY, "other.md"));
        assert!(matches!(
            t.0.read_note(&folder, second),
            Err(NotesError::UnknownNote)
        ));
        assert_eq!(t.0.read_note(&folder, &own).unwrap(), "");

        // The same rule for the trash records.
        t.0.delete_note(&folder, &own).unwrap();
        let trash_meta = dir.join(TRASH_DIR).join(TRASH_META_FILE);
        let mut records = json_of(&trash_meta);
        let first = records["items"][0].clone();
        let mut twin = first.clone();
        twin["title"] = serde_json::Value::from("twin");
        records["items"].as_array_mut().unwrap().push(twin);
        fs::write(&trash_meta, records.to_string()).unwrap();
        let trashed = t.0.list_trash(&folder).unwrap();
        assert_eq!(trashed.len(), 1, "{trashed:?}");
        assert_eq!(trashed[0].title, "own");
    }

    /// An index whose rewrite would be larger than both apps read back is refused with
    /// `notes_index_full` and left as it is, so the scope does not lock itself out.
    #[test]
    fn an_index_too_large_to_read_back_is_not_written() {
        let t = TempNotes::new("index-too-large");
        let folder = general();
        t.0.create_note(&folder, "own").unwrap();
        let path = scope_dir(&t, &folder).join(META_FILE);
        let mut meta = json_of(&path);
        // Compact this is below the read limit; written back pretty it is far above it.
        meta["marker-padding"] =
            serde_json::Value::Array(vec![serde_json::Value::from(1); MAX_META_BYTES / 3]);
        let compact = serde_json::to_vec(&meta).unwrap();
        assert!(compact.len() < MAX_META_BYTES);
        fs::write(&path, &compact).unwrap();

        assert_eq!(t.0.list_notes(&folder).unwrap().len(), 1);
        let refused = t.0.create_note(&folder, "next").unwrap_err();
        assert!(matches!(refused, NotesError::IndexFull(_)), "{refused}");
        assert_eq!(fs::read(&path).unwrap(), compact);
        assert!(
            !scope_dir(&t, &folder).join("next.md").exists(),
            "the empty file went again"
        );
        assert_eq!(t.0.list_notes(&folder).unwrap().len(), 1, "still readable");
    }

    /// A scope adopts files only up to its limit, the same ones on every read (the first by
    /// name); a new note or a restore at the limit is refused, and the index stays readable.
    #[test]
    fn a_full_scope_adopts_no_more_files_and_refuses_new_notes() {
        let t = TempNotes::new("scope-full");
        let store = t.0.clone().with_limits(3, MAX_META_BYTES);
        let folder = general();
        let gone = store.create_note(&folder, "gone").unwrap();
        store.delete_note(&folder, &gone).unwrap();
        let dir = scope_dir(&t, &folder);
        for name in ["d.md", "a.md", "c.md", "b.md"] {
            fs::write(dir.join(name), "marker-flood-5f0").unwrap();
        }
        let titles = |store: &NotesStore| -> Vec<String> {
            store
                .list_notes(&folder)
                .unwrap()
                .into_iter()
                .map(|n| n.title)
                .collect()
        };
        assert_eq!(titles(&store), ["a", "b", "c"]);
        assert_eq!(titles(&store), ["a", "b", "c"], "the same ones again");
        let refused = store.create_note(&folder, "new").unwrap_err();
        assert!(matches!(refused, NotesError::IndexFull(_)), "{refused}");
        assert!(!dir.join("new.md").exists());
        assert!(matches!(
            store.restore_note(&folder, &gone),
            Err(NotesError::IndexFull(_))
        ));
        assert!(
            dir.join(TRASH_DIR).read_dir().unwrap().count() >= 2,
            "the deleted note stays in the trash"
        );
        let orders: Vec<u32> = store
            .list_notes(&folder)
            .unwrap()
            .iter()
            .map(|n| n.order)
            .collect();
        assert_eq!(orders, [0, 1, 2]);
        // Below the limit again, the next file is adopted.
        let first = store.list_notes(&folder).unwrap()[0].id.clone();
        store.delete_note(&folder, &first).unwrap();
        assert_eq!(titles(&store), ["b", "c", "d"]);
    }

    /// Files are adopted only while the index stays below its byte limit, so a scope of long
    /// names never locks itself out: deleting a note still works, and the room it frees takes the
    /// next file.
    #[test]
    fn adoption_keeps_the_index_below_its_byte_limit() {
        let t = TempNotes::new("index-bytes");
        let folder = general();
        t.0.create_note(&folder, "own").unwrap();
        let dir = scope_dir(&t, &folder);
        let base = usize::try_from(fs::metadata(dir.join(META_FILE)).unwrap().len()).unwrap();
        let limit = base + 1200;
        let store = t.0.clone().with_limits(MAX_SCOPE_NOTES, limit);
        let names: Vec<String> = (0..6)
            .map(|n| format!("{n}{}.md", "x".repeat(200)))
            .collect();
        for name in &names {
            fs::write(dir.join(name), "marker-long-6a2").unwrap();
        }
        let files = |store: &NotesStore| -> Vec<String> {
            let listed = store.list_notes(&folder).unwrap().len();
            let meta = json_of(&dir.join(META_FILE));
            let notes = meta["notes"].as_array().unwrap();
            assert_eq!(listed, notes.len());
            notes
                .iter()
                .map(|n| n["file"].as_str().unwrap().to_owned())
                .collect()
        };
        let adopted = files(&store);
        let long = adopted.len() - 1;
        assert!(long >= 1 && long < names.len(), "{adopted:?}");
        let written = usize::try_from(fs::metadata(dir.join(META_FILE)).unwrap().len()).unwrap();
        assert!(written <= limit, "{written} > {limit}");
        assert_eq!(adopted[1..], names[..long], "the first by name");

        let first = store.list_notes(&folder).unwrap()[1].id.clone();
        store.delete_note(&folder, &first).unwrap();
        let after = files(&store);
        assert_eq!(
            after.len(),
            adopted.len(),
            "the freed room took the next file"
        );
        assert!(after.contains(&names[long]), "{after:?}");
    }

    /// A delete whose trash record would not fit (too many records, or too many bytes) is refused
    /// before anything moves; the note stays.
    #[test]
    fn a_delete_into_a_full_trash_is_refused_and_moves_nothing() {
        let lock = crate::notes_lock::LOCK_FILE;
        let t = TempNotes::new("trash-full");
        let store = t.0.clone().with_limits(2, MAX_META_BYTES);
        let folder = general();
        let a = store.create_note(&folder, "a").unwrap();
        let b = store.create_note(&folder, "b").unwrap();
        store.delete_note(&folder, &a).unwrap();
        store.delete_note(&folder, &b).unwrap();
        let c = store.create_note(&folder, "c").unwrap();
        let dir = scope_dir(&t, &folder);
        let before = snapshot_except(&dir, &[lock]);
        let refused = store.delete_note(&folder, &c).unwrap_err();
        assert!(matches!(refused, NotesError::IndexFull(_)), "{refused}");
        assert_eq!(snapshot_except(&dir, &[lock]), before);
        assert_eq!(store.list_notes(&folder).unwrap()[0].id, c);
        assert_eq!(store.list_trash(&folder).unwrap().len(), 2);

        // The same when the record would make trash.json too large.
        let t = TempNotes::new("trash-bytes");
        let id = t.0.create_note(&folder, "d").unwrap();
        let gone = t.0.create_note(&folder, "e").unwrap();
        t.0.delete_note(&folder, &gone).unwrap();
        let dir = scope_dir(&t, &folder);
        let trash_index = dir.join(TRASH_DIR).join(TRASH_META_FILE);
        let mut record = json_of(&trash_index);
        record["marker-padding"] = serde_json::Value::from("p".repeat(2000));
        fs::write(&trash_index, serde_json::to_vec_pretty(&record).unwrap()).unwrap();
        let limit = usize::try_from(fs::metadata(&trash_index).unwrap().len()).unwrap() + 50;
        let store = t.0.clone().with_limits(MAX_SCOPE_NOTES, limit);
        let before = snapshot_except(&dir, &[lock]);
        let refused = store.delete_note(&folder, &id).unwrap_err();
        assert!(matches!(refused, NotesError::IndexFull(_)), "{refused}");
        assert_eq!(snapshot_except(&dir, &[lock]), before);
    }

    /// Security review N1: a rename whose index would grow past its byte limit is refused before
    /// the file moves, so the note keeps its name and stays in the list.
    #[test]
    fn a_rename_past_the_index_limit_is_refused_and_moves_nothing() {
        let lock = crate::notes_lock::LOCK_FILE;
        let t = TempNotes::new("rename-full");
        let folder = general();
        let id = t.0.create_note(&folder, "a").unwrap();
        let dir = scope_dir(&t, &folder);
        let limit = usize::try_from(fs::metadata(dir.join(META_FILE)).unwrap().len()).unwrap() + 20;
        let store = t.0.clone().with_limits(MAX_SCOPE_NOTES, limit);
        let before = snapshot_except(&dir, &[lock]);
        let refused = store
            .rename_note(&folder, &id, &"b".repeat(MAX_TITLE_CHARS))
            .unwrap_err();
        assert!(matches!(refused, NotesError::IndexFull(_)), "{refused}");
        assert_eq!(snapshot_except(&dir, &[lock]), before);
        let notes = store.list_notes(&folder).unwrap();
        assert_eq!((notes.len(), notes[0].id.as_str()), (1, id.as_str()));
        // A rename that fits still goes through.
        store.rename_note(&folder, &id, "c").unwrap();
        assert!(dir.join("c.md").is_file());
    }

    /// Security review N1: a restore whose entry would not fit the scope's index is refused
    /// before the file leaves the trash; the trash keeps the note and its record.
    #[test]
    fn a_restore_past_the_index_limit_is_refused_and_moves_nothing() {
        let lock = crate::notes_lock::LOCK_FILE;
        let t = TempNotes::new("restore-full");
        let folder = general();
        let gone =
            t.0.create_note(&folder, &"g".repeat(MAX_TITLE_CHARS))
                .unwrap();
        t.0.delete_note(&folder, &gone).unwrap();
        t.0.create_note(&folder, "own").unwrap();
        let dir = scope_dir(&t, &folder);
        let limit = usize::try_from(fs::metadata(dir.join(META_FILE)).unwrap().len()).unwrap() + 50;
        let store = t.0.clone().with_limits(MAX_SCOPE_NOTES, limit);
        let before = snapshot_except(&dir, &[lock]);
        let refused = store.restore_note(&folder, &gone).unwrap_err();
        assert!(matches!(refused, NotesError::IndexFull(_)), "{refused}");
        assert_eq!(snapshot_except(&dir, &[lock]), before);
        assert_eq!(store.list_notes(&folder).unwrap().len(), 1);
        let trashed = store.list_trash(&folder).unwrap();
        assert_eq!((trashed.len(), trashed[0].id.as_str()), (1, gone.as_str()));
        // With room again it comes back under its ID.
        assert_eq!(t.0.restore_note(&folder, &gone).unwrap(), gone);
    }

    /// A skipped or replaced entry is logged once per index file and process, not on every read.
    #[test]
    fn index_findings_are_logged_once_per_file() {
        let t = TempNotes::new("log-once");
        let path = t.1.join(META_FILE);
        assert!(log_once(&path, "marker-kind", "x"));
        assert!(!log_once(&path, "marker-kind", "x"));
        assert!(log_once(&path, "marker-other", "x"));
        assert!(log_once(&t.1.join("other.json"), "marker-kind", "x"));
    }
}
