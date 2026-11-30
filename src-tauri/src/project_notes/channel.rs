//! What Hangar's channel asks of the shared notes for Hangar Note's team routes (ADR 0036:
//! `docs/wiki/pages/decisions/0036-team-routes-for-hangar-note.md`): `team/status`, `team/open`
//! and `team/seal` transform bytes and read state, nothing more. Hangar never reads, lists or
//! writes a `.note` file for them: it reads `vault.json` and asks git for the main worktree and the
//! root commit, as its window does, and the notes key ring never leaves this process.
//!
//! The wire format, the order of checks up to the rate, the known folders and the answers are the
//! channel's (`hangar_channel.rs`); this module holds steps 16 to 25 of the order and the check of
//! a written plaintext (step 12). Nothing here is logged.

use std::path::{Path, PathBuf};

use hangar_team_crypto::notes::{self as crypto, NotesCryptoError, VaultId, MAX_PLAINTEXT};
use hangar_team_crypto::OsEntropy;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::{
    encode_plain, seen, LockReason, NoteMeta, Open, Plain, ProjectNotes, ProjectNotesError,
    TeamLock, VaultFile, VaultMode, META_VERSION,
};
use crate::lock;
use crate::notes::{self, NoteFolder};

/// The largest integer a team route takes: JSON numbers stay exact up to 2^53 - 1.
pub const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
/// How far a written note's `updated` may lie ahead of Hangar's clock: a note claiming a later
/// change would win every Git conflict by `updated`.
pub const MAX_CLOCK_AHEAD_MS: u64 = 24 * 60 * 60 * 1000;

/// Why a team route refuses, steps 16 to 25 of the order of checks (the channel names the codes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    UnknownVault,
    NewerFormat,
    Damaged,
    VaultChanged,
    NotTeam,
    NotMember,
    NotLinked,
    Waiting,
    OldServer,
    Renewing,
    Stale,
    Internal,
    /// About the file in `from` of a seal (steps 23 and 24), not about the vault.
    From(FromRefusal),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FromRefusal {
    Unreadable,
    NewerFormat,
    UnknownKey,
    OldKey,
    NotSeen,
    NotOld,
}

/// What `team/status` answers as `state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TeamState {
    Unavailable,
    Off,
    Solo,
    NewerFormat,
    Damaged,
    Locked,
    Unlocked,
}

/// The save rule of an unlocked team vault, as `team/status` names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SaveRule {
    Ok,
    Renewing,
    Stale,
}

/// `team/status` of one folder. Read only: no conflict is resolved, nothing is re-encrypted or
/// staged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TeamStatus {
    pub state: TeamState,
    /// With [`TeamState::Locked`] only.
    pub reason: Option<LockReason>,
    /// The vault id for `solo`, `locked` and `unlocked`.
    pub vault: Option<String>,
    /// With [`TeamState::Unlocked`] only.
    pub save: Option<SaveRule>,
    /// With [`TeamState::Unlocked`] only: this run verified the team's log.
    pub verified: Option<bool>,
    pub manager: bool,
    pub linked: bool,
}

impl TeamStatus {
    fn of(state: TeamState) -> Self {
        Self {
            state,
            reason: None,
            vault: None,
            save: None,
            verified: None,
            manager: false,
            linked: false,
        }
    }
}

/// Why one file of a `team/open` does not open; an error of its entry, not of the call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryError {
    NewerFormat,
    Unreadable,
    UnknownKey,
}

/// One result of `team/open`, in the order of the request.
pub enum Opened {
    Plain {
        /// What `open_note` returns, unchanged.
        plain: Zeroizing<Vec<u8>>,
        old_key: bool,
        /// The file's bytes are in the seen ledger after this call's recording.
        seen: bool,
    },
    Error(EntryError),
}

/// A `.note` file a seal starts from.
#[derive(Clone, Copy)]
pub struct FromFile<'a> {
    pub note: &'a str,
    pub file: &'a [u8],
}

