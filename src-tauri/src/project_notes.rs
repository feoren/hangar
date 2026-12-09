//! Shared project notes, phase 1 (ADR 0006: `docs/wiki/pages/decisions/0006-encrypted-project-notes.md`).
//!
//! Notes that travel with the repository, encrypted, in its main worktree:
//!
//! ```text
//! .hangar/notes/
//!   .gitattributes   "* -text -diff -merge": bytes stay as written, no text diff, no merge
//!   README.md        what the folder is, no project data
//!   vault.json       format, random vault id, mode and (solo) the code slot
//!   <note id>.note   one encrypted file per note (format in `hangar_team_crypto::notes`)
//! ```
//!
//! Phase 1 is solo mode: the key ring lives in the OS keychain (service [`KEYCHAIN_SERVICE`],
//! account `notes/<vault id>`) and in `vault.json`'s code slot under the notes recovery code,
//! which setup shows once and which unlocks the notes on another clone. Team vaults
//! (`"mode": "team"`, phase 2) take their key ring from the team (module [`team`]).
//!
//! Hangar writes a note only when its decrypted content changed, never commits and stages
//! nothing except the files of a conflict it resolved. The one exception to "content changed":
//! once a team's ring has a newer key than a note, the note is re-encrypted under the newest key
//! if this computer knew its exact file before (module [`seen`]); a team note under an older key
//! that it did not know stays as it is and is listed with `oldKey` (ADR 0006, "Old keys after a
//! removal"). Hangar's own writes always use the ring's newest key. Deleting
//! moves the encrypted file into the app data folder (`notes/shared/<vault id>/.trash/`), so
//! Undo works as for private notes. Decrypted text is never written to disk. Contents, titles and
//! keys are never logged.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use hangar_team_crypto::notes::{
    self as crypto, KeyId, KeyRing, NotesCryptoError, NotesRecoveryCode, VaultId, MAX_FILE_LEN,
};
use hangar_team_crypto::recovery::RecoveryError;
use hangar_team_crypto::OsEntropy;
use serde::{Deserialize, Serialize, Serializer};
use zeroize::Zeroizing;

use crate::git::{self, Git, GitError};
use crate::lock;
use crate::notes::{
    self, NoteDelete, NoteFolder, NoteInfo, NoteRename, NoteText, NoteWrite, NotesError,
    NotesStore, SearchHit, TrashInfo,
};
use crate::notes_lock::{is_version, version_of, LockError, ScopeLock, LOCK_TIMEOUT};
use crate::persist::{create_private_dir, open_regular, read_regular_capped, write_atomic};
use crate::secrets::{SecretError, SecretStore};

/// Keychain service of the notes key rings. One for release and debug builds alike: a key ring
/// is data of the person, not a device identity, and a dev build must open the same notes.
pub const KEYCHAIN_SERVICE: &str = "hangar-notes";
/// The folder inside the main worktree.
pub const NOTES_PATH: &str = ".hangar/notes";
/// Below the private notes folder of the app data: per vault, the trash of deleted shared notes.
pub const SHARED_TRASH_DIR: &str = "shared";
pub const VAULT_FILE: &str = "vault.json";
/// Suggested name and type of the file the recovery code is saved to.
pub const CODE_FILE_NAME: &str = "hangar-notes-recovery-code.txt";
pub const CODE_FILE_FILTER: (&str, &str) = ("Text", "txt");
/// How long a copied recovery code stays on the clipboard.
pub const CODE_CLIPBOARD_TTL: std::time::Duration = std::time::Duration::from_secs(60);
const README_FILE: &str = "README.md";
const ATTRIBUTES_FILE: &str = ".gitattributes";
const ATTRIBUTES: &str = "* -text -diff -merge\n";
const README: &str = "# Encrypted Hangar project notes\n\n\
Each `.note` file in this folder is one note written in Hangar, encrypted end to end. Hangar \
opens them with a key kept on your computer, or with the notes recovery code on another \
computer. Titles, texts and times are inside the encryption; editing these files by hand makes \
a note unreadable.\n";
const VAULT_FORMAT: u64 = 1;
const NOTE_EXTENSION: &str = ".note";
const META_VERSION: u64 = 1;
const MAX_VAULT_BYTES: usize = 64 * 1024;
const TRASH_DIR: &str = ".trash";
/// The label "other version" of a conflict copy's title: short, one line.
const MAX_LABEL_CHARS: usize = 40;
/// Notes a vault lists at most; a folder with more files is not read further.
const MAX_NOTES: usize = 5000;
/// Bytes one scan of a vault reads at most; beyond that, files count as unreadable.
const MAX_SCAN_BYTES: u64 = 256 * 1024 * 1024;
/// A prepared setup whose dialog was left open longer than this starts again.
const PENDING_TTL: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// Title of a note whose own title the app would refuse, until the window names it.
const FALLBACK_TITLE: &str = "Note";
/// The label of a copy's title until the window names it (`sharedNotes.otherVersion`).
const FALLBACK_LABEL: &str = "other version";
/// The OS lock every write below `.hangar/notes` holds, in the Git common dir (ADR 0036,
/// contract "shared-vault 1"): outside the work tree, never tracked, one per repository.
pub const LOCK_FILE: &str = "hangar-notes.lock";

#[derive(Debug, thiserror::Error)]
pub enum ProjectNotesError {
    #[error("Shared notes need a Git repository")]
    NotRepository,
    #[error("Shared notes are already turned on in this repository")]
    AlreadyOn,
    #[error("Shared notes are not turned on in this repository")]
    NotOn,
    #[error("Start turning on shared notes again")]
    NoSetup,
    #[error("Shared notes are locked on this computer")]
    Locked,
    #[error("vault.json is damaged")]
    Damaged,
    #[error("These notes were made with a newer version of Hangar")]
    NewerFormat,
    #[error("These shared notes belong to a team; they open with the team, no code is needed")]
    TeamVault,
    /// The team's newest key may be known to someone who left; an owner or admin renews it.
    #[error("Waiting for an owner or admin to renew the notes key; saving is paused")]
    Renewing,
    #[error("This folder is not linked to a team project")]
    NotLinked,
    /// Restoring under a new id would re-encrypt a team note under an old key that this
    /// computer did not know, and so hide its key (ADR 0006, "Old keys after a removal").
    #[error(
        "[notes_restore_old_key] Not restored: this note was written with an old key and the \
         same note is back in the folder; delete that one first"
    )]
    RestoreOldKey,
    #[error(transparent)]
    Team(#[from] crate::team::TeamError),
    #[error("Note not found")]
    UnknownNote,
    #[error("The note cannot be opened")]
    Unreadable,
    #[error("Invalid title: {0}")]
    InvalidTitle(&'static str),
    #[error("Invalid label")]
    InvalidLabel,
    #[error("Note too large: {size} bytes, at most {max} allowed")]
    TooLarge { size: usize, max: usize },
    #[error("Shared notes are encrypted and have no readable file to show")]
    NoFile,
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error("The notes folder is a link or lies outside the repository; Hangar does not use it")]
    UnsafeFolder,
    #[error("The keychain holds notes keys this version cannot read; they were left as they are")]
    KeychainUnusable,
    #[error("Too many notes keys for the keychain")]
    TooManyKeys,
    #[error(transparent)]
    Git(#[from] GitError),
    #[error(transparent)]
    Keychain(#[from] SecretError),
    #[error("Encryption failed: {0}")]
    Crypto(#[from] NotesCryptoError),
    #[error("File {path} cannot be read or written: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    /// The repository's `hangar-notes.lock` cannot be used (no verified Git common dir, a
    /// refused place, a lock entry that is no plain file): nothing is written without it.
    #[error("[notes_lock_unavailable] Not saved: the repository's lock cannot be used")]
    LockUnavailable,
    /// Another program held `hangar-notes.lock` for [`LOCK_TIMEOUT`].
    #[error(
        "[notes_busy] The notes are busy in another program (Hangar Note); try again in a moment"
    )]
    Busy,
    #[error("Invalid note version")]
    InvalidVersion,
    /// This computer knew the vault as a team's, and `vault.json` now says solo with the same id:
    /// whoever left the team could have rewritten it, and the solo key is one that person may
    /// hold (ADR 0006, "Back to solo").
    #[error(
        "[notes_downgraded] Locked: these shared notes belonged to a team here and the file now \
         says they are private; nothing is saved or learned until the team's file is back"
    )]
    Downgraded,
}

impl Serialize for ProjectNotesError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

fn io_error(path: &Path) -> impl FnOnce(io::Error) -> ProjectNotesError + '_ {
    move |source| ProjectNotesError::Io {
        path: path.to_path_buf(),
        source,
    }
}

fn title_error(error: NotesError) -> ProjectNotesError {
    match error {
        NotesError::InvalidTitle(reason) => ProjectNotesError::InvalidTitle(reason),
        _ => ProjectNotesError::InvalidTitle("invalid"),
    }
}

// ---------------------------------------------------------------------------------------------
// States the window shows

/// Why the Shared group is locked; each reason has at most one action in the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LockReason {
    /// Solo vault without its key on this computer: "Enter the notes recovery code".
    NeedsCode,
    /// A team vault of a team this person is not in; no action.
    Team,
    /// A team vault of a team of this person, but this clone is not linked: "Link this folder".
    Link,
    /// A team vault whose key this computer does not have yet (connecting, confirmation,
    /// waiting for the key); no action.
    Waiting,
    /// A team vault on a team server of protocol version 1; no action (owners and admins are
    /// told to update the server).
    OldServer,
    /// `vault.json` cannot be read; no action.
    Damaged,
    /// A vault this computer knew as a team's now says solo; no action ([`ProjectNotesError::Downgraded`]).
    Downgraded,
}

/// A conflict Hangar resolved: the note kept and the copy made of the other version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedConflict {
    pub title: String,
    /// Title of the copy; `None` when the other side had deleted the note or both were equal.
    pub copy: Option<String>,
}

/// State of the Shared group for one working folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SharedStatus {
    /// Not inside a Git repository (or no git): the window shows no Shared group.
    Unavailable,
    /// No `.hangar/notes/vault.json`: the setup line.
    Off,
    Locked {
        reason: LockReason,
    },
    /// `vault.json` of a newer format: read only, no action.
    NewerFormat,
    Unlocked {
        /// Changes below `.hangar/notes` that are not committed yet.
        uncommitted: usize,
        /// `.gitignore` keeps the folder out of Git.
        ignored: bool,
        /// Note files that do not open here (another key, another vault, damaged, newer).
        unreadable: usize,
        /// Conflicts resolved by this call.
        resolved: Vec<ResolvedConflict>,
        /// A team vault whose key is being renewed: readable, saving is refused.
        renewing: bool,
        /// A team vault (its key ring comes from the team); false for a solo vault.
        team: bool,
    },
}

/// What typing a notes recovery code did. A wrong code is an answer, not an error, so the window
/// can say which kind of wrong in its own language.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum Unlock {
    Unlocked {
        status: SharedStatus,
    },
    /// Well formed, but it does not open this vault's code slot.
    WrongCode,
    /// The checksum does not match.
    Typo,
    /// A team recovery code was typed.
    TeamCode,
}

/// What saving the recovery code as a file did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum SaveCode {
    Saved {
        path: String,
    },
    Cancelled,
    /// The chosen place is inside the repository or another Git work tree; nothing was written.
    InsideRepository,
}

