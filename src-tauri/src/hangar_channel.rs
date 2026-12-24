//! Hangar's own local channel, contract 1, Hangar's side of phase 2 (ADR 0035). The contract is
//! Hangar Note's: `docs/wiki/pages/syntheses/local-channel.md` in its repository, section
//! "Hangar's side (phase 2)"; every rule of its "HTTP" and "Server proof" applies with the roles
//! swapped. Hangar Note is the client here; Hangar's client of Hangar Note's own channel is
//! `hangar_note_channel.rs`.
//!
//! - `endpoint.json` `{ version: 1, port, pid, token, teamToken }` in Hangar's local data folder,
//!   written atomically and readable by its owner only (0600 on Unix; on Windows a protected DACL
//!   for the user and SYSTEM with a medium integrity label, `winsec.rs`), removed on quit if it is
//!   still this run's. Both tokens are 32 random bytes from the OS as 64 lowercase hex digits, new
//!   on every start, held in `Zeroizing` and never in `Debug` or a log.
//! - Release builds only; a debug build serves no channel unless [`DEBUG_OPT_IN_ENV`] is `1`
//!   ([`serves`]). Nothing is served or written while Hangar's program lies in a sync root of
//!   Hangar Drive (`sync_root.rs`), as for `install.json`.
//! - **The server proves itself first:** `POST /v1/hello` with a nonce and neither token nor body
//!   gets `{"version":1}` with `X-Channel-Proof`; every answer to a request with a well-formed
//!   nonce carries the proof over that nonce, the request's path, its status and its body. The key
//!   is `SHA-256("hangar-app-channel-server" || token)`, another label than Hangar Note's, so an
//!   answer of one app's server never passes as the other's.
//! - Checked in this order: any `Origin` or `Sec-Fetch-*` header or another `Host` (403), a
//!   `Content-Type` other than `application/json` (415), a missing or malformed nonce (400), then
//!   the token of the route's scope in constant time (401). Every body at most
//!   [`MAX_BODY_BYTES`] (0 for the hello), checked before it is read.
//! - One exchange, one connection; the slots of `channel_slots.rs`; on Windows the socket holds
//!   its address with `SO_EXCLUSIVEADDRUSE`. Only 127.0.0.1.
//! - Routes: `sessions` (running sessions only, never screen content), `send` (the text **only**
//!   becomes a waiting card, `note_sends.rs`), `events` (a long poll, with `team-changed` when
//!   the team state of the shared notes changed).
//! - Team routes (ADR 0036, `docs/wiki/pages/decisions/0036-team-routes-for-hangar-note.md`),
//!   `teamToken` only: `team/status`, `team/open`, `team/seal` transform bytes of `.note` files
//!   of folders Hangar knows; the notes key ring never leaves the process. Their requests and
//!   answers are wiped: borrowed `file` and `plain`, `Zeroizing` folders and titles, decoded bytes
//!   and the answer in `Zeroizing` buffers of their final size. `team/open` and `team/seal` take
//!   a team slot of their own ([`MAX_TEAM_CALLS`]) before their body (up to
//!   [`MAX_TEAM_BODY_BYTES`]) is read; every route has a rate; an answer must be written within
//!   15 s in all.
//!
//! - Chat routes (ADR 0052, `note_chat.rs`), `token`: `chat/models`, `chat/start`, `chat/next` (a
//!   long poll) and `chat/cancel` let a model answer in a note. Wiped like the team routes.
//!   `chat/start` takes a slot of its own ([`MAX_CHAT_STARTS`]) before its body (up to
//!   [`MAX_CHAT_BODY_BYTES`]) is read. Hangar Note learns neither a model's real id nor an
//!   address, a key or a provider's error text.
//!
//! Neither a text nor a token is ever logged; requests are never logged at all.

use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsStr;
use std::hash::{Hash, Hasher};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use data_encoding::BASE64URL_NOPAD;
use hangar_team_crypto::notes::{self as crypto, VaultId, MAX_FILE_LEN};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use zeroize::Zeroizing;

use crate::project_notes::channel::{
    written_plain, EntryError, FromFile, FromRefusal, Opened, PlainError, Refusal, SealRequest,
    Sealed, TeamStatus,
};
use crate::project_notes::LockReason;

use crate::channel_http::{self as http, Head, Status, WipingReader};
use crate::channel_slots::{
    Deadline, HeadSlot, HeadSlots, Slot, AFTER_HELLO_GRACE, HEAD_GRACE, HEAD_TIME,
    MAX_AUTHENTICATED,
};
use crate::gate::token_eq;
use crate::hangar_note_channel::{hex, is_hex64, proof, proof_key_with, HELLO_PATH};
use crate::note_chat::{self, Message, NoteChat, Refusal as ChatRefusal};
use crate::note_sends::{NoteSends, Refusal as SendRefusal, SessionView, Since};
use crate::session::{SessionId, SessionInfo, SessionKind, Status as Life};
use crate::team_share::SessionState;

pub const ENDPOINT_FILE: &str = "endpoint.json";
pub const ENDPOINT_VERSION: u64 = 1;
/// The message version of every request and answer.
pub const MESSAGE_VERSION: u64 = 1;
/// Separates the proof key from any other use of the token, and from Hangar Note's server.
pub const KEY_LABEL: &[u8] = b"hangar-app-channel-server";
/// The hello's answer, exactly.
pub const HELLO_BODY: &str = r#"{"version":1}"#;
/// The prefix of the team routes, which take the team token only.
pub const TEAM_PREFIX: &str = "/team/";
pub const TEAM_STATUS_PATH: &str = "/team/status";
pub const TEAM_OPEN_PATH: &str = "/team/open";
pub const TEAM_SEAL_PATH: &str = "/team/seal";
/// The prefix of the routes for an AI in a note (ADR 0052), which take `token`.
pub const CHAT_PREFIX: &str = "/chat/";
pub const CHAT_MODELS_PATH: &str = "/chat/models";
pub const CHAT_START_PATH: &str = "/chat/start";
pub const CHAT_NEXT_PATH: &str = "/chat/next";
pub const CHAT_CANCEL_PATH: &str = "/chat/cancel";
/// Body limit of exactly `/chat/start`: a whole note (`notes::MAX_NOTE_BYTES`, 1 MiB) with its JSON
/// escapes (a line break, a quote and a backslash double) and the instructions around it.
pub const MAX_CHAT_BODY_BYTES: u64 = 4 * 1024 * 1024;
/// `chat/start` in progress at once; each holds a slot of its own, taken before its body is read.
pub const MAX_CHAT_STARTS: usize = 2;
/// `chat/next` waits at the same time, beside [`MAX_POLLS`].
pub const MAX_CHAT_POLLS: usize = 4;
/// `chat/start` per [`crate::note_sends::RATE_WINDOW`]: a loop on the other side must not use up
/// the person's credit.
pub const CHAT_STARTS_PER_MINUTE: usize = 20;
/// Body limit of every route but the hello, whose body is empty, and the three with their own.
pub const MAX_BODY_BYTES: u64 = 64 * 1024;
/// Body limit of exactly `/team/open` and `/team/seal`, and the most their answers hold: 2 MiB of
/// `.note` bytes are 2 796 203 base64url characters, plus JSON framing.
pub const MAX_TEAM_BODY_BYTES: u64 = 4 * 1024 * 1024;
/// `team/open` and `team/seal` in progress at once; each holds a slot of its own beside its
/// request slot, taken before its body is read. About 16 MiB per call at its largest.
pub const MAX_TEAM_CALLS: usize = 2;
/// Entries of one `team/open`.
pub const MAX_TEAM_ENTRIES: usize = 64;
/// `revision` of `team/status`; an additive change raises it.
pub const TEAM_REVISION: u64 = 1;
/// Calls per [`crate::note_sends::RATE_WINDOW`] of each team route; of `team/seal`'s, `reseal`
/// may use [`RESEAL_PER_MINUTE`], so the person's own writes keep the rest after a key rotation.
pub const STATUS_PER_MINUTE: usize = 60;
pub const OPEN_PER_MINUTE: usize = 120;
pub const SEAL_PER_MINUTE: usize = 120;
pub const RESEAL_PER_MINUTE: usize = 60;
/// Sessions `sessions` lists at most.
pub const MAX_SESSIONS: usize = 200;
/// The longest wait of `events`.
pub const MAX_WAIT_MS: u64 = 25_000;
/// `events` waits at the same time; one more is `busy`. A waiting poll holds one of the
/// [`MAX_AUTHENTICATED`] request slots for up to [`MAX_WAIT_MS`]; with the
/// [`MAX_CHAT_POLLS`] of `chat/next` this leaves eight to the routes that answer at once, however
/// many clients poll. Hangar Note polls once at a time and waits at
/// least 5 s after a failed poll.
pub const MAX_POLLS: usize = 4;
/// A debug build serves the channel only with this variable set to `1` (and should then run with
/// its own identifier, `tests/.tmp/preview.conf.json`, so it never replaces the installed
/// Hangar's `endpoint.json`).
pub const DEBUG_OPT_IN_ENV: &str = "HANGAR_DEBUG_CHANNEL";
/// A hello and one request: the most a connection carries.
const MAX_REQUESTS_PER_CONNECTION: usize = 2;
const TOKEN_BYTES: usize = 32;
const INSTANCE_BYTES: usize = 8;
const BODY_TIME: Duration = Duration::from_secs(15);
const WRITE_TIME: Duration = Duration::from_secs(5);
/// How long an authenticated answer waits for the client to finish before the socket closes.
const LINGER_TIME: Duration = Duration::from_secs(1);
/// The same for an answer to a request without a valid token (a hello, a refusal): short, so a
/// stream of finished hellos cannot keep threads waiting.
const QUICK_LINGER_TIME: Duration = Duration::from_millis(100);
/// Answers without a valid token that wait at once; beyond, the socket closes without waiting.
const MAX_QUICK_LINGERING: usize = 32;
const LINGER_BYTES: u64 = 64 * 1024;
/// How often a waiting poll looks at the sessions and whether its client is still there.
const POLL_TICK: Duration = Duration::from_millis(250);
/// The endpoint file is about 200 bytes.
const MAX_ENDPOINT_BYTES: u64 = 4096;
/// The longest cursor `events` takes; this run's are 16 hex digits, a dash and a number.
const MAX_CURSOR_CHARS: usize = 64;