/// The kinds of `team/seal`, each with its checked values.
pub enum SealRequest<'a> {
    /// A plaintext Hangar Note wrote ([`written_plain`]); `by` is replaced.
    Write { note: &'a str, plain: Plain },
    /// `from` under a new title and the given id, its times kept.
    Copy {
        note: &'a str,
        from: FromFile<'a>,
        title: Zeroizing<String>,
    },
    /// `from` (out of Hangar Note's trash) under the given id.
    Restore { note: &'a str, from: FromFile<'a> },
    /// `from` unchanged under its own id, moved to the newest key.
    Reseal { from: FromFile<'a> },
}

/// The new `.note` file, its id and the name Hangar put into the plaintext (for a `reseal`, the
/// plaintext's own `by`, cut to `MAX_BY_CHARS`).
pub struct Sealed {
    pub note: String,
    pub file: String,
    pub by: String,
}

/// Why a written plaintext is refused (steps 12 and 13).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlainError {
    Invalid,
    TooLarge,
}

/// The meta line of a written plaintext: exactly these fields.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WrittenMeta {
    v: u64,
    #[serde(with = "super::wiped_text")]
    title: Zeroizing<String>,
    created: u64,
    updated: u64,
    #[serde(with = "super::wiped_text")]
    by: Zeroizing<String>,
}

/// Checks a plaintext Hangar Note wants sealed (`team/seal` `write`): a meta line with exactly
/// ADR 0006's fields, `v` 1, a title the title rule leaves unchanged, integer times with
/// `created <= updated <= now + 24 h`, `by` a string (replaced later), then LF and UTF-8 Markdown.
/// Every check of the form comes before the sizes: `MAX_PLAINTEXT` in all, 1 MiB of Markdown.
pub fn written_plain(bytes: &[u8], now_ms: u64) -> Result<Plain, PlainError> {
    let split = bytes
        .iter()
        .position(|b| *b == b'\n')
        .ok_or(PlainError::Invalid)?;
    let meta: WrittenMeta =
        serde_json::from_slice(&bytes[..split]).map_err(|_| PlainError::Invalid)?;
    let title_kept =
        notes::validate_title_wiped(&meta.title).is_ok_and(|title| *title == *meta.title);
    if meta.v != META_VERSION
        || !title_kept
        || meta.created > meta.updated
        || meta.updated > now_ms.saturating_add(MAX_CLOCK_AHEAD_MS)
        || meta.updated > MAX_SAFE_INTEGER
    {
        return Err(PlainError::Invalid);
    }
    let body = std::str::from_utf8(&bytes[split + 1..]).map_err(|_| PlainError::Invalid)?;
    if bytes.len() > MAX_PLAINTEXT || body.len() > notes::MAX_NOTE_BYTES {
        return Err(PlainError::TooLarge);
    }
    Ok(Plain {
        meta: NoteMeta {
            v: meta.v,
            title: meta.title,
            created: meta.created,
            updated: meta.updated,
            by: meta.by,
        },
        body: Zeroizing::new(body.to_owned()),
    })
}

/// A plaintext as it is, title included (no title rule: a copy or restore keeps what the file
/// holds, and only `title` of a copy is replaced). `None` when it is no plaintext of format 1.
fn decode_raw(bytes: &[u8]) -> Result<Plain, FromRefusal> {
    let split = bytes
        .iter()
        .position(|b| *b == b'\n')
        .ok_or(FromRefusal::Unreadable)?;
    let meta: NoteMeta =
        serde_json::from_slice(&bytes[..split]).map_err(|_| FromRefusal::Unreadable)?;
    if meta.v != META_VERSION {
        return Err(if meta.v > META_VERSION {
            FromRefusal::NewerFormat
        } else {
            FromRefusal::Unreadable
        });
    }
    let body = std::str::from_utf8(&bytes[split + 1..]).map_err(|_| FromRefusal::Unreadable)?;
    Ok(Plain {
        meta,
        body: Zeroizing::new(body.to_owned()),
    })
}

/// A file's plaintext and whether its key is old, or why it does not open.
type OpenedFile = Result<(Zeroizing<Vec<u8>>, bool), EntryError>;

fn entry_error(error: NotesCryptoError) -> EntryError {
    match error {
        NotesCryptoError::NewerFormat(_) => EntryError::NewerFormat,
        NotesCryptoError::UnknownKey(_) => EntryError::UnknownKey,
        _ => EntryError::Unreadable,
    }
}

fn from_error(error: EntryError) -> Refusal {
    Refusal::From(match error {
        EntryError::NewerFormat => FromRefusal::NewerFormat,
        EntryError::UnknownKey => FromRefusal::UnknownKey,
        EntryError::Unreadable => FromRefusal::Unreadable,
    })
}