// ---------------------------------------------------------------------------------------------
// vault.json

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultMode {
    Solo { code_slot: String },
    Team { team: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Vault {
    pub vault: VaultId,
    pub mode: VaultMode,
}

/// What `vault.json` holds, as far as this version understands it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultFile {
    Known(Vault),
    /// A newer format or an unknown mode.
    Newer,
    Damaged,
}

fn is_hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Reads `vault.json`. Unknown keys are tolerated (a later minor addition); a missing or
/// malformed required key is damage.
pub fn parse_vault(bytes: &[u8]) -> VaultFile {
    let Ok(serde_json::Value::Object(map)) = serde_json::from_slice::<serde_json::Value>(bytes)
    else {
        return VaultFile::Damaged;
    };
    let text = |key: &str| map.get(key).and_then(serde_json::Value::as_str);
    match map.get("format").and_then(serde_json::Value::as_u64) {
        Some(VAULT_FORMAT) => {}
        Some(format) if format > VAULT_FORMAT => return VaultFile::Newer,
        _ => return VaultFile::Damaged,
    }
    let Some(vault) = text("vault").and_then(VaultId::from_hex) else {
        return VaultFile::Damaged;
    };
    let mode = match text("mode") {
        Some("solo") => match text("codeSlot") {
            Some(slot) if !slot.is_empty() => VaultMode::Solo {
                code_slot: slot.to_owned(),
            },
            _ => return VaultFile::Damaged,
        },
        Some("team") => match text("team") {
            Some(team) if is_hex(team, 16) => VaultMode::Team {
                team: team.to_owned(),
            },
            _ => return VaultFile::Damaged,
        },
        Some(_) => return VaultFile::Newer,
        None => return VaultFile::Damaged,
    };
    VaultFile::Known(Vault { vault, mode })
}

/// `vault.json` as Hangar writes it: keys in a fixed order, pretty printed, LF, final newline.
pub fn vault_json(vault: &Vault) -> String {
    let quote = |text: &str| serde_json::Value::String(text.to_owned()).to_string();
    let (mode, extra) = match &vault.mode {
        VaultMode::Solo { code_slot } => {
            ("solo", format!("  \"codeSlot\": {}\n", quote(code_slot)))
        }
        VaultMode::Team { team } => ("team", format!("  \"team\": {}\n", quote(team))),
    };
    format!(
        "{{\n  \"format\": {VAULT_FORMAT},\n  \"vault\": {},\n  \"mode\": {},\n{extra}}}\n",
        quote(&vault.vault.to_hex()),
        quote(mode)
    )
}

// ---------------------------------------------------------------------------------------------
// The plaintext inside a note

/// The metadata line before the Markdown. Field order is the file order. Title and last editor
/// are inside the encryption, so they are wiped when dropped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteMeta {
    pub v: u64,
    #[serde(with = "wiped_text")]
    pub title: Zeroizing<String>,
    /// Unix time in milliseconds.
    pub created: u64,
    pub updated: u64,
    /// Display name of the last editor in team mode; empty in solo mode.
    #[serde(with = "wiped_text")]
    pub by: Zeroizing<String>,
}

/// A JSON string as `Zeroizing<String>` (`zeroize` is built without its `serde` feature): the
/// decoded `String` moves into it without a copy.
pub(crate) mod wiped_text {
    use serde::{Deserialize, Deserializer, Serializer};
    use zeroize::Zeroizing;

    pub fn serialize<S: Serializer>(text: &Zeroizing<String>, out: S) -> Result<S::Ok, S::Error> {
        out.serialize_str(text)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(input: D) -> Result<Zeroizing<String>, D::Error> {
        String::deserialize(input).map(Zeroizing::new)
    }
}

/// Counts the bytes written to it and keeps none, to size a wiped buffer before writing into it.
struct ByteCount(usize);

impl io::Write for ByteCount {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// A decrypted note.
#[derive(Clone, PartialEq, Eq)]
pub struct Plain {
    pub meta: NoteMeta,
    pub body: Zeroizing<String>,
}

impl std::fmt::Debug for Plain {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Plain(..)")
    }
}

/// One JSON line, a line feed, then the Markdown.
/// The meta line is measured first and written straight into the one buffer of its final size:
/// a growing buffer would leave unwiped copies of the title behind.
pub fn encode_plain(plain: &Plain) -> Result<Zeroizing<Vec<u8>>, ProjectNotesError> {
    let mut count = ByteCount(0);
    serde_json::to_writer(&mut count, &plain.meta).map_err(|_| NotesCryptoError::Malformed)?;
    let mut out = Zeroizing::new(Vec::with_capacity(count.0 + 1 + plain.body.len()));
    serde_json::to_writer(&mut *out, &plain.meta).map_err(|_| NotesCryptoError::Malformed)?;
    out.push(b'\n');
    out.extend_from_slice(plain.body.as_bytes());
    Ok(out)
}

/// `untitled` is the title shown for a note whose own title the app would refuse.
pub fn decode_plain(bytes: &[u8], untitled: &str) -> Result<Plain, ProjectNotesError> {
    let split = bytes
        .iter()
        .position(|b| *b == b'\n')
        .ok_or(ProjectNotesError::Unreadable)?;
    let mut meta: NoteMeta =
        serde_json::from_slice(&bytes[..split]).map_err(|_| ProjectNotesError::Unreadable)?;
    if meta.v != META_VERSION {
        return Err(if meta.v > META_VERSION {
            ProjectNotesError::NewerFormat
        } else {
            ProjectNotesError::Unreadable
        });
    }
    // Any key holder can write a note; a title the app would refuse is shown as `untitled`.
    meta.title = notes::validate_title_wiped(&meta.title)
        .unwrap_or_else(|_| Zeroizing::new(untitled.to_owned()));
    let body =
        std::str::from_utf8(&bytes[split + 1..]).map_err(|_| ProjectNotesError::Unreadable)?;
    Ok(Plain {
        meta,
        body: Zeroizing::new(body.to_owned()),
    })
}

// ---------------------------------------------------------------------------------------------
// Conflicts

/// What to write for a conflicted note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    /// Keep "ours" (stage 2) as it is.
    KeepOurs,
    /// Keep "theirs" (stage 3) under the note's id.
    KeepTheirs,
    /// Keep one under the id and add the other one as a new note with `copy_title`.
    KeepBoth { keep_ours: bool, copy_title: String },
}

/// `Title (other version, Name)` within the title limit; without a name `Title (other version)`.
pub fn copy_title(title: &str, label: &str, by: &str) -> String {
    let suffix = if by.trim().is_empty() {
        format!(" ({label})")
    } else {
        format!(" ({label}, {})", by.trim())
    };
    let room = notes::MAX_TITLE_CHARS.saturating_sub(suffix.chars().count());
    let base: String = title.chars().take(room).collect();
    let joined = format!("{}{suffix}", base.trim_end());
    let capped: String = joined.chars().take(notes::MAX_TITLE_CHARS).collect();
    notes::validate_title(&capped).unwrap_or_else(|_| label.to_owned())
}

/// Lossless resolution of one conflicted note: the version changed later stays under the id
/// (ours on a tie), the other becomes a new note named after its last editor; a side that
/// deleted the note loses to the side that kept it. Equal versions need no copy.
pub fn resolve(ours: Option<&Plain>, theirs: Option<&Plain>, label: &str) -> Option<Resolution> {
    resolve_marked(ours, theirs, label, (false, false))
}

/// [`resolve`] for sides of which some are sealed with an old team key (`old`: ours, theirs).
/// The kept side keeps its exact bytes, the copy is a new encryption under the newest key; a
/// side under an old key must never be that copy, or a note planted with an old key would come
/// out looking like any other. So such a side is the one kept under the id (it stays marked),
/// and when both sides are old and differ the conflict is left to Git. Equal versions keep the
/// side under the newest key.
pub fn resolve_marked(
    ours: Option<&Plain>,
    theirs: Option<&Plain>,
    label: &str,
    old: (bool, bool),
) -> Option<Resolution> {
    let (ours_old, theirs_old) = old;
    match (ours, theirs) {
        (Some(_), None) => Some(Resolution::KeepOurs),
        (None, Some(_)) => Some(Resolution::KeepTheirs),
        (None, None) => None,
        (Some(ours), Some(theirs)) => {
            if ours.meta.title == theirs.meta.title && *ours.body == *theirs.body {
                return Some(if ours_old && !theirs_old {
                    Resolution::KeepTheirs
                } else {
                    Resolution::KeepOurs
                });
            }
            let mut keep_ours = ours.meta.updated >= theirs.meta.updated;
            let (kept_old, copy_old) = if keep_ours {
                (ours_old, theirs_old)
            } else {
                (theirs_old, ours_old)
            };
            if copy_old {
                if kept_old {
                    return None;
                }
                keep_ours = !keep_ours;
            }
            let other = if keep_ours { theirs } else { ours };
            Some(Resolution::KeepBoth {
                keep_ours,
                copy_title: copy_title(&other.meta.title, label, &other.meta.by),
            })
        }
    }
}

/// The source vault of a `vault.json` conflict, as [`move_rule`] needs it.
#[derive(Debug, Clone, Copy)]
struct Source {
    /// The newest key of the source vault's ring (for a team vault the team's ring), if known.
    newest: Option<KeyId>,
    /// Scans of the source vault count as known (`Open::scans_are_known`).
    trusted_run: bool,
}

/// What moving a note from one vault into another does with it (`vault.json` conflict).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveRule {
    /// Left in the other vault: a new encryption would hide an old key nobody here knew.
    Skip,
    /// Moved, but not learned as known (module `seen`).
    Unknown,
    /// Moved and learned as known.
    Known,
}

/// The rule for one note of the source vault: `team` source or solo, sealed with the source
/// ring's `newest` key, the source vault's state lets scans count as known (`trusted_run`, the
/// rule of `Open::scans_are_known`), and this computer `seen` the exact file before.
pub fn move_rule(team: bool, newest: bool, trusted_run: bool, seen: bool) -> MoveRule {
    if !team || seen || (newest && trusted_run) {
        MoveRule::Known
    } else if newest {
        MoveRule::Unknown
    } else {
        MoveRule::Skip
    }
}

/// Checks the label the window sends for conflict copies.
pub fn check_label(label: &str) -> Result<&str, ProjectNotesError> {
    let label = label.trim();
    if label.is_empty()
        || label.chars().count() > MAX_LABEL_CHARS
        || label
            .chars()
            .any(|c| c.is_control() || matches!(c, '(' | ')' | ','))
    {
        return Err(ProjectNotesError::InvalidLabel);
    }
    Ok(label)
}

// ---------------------------------------------------------------------------------------------
// Git

/// The first `worktree` entry of `git worktree list --porcelain`, unless it is bare.
pub fn main_worktree(output: &[u8]) -> Option<PathBuf> {
    let text = String::from_utf8_lossy(output);
    let mut lines = text.lines();
    let first = lines.next()?.strip_prefix("worktree ")?;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if line == "bare" {
            return None;
        }
    }
    Some(git::native_path(first))
}

/// One record of `git status --porcelain=v1 -z`: the XY code and the path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusEntry {
    pub code: String,
    pub path: String,
}

/// Which index stages a conflict of this XY code must have: (ours, theirs). `None` for codes
/// that are not two-sided conflicts (`DD` is handled on its own).
pub fn expected_stages(code: &str) -> Option<(bool, bool)> {
    match code {
        "UU" | "AA" => Some((true, true)),
        "UD" | "AU" => Some((true, false)),
        "DU" | "UA" => Some((false, true)),
        _ => None,
    }
}

impl StatusEntry {
    pub fn unmerged(&self) -> bool {
        matches!(
            self.code.as_str(),
            "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU"
        )
    }
}

pub fn parse_status(output: &[u8]) -> Vec<StatusEntry> {
    let mut entries = Vec::new();
    let mut records = output.split(|b| *b == 0);
    while let Some(record) = records.next() {
        if record.len() < 4 || record.get(2) != Some(&b' ') {
            continue;
        }
        let code = String::from_utf8_lossy(&record[..2]).into_owned();
        let path = String::from_utf8_lossy(&record[3..]).into_owned();
        // Renames and copies carry the old path as a second record.
        if code.starts_with(['R', 'C']) {
            records.next();
        }
        entries.push(StatusEntry { code, path });
    }
    entries
}

/// `<uuid>.note` directly in `.hangar/notes`; the note id, or `None`.
fn note_id_of(name: &str) -> Option<&str> {
    name.strip_suffix(NOTE_EXTENSION)
        .filter(|id| crypto::is_note_id(id))
}

fn note_path_id(path: &str) -> Option<&str> {
    note_id_of(path.strip_prefix(NOTES_PATH)?.strip_prefix('/')?)
}

// ---------------------------------------------------------------------------------------------
// The store

/// Where the shared notes of a working folder live.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Project {
    /// The main worktree (or the folder's own work tree as a fallback).
    pub root: PathBuf,
    pub dir: PathBuf,
    /// The repository's Git common dir, canonical, where `hangar-notes.lock` lives; `None` when
    /// git named none or it lies on a place [`git::gitdir_allowed`] refuses. Writes need it.
    pub common: Option<PathBuf>,
}