/// Whether this build serves the channel: release builds always, a debug build only with
/// [`DEBUG_OPT_IN_ENV`] set to `1`. A debug build runs next to the installed Hangar and would
/// otherwise replace its `endpoint.json`.
pub fn serves(debug_build: bool, opt_in: Option<&OsStr>) -> bool {
    !debug_build || opt_in == Some(OsStr::new("1"))
}

/// The fixed error codes of the channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    BadRequest,
    UnsupportedVersion,
    Unauthorized,
    Forbidden,
    UnknownRoute,
    MethodNotAllowed,
    LengthRequired,
    TooLarge,
    UnsupportedMediaType,
    HeadersTooLarge,
    NotImplemented,
    Busy,
    Invalid,
    Internal,
    UnknownSession,
    Ended,
    QueueFull,
    // The team routes (ADR 0036).
    UnknownFolder,
    UnknownVault,
    VaultChanged,
    NotTeam,
    NotMember,
    NotLinked,
    Waiting,
    OldServer,
    Damaged,
    NewerFormat,
    Renewing,
    Stale,
    Unreadable,
    UnknownKey,
    OldKey,
    NotSeen,
    NotOld,
    // The chat routes (ADR 0052).
    UnknownModel,
    UnknownRun,
    TargetChanged,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BadRequest => "bad-request",
            Self::UnsupportedVersion => "unsupported-version",
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::UnknownRoute => "unknown-route",
            Self::MethodNotAllowed => "method-not-allowed",
            Self::LengthRequired => "length-required",
            Self::TooLarge => "too-large",
            Self::UnsupportedMediaType => "unsupported-media-type",
            Self::HeadersTooLarge => "headers-too-large",
            Self::NotImplemented => "not-implemented",
            Self::Busy => "busy",
            Self::Invalid => "invalid",
            Self::Internal => "internal",
            Self::UnknownSession => "unknown-session",
            Self::Ended => "ended",
            Self::QueueFull => "queue-full",
            Self::UnknownFolder => "unknown-folder",
            Self::UnknownVault => "unknown-vault",
            Self::VaultChanged => "vault-changed",
            Self::NotTeam => "not-team",
            Self::NotMember => "not-member",
            Self::NotLinked => "not-linked",
            Self::Waiting => "waiting",
            Self::OldServer => "old-server",
            Self::Damaged => "damaged",
            Self::NewerFormat => "newer-format",
            Self::Renewing => "renewing",
            Self::Stale => "stale",
            Self::Unreadable => "unreadable",
            Self::UnknownKey => "unknown-key",
            Self::OldKey => "old-key",
            Self::NotSeen => "not-seen",
            Self::NotOld => "not-old",
            Self::UnknownModel => "unknown-model",
            Self::UnknownRun => "unknown-run",
            Self::TargetChanged => "target-changed",
        }
    }

    pub fn status(self) -> Status {
        match self {
            Self::BadRequest | Self::UnsupportedVersion | Self::Invalid => Status::BadRequest,
            Self::Unauthorized => Status::Unauthorized,
            Self::Forbidden => Status::Forbidden,
            Self::UnknownRoute
            | Self::UnknownSession
            | Self::UnknownFolder
            | Self::UnknownVault
            | Self::UnknownModel
            | Self::UnknownRun => Status::NotFound,
            Self::MethodNotAllowed => Status::MethodNotAllowed,
            Self::Ended
            | Self::VaultChanged
            | Self::NotTeam
            | Self::NotMember
            | Self::NotLinked
            | Self::Waiting
            | Self::OldServer
            | Self::Damaged
            | Self::NewerFormat
            | Self::Renewing
            | Self::Stale
            | Self::Unreadable
            | Self::UnknownKey
            | Self::OldKey
            | Self::NotSeen
            | Self::NotOld
            | Self::TargetChanged => Status::Conflict,
            Self::LengthRequired => Status::LengthRequired,
            Self::TooLarge => Status::PayloadTooLarge,
            Self::UnsupportedMediaType => Status::UnsupportedMediaType,
            Self::QueueFull => Status::TooManyRequests,
            Self::HeadersTooLarge => Status::HeadersTooLarge,
            Self::Internal => Status::Internal,
            Self::NotImplemented => Status::NotImplemented,
            Self::Busy => Status::Unavailable,
        }
    }

    fn from_status(status: Status) -> Self {
        match status {
            Status::HeadersTooLarge => Self::HeadersTooLarge,
            Status::MethodNotAllowed => Self::MethodNotAllowed,
            Status::LengthRequired => Self::LengthRequired,
            Status::NotImplemented => Self::NotImplemented,
            _ => Self::BadRequest,
        }
    }
}

// ---- Sessions -----------------------------------------------------------------------------------

/// What a session is, for `sessions`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Agent,
    Shell,
}

/// What a session is doing, for `sessions`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Activity {
    Working,
    Waiting,
    Idle,
    Starting,
}

/// One session as Hangar knows it, before the channel decides what it shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostSession {
    pub id: SessionId,
    pub title: String,
    pub folder: PathBuf,
    /// The program's name as the session list shows it.
    pub program: String,
    pub kind: Kind,
    pub life: Life,
}

/// Where the channel learns the sessions. Read only: the channel has no way to reach a terminal,
/// so a `send` can do nothing but leave a waiting card ([`NoteSends`]).
pub trait Host: Send + Sync {
    fn sessions(&self) -> Vec<HostSession>;
}

impl<F: Fn() -> Vec<HostSession> + Send + Sync> Host for F {
    fn sessions(&self) -> Vec<HostSession> {
        self()
    }
}

/// What the team routes ask of the shared notes and of the folders Hangar knows (ADR 0036):
/// [`crate::project_notes::ProjectNotes`] and the app's known folders in the app, a fake in
/// tests. Every folder handed in passed the channel's shape check and its known list.
pub trait TeamHost: Send + Sync {
    /// The working folders of Hangar's sessions, the main repositories of sessions in Hangar's
    /// worktrees, the favorites and recent start places, and the team links' folders.
    fn known_folders(&self) -> Vec<PathBuf>;
    fn status(&self, folder: &Path) -> Result<TeamStatus, Refusal>;
    fn open(
        &self,
        folder: &Path,
        vault: &VaultId,
        files: &[FromFile<'_>],
    ) -> Result<Vec<Opened>, Refusal>;
    fn seal(
        &self,
        folder: &Path,
        vault: &VaultId,
        request: SealRequest<'_>,
    ) -> Result<Sealed, Refusal>;
    /// A fingerprint of the team state; a change is an event `team-changed`.
    fn fingerprint(&self) -> u64;
}

/// The app's [`TeamHost`]: the shared notes and a function for the folders Hangar knows.
pub struct NotesTeamHost {
    pub notes: crate::project_notes::ProjectNotes,
    /// `commands::known_folders` (sessions, worktree roots, favorites, recent).
    pub known: Box<dyn Fn() -> Vec<PathBuf> + Send + Sync>,
}

impl TeamHost for NotesTeamHost {
    fn known_folders(&self) -> Vec<PathBuf> {
        let mut known = (self.known)();
        known.extend(self.notes.linked_folders());
        known
    }

    fn status(&self, folder: &Path) -> Result<TeamStatus, Refusal> {
        self.notes.channel_status(folder)
    }

    fn open(
        &self,
        folder: &Path,
        vault: &VaultId,
        files: &[FromFile<'_>],
    ) -> Result<Vec<Opened>, Refusal> {
        self.notes.channel_open(folder, vault, files)
    }

    fn seal(
        &self,
        folder: &Path,
        vault: &VaultId,
        request: SealRequest<'_>,
    ) -> Result<Sealed, Refusal> {
        self.notes.channel_seal(folder, vault, request)
    }

    fn fingerprint(&self) -> u64 {
        self.notes.team_fingerprint()
    }
}

/// The sessions of `list` as the channel sees them: program updates left out, the program named
/// by its profile's name, shells told apart by `shells` (profile ids, `manager.shell_profiles`).
pub fn host_sessions(
    list: Vec<SessionInfo>,
    names: &HashMap<String, String>,
    shells: &HashSet<String>,
) -> Vec<HostSession> {
    list.into_iter()
        .filter(|info| info.kind == SessionKind::Agent)
        .map(|info| HostSession {
            id: info.id,
            program: names
                .get(&info.profile_id)
                .cloned()
                .unwrap_or_else(|| info.profile_id.clone()),
            kind: if shells.contains(&info.profile_id) {
                Kind::Shell
            } else {
                Kind::Agent
            },
            title: info.title,
            folder: info.cwd,
            life: info.status,
        })
        .collect()
}

/// One entry of `sessions`. `folder` is the raw folder until [`shown_folder`] decides.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Listed {
    id: SessionId,
    title: String,
    folder: PathBuf,
    program: String,
    kind: Kind,
    state: Activity,
    active: bool,
}

#[derive(Serialize)]
struct SessionOut<'a> {
    id: SessionId,
    title: &'a str,
    folder: &'a str,
    program: &'a str,
    kind: Kind,
    state: Activity,
    active: bool,
}