fn lock_refusal(why: TeamLock) -> Refusal {
    match why {
        TeamLock::NotMember => Refusal::NotMember,
        TeamLock::NotLinked => Refusal::NotLinked,
        TeamLock::Waiting { old_server: false } => Refusal::Waiting,
        TeamLock::Waiting { old_server: true } => Refusal::OldServer,
    }
}

fn shared(folder: &Path) -> NoteFolder {
    NoteFolder {
        path: Some(folder.to_path_buf()),
        shared: true,
    }
}

impl ProjectNotes {
    /// `team/status` of a folder the channel checked (shape and known): built from `locate`,
    /// `read_vault`, `team_notes` and `open_team` alone.
    pub fn channel_status(&self, folder: &Path) -> Result<TeamStatus, Refusal> {
        let Some(project) = self.locate(folder).map_err(|_| Refusal::Internal)? else {
            return Ok(TeamStatus::of(TeamState::Unavailable));
        };
        let file = match Self::read_vault(&project) {
            Ok(file) => file,
            Err(ProjectNotesError::UnsafeFolder) => Some(VaultFile::Damaged),
            Err(_) => return Err(Refusal::Internal),
        };
        let (manager, linked) = self
            .team_notes(&shared(folder))
            .ok()
            .flatten()
            .map_or((false, false), |team| (team.manager, team.linked));
        let mut status = TeamStatus {
            manager,
            linked,
            ..TeamStatus::of(TeamState::Off)
        };
        let vault = match file {
            None => return Ok(status),
            Some(VaultFile::Newer) => {
                status.state = TeamState::NewerFormat;
                return Ok(status);
            }
            Some(VaultFile::Damaged) => {
                status.state = TeamState::Damaged;
                return Ok(status);
            }
            Some(VaultFile::Known(vault)) => vault,
        };
        status.vault = Some(vault.vault.to_hex());
        let VaultMode::Team { team } = &vault.mode else {
            status.state = TeamState::Solo;
            return Ok(status);
        };
        match self.open_team(&project, team) {
            Err(why) => {
                status.state = TeamState::Locked;
                status.reason = Some(match why {
                    TeamLock::NotMember => LockReason::Team,
                    TeamLock::NotLinked => LockReason::Link,
                    TeamLock::Waiting { old_server: false } => LockReason::Waiting,
                    TeamLock::Waiting { old_server: true } => LockReason::OldServer,
                });
            }
            Ok((access, _)) => {
                status.state = TeamState::Unlocked;
                status.save = Some(match (access.stale, access.verified) {
                    (false, _) => SaveRule::Ok,
                    (true, true) => SaveRule::Renewing,
                    (true, false) => SaveRule::Stale,
                });
                status.verified = Some(access.verified);
            }
        }
        Ok(status)
    }

    /// The team vault `vault` of a folder the channel checked, opened: steps 16 to 21.
    fn channel_vault(&self, folder: &Path, vault: &VaultId) -> Result<Open, Refusal> {
        let project = self
            .locate(folder)
            .map_err(|_| Refusal::Internal)?
            .ok_or(Refusal::UnknownVault)?;
        let found = match Self::read_vault(&project) {
            Ok(Some(VaultFile::Known(found))) => found,
            Ok(None) => return Err(Refusal::UnknownVault),
            Ok(Some(VaultFile::Newer)) => return Err(Refusal::NewerFormat),
            Ok(Some(VaultFile::Damaged)) | Err(ProjectNotesError::UnsafeFolder) => {
                return Err(Refusal::Damaged)
            }
            Err(_) => return Err(Refusal::Internal),
        };
        if found.vault != *vault {
            return Err(Refusal::VaultChanged);
        }
        let VaultMode::Team { team } = &found.mode else {
            return Err(Refusal::NotTeam);
        };
        let (access, _) = self.open_team(&project, team).map_err(lock_refusal)?;
        // `open_team` answers with a ring or refuses with `Waiting`.
        let ring = access.ring.ok_or(Refusal::Waiting)?;
        Ok(Open {
            vault: found,
            ring,
            project,
            untitled: self.untitled(),
            stale: access.stale,
            verified: access.verified,
            by: self.person(),
        })
    }