/// The lock file of a repository whose common dir is `common`, while that still looks like a git
/// dir: `HEAD` a regular file and `objects` a folder, neither followed through a link. `None`
/// otherwise, and then nothing below `.hangar/notes` is written (fail closed).
fn lock_file(common: &Path) -> Option<PathBuf> {
    let head = fs::symlink_metadata(common.join("HEAD")).ok()?;
    let objects = fs::symlink_metadata(common.join("objects")).ok()?;
    (head.file_type().is_file() && objects.file_type().is_dir()).then(|| common.join(LOCK_FILE))
}

/// The key of a folder in the project cache: its canonical path with `\\?\` dropped and `/`
/// separators, lower case on Windows only (a case-sensitive macOS volume keeps `/Work/app` and
/// `/work/app` apart). `None` for a folder that does not resolve or is not a local one, which is
/// then not cached.
fn project_key(folder: &Path) -> Option<String> {
    if !matches!(
        crate::no_links::folder_place(folder),
        crate::no_links::FolderPlace::Local
    ) {
        return None;
    }
    let real = fs::canonicalize(folder).ok()?;
    let text = real.to_string_lossy();
    let text = match (text.strip_prefix(r"\\?\UNC\"), text.strip_prefix(r"\\?\")) {
        (Some(rest), _) => format!(r"\\{rest}"),
        (None, Some(rest)) => rest.to_owned(),
        (None, None) => text.into_owned(),
    };
    // A backslash is a separator on Windows only; on Unix it may be part of a name.
    Some(if cfg!(windows) {
        text.replace('\\', "/").to_lowercase()
    } else {
        text
    })
}

struct Pending {
    vault: VaultId,
    ring: KeyRing,
    code: NotesRecoveryCode,
    created: Instant,
}

impl Pending {
    fn expired(&self) -> bool {
        self.created.elapsed() > PENDING_TTL
    }
}

/// An unlocked vault: the key ring and where its files are.
struct Open {
    vault: Vault,
    ring: KeyRing,
    project: Project,
    untitled: String,
    /// Saving is refused (a team key being renewed).
    stale: bool,
    /// This run verified the team's log (always true in solo mode, which has no log).
    verified: bool,
    /// The last editor's name a team note carries; empty in solo mode.
    by: String,
}

impl Open {
    fn team(&self) -> bool {
        matches!(self.vault.mode, VaultMode::Team { .. })
    }

    /// A team note sealed with another key than the ring's newest: the definition of an old key
    /// (ADR 0006, "Old keys after a removal"). Every key a team ring gets after its first comes
    /// from a re-seal after a removal (or the solo-to-team switch, whose notes move at once), so
    /// "not the newest" covers every key created before the latest removal-driven one. A solo
    /// vault has one key and no removals: nothing in it is old.
    fn is_old(&self, key: KeyId) -> bool {
        self.team() && key != self.ring.newest().id()
    }

    /// Whether files met by a scan count as known (module [`seen`]): every file of a solo vault;
    /// in a team vault only while this run's verified log knows no removal past the newest key.
    fn scans_are_known(&self) -> bool {
        !self.team() || (self.verified && !self.stale)
    }
}

/// A note a scan opened: its metadata, the key that sealed it and the digest of its file.
#[derive(Debug, Clone)]
struct Scanned {
    id: String,
    meta: NoteMeta,
    key: KeyId,
    digest: seen::Digest,
}

#[derive(Default)]
struct State {
    /// Unlocked key rings of this run, per vault.
    rings: HashMap<VaultId, KeyRing>,
    /// Working folder key to its project; only positive answers are kept.
    projects: HashMap<String, Project>,
    /// Vaults unlocked in this run, for search.
    known: HashMap<VaultId, Project>,
    /// Setups waiting for "I saved it", per notes folder.
    pending: HashMap<PathBuf, Pending>,
    /// Decrypted metadata per file, valid while modification time and length stay the same;
    /// `None` for a file that did not open, so it is not read again until it changes.
    meta: MetaCache,
    /// The window's title for notes without a usable one (set by every status call).
    untitled: Option<String>,
    /// The window's word for "other version" in a copy's title (set by every status call).
    label: Option<String>,
}

type MetaCache = HashMap<PathBuf, CachedMeta>;

/// A cache entry: file stamp, the vault and key ids it was decrypted with, and the result.
/// Another vault or another key set (a ring merged on unlock) makes it stale.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CachedMeta {
    modified: Option<SystemTime>,
    len: u64,
    context: String,
    /// Metadata, the sealing key and the file's digest, for a file that opened.
    meta: Option<(NoteMeta, KeyId, seen::Digest)>,
}

/// The vault id and the ring's key ids, as one comparable text.
fn cache_context(vault: &VaultId, ring: &KeyRing) -> String {
    let mut text = vault.to_hex();
    for id in ring.ids() {
        text.push(':');
        text.push_str(&id.to_hex());
    }
    text
}

/// The two sides of a conflict: ours (stage 2) and theirs (stage 3), `None` for a deleted side.
type Sides = (Option<Vec<u8>>, Option<Vec<u8>>);

/// What the keychain holds for a vault.
enum Stored {
    Nothing,
    Ring(KeyRing),
    /// Unreadable or of a newer format: never overwritten.
    Unusable,
}

/// Shared notes of every project. Cheap to clone; one lock for all files and caches.
#[derive(Clone)]
pub struct ProjectNotes {
    keychain: Arc<dyn SecretStore>,
    trash_root: PathBuf,
    state: Arc<Mutex<State>>,
    /// Held for a whole [`ProjectNotes::status`]; never taken while `state` is held.
    resolving: Arc<Mutex<()>>,
    /// The team side (phase 2), set once the app has it.
    team: Arc<Mutex<Option<Arc<dyn TeamSide>>>>,
    /// Note files known before their key went old. Taken after `state` when both are needed,
    /// never the other way round.
    seen: Arc<Mutex<seen::Seen>>,
}

impl std::fmt::Debug for ProjectNotes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProjectNotes")
            .field("trash_root", &self.trash_root)
            .finish_non_exhaustive()
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn keychain_account(vault: &VaultId) -> String {
    format!("notes/{}", vault.to_hex())
}

fn note_file(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}{NOTE_EXTENSION}"))
}

/// A note file: only a regular file, checked on the open handle ([`open_regular`]). A link
/// could lead out of the repository or to a share, a FIFO could block, and a file swapped in
/// after a check by path is never read.
fn read_file(path: &Path) -> Result<Option<Vec<u8>>, ProjectNotesError> {
    match read_regular_capped(path, MAX_FILE_LEN) {
        Ok(Some(bytes)) => Ok(Some(bytes)),
        Ok(None) => Err(ProjectNotesError::Unreadable),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) if error.kind() == io::ErrorKind::InvalidInput => {
            Err(ProjectNotesError::Unreadable)
        }
        Err(error) => Err(io_error(path)(error)),
    }
}

/// `.hangar` and `.hangar/notes` are real folders inside `root`, not links or junctions that lead
/// elsewhere. `Ok(false)` while the notes folder does not exist yet.
pub fn check_notes_dir(root: &Path) -> Result<bool, ProjectNotesError> {
    let hangar = root.join(".hangar");
    let mut exists = true;
    for dir in [&hangar, &hangar.join("notes")] {
        match fs::symlink_metadata(dir) {
            Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => {
                return Err(ProjectNotesError::UnsafeFolder)
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                exists = false;
                break;
            }
            Err(error) => return Err(io_error(dir)(error)),
        }
    }
    if exists {
        // A junction or mount point that the metadata does not report as a link still resolves
        // to another place; the canonical paths tell.
        let real_root = fs::canonicalize(root).map_err(io_error(root))?;
        let real_dir = fs::canonicalize(hangar.join("notes")).map_err(io_error(&hangar))?;
        if !real_dir.starts_with(&real_root) {
            return Err(ProjectNotesError::UnsafeFolder);
        }
    }
    Ok(exists)
}

/// Whether a recovery code may be saved at `path`: not inside the repository and not inside any
/// other Git work tree, where it could be committed by accident.
pub fn code_path_allowed(root: &Path, path: &Path) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    let Ok(real_parent) = fs::canonicalize(parent) else {
        return false;
    };
    if let Ok(real_root) = fs::canonicalize(root) {
        if real_parent.starts_with(real_root) {
            return false;
        }
    }
    // Git may refuse a repository it does not trust (`safe.directory` on FAT, exFAT, network
    // drives or another account's folder) and then reports none; a `.git` entry on the way up
    // counts as a work tree whatever git says.
    if real_parent
        .ancestors()
        .any(|dir| fs::symlink_metadata(dir.join(".git")).is_ok())
    {
        return false;
    }
    match Git::locate() {
        Ok(git) => !matches!(
            git::toplevel(&git, &real_parent, Instant::now() + git::TIMEOUT),
            Ok(Some(_)) | Err(_)
        ),
        // Without git no work tree can be found; the repository itself is excluded above.
        Err(_) => true,
    }
}

/// Modification time and size of a regular note file, without following a link (whose target
/// could be a share or a device); `None` for anything else.
fn stamp(path: &Path) -> Option<(Option<SystemTime>, u64)> {
    let meta = fs::symlink_metadata(path).ok()?;
    meta.is_file().then(|| (meta.modified().ok(), meta.len()))
}

impl ProjectNotes {
    /// `app_dir` is the local app data folder; the trash goes to `notes/shared/` below it.
    pub fn new(app_dir: &Path, keychain: Arc<dyn SecretStore>) -> Self {
        let trash_root = app_dir.join(notes::NOTES_DIR).join(SHARED_TRASH_DIR);
        Self {
            keychain,
            seen: Arc::new(Mutex::new(seen::Seen::new(&trash_root))),
            trash_root,
            state: Arc::default(),
            resolving: Arc::default(),
            team: Arc::default(),
        }
    }

    // ----- Locating the project ------------------------------------------------------------

    /// The folder a window named, refused before anything touches it when it is relative or a
    /// share or device path: the panel window may name any folder, and git (which runs programs a
    /// repository's config names) or a mere lookup on a share must never follow it there.
    pub(crate) fn folder_path(folder: &NoteFolder) -> Result<&Path, ProjectNotesError> {
        folder
            .path
            .as_deref()
            .filter(|path| path.is_absolute() && !crate::manager::is_network_or_device(path))
            .ok_or(ProjectNotesError::NotRepository)
    }