/// The running sessions (starting ones included) with what the window says they do, oldest
/// first, at most [`MAX_SESSIONS`].
fn listed(sessions: &[HostSession], view: &SessionView) -> Vec<Listed> {
    let mut running: Vec<&HostSession> = sessions
        .iter()
        .filter(|session| session.life != Life::Exited)
        .collect();
    running.sort_by_key(|session| session.id);
    running
        .into_iter()
        .take(MAX_SESSIONS)
        .map(|session| Listed {
            id: session.id,
            title: session.title.clone(),
            folder: session.folder.clone(),
            program: session.program.clone(),
            kind: session.kind,
            state: match (session.life, view.states.get(&session.id)) {
                (Life::Starting, _) => Activity::Starting,
                (_, Some(SessionState::Working)) => Activity::Working,
                (_, Some(SessionState::Waiting)) => Activity::Waiting,
                (_, Some(SessionState::Idle) | None) => Activity::Idle,
            },
            active: view.active == Some(session.id),
        })
        .collect()
}

/// What changes `sessions`' answer: a change is an event `sessions-changed`.
fn fingerprint(listed: &[Listed]) -> u64 {
    let mut hasher = DefaultHasher::new();
    listed.hash(&mut hasher);
    hasher.finish()
}

/// `folder` as `sessions` names it: an absolute path on a local drive, as text. `None` for a
/// share, a device or verbatim path (`\\?\`, `\\.\`), a WSL path (a share on Windows), a mapped
/// network or removable drive (`local_drive`), a path with `..`, or one that is not Unicode: the
/// contract promises Hangar Note no such folder, so the session is left out.
fn shown_folder(
    folder: &Path,
    windows: bool,
    local_drive: &dyn Fn(&Path) -> bool,
) -> Option<String> {
    let text = folder.to_str()?;
    if folder
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return None;
    }
    if windows {
        // Read by hand, so the rule holds on every platform the tests run on.
        let bytes = text.as_bytes();
        let plain_drive = bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'\\' | b'/');
        return (plain_drive && local_drive(folder)).then(|| text.to_owned());
    }
    text.starts_with('/').then(|| text.to_owned())
}

/// The real drive check: only a fixed local drive (`gate::local_fixed_drive`).
fn local_drive(folder: &Path) -> bool {
    crate::gate::local_fixed_drive(folder)
}

// ---- Messages -----------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VersionBody {
    #[allow(dead_code)]
    version: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SendBody {
    #[allow(dead_code)]
    version: u64,
    instance: String,
    session: SessionId,
    text: String,
    #[serde(default)]
    source: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EventsBody {
    #[allow(dead_code)]
    version: u64,
    cursor: Option<String>,
    wait_ms: u64,
}

#[derive(Serialize)]
struct ErrorOut {
    version: u64,
    error: &'static str,
}

#[derive(Serialize)]
struct SessionsOut<'a> {
    version: u64,
    instance: &'a str,
    sessions: Vec<SessionOut<'a>>,
}

#[derive(Serialize)]
struct SentOut {
    version: u64,
    ok: bool,
    id: u64,
    waiting: bool,
}

#[derive(Serialize)]
struct EventsOut<'a> {
    version: u64,
    cursor: &'a str,
    events: &'a [crate::note_sends::Event],
}

#[derive(Serialize)]
struct ResetOut {
    version: u64,
    reset: bool,
}

pub fn error_body(code: ErrorCode) -> (Status, String) {
    let body = ErrorOut {
        version: MESSAGE_VERSION,
        error: code.as_str(),
    };
    (code.status(), to_json(&body))
}

/// A body of this module's own types, which always serialize; should one fail, `internal`.
fn to_json<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value)
        .unwrap_or_else(|_| format!(r#"{{"version":{MESSAGE_VERSION},"error":"internal"}}"#))
}

fn ok<T: Serialize>(value: &T) -> (Status, String) {
    (Status::Ok, to_json(value))
}

/// The version is checked before the shape, so a newer message gets `unsupported-version`
/// rather than `bad-request`.
fn parse<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, ErrorCode> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| ErrorCode::BadRequest)?;
    match value.get("version").and_then(serde_json::Value::as_u64) {
        Some(MESSAGE_VERSION) => {}
        Some(_) => return Err(ErrorCode::UnsupportedVersion),
        None => return Err(ErrorCode::BadRequest),
    }
    serde_json::from_value(value).map_err(|_| ErrorCode::BadRequest)
}

fn is_cursor(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= MAX_CURSOR_CHARS
        && text.bytes().all(|b| (0x21..0x7f).contains(&b))
}

/// The text of a `send` as Hangar pastes it (`partners::clean_message`: line breaks unified,
/// control and invisible characters removed, trimmed), never cut: longer than 8000 characters is
/// `too-large`; empty or posing as a message header is `invalid`.
fn send_text(text: &str) -> Result<String, ErrorCode> {
    use crate::partners::PartnerError;
    crate::partners::clean_message(text).map_err(|error| match error {
        PartnerError::MessageTooLong => ErrorCode::TooLarge,
        _ => ErrorCode::Invalid,
    })
}

/// `source` by the rule of a title (`notes::validate_title`, Hangar Note's `capture` rule);
/// `null` counts as not given. Never cut: a longer one is `invalid`.
fn send_source(source: Option<&str>) -> Result<Option<String>, ErrorCode> {
    source
        .map(|source| crate::notes::validate_title(source).map_err(|_| ErrorCode::Invalid))
        .transpose()
}

// ---- endpoint.json ------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EndpointOut<'a> {
    version: u64,
    port: u16,
    pid: u32,
    token: &'a str,
    team_token: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EndpointIn {
    token: String,
}

/// 32 random bytes from the OS as 64 lowercase hex digits.
fn new_token() -> io::Result<Zeroizing<String>> {
    let mut bytes = Zeroizing::new([0u8; TOKEN_BYTES]);
    getrandom::fill(&mut bytes[..]).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(Zeroizing::new(hex(&bytes[..])))
}

/// This run's `instance`: 8 random bytes as 16 lowercase hex digits.
pub fn new_instance() -> io::Result<String> {
    let mut bytes = [0u8; INSTANCE_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(hex(&bytes))
}

/// The endpoint file's bytes, in a buffer of its final size that is wiped when dropped.
fn endpoint_bytes(port: u16, pid: u32, token: &str, team_token: &str) -> Zeroizing<Vec<u8>> {
    let out = EndpointOut {
        version: ENDPOINT_VERSION,
        port,
        pid,
        token,
        team_token,
    };
    // Writing this struct of numbers and hex strings cannot fail; should it, the file is empty,
    // which every reader refuses.
    json_wiped(&out).unwrap_or_default()
}

/// `value` as JSON in a buffer of its final size that is wiped when dropped: measured first, so
/// the buffer never grows and leaves a copy of a secret behind. `None` when it does not
/// serialize.
pub(crate) fn json_wiped<T: Serialize>(value: &T) -> Option<Zeroizing<Vec<u8>>> {
    let mut count = ByteCount(0);
    serde_json::to_writer(&mut count, value).ok()?;
    let mut bytes = Zeroizing::new(Vec::with_capacity(count.0));
    serde_json::to_writer(&mut *bytes, value).ok()?;
    Some(bytes)
}

/// Counts the bytes written to it and keeps none.
struct ByteCount(usize);

impl Write for ByteCount {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Removes `endpoint.json` in `dir` if it still holds `token`: a newer run that wrote its own
/// keeps it. A missing, foreign or unreadable file stays as it is.
fn remove_if_ours(dir: &Path, token: &str) {
    let path = dir.join(ENDPOINT_FILE);
    let Some(bytes) = crate::hangar_note::read_regular(&path, MAX_ENDPOINT_BYTES) else {
        return;
    };
    let Ok(found) = serde_json::from_slice::<EndpointIn>(&bytes) else {
        return;
    };
    let found = Zeroizing::new(found.token);
    if token_eq(found.as_bytes(), token.as_bytes()) {
        if let Err(error) = std::fs::remove_file(&path) {
            eprintln!("hangar: channel endpoint not removed: {error}");
        }
    }
}

// ---- Server -------------------------------------------------------------------------------------

/// Binds 127.0.0.1 on a random port; on Windows with `SO_EXCLUSIVEADDRUSE` set first, so no other
/// socket can share the address while Hangar holds it.
fn bind_loopback() -> io::Result<TcpListener> {
    #[cfg(windows)]
    {
        use socket2::{Domain, Protocol, Socket, Type};
        let socket = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?;
        crate::winsec::set_exclusive_address(&socket)?;
        socket.bind(&SocketAddr::from((Ipv4Addr::LOCALHOST, 0)).into())?;
        socket.listen(128)?;
        Ok(socket.into())
    }
    #[cfg(not(windows))]
    {
        TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
    }
}

/// The running channel. The tokens are never shown by `Debug`.
pub struct HangarChannel {
    pub port: u16,
    server: Arc<Server>,
    /// Where `endpoint.json` was written, once [`Self::publish`] did.
    published: std::sync::Mutex<Option<PathBuf>>,
}

impl std::fmt::Debug for HangarChannel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HangarChannel")
            .field("port", &self.port)
            .finish_non_exhaustive()
    }
}

