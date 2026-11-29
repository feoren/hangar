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
//!   becomes a waiting card, `note_sends.rs`), `events` (a long poll). `team/...` has no route in
//!   contract 1.
//!
//! Neither a text nor a token is ever logged; requests are never logged at all.

use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::hash::{Hash, Hasher};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::channel_http::{self as http, Head, Status, WipingReader};
use crate::channel_slots::{
    Deadline, HeadSlot, HeadSlots, Slot, AFTER_HELLO_GRACE, HEAD_GRACE, HEAD_TIME,
    MAX_AUTHENTICATED,
};
use crate::gate::token_eq;
use crate::hangar_note_channel::{hex, is_hex64, proof, proof_key_with, HELLO_PATH};
use crate::note_sends::{NoteSends, Refusal, SessionView, Since};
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
/// The prefix of the team routes, which take the team token only. Contract 1 has none.
pub const TEAM_PREFIX: &str = "/team/";
/// Body limit of every route but the hello, whose body is empty.
pub const MAX_BODY_BYTES: u64 = 64 * 1024;
/// Sessions `sessions` lists at most.
pub const MAX_SESSIONS: usize = 200;
/// The longest wait of `events`.
pub const MAX_WAIT_MS: u64 = 25_000;
/// `events` waits at the same time; one more is `busy`. A waiting poll holds one of the
/// [`MAX_AUTHENTICATED`] request slots for up to [`MAX_WAIT_MS`]; this leaves the other twelve to
/// `sessions` and `send`, however many clients poll. Hangar Note polls once at a time and waits at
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
        }
    }

    pub fn status(self) -> Status {
        match self {
            Self::BadRequest | Self::UnsupportedVersion | Self::Invalid => Status::BadRequest,
            Self::Unauthorized => Status::Unauthorized,
            Self::Forbidden => Status::Forbidden,
            Self::UnknownRoute | Self::UnknownSession => Status::NotFound,
            Self::MethodNotAllowed => Status::MethodNotAllowed,
            Self::Ended => Status::Conflict,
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
    // Measured first, so the buffer never grows and leaves a copy of a token behind. Writing
    // this struct of numbers and hex strings cannot fail; should it, the file is empty, which
    // every reader refuses.
    let mut count = ByteCount(0);
    let size = match serde_json::to_writer(&mut count, &out) {
        Ok(()) => count.0,
        Err(_) => 0,
    };
    let mut bytes = Zeroizing::new(Vec::with_capacity(size));
    if serde_json::to_writer(&mut *bytes, &out).is_err() {
        bytes.clear();
    }
    bytes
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
    pub fn start(host: Arc<dyn Host>, sends: NoteSends, instance: String) -> io::Result<Self> {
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
            sends,
            heads: Arc::default(),
            authenticated: Arc::default(),
            lingering: Arc::default(),
            polls: Arc::default(),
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
pub fn start_at_launch(
    serves: bool,
    in_sync_root: impl FnOnce(&Path) -> bool,
    exe: io::Result<PathBuf>,
    dir: Option<&Path>,
    host: Arc<dyn Host>,
    sends: NoteSends,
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
    let channel = match HangarChannel::start(host, sends, instance) {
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
    sends: NoteSends,
    heads: Arc<HeadSlots>,
    authenticated: Arc<AtomicUsize>,
    /// Answers without a valid token waiting for their client to finish.
    lingering: Arc<AtomicUsize>,
    /// `events` waiting right now ([`MAX_POLLS`]).
    polls: Arc<AtomicUsize>,
    /// [`HangarChannel::stop`] was called: the accept thread takes no more connections.
    stopped: AtomicBool,
}

/// Which token a route takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scope {
    /// `sessions`, `send`, `events`: `token`.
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
        let limit = if head.path == HELLO_PATH {
            0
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
                reader.get_mut().restart(BODY_TIME);
                // The length was checked against the limit above.
                let Ok(bytes) = http::read_body(reader, head.content_length, limit) else {
                    return After::Closed;
                };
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
            // Team routes come in phase 3; contract 1 has none.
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
                Refusal::QueueFull => ErrorCode::QueueFull,
                Refusal::Busy => ErrorCode::Busy,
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