    /// The project of a working folder: its clone's main worktree, so every task worktree sees
    /// the same notes. A bare clone, a missing main worktree or one on another share falls back
    /// to the folder's own work tree. `None` outside a repository or without git.
    pub fn locate(&self, folder: &Path) -> Result<Option<Project>, ProjectNotesError> {
        let key = project_key(folder);
        if let Some(project) = key
            .as_ref()
            .and_then(|key| lock(&self.state).projects.get(key).cloned())
        {
            if project.root.is_dir() {
                return Ok(Some(project));
            }
        }
        let git = match Git::locate() {
            Ok(git) => git,
            Err(GitError::NotFound) => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        if git::check_folder(folder).is_err() {
            return Ok(None);
        }
        let deadline = Instant::now() + git::TIMEOUT;
        let Some(top) = git::toplevel(&git, folder, deadline)? else {
            return Ok(None);
        };
        let list = git.run(&top, ["worktree", "list", "--porcelain"], deadline, 1 << 20)?;
        let common = |dir: &Path| -> Option<PathBuf> {
            let output = git
                .run(
                    dir,
                    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
                    deadline,
                    64 * 1024,
                )
                .ok()?;
            if !output.success {
                return None;
            }
            fs::canonicalize(git::native_path(&String::from_utf8_lossy(&output.stdout))).ok()
        };
        let own = common(&top);
        // The main worktree counts only if it is a real checkout of the same repository.
        let root = list
            .success
            .then(|| main_worktree(&list.stdout))
            .flatten()
            .filter(|main| {
                // The text first: `is_dir` on a share would already contact its host.
                git::gitdir_allowed(folder, main)
                    && main.is_dir()
                    && fs::symlink_metadata(main.join(".git")).is_ok()
                    && own.is_some()
                    && common(main) == own
            })
            .unwrap_or(top);
        let project = Project {
            dir: root.join(".hangar").join("notes"),
            root,
            // The lock belongs to the repository, so the fallback to the folder's own work tree
            // locks too, as long as its common dir is on an allowed place (never a share).
            common: own.filter(|common| git::gitdir_allowed(folder, common)),
        };
        if let Some(key) = key {
            lock(&self.state).projects.insert(key, project.clone());
        }
        Ok(Some(project))
    }

    fn project(&self, folder: &NoteFolder) -> Result<Project, ProjectNotesError> {
        self.locate(Self::folder_path(folder)?)?
            .ok_or(ProjectNotesError::NotRepository)
    }

    fn read_vault(project: &Project) -> Result<Option<VaultFile>, ProjectNotesError> {
        if !check_notes_dir(&project.root)? {
            return Ok(None);
        }
        let path = project.dir.join(VAULT_FILE);
        match read_file(&path) {
            Ok(Some(bytes)) if bytes.len() <= MAX_VAULT_BYTES => Ok(Some(parse_vault(&bytes))),
            Ok(Some(_)) | Err(ProjectNotesError::Unreadable) => Ok(Some(VaultFile::Damaged)),
            Ok(None) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The key ring of a vault: from this run's cache, else from the keychain. A keychain that
    /// fails counts as "no key" (the code still unlocks for this run); the reason goes to the log.
    fn ring(&self, vault: &VaultId) -> Option<KeyRing> {
        if let Some(ring) = lock(&self.state).rings.get(vault) {
            return Some(ring.clone());
        }
        match self.stored(vault) {
            Ok(Stored::Ring(ring)) => {
                lock(&self.state).rings.insert(*vault, ring.clone());
                Some(ring)
            }
            Ok(Stored::Nothing | Stored::Unusable) => None,
            Err(error) => {
                eprintln!("hangar: notes key not read from the keychain: {error}");
                None
            }
        }
    }

    /// The keychain entry of a vault; a read error is an error, not "nothing".
    fn stored(&self, vault: &VaultId) -> Result<Stored, ProjectNotesError> {
        let Some(text) = self.keychain.get(&keychain_account(vault))? else {
            return Ok(Stored::Nothing);
        };
        Ok(match KeyRing::from_keychain(&text) {
            Ok(ring) => Stored::Ring(ring),
            Err(_) => Stored::Unusable,
        })
    }

    /// Keeps the union of the stored, the cached and the new keys in the keychain, then in the
    /// cache. Refuses to overwrite an entry it cannot read or one of a newer format, stops on a
    /// keychain read error, and refuses a key ring that does not fit one keychain entry.
    fn remember(&self, vault: &VaultId, ring: &KeyRing) -> Result<(), ProjectNotesError> {
        let mut merged = match self.stored(vault)? {
            Stored::Unusable => return Err(ProjectNotesError::KeychainUnusable),
            Stored::Ring(stored) => stored,
            Stored::Nothing => ring.clone(),
        };
        if let Some(cached) = lock(&self.state).rings.get(vault).cloned() {
            merged.merge(&cached)?;
        }
        merged.merge(ring)?;
        let text = merged.to_keychain();
        if text.encode_utf16().count() > crate::secrets::MAX_VALUE_UNITS {
            return Err(ProjectNotesError::TooManyKeys);
        }
        self.keychain.set(&keychain_account(vault), &text)?;
        lock(&self.state).rings.insert(*vault, merged);
        Ok(())
    }

    /// The untitled title the window sent last.
    fn untitled(&self) -> String {
        lock(&self.state)
            .untitled
            .clone()
            .unwrap_or_else(|| FALLBACK_TITLE.to_owned())
    }

    /// The label of a copy's title the window sent last.
    fn label(&self) -> String {
        lock(&self.state)
            .label
            .clone()
            .unwrap_or_else(|| FALLBACK_LABEL.to_owned())
    }

    /// The repository's `hangar-notes.lock`, held for one note's read, version check and write
    /// (contract "shared-vault 1"): never across a dialog, a channel call or a whole status, and
    /// never around sealing. Taken before `state`, never while it is held. Fails closed: without
    /// a verified common dir nothing is written.
    fn hold(project: &Project) -> Result<ScopeLock, ProjectNotesError> {
        let path = project
            .common
            .as_deref()
            .and_then(lock_file)
            .ok_or(ProjectNotesError::LockUnavailable)?;
        ScopeLock::acquire_file(&path, LOCK_TIMEOUT).map_err(|error| match error {
            LockError::Busy => ProjectNotesError::Busy,
            LockError::NotRegular => ProjectNotesError::LockUnavailable,
            LockError::Io(source) => ProjectNotesError::Io { path, source },
        })
    }

    /// [`Self::hold`] for the work a status does on its own (conflicts, re-encryption): a lock
    /// that is busy or cannot be used leaves that work to the next status (`None`).
    fn hold_or_later(project: &Project) -> Result<Option<ScopeLock>, ProjectNotesError> {
        match Self::hold(project) {
            Ok(held) => Ok(Some(held)),
            Err(ProjectNotesError::Busy | ProjectNotesError::LockUnavailable) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn open(&self, folder: &NoteFolder) -> Result<Open, ProjectNotesError> {
        let project = self.project(folder)?;
        let vault = match Self::read_vault(&project)? {
            None => return Err(ProjectNotesError::NotOn),
            Some(VaultFile::Newer) => return Err(ProjectNotesError::NewerFormat),
            Some(VaultFile::Damaged) => return Err(ProjectNotesError::Damaged),
            Some(VaultFile::Known(vault)) => vault,
        };
        let (ring, stale, verified, by) = match &vault.mode {
            VaultMode::Team { team } => match self.open_team(&project, team) {
                Ok((access, _)) => {
                    let ring = access.ring.ok_or(ProjectNotesError::Locked)?;
                    // Remembered before anything is read or written, so a later solo file with
                    // this id is refused; a failure stops here rather than going on unprotected.
                    self.mark_team(&vault.vault)?;
                    (ring, access.stale, access.verified, self.person())
                }
                Err(_) => return Err(ProjectNotesError::Locked),
            },
            VaultMode::Solo { .. } => {
                if self.team_marked(&vault.vault)? {
                    return Err(ProjectNotesError::Downgraded);
                }
                (
                    self.ring(&vault.vault).ok_or(ProjectNotesError::Locked)?,
                    false,
                    true,
                    String::new(),
                )
            }
        };
        lock(&self.state).known.insert(vault.vault, project.clone());
        Ok(Open {
            vault,
            ring,
            project,
            untitled: self.untitled(),
            stale,
            verified,
            by,
        })
    }

    // ----- Status, setup, unlock -------------------------------------------------------------

    /// The Shared group's state. When unlocked, conflicted note files are resolved first
    /// (`label` names the copies: "Title (label, Name)") and staged; nothing else is staged.
    pub fn status(
        &self,
        folder: &NoteFolder,
        label: &str,
        untitled: &str,
    ) -> Result<SharedStatus, ProjectNotesError> {
        let label = check_label(label)?;
        let untitled = notes::validate_title(untitled).map_err(title_error)?;
        {
            let mut state = lock(&self.state);
            state.untitled = Some(untitled);
            state.label = Some(label.to_owned());
        }
        let Some(project) = self.locate(Self::folder_path(folder)?)? else {
            return Ok(SharedStatus::Unavailable);
        };
        // The window asks on every focus: without the folder there is nothing to run git for.
        if !check_notes_dir(&project.root)? {
            return Ok(SharedStatus::Off);
        }
        // One status at a time: two calls must not resolve the same conflict twice.
        let _resolving = lock(&self.resolving);
        let git = Git::locate()?;
        let deadline = Instant::now() + git::TIMEOUT;
        let neutral = git::filter_overrides(&git, &project.root, deadline)?;
        let mut entries = self.git_status(&git, &project, &neutral, deadline)?;
        // A vault.json conflict first: it decides which vault the notes belong to.
        let mut resolved = Vec::new();
        let vault_path = format!("{NOTES_PATH}/{VAULT_FILE}");
        if let Some(entry) = entries
            .iter()
            .find(|e| e.unmerged() && e.path == vault_path)
            .cloned()
        {
            self.resolve_vault(&git, &project, &neutral, deadline, &entry.code)?;
            entries = self.git_status(&git, &project, &neutral, deadline)?;
        }
        let vault = match Self::read_vault(&project)? {
            None => return Ok(SharedStatus::Off),
            Some(VaultFile::Newer) => return Ok(SharedStatus::NewerFormat),
            Some(VaultFile::Damaged) => {
                return Ok(SharedStatus::Locked {
                    reason: LockReason::Damaged,
                })
            }
            Some(VaultFile::Known(vault)) => vault,
        };
        let (ring, stale, verified, by) = match &vault.mode {
            VaultMode::Team { team } => match self.open_team(&project, team) {
                Ok((access, _)) => match access.ring {
                    Some(ring) => {
                        self.mark_team(&vault.vault)?;
                        (ring, access.stale, access.verified, self.person())
                    }
                    None => {
                        return Ok(SharedStatus::Locked {
                            reason: LockReason::Waiting,
                        })
                    }
                },
                Err(why) => {
                    let reason = match why {
                        TeamLock::NotMember => LockReason::Team,
                        TeamLock::NotLinked => LockReason::Link,
                        TeamLock::Waiting { old_server: true } => LockReason::OldServer,
                        TeamLock::Waiting { old_server: false } => LockReason::Waiting,
                    };
                    return Ok(SharedStatus::Locked { reason });
                }
            },
            VaultMode::Solo { .. } => {
                if self.team_marked(&vault.vault)? {
                    return Ok(SharedStatus::Locked {
                        reason: LockReason::Downgraded,
                    });
                }
                let Some(ring) = self.ring(&vault.vault) else {
                    return Ok(SharedStatus::Locked {
                        reason: LockReason::NeedsCode,
                    });
                };
                (ring, false, true, String::new())
            }
        };
        lock(&self.state).known.insert(vault.vault, project.clone());
        let open = Open {
            vault,
            ring,
            project,
            untitled: self.untitled(),
            stale,
            verified,
            by,
        };
        let conflicted: Vec<StatusEntry> = entries
            .iter()
            .filter(|e| e.unmerged() && note_path_id(&e.path).is_some())
            .cloned()
            .collect();
        for entry in &conflicted {
            if entry.code == "DD" {
                // Both sides deleted the note (or renamed it away): nothing to keep.
                Self::forget_path(&git, &open.project.root, &neutral, deadline, &entry.path)?;
                continue;
            }
            if let Some(done) = self.resolve_note(&git, &open, &neutral, deadline, entry, label)? {
                resolved.push(done);
            }
        }
        if !conflicted.is_empty() {
            entries = self.git_status(&git, &open.project, &neutral, deadline)?;
        }
        // Conflicts left to Git keep their file as it is; every other known note moves to the
        // newest key.
        let left: HashSet<String> = entries
            .iter()
            .filter(|e| e.unmerged())
            .filter_map(|e| note_path_id(&e.path).map(str::to_owned))
            .collect();
        let scanned = self.scan_known(&open)?.0;
        if self.reseal_known(&open, &scanned, &left)? > 0 {
            entries = self.git_status(&git, &open.project, &neutral, deadline)?;
        }
        let ignored = git
            .run(
                &open.project.root,
                neutral.iter().map(String::as_str).chain([
                    "check-ignore",
                    "-q",
                    "--",
                    &format!("{NOTES_PATH}/{VAULT_FILE}"),
                ]),
                deadline,
                4096,
            )?
            .success;
        let unreadable = self.scan_known(&open)?.1;
        Ok(SharedStatus::Unlocked {
            uncommitted: entries.len(),
            ignored,
            unreadable,
            resolved,
            renewing: open.stale,
            team: matches!(open.vault.mode, VaultMode::Team { .. }),
        })
    }

    fn git_status(
        &self,
        git: &Git,
        project: &Project,
        neutral: &[String],
        deadline: Instant,
    ) -> Result<Vec<StatusEntry>, ProjectNotesError> {
        let output = git.run(
            &project.root,
            neutral.iter().map(String::as_str).chain([
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=all",
                "--ignore-submodules=all",
                "--",
                NOTES_PATH,
            ]),
            deadline,
            git::MAX_LIST_BYTES,
        )?;
        if !output.usable() {
            return Err(output.failure().into());
        }
        Ok(parse_status(&output.stdout))
    }

    /// The bytes of index stage `stage` (2: ours, 3: theirs), read only when the XY code says the
    /// stage exists. `None` when it could not be read whole (missing, failing, too long): the
    /// caller then leaves the conflict alone.
    fn stage(
        git: &Git,
        root: &Path,
        stage: u8,
        path: &str,
        deadline: Instant,
    ) -> Result<Option<Vec<u8>>, ProjectNotesError> {
        let output = git.run(
            root,
            ["cat-file", "blob", &format!(":{stage}:{path}")],
            deadline,
            MAX_FILE_LEN,
        )?;
        Ok((output.success && !output.truncated).then_some(output.stdout))
    }

    /// Both stages a conflict of `code` has: `Some((ours, theirs))`, each `None` when the code
    /// says the side deleted the file. `None` overall when an expected stage could not be read.
    fn stages(
        git: &Git,
        root: &Path,
        code: &str,
        path: &str,
        deadline: Instant,
    ) -> Result<Option<Sides>, ProjectNotesError> {
        let Some((want_ours, want_theirs)) = expected_stages(code) else {
            return Ok(None);
        };
        let mut sides = [None, None];
        for (slot, (wanted, stage)) in sides.iter_mut().zip([(want_ours, 2), (want_theirs, 3)]) {
            if !wanted {
                continue;
            }
            match Self::stage(git, root, stage, path, deadline)? {
                Some(bytes) => *slot = Some(bytes),
                None => return Ok(None),
            }
        }
        let [ours, theirs] = sides;
        Ok(Some((ours, theirs)))
    }

    /// Whether `path` is still unmerged now (`git ls-files -u`), asked again under the lock: the
    /// other app may have resolved it since the status this call decided from.
    fn unmerged(
        git: &Git,
        root: &Path,
        neutral: &[String],
        deadline: Instant,
        path: &str,
    ) -> Result<bool, ProjectNotesError> {
        let output = git.run(
            root,
            neutral
                .iter()
                .map(String::as_str)
                .chain(["ls-files", "-u", "-z", "--", path]),
            deadline,
            64 * 1024,
        )?;
        if !output.usable() {
            return Err(output.failure().into());
        }
        Ok(!output.stdout.is_empty())
    }

    /// `git rm --cached` for a path both sides deleted.
    fn forget_path(
        git: &Git,
        root: &Path,
        neutral: &[String],
        deadline: Instant,
        path: &str,
    ) -> Result<(), ProjectNotesError> {
        let output = git.run(
            root,
            neutral
                .iter()
                .map(String::as_str)
                .chain(["rm", "--cached", "-q", "--", path]),
            deadline,
            64 * 1024,
        )?;
        if !output.success {
            return Err(output.failure().into());
        }
        Ok(())
    }

    fn stage_paths(
        git: &Git,
        root: &Path,
        neutral: &[String],
        deadline: Instant,
        paths: &[&str],
    ) -> Result<(), ProjectNotesError> {
        let output = git.run(
            root,
            neutral
                .iter()
                .map(String::as_str)
                .chain(["add", "--"])
                .chain(paths.iter().copied()),
            deadline,
            64 * 1024,
        )?;
        if !output.success {
            return Err(output.failure().into());
        }
        Ok(())
    }

    fn resolve_note(
        &self,
        git: &Git,
        open: &Open,
        neutral: &[String],
        deadline: Instant,
        entry: &StatusEntry,
        label: &str,
    ) -> Result<Option<ResolvedConflict>, ProjectNotesError> {
        let path = entry.path.as_str();
        let Some(id) = note_path_id(path) else {
            return Ok(None);
        };
        let root = &open.project.root;
        let Some((ours_bytes, theirs_bytes)) =
            Self::stages(git, root, &entry.code, path, deadline)?
        else {
            return Ok(None);
        };
        let decrypt = |bytes: &Option<Vec<u8>>| -> Result<(Option<Plain>, bool), ()> {
            match bytes {
                None => Ok((None, false)),
                Some(bytes) => {
                    let key = crypto::note_header(bytes).map_err(|_| ())?.key;
                    let plain = crypto::open_note(&open.ring, &open.vault.vault, id, bytes)
                        .map_err(|_| ())?;
                    let plain = decode_plain(&plain, &open.untitled).map_err(|_| ())?;
                    Ok((Some(plain), open.is_old(key)))
                }
            }
        };
        // A side that does not open here cannot be copied without loss; the conflict stays for
        // Git to show, and the working tree keeps ours.
        let (Ok((ours, ours_old)), Ok((theirs, theirs_old))) =
            (decrypt(&ours_bytes), decrypt(&theirs_bytes))
        else {
            return Ok(None);
        };
        let Some(resolution) = resolve_marked(
            ours.as_ref(),
            theirs.as_ref(),
            label,
            (ours_old, theirs_old),
        ) else {
            return Ok(None);
        };
        let target = note_file(&open.project.dir, id);
        let mut staged = vec![path.to_owned()];
        let (kept, copy) = match &resolution {
            Resolution::KeepOurs => (ours.as_ref(), None),
            Resolution::KeepTheirs => (theirs.as_ref(), None),
            Resolution::KeepBoth {
                keep_ours,
                copy_title,
            } => {
                let (kept, other) = if *keep_ours {
                    (ours.as_ref(), theirs.as_ref())
                } else {
                    (theirs.as_ref(), ours.as_ref())
                };
                (kept, other.map(|other| (other, copy_title.clone())))
            }
        };
        let kept_bytes = match &resolution {
            Resolution::KeepTheirs => theirs_bytes.as_ref(),
            Resolution::KeepBoth {
                keep_ours: false, ..
            } => theirs_bytes.as_ref(),
            _ => ours_bytes.as_ref(),
        };
        // Sealed first, outside the lock (contract "shared-vault 1").
        let sealed_copy = match copy {
            Some((other, title)) => {
                let copy_id = uuid::Uuid::new_v4().to_string();
                let plain = Plain {
                    meta: NoteMeta {
                        title: Zeroizing::new(title.clone()),
                        ..other.meta.clone()
                    },
                    body: other.body.clone(),
                };
                let sealed = Self::seal(open, &copy_id, &plain)?;
                Some((copy_id, sealed, title))
            }
            None => None,
        };
        // Decided and acted on under one hold: the path must still be unmerged with the stages
        // decided on, or another writer resolved it meanwhile and nothing is written.
        let Some(_held) = Self::hold_or_later(&open.project)? else {
            return Ok(None);
        };
        let _guard = lock(&self.state);
        if !Self::unmerged(git, root, neutral, deadline, path)?
            || Self::stages(git, root, &entry.code, path, deadline)?
                != Some((ours_bytes.clone(), theirs_bytes.clone()))
        {
            return Ok(None);
        }
        // The kept version keeps its exact bytes: no new ciphertext for an unchanged note.
        if let Some(bytes) = kept_bytes {
            write_atomic(&target, bytes).map_err(io_error(&target))?;
        }
        let mut copy_title = None;
        if let Some((copy_id, sealed, title)) = sealed_copy {
            let copy_path = note_file(&open.project.dir, &copy_id);
            write_atomic(&copy_path, sealed.as_bytes()).map_err(io_error(&copy_path))?;
            // The copy holds the other side's text, not the person's: known only where a scan
            // of that side would count (module `seen`), or a removed member's version, merged
            // in before this computer learned of the removal, would be re-encrypted later.
            if open.scans_are_known() {
                lock(&self.seen).add_note(
                    &open.vault.vault,
                    &copy_id,
                    seen::digest(sealed.as_bytes()),
                );
            }
            staged.push(format!("{NOTES_PATH}/{copy_id}{NOTE_EXTENSION}"));
            copy_title = Some(title);
        }
        let paths: Vec<&str> = staged.iter().map(String::as_str).collect();
        Self::stage_paths(git, root, neutral, deadline, &paths)?;
        Ok(kept.map(|kept| ResolvedConflict {
            title: kept.meta.title.to_string(),
            copy: copy_title,
        }))
    }

    /// Two branches turned on notes. Resolved only when both sides are vaults of this format
    /// and this computer holds both key rings: then the vault whose id sorts first stays and the
    /// other vault's notes are re-encrypted into it. A side of a newer format, a damaged side, a
    /// side whose stage could not be read, or a vault whose key this computer lacks leaves the
    /// conflict to the person: a foreign vault must never win just by its id. One side deleted:
    /// the remaining vault stays if it is of this format.
    fn resolve_vault(
        &self,
        git: &Git,
        project: &Project,
        neutral: &[String],
        deadline: Instant,
        code: &str,
    ) -> Result<(), ProjectNotesError> {
        let path = format!("{NOTES_PATH}/{VAULT_FILE}");
        let Some((ours, theirs)) = Self::stages(git, &project.root, code, &path, deadline)? else {
            return Ok(());
        };
        let known = |bytes: Option<Vec<u8>>| -> Result<Option<(Vec<u8>, Vault)>, ()> {
            match bytes {
                None => Ok(None),
                Some(bytes) => match parse_vault(&bytes) {
                    // A solo file for a vault this computer knows as a team's is left to the
                    // person, like a newer or damaged side.
                    VaultFile::Known(vault)
                        if matches!(vault.mode, VaultMode::Solo { .. })
                            && self.team_marked(&vault.vault).unwrap_or(true) =>
                    {
                        Err(())
                    }
                    VaultFile::Known(vault) => Ok(Some((bytes, vault))),
                    VaultFile::Newer | VaultFile::Damaged => Err(()),
                },
            }
        };
        let (Ok(ours), Ok(theirs)) = (known(ours), known(theirs)) else {
            return Ok(());
        };
        let (winner, loser) = match (ours, theirs) {
            (Some(a), Some(b)) if a.1.vault == b.1.vault => (a, None),
            (Some(a), Some(b)) => {
                let (Some(_), Some(_)) = (self.ring(&a.1.vault), self.ring(&b.1.vault)) else {
                    return Ok(());
                };
                if a.1.vault < b.1.vault {
                    (a, Some(b))
                } else {
                    (b, Some(a))
                }
            }
            (Some(one), None) | (None, Some(one)) => (one, None),
            (None, None) => return Ok(()),
        };
        let target = project.dir.join(VAULT_FILE);
        {
            let Some(_held) = Self::hold_or_later(project)? else {
                return Ok(());
            };
            let _guard = lock(&self.state);
            if !Self::unmerged(git, &project.root, neutral, deadline, &path)? {
                return Ok(());
            }
            write_atomic(&target, &winner.0).map_err(io_error(&target))?;
        }
        let mut staged = vec![path.clone()];
        if let Some((_, loser)) = loser {
            if let (Some(from), Some(to)) = (self.ring(&loser.vault), self.ring(&winner.1.vault)) {
                // Asked before `move_vault_notes` takes the state lock, which `open_team` needs.
                // `self.ring` holds a team vault's keys only from its solo days (solo to team
                // keeps the solo ring in the keychain), so a team source's newest key comes from
                // the team's ring: the solo ring's newest is an old key there.
                let source = match &loser.mode {
                    VaultMode::Solo { .. } => Source {
                        newest: Some(from.newest().id()),
                        trusted_run: true,
                    },
                    VaultMode::Team { team } => match self.open_team(project, team) {
                        Ok((access, _)) => Source {
                            newest: access.ring.as_ref().map(|ring| ring.newest().id()),
                            trusted_run: access.verified && !access.stale,
                        },
                        Err(_) => Source {
                            newest: None,
                            trusted_run: false,
                        },
                    },
                };
                staged.extend(self.move_vault_notes(
                    project,
                    (&loser, &from, source),
                    &winner.1,
                    &to,
                )?);
            }
        }
        let paths: Vec<&str> = staged.iter().map(String::as_str).collect();
        Self::stage_paths(git, &project.root, neutral, deadline, &paths)
    }

    /// Re-encrypts every note that opens in vault `from` into vault `to` (same id). Returns the
    /// repository paths written.
    fn move_vault_notes(
        &self,
        project: &Project,
        (from_vault, from, source): (&Vault, &KeyRing, Source),
        to_vault: &Vault,
        to: &KeyRing,
    ) -> Result<Vec<String>, ProjectNotesError> {
        let mut written = Vec::new();
        let mut known = Vec::new();
        for (id, path) in Self::note_files(&project.dir)? {
            let Ok(Some(bytes)) = read_file(&path) else {
                continue;
            };
            let Ok(header) = crypto::note_header(&bytes) else {
                continue;
            };
            let rule = move_rule(
                matches!(from_vault.mode, VaultMode::Team { .. }),
                source.newest == Some(header.key),
                source.trusted_run,
                lock(&self.seen).contains(&from_vault.vault, &seen::digest(&bytes)),
            );
            if rule == MoveRule::Skip {
                continue;
            }
            let Ok(plain) = crypto::open_note(from, &from_vault.vault, &id, &bytes) else {
                continue;
            };
            let sealed = crypto::seal_note(to, &to_vault.vault, &id, &plain, &mut OsEntropy)?;
            // One hold per note; a file that changed since it was read is left as it is. A lock
            // that fails ends the move with its error: the vault conflict stays and the next
            // status carries on with the notes not moved yet.
            let _held = Self::hold(project)?;
            let _guard = lock(&self.state);
            if !matches!(read_file(&path), Ok(Some(now)) if now == bytes) {
                continue;
            }
            write_atomic(&path, sealed.as_bytes()).map_err(io_error(&path))?;
            if rule == MoveRule::Known {
                known.push((id.clone(), seen::digest(sealed.as_bytes())));
            }
            written.push(format!("{NOTES_PATH}/{id}{NOTE_EXTENSION}"));
        }
        lock(&self.seen).add_notes(&to_vault.vault, known);
        Ok(written)
    }

    /// First step of turning shared notes on: a new vault, key ring and recovery code, kept in
    /// memory until [`Self::enable`]. Returns the code to show once. A setup already waiting
    /// keeps its code: a second dialog (or a development build running effects twice) must
    /// never show a code that is not the one `enable` seals.
    pub fn prepare(&self, folder: &NoteFolder) -> Result<Zeroizing<String>, ProjectNotesError> {
        let project = self.project(folder)?;
        if Self::read_vault(&project)?.is_some() {
            return Err(ProjectNotesError::AlreadyOn);
        }
        let mut state = lock(&self.state);
        state.pending.retain(|_, pending| !pending.expired());
        if let Some(pending) = state.pending.get(&project.dir) {
            return Ok(pending.code.reveal());
        }
        let pending = Pending {
            vault: VaultId::generate(&mut OsEntropy).map_err(NotesCryptoError::from)?,
            ring: KeyRing::generate(&mut OsEntropy).map_err(NotesCryptoError::from)?,
            code: NotesRecoveryCode::generate(&mut OsEntropy).map_err(NotesCryptoError::from)?,
            created: Instant::now(),
        };
        let code = pending.code.reveal();
        state.pending.insert(project.dir, pending);
        Ok(code)
    }

    /// The prepared code, for saving it as a file.
    pub fn pending_code(
        &self,
        folder: &NoteFolder,
    ) -> Result<Zeroizing<String>, ProjectNotesError> {
        let project = self.project(folder)?;
        lock(&self.state)
            .pending
            .get(&project.dir)
            .filter(|pending| !pending.expired())
            .map(|pending| pending.code.reveal())
            .ok_or(ProjectNotesError::NoSetup)
    }

    /// The setup dialog closed without turning notes on: the prepared key and code are dropped.
    pub fn cancel(&self, folder: &NoteFolder) -> Result<(), ProjectNotesError> {
        let project = self.project(folder)?;
        lock(&self.state).pending.remove(&project.dir);
        Ok(())
    }

    /// The project root, for checking where the recovery code may be saved.
    pub fn root(&self, folder: &NoteFolder) -> Result<PathBuf, ProjectNotesError> {
        Ok(self.project(folder)?.root)
    }

    /// Second step, after "I saved it": the key ring goes into the keychain, then the files are
    /// written. Nothing is staged or committed.
    pub fn enable(
        &self,
        folder: &NoteFolder,
        label: &str,
        untitled: &str,
    ) -> Result<SharedStatus, ProjectNotesError> {
        let project = self.project(folder)?;
        let pending = lock(&self.state)
            .pending
            .remove(&project.dir)
            .filter(|pending| !pending.expired())
            .ok_or(ProjectNotesError::NoSetup)?;
        // Until a file is written, a failure keeps the setup, so the dialog can try again with
        // the code the person already saved.
        let keep = |pending: Pending, error: ProjectNotesError| {
            lock(&self.state)
                .pending
                .insert(project.dir.clone(), pending);
            Err(error)
        };
        match Self::read_vault(&project) {
            Ok(None) => {}
            Ok(Some(_)) => return Err(ProjectNotesError::AlreadyOn),
            Err(error) => return keep(pending, error),
        }
        let code_slot = match crypto::seal_code_slot(
            &pending.ring,
            &pending.vault,
            &pending.code,
            &mut OsEntropy,
        ) {
            Ok(slot) => slot,
            Err(error) => return keep(pending, error.into()),
        };
        let vault = Vault {
            vault: pending.vault,
            mode: VaultMode::Solo { code_slot },
        };
        if let Err(error) = self.remember(&pending.vault, &pending.ring) {
            return keep(pending, error);
        }
        {
            let _held = match Self::hold(&project) {
                Ok(held) => held,
                Err(error) => return keep(pending, error),
            };
            let _guard = lock(&self.state);
            fs::create_dir_all(&project.dir).map_err(io_error(&project.dir))?;
            check_notes_dir(&project.root)?;
            for (name, content) in [(ATTRIBUTES_FILE, ATTRIBUTES), (README_FILE, README)] {
                let path = project.dir.join(name);
                if !path.exists() {
                    write_atomic(&path, content.as_bytes()).map_err(io_error(&path))?;
                }
            }
            let path = project.dir.join(VAULT_FILE);
            // create_new: another Hangar that turned notes on meanwhile keeps its vault.
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|error| match error.kind() {
                    io::ErrorKind::AlreadyExists => ProjectNotesError::AlreadyOn,
                    _ => io_error(&path)(error),
                })?;
            use std::io::Write as _;
            file.write_all(vault_json(&vault).as_bytes())
                .and_then(|()| file.sync_all())
                .map_err(io_error(&path))?;
        }
        self.status(folder, label, untitled)
    }

    /// Unlocks a solo vault with its notes recovery code; the key ring is kept in the keychain.
    pub fn unlock(
        &self,
        folder: &NoteFolder,
        code: &str,
        label: &str,
        untitled: &str,
    ) -> Result<Unlock, ProjectNotesError> {
        let code = match NotesRecoveryCode::parse(code) {
            Ok(code) => code,
            Err(RecoveryError::Version(1)) => return Ok(Unlock::TeamCode),
            Err(RecoveryError::Checksum) => return Ok(Unlock::Typo),
            Err(_) => return Ok(Unlock::WrongCode),
        };
        let project = self.project(folder)?;
        let vault = match Self::read_vault(&project)? {
            None => return Err(ProjectNotesError::NotOn),
            Some(VaultFile::Newer) => return Err(ProjectNotesError::NewerFormat),
            Some(VaultFile::Damaged) => return Err(ProjectNotesError::Damaged),
            Some(VaultFile::Known(vault)) => vault,
        };
        let VaultMode::Solo { code_slot } = &vault.mode else {
            return Err(ProjectNotesError::TeamVault);
        };
        if self.team_marked(&vault.vault)? {
            return Err(ProjectNotesError::Downgraded);
        }
        let ring = match crypto::open_code_slot(code_slot, &vault.vault, &code) {
            Ok(ring) => ring,
            Err(NotesCryptoError::NewerFormat(_)) => return Err(ProjectNotesError::NewerFormat),
            Err(_) => return Ok(Unlock::WrongCode),
        };
        if let Err(error) = self.remember(&vault.vault, &ring) {
            // Unlocked for this run anyway, the next start asks for the code again. Keys already
            // cached stay: the code's ring joins them by the same rules as in the keychain.
            eprintln!("hangar: notes key not stored in the keychain: {error}");
            let mut state = lock(&self.state);
            match state.rings.get_mut(&vault.vault) {
                Some(cached) => {
                    cached.merge(&ring)?;
                }
                None => {
                    state.rings.insert(vault.vault, ring);
                }
            }
        }
        Ok(Unlock::Unlocked {
            status: self.status(folder, label, untitled)?,
        })
    }

    // ----- Notes ---------------------------------------------------------------------------

    /// `(id, path)` of every note file, sorted by id. Caller holds the lock.
    fn note_files(dir: &Path) -> Result<Vec<(String, PathBuf)>, ProjectNotesError> {
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(io_error(dir)(error)),
        };
        let mut files: Vec<(String, PathBuf)> = entries
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let id = note_id_of(&name)?.to_owned();
                Some((id, e.path()))
            })
            .collect();
        // Sorted first, so the cap always keeps the same files.
        files.sort();
        files.truncate(MAX_NOTES);
        Ok(files)
    }

    fn decrypt(open: &Open, id: &str, bytes: &[u8]) -> Result<Plain, ProjectNotesError> {
        let plain = crypto::open_note(&open.ring, &open.vault.vault, id, bytes).map_err(
            |error| match error {
                NotesCryptoError::NewerFormat(_) => ProjectNotesError::NewerFormat,
                _ => ProjectNotesError::Unreadable,
            },
        )?;
        decode_plain(&plain, &open.untitled)
    }

    /// Readable notes with their metadata, and the number of files that do not open. `cache`
    /// is the decrypted metadata of [`State`] (a file that did not open is remembered as such
    /// until it changes); the caller holds the lock. One scan reads at most
    /// [`MAX_SCAN_BYTES`], and a file whose header names a format or key this computer cannot
    /// use is not read further.
    fn scan(
        open: &Open,
        cache: &mut MetaCache,
    ) -> Result<(Vec<Scanned>, usize), ProjectNotesError> {
        let mut notes = Vec::new();
        let mut unreadable = 0;
        let mut budget = MAX_SCAN_BYTES;
        let context = cache_context(&open.vault.vault, &open.ring);
        for (id, path) in Self::note_files(&open.project.dir)? {
            let Some((modified, len)) = stamp(&path) else {
                continue;
            };
            let cached = cache
                .get(&path)
                .filter(|c| c.modified == modified && c.len == len && c.context == context)
                .map(|c| c.meta.clone());
            let meta = match cached {
                Some(meta) => meta,
                None if len > budget => {
                    unreadable += 1;
                    continue;
                }
                None => {
                    budget -= len;
                    let meta = Self::header_usable(open, &path)
                        .then(|| read_file(&path).ok().flatten())
                        .flatten()
                        .and_then(|bytes| {
                            let key = crypto::note_header(&bytes).ok()?.key;
                            let plain = Self::decrypt(open, &id, &bytes).ok()?;
                            Some((plain.meta, key, seen::digest(&bytes)))
                        });
                    cache.insert(
                        path.clone(),
                        CachedMeta {
                            modified,
                            len,
                            context: context.clone(),
                            meta: meta.clone(),
                        },
                    );
                    meta
                }
            };
            match meta {
                Some((meta, key, digest)) => notes.push(Scanned {
                    id,
                    meta,
                    key,
                    digest,
                }),
                None => unreadable += 1,
            }
        }
        Ok((notes, unreadable))
    }

    /// The first line of a note file names format 1 and a key of the ring.
    fn header_usable(open: &Open, path: &Path) -> bool {
        use std::io::{BufRead as _, Read as _};
        let Ok(file) = open_regular(path) else {
            return false;
        };
        let mut line = Vec::new();
        if std::io::BufReader::new(file.take(128))
            .read_until(b'\n', &mut line)
            .is_err()
        {
            return false;
        }
        // `note_header` wants two lines; the second is checked when the whole file is read.
        line.extend_from_slice(b"A\n");
        crypto::note_header(&line).is_ok_and(|header| open.ring.get(header.key).is_some())
    }

    /// Seals `plain` as note `id` under the ring's newest key: the text of the new file. Writes
    /// nothing; sealing happens before the lock is taken (contract "shared-vault 1").
    fn seal(open: &Open, id: &str, plain: &Plain) -> Result<String, ProjectNotesError> {
        open.check_writable()?;
        let encoded = if matches!(open.vault.mode, VaultMode::Team { .. }) {
            encode_plain(&Plain {
                meta: NoteMeta {
                    by: Zeroizing::new(open.by.clone()),
                    ..plain.meta.clone()
                },
                body: plain.body.clone(),
            })?
        } else {
            encode_plain(plain)?
        };
        // Always the ring's newest key (`seal_note`): Hangar never writes with an old one.
        Ok(crypto::seal_note(
            &open.ring,
            &open.vault.vault,
            id,
            &encoded,
            &mut OsEntropy,
        )?)
    }

    /// Writes a sealed note under the lock, only while its file is still `before` (`None`: no
    /// file); `false` when it changed meanwhile, and then nothing was written. A file written is
    /// learned as known when `learn` holds (module [`seen`]).
    fn commit(
        &self,
        open: &Open,
        id: &str,
        before: Option<&[u8]>,
        sealed: &str,
        learn: bool,
    ) -> Result<bool, ProjectNotesError> {
        let path = note_file(&open.project.dir, id);
        let _held = Self::hold(&open.project)?;
        let _guard = lock(&self.state);
        // A file that cannot be read is no "absent" file: it is never written over.
        let now = read_file(&path)?;
        if now.as_deref() != before {
            return Ok(false);
        }
        write_atomic(&path, sealed.as_bytes()).map_err(io_error(&path))?;
        if learn {
            lock(&self.seen).add_note(&open.vault.vault, id, seen::digest(sealed.as_bytes()));
        }
        Ok(true)
    }

    /// [`Self::scan`], then the files it opened count as known where [`Open::scans_are_known`]
    /// allows it (only those under the newest key: an old key is never learned from a scan).
    fn scan_known(&self, open: &Open) -> Result<(Vec<Scanned>, usize), ProjectNotesError> {
        let scanned = Self::scan(open, &mut lock(&self.state).meta)?;
        if open.scans_are_known() {
            let digests = scanned
                .0
                .iter()
                .filter(|note| !open.is_old(note.key))
                .map(|note| (note.id.clone(), note.digest));
            lock(&self.seen).add_notes(&open.vault.vault, digests);
        }
        Ok(scanned)
    }

    /// Re-encrypts, under the ring's newest key, every team note of `scanned` whose key is old
    /// and whose exact file this computer knew. One file at a time and atomically, so a run cut
    /// short leaves every file whole and the next status carries on; the plaintext moves
    /// unchanged (title, times, last editor). Nothing happens while the newest key may itself be
    /// known to whoever left (`stale`), nor to the notes of a conflict left to Git (`left`). A
    /// file that changed since the scan, for instance through a pull meanwhile, is left for the
    /// next status. Returns how many files were re-encrypted.
    fn reseal_known(
        &self,
        open: &Open,
        scanned: &[Scanned],
        left: &HashSet<String>,
    ) -> Result<usize, ProjectNotesError> {
        if !open.team() || open.stale {
            return Ok(0);
        }
        let mut done = 0;
        let mut budget = MAX_SCAN_BYTES;
        for note in scanned {
            if !open.is_old(note.key)
                || left.contains(&note.id)
                || !lock(&self.seen).contains(&open.vault.vault, &note.digest)
            {
                continue;
            }
            let path = note_file(&open.project.dir, &note.id);
            let Ok(Some(bytes)) = read_file(&path) else {
                continue;
            };
            let Some(rest) = u64::try_from(bytes.len())
                .ok()
                .and_then(|len| budget.checked_sub(len))
            else {
                break;
            };
            budget = rest;
            // The bytes the digest was taken of, not a version that arrived since.
            if seen::digest(&bytes) != note.digest {
                continue;
            }
            let Ok(plain) = crypto::open_note(&open.ring, &open.vault.vault, &note.id, &bytes)
            else {
                continue;
            };
            let sealed = crypto::seal_note(
                &open.ring,
                &open.vault.vault,
                &note.id,
                &plain,
                &mut OsEntropy,
            )?;
            // One hold per note, never for the batch; under it a last look: a checkout or the
            // other app's save in between keeps its version.
            let Some(_held) = Self::hold_or_later(&open.project)? else {
                break;
            };
            let _guard = lock(&self.state);
            if !matches!(read_file(&path), Ok(Some(now)) if now == bytes) {
                continue;
            }
            write_atomic(&path, sealed.as_bytes()).map_err(io_error(&path))?;
            lock(&self.seen).add_note(&open.vault.vault, &note.id, seen::digest(sealed.as_bytes()));
            done += 1;
        }
        Ok(done)
    }

    fn check_id(id: &str) -> Result<String, ProjectNotesError> {
        let id = id.to_ascii_lowercase();
        if crypto::is_note_id(&id) {
            Ok(id)
        } else {
            Err(ProjectNotesError::UnknownNote)
        }
    }

    pub fn list_notes(&self, folder: &NoteFolder) -> Result<Vec<NoteInfo>, ProjectNotesError> {
        let open = self.open(folder)?;
        let (mut notes, _) = self.scan_known(&open)?;
        notes.sort_by(|a, b| {
            b.meta
                .updated
                .cmp(&a.meta.updated)
                .then_with(|| a.meta.title.cmp(&b.meta.title))
        });
        Ok(notes
            .into_iter()
            .map(|note| NoteInfo {
                old_key: open.is_old(note.key),
                id: note.id,
                title: note.meta.title.to_string(),
                updated_at: Some(note.meta.updated),
                order: 0,
            })
            .collect())
    }

    pub fn read_note(&self, folder: &NoteFolder, id: &str) -> Result<String, ProjectNotesError> {
        Ok(self.read_note_versioned(folder, id)?.content)
    }

    /// The text of a note with its version (the SHA-256 of the file it came from), which the
    /// editor hands back on saving and renaming (contract "shared-vault 1").
    pub fn read_note_versioned(
        &self,
        folder: &NoteFolder,
        id: &str,
    ) -> Result<NoteText, ProjectNotesError> {
        let open = self.open(folder)?;
        let id = Self::check_id(id)?;
        let bytes =
            read_file(&note_file(&open.project.dir, &id))?.ok_or(ProjectNotesError::UnknownNote)?;
        let plain = Self::decrypt(&open, &id, &bytes)?;
        Ok(NoteText {
            content: plain.body.to_string(),
            version: Some(version_of(&bytes)),
        })
    }

    /// Writes without a version check (moves, tests): see [`Self::write_note_checked`].
    pub fn write_note(
        &self,
        folder: &NoteFolder,
        id: &str,
        content: &str,
    ) -> Result<(), ProjectNotesError> {
        self.write_note_checked(folder, id, content, None)
            .map(|_| ())
    }

    /// Writes only when the text changed: encryption makes every write a whole new file. With
    /// `expected` (the version the editor read) the file must still be at that version: a file
    /// changed or deleted elsewhere meanwhile is never overwritten; the text is saved as a new
    /// note next to it instead ([`NoteWrite::Copied`], contract "shared-vault 1", point 6).
    /// Sealing happens first, the check and the write under one hold of the lock.
    pub fn write_note_checked(
        &self,
        folder: &NoteFolder,
        id: &str,
        content: &str,
        expected: Option<&str>,
    ) -> Result<NoteWrite, ProjectNotesError> {
        if content.len() > notes::MAX_NOTE_BYTES {
            return Err(ProjectNotesError::TooLarge {
                size: content.len(),
                max: notes::MAX_NOTE_BYTES,
            });
        }
        if expected.is_some_and(|version| !is_version(version)) {
            return Err(ProjectNotesError::InvalidVersion);
        }
        let open = self.open(folder)?;
        let id = Self::check_id(id)?;
        let path = note_file(&open.project.dir, &id);
        let bytes = read_file(&path)?;
        let current = bytes
            .as_deref()
            .map(|bytes| (version_of(bytes), Self::decrypt(&open, &id, bytes)));
        // The text already on disk is no conflict, whatever version the editor holds.
        if let Some((version, Ok(plain))) = &current {
            if plain.body.as_str() == content {
                return Ok(NoteWrite::Saved {
                    version: Some(version.clone()),
                });
            }
        }
        // The window's first write of a note it made expects it empty (the version of no bytes);
        // a shared note's file is never empty, so an empty body is that version here.
        let moved_on = expected.is_some_and(|expected| {
            current.as_ref().is_none_or(|(version, plain)| {
                version != expected
                    && !(expected == version_of(b"")
                        && plain.as_ref().is_ok_and(|plain| plain.body.is_empty()))
            })
        });
        if moved_on {
            let title = match &current {
                Some((_, Ok(plain))) => plain.meta.title.to_string(),
                _ => open.untitled.clone(),
            };
            return self.save_copy(&open, &title, content);
        }
        let (Some(bytes), Some((_, plain))) = (bytes, current) else {
            return Err(ProjectNotesError::UnknownNote);
        };
        let mut plain = plain?;
        plain.body = Zeroizing::new(content.to_owned());
        plain.meta.updated = now_millis().max(plain.meta.updated);
        let sealed = Self::seal(&open, &id, &plain)?;
        // This computer wrote it: known, should a later key make this one old.
        if self.commit(&open, &id, Some(&bytes), &sealed, true)? {
            return Ok(NoteWrite::Saved {
                version: Some(version_of(sealed.as_bytes())),
            });
        }
        // Changed between the read and the lock: never over the other version.
        let title = plain.meta.title.clone();
        self.save_copy(&open, &title, content)
    }

    /// The editor's text as a new note next to a version written elsewhere: titled by
    /// [`copy_title`] after the note's title, the window's "other version" and the person (its
    /// own last editor, empty in a solo vault), sealed first and written under a hold of its own.
    fn save_copy(
        &self,
        open: &Open,
        title: &str,
        content: &str,
    ) -> Result<NoteWrite, ProjectNotesError> {
        let title = copy_title(title, &self.label(), &open.by);
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_millis();
        let plain = Plain {
            meta: NoteMeta {
                v: META_VERSION,
                title: Zeroizing::new(title.clone()),
                created: now,
                updated: now,
                by: Zeroizing::default(),
            },
            body: Zeroizing::new(content.to_owned()),
        };
        let sealed = Self::seal(open, &id, &plain)?;
        if !self.commit(open, &id, None, &sealed, true)? {
            // A fresh random id that exists already: nothing is overwritten.
            return Err(ProjectNotesError::Busy);
        }
        Ok(NoteWrite::Copied {
            id,
            title,
            version: Some(version_of(sealed.as_bytes())),
        })
    }

    pub fn create_note(
        &self,
        folder: &NoteFolder,
        title: &str,
    ) -> Result<String, ProjectNotesError> {
        self.create_with(folder, title, "")
    }

    fn create_with(
        &self,
        folder: &NoteFolder,
        title: &str,
        body: &str,
    ) -> Result<String, ProjectNotesError> {
        let title = notes::validate_title(title).map_err(title_error)?;
        if body.len() > notes::MAX_NOTE_BYTES {
            return Err(ProjectNotesError::TooLarge {
                size: body.len(),
                max: notes::MAX_NOTE_BYTES,
            });
        }
        let open = self.open(folder)?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_millis();
        let plain = Plain {
            meta: NoteMeta {
                v: META_VERSION,
                title: Zeroizing::new(title),
                created: now,
                updated: now,
                by: Zeroizing::default(),
            },
            body: Zeroizing::new(body.to_owned()),
        };
        let sealed = Self::seal(&open, &id, &plain)?;
        if !self.commit(&open, &id, None, &sealed, true)? {
            // A fresh random id that exists already: nothing is overwritten.
            return Err(ProjectNotesError::Busy);
        }
        Ok(id)
    }

    /// Renames without a version check: see [`Self::rename_note_checked`].
    pub fn rename_note(
        &self,
        folder: &NoteFolder,
        id: &str,
        title: &str,
    ) -> Result<(), ProjectNotesError> {
        self.rename_note_checked(folder, id, title, None)
            .map(|_| ())
    }

    /// A shared note's title lives in its encrypted file, so a rename is a write: with
    /// `expected` it happens only while the file is still at that version, and a file changed
    /// meanwhile, before or under the lock, is not renamed ([`NoteRename::Changed`]).
    pub fn rename_note_checked(
        &self,
        folder: &NoteFolder,
        id: &str,
        title: &str,
        expected: Option<&str>,
    ) -> Result<NoteRename, ProjectNotesError> {
        let title = notes::validate_title(title).map_err(title_error)?;
        if expected.is_some_and(|version| !is_version(version)) {
            return Err(ProjectNotesError::InvalidVersion);
        }
        let open = self.open(folder)?;
        let id = Self::check_id(id)?;
        let bytes =
            read_file(&note_file(&open.project.dir, &id))?.ok_or(ProjectNotesError::UnknownNote)?;
        let version = version_of(&bytes);
        if expected.is_some_and(|expected| expected != version) {
            return Ok(NoteRename::Changed);
        }
        let mut plain = Self::decrypt(&open, &id, &bytes)?;
        if *plain.meta.title == title {
            return Ok(NoteRename::Renamed {
                version: Some(version),
            });
        }
        plain.meta.title = Zeroizing::new(title);
        plain.meta.updated = now_millis().max(plain.meta.updated);
        let sealed = Self::seal(&open, &id, &plain)?;
        if !self.commit(&open, &id, Some(&bytes), &sealed, true)? {
            return Ok(NoteRename::Changed);
        }
        Ok(NoteRename::Renamed {
            version: Some(version_of(sealed.as_bytes())),
        })
    }

    fn trash_dir(&self, vault: &VaultId) -> PathBuf {
        self.trash_root.join(vault.to_hex()).join(TRASH_DIR)
    }

    /// Moves the encrypted file out of the repository into the local trash.
    pub fn delete_note(&self, folder: &NoteFolder, id: &str) -> Result<(), ProjectNotesError> {
        self.delete_note_checked(folder, id, None).map(|_| ())
    }

    /// [`Self::delete_note`]; with `expected` only while the file is still at that version,
    /// checked under the lock, so a note written elsewhere meanwhile stays where it is.
    pub fn delete_note_checked(
        &self,
        folder: &NoteFolder,
        id: &str,
        expected: Option<&str>,
    ) -> Result<NoteDelete, ProjectNotesError> {
        if expected.is_some_and(|version| !is_version(version)) {
            return Err(ProjectNotesError::InvalidVersion);
        }
        let open = self.open(folder)?;
        let id = Self::check_id(id)?;
        let _held = Self::hold(&open.project)?;
        let _guard = lock(&self.state);
        let from = note_file(&open.project.dir, &id);
        let bytes = read_file(&from)?.ok_or(ProjectNotesError::UnknownNote)?;
        if expected.is_some_and(|expected| expected != version_of(&bytes)) {
            return Ok(NoteDelete::Changed);
        }
        let trash = self.trash_dir(&open.vault.vault);
        create_private_dir(&trash).map_err(io_error(&trash))?;
        // Copy and remove: the repository and the app data usually lie on different drives.
        let to = trash.join(format!("{}-{id}{NOTE_EXTENSION}", now_millis()));
        write_atomic(&to, &bytes).map_err(io_error(&to))?;
        fs::remove_file(&from).map_err(io_error(&from))?;
        Ok(NoteDelete::Deleted)
    }

    /// `(deleted at, id, path)` of the trash files, newest first, one per note id.
    fn trash_files(trash: &Path) -> Vec<(u64, String, PathBuf)> {
        let Ok(entries) = fs::read_dir(trash) else {
            return Vec::new();
        };
        let mut files: Vec<(u64, String, PathBuf)> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let (stamp, rest) = name.split_once('-')?;
                let stamp: u64 = stamp.parse().ok()?;
                Some((stamp, note_id_of(rest)?.to_owned(), e.path()))
            })
            .collect();
        files.sort_by_key(|file| std::cmp::Reverse(file.0));
        let mut seen = std::collections::HashSet::new();
        files.retain(|(_, id, _)| seen.insert(id.clone()));
        files
    }

    pub fn list_trash(&self, folder: &NoteFolder) -> Result<Vec<TrashInfo>, ProjectNotesError> {
        let open = self.open(folder)?;
        let _guard = lock(&self.state);
        Ok(Self::trash_files(&self.trash_dir(&open.vault.vault))
            .into_iter()
            .filter_map(|(deleted_at, id, path)| {
                let bytes = read_file(&path).ok()??;
                let plain = Self::decrypt(&open, &id, &bytes).ok()?;
                Some(TrashInfo {
                    id,
                    title: plain.meta.title.to_string(),
                    deleted_at: Some(deleted_at),
                })
            })
            .collect())
    }

    /// Back into the repository; under a new id if the old one is taken again.
    pub fn restore_note(&self, folder: &NoteFolder, id: &str) -> Result<String, ProjectNotesError> {
        let open = self.open(folder)?;
        let id = Self::check_id(id)?;
        let (_, _, from) = Self::trash_files(&self.trash_dir(&open.vault.vault))
            .into_iter()
            .find(|(_, trashed, _)| *trashed == id)
            .ok_or(ProjectNotesError::UnknownNote)?;
        let bytes = read_file(&from)?.ok_or(ProjectNotesError::UnknownNote)?;
        let target = note_file(&open.project.dir, &id);
        // Decided and sealed outside the lock; should the id's place change meanwhile, decided
        // once more.
        for _ in 0..2 {
            let taken = target.exists();
            let fresh = if taken {
                // The id is bound into the ciphertext: a new id means a new encryption, which
                // must never turn a note under an old key that this computer did not know into
                // one that looks like any other. Restored under its own id it keeps its bytes and
                // its mark.
                let key = crypto::note_header(&bytes)
                    .map_err(|_| ProjectNotesError::Unreadable)?
                    .key;
                let seen = lock(&self.seen).contains(&open.vault.vault, &seen::digest(&bytes));
                if open.is_old(key) && !seen {
                    return Err(ProjectNotesError::RestoreOldKey);
                }
                // Like a conflict copy, the text may not be the person's own: learned only where
                // the trashed file was known or a scan would count it.
                let known = seen || open.scans_are_known();
                let plain = Self::decrypt(&open, &id, &bytes)?;
                let fresh = uuid::Uuid::new_v4().to_string();
                let sealed = Self::seal(&open, &fresh, &plain)?;
                Some((fresh, sealed, known))
            } else {
                None
            };
            let _held = Self::hold(&open.project)?;
            let _guard = lock(&self.state);
            fs::create_dir_all(&open.project.dir).map_err(io_error(&open.project.dir))?;
            check_notes_dir(&open.project.root)?;
            if target.exists() != taken {
                continue;
            }
            let restored = match fresh {
                Some((fresh, sealed, known)) => {
                    let path = note_file(&open.project.dir, &fresh);
                    write_atomic(&path, sealed.as_bytes()).map_err(io_error(&path))?;
                    if known {
                        lock(&self.seen).add_note(
                            &open.vault.vault,
                            &fresh,
                            seen::digest(sealed.as_bytes()),
                        );
                    }
                    fresh
                }
                None => {
                    write_atomic(&target, &bytes).map_err(io_error(&target))?;
                    id
                }
            };
            fs::remove_file(&from).map_err(io_error(&from))?;
            return Ok(restored);
        }
        Err(ProjectNotesError::Busy)
    }

    /// Title and Markdown, for exporting and moving.
    pub fn note_for_export(
        &self,
        folder: &NoteFolder,
        id: &str,
    ) -> Result<(String, String), ProjectNotesError> {
        let (title, body, _) = self.versioned_export(folder, id)?;
        Ok((title, body))
    }

    /// Title, Markdown and the version they were read at, for moving a note out.
    fn versioned_export(
        &self,
        folder: &NoteFolder,
        id: &str,
    ) -> Result<(String, String, String), ProjectNotesError> {
        let open = self.open(folder)?;
        let id = Self::check_id(id)?;
        let bytes =
            read_file(&note_file(&open.project.dir, &id))?.ok_or(ProjectNotesError::UnknownNote)?;
        let plain = Self::decrypt(&open, &id, &bytes)?;
        Ok((
            plain.meta.title.to_string(),
            plain.body.to_string(),
            version_of(&bytes),
        ))
    }

    /// Search in every vault unlocked in this run, decrypted in memory only.
    pub fn search(&self, query: &str) -> Result<Vec<(bool, SearchHit)>, ProjectNotesError> {
        // The private search has refused an invalid query already.
        let Some(query) = notes::validate_query(query).ok().flatten() else {
            return Ok(Vec::new());
        };
        let known: Vec<(VaultId, Project)> = lock(&self.state)
            .known
            .iter()
            .map(|(vault, project)| (*vault, project.clone()))
            .collect();
        let mut hits = Vec::new();
        // One budget for the whole search, as for a scan.
        let mut budget = MAX_SCAN_BYTES;
        for (vault_id, project) in known {
            let vault = match Self::read_vault(&project) {
                Ok(Some(VaultFile::Known(vault))) if vault.vault == vault_id => vault,
                _ => continue,
            };
            let ring = match &vault.mode {
                VaultMode::Team { team } => match self.open_team(&project, team) {
                    Ok((access, _)) => access.ring,
                    Err(_) => None,
                },
                VaultMode::Solo { .. } if self.team_marked(&vault_id).unwrap_or(true) => None,
                VaultMode::Solo { .. } => self.ring(&vault_id),
            };
            let Some(ring) = ring else {
                continue;
            };
            let open = Open {
                vault,
                ring,
                project,
                untitled: String::new(),
                stale: true,
                verified: false,
                by: String::new(),
            };
            let open = Open {
                untitled: self.untitled(),
                ..open
            };
            let _guard = lock(&self.state);
            for (id, path) in Self::note_files(&open.project.dir)? {
                let len = stamp(&path).map_or(0, |(_, len)| len);
                if len > budget {
                    break;
                }
                budget -= len;
                if !Self::header_usable(&open, &path) {
                    continue;
                }
                let Ok(Some(bytes)) = read_file(&path) else {
                    continue;
                };
                let Ok(plain) = Self::decrypt(&open, &id, &bytes) else {
                    continue;
                };
                let in_title = plain.meta.title.to_lowercase().contains(&query);
                if !in_title && !plain.body.to_lowercase().contains(&query) {
                    continue;
                }
                hits.push((
                    in_title,
                    SearchHit {
                        folder_key: notes::GENERAL_KEY.to_owned(),
                        path: Some(open.project.root.clone()),
                        id,
                        title: plain.meta.title.to_string(),
                        excerpt: notes::excerpt(&plain.body, &query),
                        updated_at: Some(plain.meta.updated),
                        shared: true,
                    },
                ));
            }
        }
        Ok(hits)
    }
}