impl HangarChannel {
    /// Binds 127.0.0.1 on a random port and serves `host`'s sessions and `sends`' cards on a
    /// thread of its own. Nothing is written yet ([`Self::publish`]).
    pub fn start(
        host: Arc<dyn Host>,
        team: Arc<dyn TeamHost>,
        sends: NoteSends,
        chat: NoteChat,
        instance: String,
    ) -> io::Result<Self> {
        let listener = bind_loopback()?;
        let port = listener.local_addr()?.port();
        let token = new_token()?;
        let team_token = new_token()?;
        let server = Arc::new(Server {
            port,
            key: proof_key_with(KEY_LABEL, &token),
            token,
            team_token,
            instance,
            host,
            team,
            sends,
            chat,
            heads: Arc::default(),
            authenticated: Arc::default(),
            lingering: Arc::default(),
            polls: Arc::default(),
            team_calls: Arc::default(),
            chat_starts: Arc::default(),
            chat_polls: Arc::default(),
            chat_rate: Mutex::default(),
            rates: Mutex::default(),
            stopped: AtomicBool::new(false),
        });
        let shared = Arc::clone(&server);
        thread::Builder::new()
            .name("channel-accept".to_owned())
            .spawn(move || shared.accept(&listener))?;
        Ok(Self {
            port,
            server,
            published: std::sync::Mutex::new(None),
        })
    }

    /// Writes `endpoint.json` into `dir`, owner only and atomically.
    pub fn publish(&self, dir: &Path) -> io::Result<()> {
        let bytes = endpoint_bytes(
            self.port,
            std::process::id(),
            &self.server.token,
            &self.server.team_token,
        );
        crate::persist::write_atomic_owner_only(&dir.join(ENDPOINT_FILE), &bytes)?;
        *crate::lock(&self.published) = Some(dir.to_path_buf());
        Ok(())
    }

    /// Hangar quits, or `endpoint.json` could not be written: waiting polls answer at once, the
    /// accept thread ends and closes the listener, and `endpoint.json` goes if it is still this
    /// run's. Connections already accepted finish their answer.
    pub fn stop(&self) {
        self.server.stopped.store(true, Ordering::SeqCst);
        // The accept thread blocks in `accept`; one connection of our own wakes it to see the
        // flag. A failure only means it is gone already.
        let _ = TcpStream::connect_timeout(
            &SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)),
            Duration::from_millis(500),
        );
        self.server.sends.stop();
        // Running answers end with their connections and processes; their polls answer.
        self.server.chat.stop();
        if let Some(dir) = crate::lock(&self.published).take() {
            remove_if_ours(&dir, &self.server.token);
        }
    }
}

/// The channel of this run, if it serves one; Tauri state.
pub struct Running(pub Option<HangarChannel>);

impl Running {
    pub fn stop(&self) {
        if let Some(channel) = &self.0 {
            channel.stop();
        }
    }
}

/// An instance from the clock and the process id, should the OS give no random bytes: it only
/// has to differ between runs, it is no secret.
pub fn fallback_instance() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    // Cut to 64 bits on purpose: 16 hex digits.
    let mixed = (nanos as u64) ^ u64::from(std::process::id()).rotate_left(32);
    format!("{mixed:016x}")
}

/// Starts the channel at Hangar's start, when this build serves one ([`serves`]) and Hangar's
/// program lies outside every sync root (`in_sync_root`, `sync_root::inside` in the app), and
/// writes `endpoint.json` into `dir` (Tauri's `app_local_data_dir`). `None` when it does not
/// serve; every failure is logged and never stops the start.
#[allow(clippy::too_many_arguments)] // The launch's inputs, each checked here or handed on.
pub fn start_at_launch(
    serves: bool,
    in_sync_root: impl FnOnce(&Path) -> bool,
    exe: io::Result<PathBuf>,
    dir: Option<&Path>,
    host: Arc<dyn Host>,
    team: Arc<dyn TeamHost>,
    sends: NoteSends,
    chat: NoteChat,
    instance: String,
) -> Option<HangarChannel> {
    if !serves {
        return None;
    }
    let Some(dir) = dir else {
        eprintln!("hangar: local channel not started: no local data folder");
        return None;
    };
    let exe = match exe {
        Ok(exe) => exe,
        Err(error) => {
            eprintln!("hangar: local channel not started: {error}");
            return None;
        }
    };
    if in_sync_root(&exe) {
        eprintln!(
            "hangar: local channel not started: {} lies in a sync root",
            exe.display()
        );
        return None;
    }
    let channel = match HangarChannel::start(host, team, sends, chat, instance) {
        Ok(channel) => channel,
        Err(error) => {
            eprintln!("hangar: local channel not started: {error}");
            return None;
        }
    };
    if let Err(error) = channel.publish(dir) {
        eprintln!("hangar: local channel endpoint not written: {error}");
        channel.stop();
        return None;
    }
    Some(channel)
}

struct Server {
    port: u16,
    token: Zeroizing<String>,
    team_token: Zeroizing<String>,
    key: Zeroizing<[u8; 32]>,
    instance: String,
    host: Arc<dyn Host>,
    team: Arc<dyn TeamHost>,
    sends: NoteSends,
    chat: NoteChat,
    heads: Arc<HeadSlots>,
    authenticated: Arc<AtomicUsize>,
    /// Answers without a valid token waiting for their client to finish.
    lingering: Arc<AtomicUsize>,
    /// `events` waiting right now ([`MAX_POLLS`]).
    polls: Arc<AtomicUsize>,
    /// `team/open` and `team/seal` in progress ([`MAX_TEAM_CALLS`]).
    team_calls: Arc<AtomicUsize>,
    /// `chat/start` in progress ([`MAX_CHAT_STARTS`]).
    chat_starts: Arc<AtomicUsize>,
    /// `chat/next` waiting right now ([`MAX_CHAT_POLLS`]).
    chat_polls: Arc<AtomicUsize>,
    chat_rate: Mutex<Rate>,
    rates: Mutex<TeamRates>,
    /// [`HangarChannel::stop`] was called: the accept thread takes no more connections.
    stopped: AtomicBool,
}

/// Which token a route takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scope {
    /// `sessions`, `send`, `events`, `/chat/...`: `token`.
    Channel,
    /// `/team/...`: `teamToken`.
    Team,
}

fn route_scope(path: &str) -> Scope {
    if path.starts_with(TEAM_PREFIX) {
        Scope::Team
    } else {
        Scope::Channel
    }
}

/// What a request head is admitted to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Admitted {
    /// `/v1/hello`: the proof alone, without a token.
    Hello,
    /// A route, with the token of its scope.
    Request,
}

/// What follows one answer on a connection.
enum After {
    /// A hello was answered and the connection stays open for the request, which has a head slot
    /// of its own.
    Next(HeadSlot),
    Closed,
}

type ConnectionReader<'a> = WipingReader<Deadline<'a>>;

impl Server {
    fn accept(self: &Arc<Self>, listener: &TcpListener) {
        for stream in listener.incoming() {
            if self.stopped.load(Ordering::SeqCst) {
                // Ends the thread, which drops the listener: the port closes.
                return;
            }
            let stream = match stream {
                Ok(stream) => stream,
                Err(error) => {
                    // Out of handles and similar: do not spin.
                    eprintln!("hangar: local channel accept failed: {error}");
                    thread::sleep(Duration::from_millis(100));
                    continue;
                }
            };
            let loopback = stream
                .peer_addr()
                .is_ok_and(|peer: SocketAddr| peer.ip().is_loopback());
            if !loopback {
                continue;
            }
            // Waits for a head thread while all are busy and none silent, at most MAX_HEAD_WAIT;
            // then closed unanswered, without a read or a write that could block this thread.
            let Some(slot) = HeadSlot::take(&self.heads, &stream, HEAD_GRACE) else {
                continue;
            };
            let server = Arc::clone(self);
            // A failed spawn drops the closure with its slot and stream.
            let _ = thread::Builder::new()
                .name("channel-conn".to_owned())
                .spawn(move || server.serve(&stream, slot));
        }
    }

    /// A browser page or a foreign `Host` is refused first, then anything that is not JSON, then
    /// a request without a well-formed nonce; only routes other than the hello need a token, and
    /// each the token of its scope, compared in constant time.
    fn admit(&self, head: &Head) -> Result<Admitted, ErrorCode> {
        let expected = format!("127.0.0.1:{}", self.port);
        if head.from_browser || head.host.as_deref() != Some(expected.as_str()) {
            return Err(ErrorCode::Forbidden);
        }
        if !head.json {
            return Err(ErrorCode::UnsupportedMediaType);
        }
        if !head.nonce.as_deref().is_some_and(is_hex64) {
            return Err(ErrorCode::BadRequest);
        }
        if head.path == HELLO_PATH {
            return Ok(Admitted::Hello);
        }
        let expected = match route_scope(&head.path) {
            Scope::Channel => &self.token,
            Scope::Team => &self.team_token,
        };
        let presented = head.token.as_ref().map(|token| token.as_bytes());
        if presented.is_some_and(|presented| token_eq(presented, expected.as_bytes())) {
            Ok(Admitted::Request)
        } else {
            Err(ErrorCode::Unauthorized)
        }
    }

    /// At most [`MAX_REQUESTS_PER_CONNECTION`] requests: a hello whose client asked to keep the
    /// connection, then one more; anything else closes after its answer.
    fn serve(&self, stream: &TcpStream, first: HeadSlot) {
        let _ = stream.set_write_timeout(Some(WRITE_TIME));
        let deadline = Deadline::for_head(stream, HEAD_TIME, Arc::clone(&first.state));
        let mut reader = WipingReader::new(deadline);
        let mut slot = first;
        for turn in 1..=MAX_REQUESTS_PER_CONNECTION {
            let may_continue = turn < MAX_REQUESTS_PER_CONNECTION;
            match self.serve_one(stream, &mut reader, slot, may_continue) {
                After::Next(next) => {
                    reader
                        .get_mut()
                        .watch_head(HEAD_TIME, Arc::clone(&next.state));
                    slot = next;
                }
                After::Closed => return,
            }
        }
    }