    /// A `.note` file's plaintext and whether its key is old.
    fn open_file(open: &Open, note: &str, file: &[u8]) -> OpenedFile {
        let header = crypto::note_header(file).map_err(entry_error)?;
        let plain =
            crypto::open_note(&open.ring, &open.vault.vault, note, file).map_err(entry_error)?;
        Ok((plain, open.is_old(header.key)))
    }

    /// `team/open`: each file decrypted with ADR 0006's verdict. A file under the newest key is
    /// learned as known where a scan would count it ([`ProjectNotes::scan_known`]'s rule); one
    /// under an old key never is. `seen` is read after this call's recording. Never waits for the
    /// save rule.
    pub fn channel_open(
        &self,
        folder: &Path,
        vault: &VaultId,
        files: &[FromFile<'_>],
    ) -> Result<Vec<Opened>, Refusal> {
        let open = self.channel_vault(folder, vault)?;
        let results: Vec<OpenedFile> = files
            .iter()
            .map(|entry| Self::open_file(&open, entry.note, entry.file))
            .collect();
        let mut seen = lock(&self.seen);
        if open.scans_are_known() {
            let learned = files
                .iter()
                .zip(&results)
                .filter(|(_, result)| matches!(result, Ok((_, false))))
                .map(|(entry, _)| (entry.note.to_owned(), seen::digest(entry.file)));
            seen.add_notes(vault, learned);
        }
        Ok(files
            .iter()
            .zip(results)
            .map(|(entry, result)| match result {
                Ok((plain, old_key)) => Opened::Plain {
                    plain,
                    old_key,
                    seen: seen.contains(vault, &seen::digest(entry.file)),
                },
                Err(error) => Opened::Error(error),
            })
            .collect())
    }

    /// `team/seal`: always under the ring's newest key (`seal_note`), never a fallback. The save
    /// rule comes before `from` is opened; each kind follows the rules of Hangar's own window.
    /// Writes no file.
    pub fn channel_seal(
        &self,
        folder: &Path,
        vault: &VaultId,
        request: SealRequest<'_>,
    ) -> Result<Sealed, Refusal> {
        let open = self.channel_vault(folder, vault)?;
        if open.stale {
            return Err(if open.verified {
                Refusal::Renewing
            } else {
                Refusal::Stale
            });
        }
        let known = |file: &[u8]| lock(&self.seen).contains(vault, &seen::digest(file));
        let with_by = |mut plain: Plain| {
            plain.meta.by = Zeroizing::new(open.by.clone());
            plain
        };
        let (note, plain, learn): (&str, Plain, bool) = match request {
            SealRequest::Write { note, plain } => (note, with_by(plain), true),
            SealRequest::Copy { note, from, title } => {
                let (bytes, old) =
                    Self::open_file(&open, from.note, from.file).map_err(from_error)?;
                // An old side is never the copy (`resolve_marked`).
                if old {
                    return Err(Refusal::From(FromRefusal::OldKey));
                }
                let mut plain = decode_raw(&bytes).map_err(Refusal::From)?;
                plain.meta.title = title;
                (note, with_by(plain), open.scans_are_known())
            }
            SealRequest::Restore { note, from } => {
                let (bytes, old) =
                    Self::open_file(&open, from.note, from.file).map_err(from_error)?;
                let was_known = known(from.file);
                if old && !was_known {
                    return Err(Refusal::From(FromRefusal::OldKey));
                }
                let plain = decode_raw(&bytes).map_err(Refusal::From)?;
                (note, with_by(plain), was_known || open.scans_are_known())
            }
            SealRequest::Reseal { from } => {
                let (bytes, old) =
                    Self::open_file(&open, from.note, from.file).map_err(from_error)?;
                if !old {
                    return Err(Refusal::From(FromRefusal::NotOld));
                }
                if !known(from.file) {
                    return Err(Refusal::From(FromRefusal::NotSeen));
                }
                // The plaintext moves unchanged, `by` included; the answer's `by` stays within
                // `MAX_BY_CHARS` even for a note another program or an older Hangar wrote.
                let by = decode_raw(&bytes)
                    .map(|plain| super::capped_by(&plain.meta.by))
                    .unwrap_or_default();
                let file = crypto::seal_note(&open.ring, vault, from.note, &bytes, &mut OsEntropy)
                    .map_err(|_| Refusal::Internal)?;
                lock(&self.seen).add_note(vault, from.note, seen::digest(file.as_bytes()));
                return Ok(Sealed {
                    note: from.note.to_owned(),
                    file,
                    by,
                });
            }
        };
        let encoded = encode_plain(&plain).map_err(|_| Refusal::Internal)?;
        let file = crypto::seal_note(&open.ring, vault, note, &encoded, &mut OsEntropy)
            .map_err(|_| Refusal::Internal)?;
        if learn {
            lock(&self.seen).add_note(vault, note, seen::digest(file.as_bytes()));
        }
        Ok(Sealed {
            note: note.to_owned(),
            file,
            by: plain.meta.by.to_string(),
        })
    }

    /// The working folders of the team links (`LinkedRepo::folder`), part of the folders the
    /// channel knows.
    pub fn linked_folders(&self) -> Vec<PathBuf> {
        self.teams()
            .into_iter()
            .flat_map(|team| team.linked)
            .filter_map(|link| link.folder.map(PathBuf::from))
            .collect()
    }

    /// The fingerprint of the team state the channel's `team-changed` follows.
    pub fn team_fingerprint(&self) -> u64 {
        crate::team_service::notes_fingerprint(&self.teams())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_700_000_000_000;

    fn line(meta: &str, body: &str) -> Vec<u8> {
        format!("{meta}\n{body}").into_bytes()
    }

    #[test]
    fn a_written_plaintext_is_checked_strictly() {
        let good = line(
            r#"{"v":1,"title":"Plan","created":1,"updated":2,"by":""}"#,
            "# Plan\n",
        );
        let plain = written_plain(&good, NOW).unwrap();
        assert_eq!(plain.meta.title.as_str(), "Plan");
        assert_eq!(plain.body.as_str(), "# Plan\n");
        for meta in [
            // A field more, a field missing, another version, a mistyped field.
            r#"{"v":1,"title":"Plan","created":1,"updated":2,"by":"","x":1}"#,
            r#"{"v":1,"title":"Plan","created":1,"updated":2}"#,
            r#"{"v":2,"title":"Plan","created":1,"updated":2,"by":""}"#,
            r#"{"v":1,"title":"Plan","created":1.5,"updated":2,"by":""}"#,
            r#"{"v":1,"title":"Plan","created":1,"updated":2,"by":null}"#,
            // A title the rule would change or refuse.
            r#"{"v":1,"title":" Plan","created":1,"updated":2,"by":""}"#,
            r#"{"v":1,"title":"","created":1,"updated":2,"by":""}"#,
            r#"{"v":1,"title":"a\nb","created":1,"updated":2,"by":""}"#,
            // Times out of order or in the future.
            r#"{"v":1,"title":"Plan","created":3,"updated":2,"by":""}"#,
            r#"{"v":1,"title":"Plan","created":1,"updated":1800000000000,"by":""}"#,
            "not json",
        ] {
            assert_eq!(
                written_plain(&line(meta, "x"), NOW).err(),
                Some(PlainError::Invalid),
                "{meta}"
            );
        }
        // A day ahead is the limit.
        let ahead = format!(
            r#"{{"v":1,"title":"Plan","created":1,"updated":{},"by":""}}"#,
            NOW + MAX_CLOCK_AHEAD_MS
        );
        assert!(written_plain(&line(&ahead, ""), NOW).is_ok());
        assert_eq!(
            written_plain(b"no line feed", NOW).err(),
            Some(PlainError::Invalid)
        );
        let mut not_utf8 = line(r#"{"v":1,"title":"P","created":1,"updated":1,"by":""}"#, "");
        not_utf8.push(0xff);
        assert_eq!(
            written_plain(&not_utf8, NOW).err(),
            Some(PlainError::Invalid)
        );
        // Sizes after form: Markdown above 1 MiB, or the whole above MAX_PLAINTEXT.
        let meta = r#"{"v":1,"title":"P","created":1,"updated":1,"by":""}"#;
        let big = line(meta, &"x".repeat(notes::MAX_NOTE_BYTES + 1));
        assert_eq!(written_plain(&big, NOW).err(), Some(PlainError::TooLarge));
        let fits = line(meta, &"x".repeat(notes::MAX_NOTE_BYTES));
        assert!(written_plain(&fits, NOW).is_ok());
    }
}