/// Moves a note between the private notes of a folder and its shared notes (either way):
/// created in the target with title and text, then deleted from the source (into its trash).
/// Returns the new id.
pub fn move_note(
    private: &NotesStore,
    shared: &ProjectNotes,
    from: &NoteFolder,
    id: &str,
    to: &NoteFolder,
) -> Result<String, NotesError> {
    // The source's version is kept, so its deletion below takes only the text that was copied:
    // one Hangar Note changed meanwhile stays where it is (ADR 0025, ADR 0036).
    let (title, body, version) = if from.shared {
        let (title, body, version) = shared.versioned_export(from, id)?;
        (title, body, Some(version))
    } else {
        let (title, _) = private.note_for_export(from, id)?;
        let read = private.read_note_versioned(from, id)?;
        (title, read.content, read.version)
    };
    let new_id = if to.shared {
        shared.create_with(to, &title, &body)?
    } else {
        let new_id = private.create_note(to, &title)?;
        private.write_note(to, &new_id, &body)?;
        new_id
    };
    if from.shared {
        if shared.delete_note_checked(from, id, version.as_deref())? == NoteDelete::Changed {
            eprintln!("hangar: a moved note changed elsewhere meanwhile; its source is kept");
        }
    } else {
        drop_private_source(private, from, id, version.as_deref())?;
    }
    Ok(new_id)
}

/// The end of a move out of the private notes: the source goes to the trash only while it is
/// still at `version`, the text that was copied. Changed elsewhere meanwhile (Hangar Note), it is
/// kept, so the change is not lost; both copies then exist. Returns whether it was deleted.
fn drop_private_source(
    private: &NotesStore,
    from: &NoteFolder,
    id: &str,
    version: Option<&str>,
) -> Result<bool, NotesError> {
    let deleted = private.delete_note_checked(from, id, version)? == NoteDelete::Deleted;
    if !deleted {
        eprintln!("hangar: a moved note changed elsewhere meanwhile; its source is kept");
    }
    Ok(deleted)
}

pub mod channel;
mod seen;
mod team;

use team::TeamLock;
pub use team::{capped_by, TeamNotes, TeamSide, CACHED_TEAM_KEYS, MAX_BY_CHARS};

#[cfg(test)]
mod tests;