    /// One request on the connection, from its head to its answer.
    fn serve_one(
        &self,
        stream: &TcpStream,
        reader: &mut ConnectionReader<'_>,
        unauthenticated: HeadSlot,
        may_continue: bool,
    ) -> After {
        let read = http::read_head(reader);
        // Out of the head slots before the answer is written: the accept thread switches the
        // socket of a connection in them to non-blocking for a moment. `false`: a newer
        // connection closed this one first.
        if !unauthenticated.head_read() {
            return After::Closed;
        }
        let head = match read {
            Ok(head) => head,
            Err(error) => {
                drop(unauthenticated);
                if let Some(status) = error.status() {
                    let (status, body) = error_body(ErrorCode::from_status(status));
                    self.answer_quickly(stream, &http::response(status, &body, None, false));
                }
                return After::Closed;
            }
        };
        let nonce = head.nonce.clone().filter(|nonce| is_hex64(nonce));
        let respond = |(status, body): (Status, String), keep_alive: bool| {
            let proof = nonce
                .as_deref()
                .map(|nonce| proof(&self.key, nonce, &head.path, status.code(), body.as_bytes()));
            http::response(status, &body, proof.as_deref(), keep_alive)
        };
        // Byte for byte `/team/open` or `/team/seal`: every other spelling (a query, a trailing
        // slash, another case) gets the common limit and then `unknown-route`.
        let team_call = !head.query && (head.path == TEAM_OPEN_PATH || head.path == TEAM_SEAL_PATH);
        let chat_start = !head.query && head.path == CHAT_START_PATH;
        let limit = if head.path == HELLO_PATH {
            0
        } else if team_call {
            MAX_TEAM_BODY_BYTES
        } else if chat_start {
            MAX_CHAT_BODY_BYTES
        } else {
            MAX_BODY_BYTES
        };
        let refusal = match self.admit(&head) {
            Err(code) => code,
            Ok(_) if head.content_length > limit => ErrorCode::TooLarge,
            Ok(Admitted::Hello) => {
                // The request that may follow keeps this connection's head thread, with the short
                // grace of a client that just checked the proof. Without it, the hello says so
                // and the connection closes.
                let next = if may_continue && !head.close {
                    unauthenticated.rearm(stream, AFTER_HELLO_GRACE)
                } else {
                    drop(unauthenticated);
                    None
                };
                let response = respond((Status::Ok, HELLO_BODY.to_owned()), next.is_some());
                return match next {
                    Some(next) if write_all(stream, &response) => After::Next(next),
                    Some(_) => After::Closed,
                    None => {
                        self.answer_quickly(stream, &response);
                        After::Closed
                    }
                };
            }
            Ok(Admitted::Request) => {
                drop(unauthenticated);
                let Some(_authenticated) = Slot::take(&self.authenticated, MAX_AUTHENTICATED)
                else {
                    self.answer_quickly(stream, &respond(error_body(ErrorCode::Busy), false));
                    return After::Closed;
                };
                // A slot of its own before a byte of a large body is read.
                let large = if team_call {
                    Some((&self.team_calls, MAX_TEAM_CALLS))
                } else if chat_start {
                    Some((&self.chat_starts, MAX_CHAT_STARTS))
                } else {
                    None
                };
                let _large = if let Some((count, max)) = large {
                    let Some(slot) = Slot::take(count, max) else {
                        self.answer_quickly(stream, &respond(error_body(ErrorCode::Busy), false));
                        return After::Closed;
                    };
                    Some(slot)
                } else {
                    None
                };
                reader.get_mut().restart(BODY_TIME);
                // The length was checked against the limit above.
                let Ok(bytes) = http::read_body(reader, head.content_length, limit) else {
                    return After::Closed;
                };
                let wiped = if head.path.starts_with(TEAM_PREFIX) {
                    Some(self.route_wiped(&head.path, !head.query, &bytes))
                } else if head.path.starts_with(CHAT_PREFIX) {
                    match self.route_chat(&head.path, !head.query, &bytes, stream) {
                        Some(answer) => Some(answer),
                        // A long poll whose client left; nobody to answer.
                        None => return After::Closed,
                    }
                } else {
                    None
                };
                if let Some((status, body)) = wiped {
                    let proof = nonce
                        .as_deref()
                        .map(|nonce| proof(&self.key, nonce, &head.path, status.code(), &body));
                    let response = http::response_wiped(status, &body, proof.as_deref(), false);
                    drop(body);
                    answer_within(stream, &response, Instant::now() + BODY_TIME, LINGER_TIME);
                    return After::Closed;
                }
                // `None`: a long poll whose client left; nobody to answer.
                if let Some(answer) = self.route(&head.path, &bytes, stream) {
                    // The authenticated slot is held until the socket closes: such an answer may
                    // wait the full linger time for its client.
                    answer_and_close(stream, &respond(answer, false), LINGER_TIME);
                }
                return After::Closed;
            }
        };
        drop(unauthenticated);
        self.answer_quickly(stream, &respond(error_body(refusal), false));
        After::Closed
    }

    /// Answers a request without a valid token and closes: it waits at most
    /// [`QUICK_LINGER_TIME`] for the client, and only while fewer than [`MAX_QUICK_LINGERING`]
    /// others do; beyond, the socket closes at once.
    fn answer_quickly(&self, stream: &TcpStream, response: &[u8]) {
        match Slot::take(&self.lingering, MAX_QUICK_LINGERING) {
            Some(_lingering) => answer_and_close(stream, response, QUICK_LINGER_TIME),
            None => {
                if write_all(stream, response) {
                    let _ = stream.shutdown(Shutdown::Write);
                }
            }
        }
    }

    /// The answer to an authenticated request whose body is `bytes`.
    fn route(&self, path: &str, bytes: &[u8], stream: &TcpStream) -> Option<(Status, String)> {
        let result = match path {
            "/sessions" => self.sessions(bytes),
            "/send" => self.send(bytes),
            "/events" => return self.events(bytes, stream),
            _ => Err(ErrorCode::UnknownRoute),
        };
        Some(result.unwrap_or_else(error_body))
    }

    /// The sessions as the channel shows them, after the cards of ended sessions went; the look
    /// counts for `sessions-changed`.
    fn look(&self) -> (Vec<HostSession>, Vec<Listed>) {
        let sessions = self.host.sessions();
        let running: HashSet<SessionId> = sessions
            .iter()
            .filter(|session| session.life != Life::Exited)
            .map(|session| session.id)
            .collect();
        self.sends
            .discard_unless(|session| running.contains(&session));
        let listed = listed(&sessions, &self.sends.view());
        self.sends.observe(fingerprint(&listed));
        self.sends.observe_team(self.team.fingerprint());
        (sessions, listed)
    }

    fn sessions(&self, bytes: &[u8]) -> Result<(Status, String), ErrorCode> {
        let _: VersionBody = parse(bytes)?;
        let (_, listed) = self.look();
        let folders: Vec<Option<String>> = listed
            .iter()
            .map(|session| shown_folder(&session.folder, cfg!(windows), &local_drive))
            .collect();
        let sessions = listed
            .iter()
            .zip(&folders)
            .filter_map(|(session, folder)| {
                folder.as_deref().map(|folder| SessionOut {
                    id: session.id,
                    title: &session.title,
                    folder,
                    program: &session.program,
                    kind: session.kind,
                    state: session.state,
                    active: session.active,
                })
            })
            .collect();
        Ok(ok(&SessionsOut {
            version: MESSAGE_VERSION,
            instance: &self.instance,
            sessions,
        }))
    }

    /// The text becomes a waiting card and nothing else: the channel has no way to reach a
    /// terminal ([`Host`]). A shell is no target, as for partner messages
    /// (`partner_service.rs`): a pasted text runs there as commands once Enter is pressed, and a
    /// note is not written as one.
    fn send(&self, bytes: &[u8]) -> Result<(Status, String), ErrorCode> {
        let body: SendBody = parse(bytes)?;
        // An earlier run's session ids mean other sessions now.
        if body.instance != self.instance {
            return Err(ErrorCode::UnknownSession);
        }
        let (sessions, _) = self.look();
        match sessions.iter().find(|session| session.id == body.session) {
            None => return Err(ErrorCode::UnknownSession),
            Some(session) if session.life == Life::Exited => return Err(ErrorCode::Ended),
            Some(session) if session.kind == Kind::Shell => return Err(ErrorCode::Invalid),
            Some(_) => {}
        }
        let source = send_source(body.source.as_deref())?;
        let text = send_text(&body.text)?;
        let id = self
            .sends
            .accept(
                body.session,
                source,
                text,
                crate::work_log::now_ms(),
                Instant::now(),
            )
            .map_err(|refusal| match refusal {
                SendRefusal::QueueFull => ErrorCode::QueueFull,
                SendRefusal::Busy => ErrorCode::Busy,
            })?;
        Ok(ok(&SentOut {
            version: MESSAGE_VERSION,
            ok: true,
            id,
            waiting: true,
        }))
    }

    fn events(&self, bytes: &[u8], stream: &TcpStream) -> Option<(Status, String)> {
        let body: EventsBody = match parse(bytes) {
            Ok(body) => body,
            Err(code) => return Some(error_body(code)),
        };
        if body.wait_ms > MAX_WAIT_MS || body.cursor.as_deref().is_some_and(|c| !is_cursor(c)) {
            return Some(error_body(ErrorCode::Invalid));
        }
        let Some(_poll) = Slot::take(&self.polls, MAX_POLLS) else {
            return Some(error_body(ErrorCode::Busy));
        };
        let until = Instant::now() + Duration::from_millis(body.wait_ms);
        let since = self
            .sends
            .wait(body.cursor.as_deref(), until, POLL_TICK, &mut || {
                self.look();
                !client_gone(stream)
            })?;
        Some(match since {
            Since::Events { events, cursor } => ok(&EventsOut {
                version: MESSAGE_VERSION,
                cursor: &cursor,
                events: &events,
            }),
            Since::Reset => ok(&ResetOut {
                version: MESSAGE_VERSION,
                reset: true,
            }),
        })
    }
}

// ---- Team routes (ADR 0036) ---------------------------------------------------------------------

/// A refusal of a team route: the code, `"from": true` for a refusal about the file in `from`
/// (steps 23 and 24), `retryMs` for a `busy` of the rate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TeamFail {
    code: ErrorCode,
    from: bool,
    retry_ms: Option<u64>,
}

impl From<ErrorCode> for TeamFail {
    fn from(code: ErrorCode) -> Self {
        Self {
            code,
            from: false,
            retry_ms: None,
        }
    }
}

impl From<Refusal> for TeamFail {
    /// Every mapping drops whatever text an error had: only the code crosses.
    fn from(refusal: Refusal) -> Self {
        let code = match refusal {
            Refusal::UnknownVault => ErrorCode::UnknownVault,
            Refusal::NewerFormat => ErrorCode::NewerFormat,
            Refusal::Damaged => ErrorCode::Damaged,
            Refusal::VaultChanged => ErrorCode::VaultChanged,
            Refusal::NotTeam => ErrorCode::NotTeam,
            Refusal::NotMember => ErrorCode::NotMember,
            Refusal::NotLinked => ErrorCode::NotLinked,
            Refusal::Waiting => ErrorCode::Waiting,
            Refusal::OldServer => ErrorCode::OldServer,
            Refusal::Renewing => ErrorCode::Renewing,
            Refusal::Stale => ErrorCode::Stale,
            Refusal::Internal => ErrorCode::Internal,
            Refusal::From(from) => {
                return Self {
                    code: match from {
                        FromRefusal::Unreadable => ErrorCode::Unreadable,
                        FromRefusal::NewerFormat => ErrorCode::NewerFormat,
                        FromRefusal::UnknownKey => ErrorCode::UnknownKey,
                        FromRefusal::OldKey => ErrorCode::OldKey,
                        FromRefusal::NotSeen => ErrorCode::NotSeen,
                        FromRefusal::NotOld => ErrorCode::NotOld,
                    },
                    from: true,
                    retry_ms: None,
                }
            }
        };
        code.into()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TeamErrorOut {
    version: u64,
    error: &'static str,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    from: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_ms: Option<u64>,
}

impl TeamFail {
    fn answer(self) -> (Status, Zeroizing<Vec<u8>>) {
        let out = TeamErrorOut {
            version: MESSAGE_VERSION,
            error: self.code.as_str(),
            from: self.from,
            retry_ms: self.retry_ms,
        };
        (self.code.status(), team_json(&out))
    }
}

/// A team answer as wiped JSON; a body of this module's own types always serializes, should one
/// fail, `internal`.
fn team_json<T: Serialize>(value: &T) -> Zeroizing<Vec<u8>> {
    json_wiped(value).unwrap_or_else(|| {
        Zeroizing::new(
            format!(r#"{{"version":{MESSAGE_VERSION},"error":"internal"}}"#).into_bytes(),
        )
    })
}

/// Deserializes a `String` and moves it into `Zeroizing` without a copy (`zeroize` is built
/// without its `serde` feature).
fn zeroizing_string<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Zeroizing<String>, D::Error> {
    String::deserialize(deserializer).map(Zeroizing::new)
}

fn zeroizing_option<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Zeroizing<String>>, D::Error> {
    Option::<String>::deserialize(deserializer).map(|text| text.map(Zeroizing::new))
}

/// The version alone, every other field skipped (no `serde_json::Value`, which would copy every
/// string): steps 9 and 10.
#[derive(Deserialize)]
struct VersionOnly {
    version: serde_json::Number,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TeamStatusBody {
    #[allow(dead_code)]
    version: u64,
    #[serde(deserialize_with = "zeroizing_string")]
    folder: Zeroizing<String>,
}

/// A note id and its `.note` file as base64url, borrowed from the body: base64url holds no
/// escapes, so a JSON escape fails the borrow (`bad-request`).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteFileIn<'a> {
    note: &'a str,
    file: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TeamOpenBody<'a> {
    #[allow(dead_code)]
    version: u64,
    #[serde(deserialize_with = "zeroizing_string")]
    folder: Zeroizing<String>,
    vault: &'a str,
    #[serde(borrow)]
    notes: Vec<NoteFileIn<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TeamSealBody<'a> {
    #[allow(dead_code)]
    version: u64,
    #[serde(deserialize_with = "zeroizing_string")]
    folder: Zeroizing<String>,
    vault: &'a str,
    kind: &'a str,
    #[serde(default)]
    note: Option<&'a str>,
    #[serde(default)]
    plain: Option<&'a str>,
    #[serde(default, borrow)]
    from: Option<NoteFileIn<'a>>,
    #[serde(default, deserialize_with = "zeroizing_option")]
    title: Option<Zeroizing<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TeamStatusOut<'a> {
    version: u64,
    revision: u64,
    state: crate::project_notes::channel::TeamState,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<LockReason>,
    vault: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    save: Option<crate::project_notes::channel::SaveRule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    verified: Option<bool>,
    manager: bool,
    linked: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
enum OpenResultOut<'a> {
    #[serde(rename_all = "camelCase")]
    Plain {
        note: &'a str,
        plain: &'a str,
        old_key: bool,
        seen: bool,
    },
    Error {
        note: &'a str,
        error: &'static str,
    },
}

#[derive(Serialize)]
struct TeamOpenOut<'a> {
    version: u64,
    results: Vec<OpenResultOut<'a>>,
}

#[derive(Serialize)]
struct TeamSealOut<'a> {
    version: u64,
    note: &'a str,
    file: &'a str,
    by: &'a str,
}

/// The calls of one team route within [`crate::note_sends::RATE_WINDOW`].
#[derive(Debug, Default)]
struct Rate {
    recent: VecDeque<Instant>,
}

impl Rate {
    /// `None` when one more call may go at `now`; else the milliseconds until the oldest counted
    /// call leaves the window.
    fn wait(&mut self, now: Instant, max: usize) -> Option<u64> {
        let window = crate::note_sends::RATE_WINDOW;
        while self
            .recent
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= window)
        {
            self.recent.pop_front();
        }
        if self.recent.len() < max {
            return None;
        }
        let oldest = self.recent.front().copied().unwrap_or(now);
        let left = window.saturating_sub(now.saturating_duration_since(oldest));
        Some(
            u64::try_from(left.as_millis())
                .unwrap_or(u64::MAX)
                .clamp(1, 60_000),
        )
    }
}

/// The team routes' rates. A call counts once it passed steps 1 to 13, whatever its outcome; a
/// `busy` refusal does not count, so waiting never grows.
#[derive(Debug, Default)]
struct TeamRates {
    status: Rate,
    open: Rate,
    seal: Rate,
    reseal: Rate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TeamRoute {
    Status,
    Open,
    Seal { reseal: bool },
}

impl TeamRates {
    fn admit(&mut self, route: TeamRoute, now: Instant) -> Result<(), u64> {
        let wait = |rate: &mut Rate, max| rate.wait(now, max).map_or(Ok(()), Err);
        match route {
            TeamRoute::Status => {
                wait(&mut self.status, STATUS_PER_MINUTE)?;
                self.status.recent.push_back(now);
            }
            TeamRoute::Open => {
                wait(&mut self.open, OPEN_PER_MINUTE)?;
                self.open.recent.push_back(now);
            }
            TeamRoute::Seal { reseal } => {
                wait(&mut self.seal, SEAL_PER_MINUTE)?;
                if reseal {
                    wait(&mut self.reseal, RESEAL_PER_MINUTE)?;
                    self.reseal.recent.push_back(now);
                }
                self.seal.recent.push_back(now);
            }
        }
        Ok(())
    }
}

/// Steps 9 and 10: a JSON object with a numeric `version`, and that version 1. Checked by its
/// first character, since serde also reads a struct from an array of its values.
fn team_version(bytes: &[u8]) -> Result<(), TeamFail> {
    if bytes.trim_ascii_start().first() != Some(&b'{') {
        return Err(ErrorCode::BadRequest.into());
    }
    let found: VersionOnly =
        serde_json::from_slice(bytes).map_err(|_| TeamFail::from(ErrorCode::BadRequest))?;
    if found.version.as_u64() == Some(MESSAGE_VERSION) {
        Ok(())
    } else {
        Err(ErrorCode::UnsupportedVersion.into())
    }
}

/// Step 11: the request's shape, every field known, present and of its type.
fn team_parse<'a, T: Deserialize<'a>>(bytes: &'a [u8]) -> Result<T, TeamFail> {
    serde_json::from_slice(bytes).map_err(|_| ErrorCode::BadRequest.into())
}

/// Step 12 for `folder`: the rule `sessions` applies ([`shown_folder`]) and
/// `ProjectNotes::folder_path` (absolute, no share or device path).
fn team_folder(text: &str) -> Result<PathBuf, TeamFail> {
    let path = Path::new(text);
    let local = shown_folder(path, cfg!(windows), &local_drive).is_some()
        && path.is_absolute()
        && !crate::manager::is_network_or_device(path);
    if local {
        Ok(path.to_path_buf())
    } else {
        Err(ErrorCode::Invalid.into())
    }
}

/// Step 12 for `vault`: 32 lowercase hex digits, as `vault.json` writes it.
fn team_vault(text: &str) -> Result<VaultId, TeamFail> {
    let lower = text
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    VaultId::from_hex(text)
        .filter(|_| lower && text.len() == 32)
        .ok_or_else(|| ErrorCode::Invalid.into())
}

/// Step 12 for a note id: a canonical lowercase UUID.
fn team_note(text: &str) -> Result<&str, TeamFail> {
    if crypto::is_note_id(text) {
        Ok(text)
    } else {
        Err(ErrorCode::Invalid.into())
    }
}

/// Step 12 for base64url without padding (RFC 4648 section 5): anything else is `invalid`.
fn team_bytes(text: &str) -> Result<Zeroizing<Vec<u8>>, TeamFail> {
    BASE64URL_NOPAD
        .decode(text.as_bytes())
        .map(Zeroizing::new)
        .map_err(|_| ErrorCode::Invalid.into())
}

/// Whether `folder` is one of `known`. The text first: only entries with the folder's
/// `git::path_key` are candidates, and without one the folder is unknown before anything on disk
/// is touched. Then the folder must be a local place (`local`, `no_links::folder_place`), so
/// resolving it never follows a link to a share. Only then are the folder and the candidates
/// resolved (`resolve`, `fs::canonicalize`): a `path_key` match counts only when both resolve to
/// the same folder (`path_key` lowercases on macOS, where `/Work/app` and `/work/app` may be two
/// folders); a path that does not resolve is no match.
fn known_folder(
    folder: &Path,
    known: &[PathBuf],
    local: &dyn Fn(&Path) -> bool,
    resolve: &dyn Fn(&Path) -> io::Result<PathBuf>,
) -> bool {
    let key = crate::git::path_key(folder);
    let candidates: Vec<&PathBuf> = known
        .iter()
        .filter(|entry| crate::git::path_key(entry) == key)
        .collect();
    if candidates.is_empty() || !local(folder) {
        return false;
    }
    let Ok(real) = resolve(folder) else {
        return false;
    };
    candidates
        .into_iter()
        .any(|entry| local(entry) && resolve(entry).is_ok_and(|other| other == real))
}

fn entry_code(error: EntryError) -> &'static str {
    match error {
        EntryError::NewerFormat => ErrorCode::NewerFormat.as_str(),
        EntryError::Unreadable => ErrorCode::Unreadable.as_str(),
        EntryError::UnknownKey => ErrorCode::UnknownKey.as_str(),
    }
}

impl Server {
    /// The answer to a team route, as wiped bytes. `exact`: the target carried no query.
    fn route_wiped(&self, path: &str, exact: bool, bytes: &[u8]) -> (Status, Zeroizing<Vec<u8>>) {
        let result = match (path, exact) {
            (TEAM_STATUS_PATH, true) => self.team_status(bytes),
            (TEAM_OPEN_PATH, true) => self.team_open(bytes),
            (TEAM_SEAL_PATH, true) => self.team_seal(bytes),
            // `team/enable`, `team/link`, `team/to-team` included: not in this contract.
            _ => Err(ErrorCode::UnknownRoute.into()),
        };
        match result {
            Ok(body) => (Status::Ok, body),
            Err(fail) => fail.answer(),
        }
    }

    /// Step 14.
    fn team_rate(&self, route: TeamRoute) -> Result<(), TeamFail> {
        crate::lock(&self.rates)
            .admit(route, Instant::now())
            .map_err(|retry_ms| TeamFail {
                code: ErrorCode::Busy,
                from: false,
                retry_ms: Some(retry_ms),
            })
    }

    /// Step 15: `folder` is one Hangar knows ([`known_folder`] with the real file system).
    fn team_known(&self, folder: &Path) -> Result<(), TeamFail> {
        let local = |path: &Path| {
            matches!(
                crate::no_links::folder_place(path),
                crate::no_links::FolderPlace::Local
            )
        };
        known_folder(
            folder,
            &self.team.known_folders(),
            &local,
            &|path: &Path| std::fs::canonicalize(path),
        )
        .then_some(())
        .ok_or_else(|| ErrorCode::UnknownFolder.into())
    }

    fn team_status(&self, bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>, TeamFail> {
        team_version(bytes)?;
        let body: TeamStatusBody = team_parse(bytes)?;
        let folder = team_folder(&body.folder)?;
        self.team_rate(TeamRoute::Status)?;
        self.team_known(&folder)?;
        let status = self.team.status(&folder)?;
        Ok(team_json(&TeamStatusOut {
            version: MESSAGE_VERSION,
            revision: TEAM_REVISION,
            state: status.state,
            reason: status.reason,
            vault: status.vault.as_deref(),
            save: status.save,
            verified: status.verified,
            manager: status.manager,
            linked: status.linked,
        }))
    }

    fn team_open(&self, bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>, TeamFail> {
        team_version(bytes)?;
        let body: TeamOpenBody<'_> = team_parse(bytes)?;
        // Step 12: every value's form.
        let folder = team_folder(&body.folder)?;
        let vault = team_vault(body.vault)?;
        if body.notes.is_empty() || body.notes.len() > MAX_TEAM_ENTRIES {
            return Err(ErrorCode::Invalid.into());
        }
        let mut ids = HashSet::with_capacity(body.notes.len());
        let mut decoded = Vec::with_capacity(body.notes.len());
        for entry in &body.notes {
            let note = team_note(entry.note)?;
            if !ids.insert(note) {
                return Err(ErrorCode::Invalid.into());
            }
            decoded.push((note, team_bytes(entry.file)?));
        }
        // Step 13: each file and all of them together at most the largest `.note`.
        let total: usize = decoded.iter().map(|(_, file)| file.len()).sum();
        if total > MAX_FILE_LEN {
            return Err(ErrorCode::TooLarge.into());
        }
        self.team_rate(TeamRoute::Open)?;
        self.team_known(&folder)?;
        let files: Vec<FromFile<'_>> = decoded
            .iter()
            .map(|(note, file)| FromFile { note, file })
            .collect();
        let opened = self.team.open(&folder, &vault, &files)?;
        // The plaintexts as base64url, wiped; the answer refers to them.
        let encoded: Vec<Option<Zeroizing<String>>> = opened
            .iter()
            .map(|result| match result {
                Opened::Plain { plain, .. } => Some(Zeroizing::new(BASE64URL_NOPAD.encode(plain))),
                Opened::Error(_) => None,
            })
            .collect();
        let results = files
            .iter()
            .zip(&opened)
            .zip(&encoded)
            .map(|((entry, result), text)| match (result, text) {
                (Opened::Plain { old_key, seen, .. }, Some(text)) => OpenResultOut::Plain {
                    note: entry.note,
                    plain: text,
                    old_key: *old_key,
                    seen: *seen,
                },
                (Opened::Error(error), _) => OpenResultOut::Error {
                    note: entry.note,
                    error: entry_code(*error),
                },
                (Opened::Plain { .. }, None) => OpenResultOut::Error {
                    note: entry.note,
                    error: ErrorCode::Internal.as_str(),
                },
            })
            .collect();
        Ok(team_json(&TeamOpenOut {
            version: MESSAGE_VERSION,
            results,
        }))
    }

    fn team_seal(&self, bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>, TeamFail> {
        team_version(bytes)?;
        let body: TeamSealBody<'_> = team_parse(bytes)?;
        let invalid = || TeamFail::from(ErrorCode::Invalid);
        // Step 12: every value's form, the kind and exactly its fields, the meta line of `plain`.
        let folder = team_folder(&body.folder)?;
        let vault = team_vault(body.vault)?;
        let fields = (
            body.note.is_some(),
            body.plain.is_some(),
            body.from.is_some(),
            body.title.is_some(),
        );
        let wanted = match body.kind {
            "write" => (true, true, false, false),
            "copy" => (true, false, true, true),
            "restore" => (true, false, true, false),
            "reseal" => (false, false, true, false),
            _ => return Err(invalid()),
        };
        if fields != wanted {
            return Err(invalid());
        }
        let note = body.note.map(team_note).transpose()?;
        let from = match &body.from {
            Some(from) => Some((team_note(from.note)?, team_bytes(from.file)?)),
            None => None,
        };
        let title = match &body.title {
            Some(title) => {
                let checked = crate::notes::validate_title_wiped(title).map_err(|_| invalid())?;
                if checked.as_str() != title.as_str() {
                    return Err(invalid());
                }
                Some(checked)
            }
            None => None,
        };
        let plain = match body.plain {
            Some(text) => {
                let bytes = team_bytes(text)?;
                // The meta line is form (12), the sizes come after every form (13).
                match written_plain(&bytes, crate::work_log::now_ms().max(0).unsigned_abs()) {
                    Ok(plain) => Some(Ok(plain)),
                    Err(PlainError::Invalid) => return Err(invalid()),
                    Err(PlainError::TooLarge) => Some(Err(())),
                }
            }
            None => None,
        };
        // Step 13.
        if from
            .as_ref()
            .is_some_and(|(_, file)| file.len() > MAX_FILE_LEN)
            || matches!(plain, Some(Err(())))
        {
            return Err(ErrorCode::TooLarge.into());
        }
        let plain = plain.and_then(Result::ok);
        self.team_rate(TeamRoute::Seal {
            reseal: body.kind == "reseal",
        })?;
        self.team_known(&folder)?;
        let from_file = from.as_ref().map(|(note, file)| FromFile { note, file });
        let request = match (body.kind, note, from_file, plain, title) {
            ("write", Some(note), None, Some(plain), None) => SealRequest::Write { note, plain },
            ("copy", Some(note), Some(from), None, Some(title)) => {
                SealRequest::Copy { note, from, title }
            }
            ("restore", Some(note), Some(from), None, None) => SealRequest::Restore { note, from },
            ("reseal", None, Some(from), None, None) => SealRequest::Reseal { from },
            _ => return Err(invalid()),
        };
        let sealed = self.team.seal(&folder, &vault, request)?;
        let file = Zeroizing::new(BASE64URL_NOPAD.encode(sealed.file.as_bytes()));
        Ok(team_json(&TeamSealOut {
            version: MESSAGE_VERSION,
            note: &sealed.note,
            file: &file,
            by: &sealed.by,
        }))
    }
}

// ---- AI in a note (ADR 0052) --------------------------------------------------------------------

impl From<ChatRefusal> for TeamFail {
    fn from(refusal: ChatRefusal) -> Self {
        match refusal {
            ChatRefusal::Later(retry_ms) => {
                return Self {
                    code: ErrorCode::Busy,
                    from: false,
                    retry_ms: Some(retry_ms),
                }
            }
            ChatRefusal::UnknownModel => ErrorCode::UnknownModel,
            ChatRefusal::UnknownRun => ErrorCode::UnknownRun,
            ChatRefusal::TargetChanged => ErrorCode::TargetChanged,
            ChatRefusal::Busy => ErrorCode::Busy,
            ChatRefusal::Cursor => ErrorCode::Invalid,
            ChatRefusal::Internal => ErrorCode::Internal,
        }
        .into()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChatMessageIn {
    role: note_chat::Role,
    #[serde(deserialize_with = "zeroizing_string")]
    content: Zeroizing<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChatStartBody {
    #[allow(dead_code)]
    version: u64,
    model: String,
    /// `target` of the model as the list showed it.
    target: String,
    messages: Vec<ChatMessageIn>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChatNextBody {
    #[allow(dead_code)]
    version: u64,
    run: String,
    cursor: Option<String>,
    wait_ms: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChatCancelBody {
    #[allow(dead_code)]
    version: u64,
    run: String,
}

/// One model for the other side: never its real id, address or key.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatModelOut<'a> {
    id: &'a str,
    name: &'a str,
    source: &'static str,
    place: note_chat::Place,
    network: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    fit: Option<note_chat::Fit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    loaded: Option<bool>,
    length_checked: bool,
    target: &'a str,
}

impl<'a> From<&'a note_chat::Offer> for ChatModelOut<'a> {
    fn from(offer: &'a note_chat::Offer) -> Self {
        Self {
            id: &offer.id,
            name: &offer.name,
            source: offer.source,
            place: offer.place,
            network: offer.network,
            fit: offer.fit,
            loaded: offer.loaded,
            length_checked: offer.length_checked,
            target: &offer.destination,
        }
    }
}

#[derive(Serialize)]
struct ChatModelsOut<'a> {
    version: u64,
    models: Vec<ChatModelOut<'a>>,
    complete: bool,
    truncated: bool,
}

#[derive(Serialize)]
struct ChatStartOut<'a> {
    version: u64,
    run: &'a str,
}

#[derive(Serialize)]
struct ChatNextOut<'a> {
    version: u64,
    cursor: String,
    text: &'a str,
    done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<note_chat::Failure>,
}

#[derive(Serialize)]
struct ChatCancelOut {
    version: u64,
    ok: bool,
}

/// A cursor of `chat/next`: a decimal number of this module's own making.
fn chat_cursor(text: &str) -> Option<u64> {
    let digits = is_cursor(text) && text.bytes().all(|b| b.is_ascii_digit());
    digits.then(|| text.parse().ok()).flatten()
}

impl Server {
    /// The answer to a `/chat/` route, as wiped bytes; `None`: the client of a long poll left.
    fn route_chat(
        &self,
        path: &str,
        exact: bool,
        bytes: &[u8],
        stream: &TcpStream,
    ) -> Option<(Status, Zeroizing<Vec<u8>>)> {
        let result = match (path, exact) {
            (CHAT_MODELS_PATH, true) => self.chat_models(bytes),
            (CHAT_START_PATH, true) => self.chat_start(bytes),
            (CHAT_NEXT_PATH, true) => self.chat_next(bytes, stream).transpose()?,
            (CHAT_CANCEL_PATH, true) => self.chat_cancel(bytes),
            _ => Err(ErrorCode::UnknownRoute.into()),
        };
        Some(match result {
            Ok(body) => (Status::Ok, body),
            Err(fail) => fail.answer(),
        })
    }

    fn chat_models(&self, bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>, TeamFail> {
        team_version(bytes)?;
        let _: VersionBody = team_parse(bytes)?;
        let offers = self.chat.offers();
        Ok(team_json(&ChatModelsOut {
            version: MESSAGE_VERSION,
            models: offers.models.iter().map(ChatModelOut::from).collect(),
            complete: offers.complete,
            truncated: offers.truncated,
        }))
    }

    fn chat_start(&self, bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>, TeamFail> {
        team_version(bytes)?;
        let body: ChatStartBody = team_parse(bytes)?;
        let messages: Vec<Message> = body
            .messages
            .into_iter()
            .map(|message| Message {
                role: message.role,
                content: message.content,
            })
            .collect();
        if !note_chat::valid_prompt(&messages) {
            return Err(ErrorCode::Invalid.into());
        }
        {
            let mut rate = crate::lock(&self.chat_rate);
            let now = Instant::now();
            if let Some(retry_ms) = rate.wait(now, CHAT_STARTS_PER_MINUTE) {
                return Err(TeamFail {
                    code: ErrorCode::Busy,
                    from: false,
                    retry_ms: Some(retry_ms),
                });
            }
            rate.recent.push_back(now);
        }
        let run = self.chat.start(&body.model, &body.target, messages)?;
        Ok(team_json(&ChatStartOut {
            version: MESSAGE_VERSION,
            run: &run,
        }))
    }

    fn chat_next(
        &self,
        bytes: &[u8],
        stream: &TcpStream,
    ) -> Result<Option<Zeroizing<Vec<u8>>>, TeamFail> {
        team_version(bytes)?;
        let body: ChatNextBody = team_parse(bytes)?;
        let cursor = match body.cursor.as_deref() {
            None => 0,
            Some(text) => chat_cursor(text).ok_or(ErrorCode::Invalid)?,
        };
        if body.wait_ms > MAX_WAIT_MS {
            return Err(ErrorCode::Invalid.into());
        }
        let Some(_poll) = Slot::take(&self.chat_polls, MAX_CHAT_POLLS) else {
            return Err(ErrorCode::Busy.into());
        };
        let until = Instant::now() + Duration::from_millis(body.wait_ms);
        let piece = self
            .chat
            .next(&body.run, cursor, until, &mut || !client_gone(stream))?;
        Ok(piece.map(|piece| {
            team_json(&ChatNextOut {
                version: MESSAGE_VERSION,
                cursor: piece.cursor.to_string(),
                text: &piece.text,
                done: piece.end.is_some(),
                reason: piece.end.map(note_chat::End::reason),
                code: piece.end.and_then(note_chat::End::failure),
            })
        }))
    }

    fn chat_cancel(&self, bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>, TeamFail> {
        team_version(bytes)?;
        let body: ChatCancelBody = team_parse(bytes)?;
        self.chat.cancel(&body.run)?;
        Ok(team_json(&ChatCancelOut {
            version: MESSAGE_VERSION,
            ok: true,
        }))
    }
}

/// [`answer_and_close`] for a team answer: written by `deadline` in all. Every single write may
/// block only until the deadline (and never longer than [`WRITE_TIME`]), so a client that reads
/// a little now and then cannot stretch the answer past it; past it the socket closes, so a client
/// that reads slowly cannot hold a team slot.
fn answer_within(stream: &TcpStream, response: &[u8], deadline: Instant, linger: Duration) {
    let mut writer = stream;
    let mut rest = response;
    while !rest.is_empty() {
        let left = deadline.saturating_duration_since(Instant::now());
        let written = if left.is_zero()
            || stream
                .set_write_timeout(Some(left.min(WRITE_TIME)))
                .is_err()
        {
            None
        } else {
            match writer.write(rest) {
                Ok(0) => None,
                Ok(count) => Some(count),
                Err(error) if error.kind() == io::ErrorKind::Interrupted => Some(0),
                Err(_) => None,
            }
        };
        let Some(count) = written else {
            let _ = stream.shutdown(Shutdown::Both);
            return;
        };
        rest = &rest[count..];
    }
    if writer.flush().is_err() {
        return;
    }
    let _ = stream.shutdown(Shutdown::Write);
    let mut rest = Deadline::new(stream, linger).take(LINGER_BYTES);
    let _ = io::copy(&mut rest, &mut io::sink());
}

fn write_all(stream: &TcpStream, bytes: &[u8]) -> bool {
    let mut writer = stream;
    writer
        .write_all(bytes)
        .and_then(|()| writer.flush())
        .is_ok()
}

/// Writes the answer and closes gracefully: the write side first, then whatever the client still
/// sends within `linger` is read and dropped, so Windows does not reset the connection on close
/// and the client gets the whole answer (measured in the gate's tests).
fn answer_and_close(stream: &TcpStream, response: &[u8], linger: Duration) {
    if !write_all(stream, response) {
        return;
    }
    let _ = stream.shutdown(Shutdown::Write);
    let mut rest = Deadline::new(stream, linger).take(LINGER_BYTES);
    let _ = io::copy(&mut rest, &mut io::sink());
}

/// The client of a waiting poll closed the connection. Data or nothing to read means it waits.
fn client_gone(stream: &TcpStream) -> bool {
    if stream.set_nonblocking(true).is_err() {
        return false;
    }
    let mut probe = [0u8; 1];
    let gone = match stream.peek(&mut probe) {
        Ok(0) => true,
        Ok(_) => false,
        Err(error) => !matches!(
            error.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
        ),
    };
    let _ = stream.set_nonblocking(false);
    gone
}

#[cfg(test)]
mod tests;
