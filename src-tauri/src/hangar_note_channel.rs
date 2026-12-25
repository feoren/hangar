//! Client of Hangar Note's local channel, contract 1 (ADR 0026). The contract is Hangar Note's:
//! `docs/wiki/pages/syntheses/local-channel.md` in its repository, server and client in
//! `crates/hangar-note-core/src/channel/`. Hangar is only a client here; it serves no route.
//!
//! - `endpoint.json` `{ version: 1, port, pid, token, teamToken }` in Hangar Note's local data
//!   folder, read within [`MAX_ENDPOINT_BYTES`]. Both tokens are 64 lowercase hex digits and
//!   differ; anything else means Hangar Note is not running. They are held in `Zeroizing` and
//!   never shown by `Debug`.
//! - **The server proves itself before anything flows.** One connection to 127.0.0.1 carries
//!   exactly two requests: `POST /v1/hello` with a fresh nonce and neither token nor body
//!   (`Connection: keep-alive`), and only after a valid proof, while that connection is still
//!   open, the real request with a new nonce, the token and `Connection: close`. Its answer counts
//!   only with a valid proof of its own, errors included. A crashed run's `endpoint.json` names a
//!   port another local program may hold; that program learns the nonce and nothing else.
//! - Proof: `hex(HMAC-SHA256(SHA-256("hangar-channel-server" || token), nonce || path || status ||
//!   body))`, compared in constant time.
//! - Short time limits per answer (one deadline for all its reads), head and body limits, every
//!   answer needs `Content-Length`.
//! - Routes Hangar calls: `capture`, `create`, `search`, `flush`. `open` and `quick` go through
//!   Hangar Note's command line instead (`hangar_note.rs`), which also starts the app. `capture`
//!   and `create` go out only after a proven hello that names Hangar's notes (`notesRoot:
//!   "hangar"`, ADR 0027); `hangar_note_routing.rs` decides what an answer means for the note.
//!
//! Neither a token nor a note's text is ever logged or put into an error.

use std::fmt;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::gate::token_eq;

pub const ENDPOINT_FILE: &str = "endpoint.json";
const ENDPOINT_VERSION: u64 = 1;
/// The message version of every request and answer.
pub const MESSAGE_VERSION: u64 = 1;
/// The route on which the server proves itself, before any token or content is sent.
pub const HELLO_PATH: &str = "/v1/hello";
pub const NONCE_HEADER: &str = "X-Channel-Nonce";
pub const PROOF_HEADER: &str = "X-Channel-Proof";
/// Separates the proof key from any other use of the token.
pub const KEY_LABEL: &[u8] = b"hangar-channel-server";
/// Hex digits of a token, a nonce and a proof.
const HEX_LEN: usize = 64;
const NONCE_BYTES: usize = 32;
/// The endpoint file is about 200 bytes; a larger one is not read at all.
pub const MAX_ENDPOINT_BYTES: u64 = 4096;
/// The most of an answer's head the client reads.
const MAX_ANSWER_HEAD_BYTES: usize = 16 * 1024;
/// The most of an answer's body the client reads (a search answer with excerpts).
pub const MAX_ANSWER_BYTES: u64 = 4 * 1024 * 1024;
/// The most of the hello's answer the client reads: it is `{"version":1}`.
pub const MAX_HELLO_BYTES: u64 = 1024;
/// Text of `capture` and `create`: 1 MiB of UTF-8, Hangar Note's limit.
pub const MAX_TEXT_BYTES: usize = 1024 * 1024;
/// Hangar Note refuses a longer search query (`MAX_QUERY_CHARS`).
pub const MAX_QUERY_CHARS: usize = 200;
const BLOCK: usize = 64;
const OUTPUT: usize = 32;

/// How long each step of an exchange may take.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timing {
    pub connect: Duration,
    /// Writing the hello and reading its whole answer.
    pub hello: Duration,
    /// Writing the real request and reading its whole answer. `flush` waits for Hangar Note's
    /// editors to save, so this is longer than the hello.
    pub request: Duration,
    /// How long the client looks whether the server closed the connection after the hello.
    pub still_open: Duration,
}

/// Loopback answers in milliseconds; these limits only bound a program that holds the port and
/// stalls.
pub const TIMING: Timing = Timing {
    connect: Duration::from_secs(2),
    hello: Duration::from_secs(3),
    request: Duration::from_secs(10),
    still_open: Duration::from_millis(2),
};

/// The fixed error codes of the channel (contract 1). A code this version does not know is
/// [`ErrorCode::Other`].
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
    ReadOnly,
    UnknownNote,
    Invalid,
    Internal,
    Denied,
    DiskFull,
    NotFound,
    Io,
    Other,
}

impl ErrorCode {
    pub fn parse(code: &str) -> Self {
        match code {
            "bad-request" => Self::BadRequest,
            "unsupported-version" => Self::UnsupportedVersion,
            "unauthorized" => Self::Unauthorized,
            "forbidden" => Self::Forbidden,
            "unknown-route" => Self::UnknownRoute,
            "method-not-allowed" => Self::MethodNotAllowed,
            "length-required" => Self::LengthRequired,
            "too-large" => Self::TooLarge,
            "unsupported-media-type" => Self::UnsupportedMediaType,
            "headers-too-large" => Self::HeadersTooLarge,
            "not-implemented" => Self::NotImplemented,
            "busy" => Self::Busy,
            "read-only" => Self::ReadOnly,
            "unknown-note" => Self::UnknownNote,
            "invalid" => Self::Invalid,
            "internal" => Self::Internal,
            "denied" => Self::Denied,
            "disk-full" => Self::DiskFull,
            "not-found" => Self::NotFound,
            "io" => Self::Io,
            _ => Self::Other,
        }
    }

    /// The coded English message (`[code] text`, `backendError.ts`); the window shows its own
    /// words for the code. Codes a person cannot act on share one message.
    pub fn message(self) -> &'static str {
        match self {
            Self::Busy => "[hangar_note_busy] Hangar Note is busy",
            Self::ReadOnly => "[hangar_note_read_only] Hangar Note cannot save notes right now",
            Self::TooLarge => "[hangar_note_too_large] The text is too large for Hangar Note",
            Self::Denied | Self::DiskFull | Self::NotFound | Self::Io => {
                "[hangar_note_storage] Hangar Note could not save the note"
            }
            _ => "[hangar_note_refused] Hangar Note refused the request",
        }
    }
}

/// Why a request to Hangar Note gave no result. Never carries a token, a nonce or a body.
#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum ChannelError {
    /// No usable endpoint file, or nothing listens on its port.
    #[error("[hangar_note_not_running] Hangar Note is not running")]
    NotRunning,
    /// Something answered the hello without a valid proof, or closed the connection after it.
    /// Only the nonce went out; Hangar Note counts as not running.
    #[error("[hangar_note_not_running] The program on Hangar Note's port did not prove itself")]
    NotProven,
    /// Hangar Note proved itself but takes no request on this connection now.
    #[error("[hangar_note_busy] Hangar Note is busy")]
    Busy,
    /// Hangar Note proved itself, but its hello does not name Hangar's notes (`notesRoot`
    /// missing, as in 0.2.0, or `development`): `capture` and `create` are not sent (ADR 0027).
    #[error("[hangar_note_refused] Hangar Note serves other notes than Hangar's")]
    NotHangarRoot,
    /// The request went out, but no proven answer came back: it may not have arrived.
    #[error("[hangar_note_unconfirmed] Hangar Note did not confirm the request")]
    Unconfirmed,
    /// A proven answer with an error code.
    #[error("{}", .0.message())]
    Refused(ErrorCode),
    /// A proven 200 this version does not understand (another message version, `ok` missing, no
    /// valid ID): Hangar Note may have carried the request out, so it counts as not confirmed.
    #[error("[hangar_note_unconfirmed] Hangar Note gave an answer Hangar does not understand")]
    Unexpected,
    /// Refused before anything was sent: a relative folder, an empty title, a query with
    /// control characters.
    #[error("[hangar_note_invalid] Hangar Note cannot take this request")]
    Invalid,
    /// Refused before anything was sent: more than [`MAX_TEXT_BYTES`] of text.
    #[error("[hangar_note_too_large] The text is too large for Hangar Note")]
    TooLarge,
    #[error("[hangar_note_refused] The local channel failed: {0:?}")]
    Io(io::ErrorKind),
}

// ---- endpoint.json ----------------------------------------------------------------------------

/// Hangar Note's `endpoint.json`. The tokens are wiped when dropped and never shown by `Debug`.
pub struct Endpoint {
    pub port: u16,
    pub pid: u32,
    /// Every route but `/team/...`; the proof key comes from it. `teamToken` is only checked:
    /// Hangar calls no team route before phase 3.
    token: Zeroizing<String>,
}

impl fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Endpoint")
            .field("port", &self.port)
            .field("pid", &self.pid)
            .finish_non_exhaustive()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EndpointIn {
    version: u64,
    port: u16,
    pid: u32,
    token: String,
    team_token: String,
}

impl Endpoint {
    /// The endpoint in `bytes`, or `None` for anything but a valid version 1 file: a port other
    /// than 0, two different tokens of 64 lowercase hex digits each.
    pub fn parse(bytes: &[u8]) -> Option<Self> {
        let parsed: EndpointIn = serde_json::from_slice(bytes).ok()?;
        let token = Zeroizing::new(parsed.token);
        let team_token = Zeroizing::new(parsed.team_token);
        if parsed.version != ENDPOINT_VERSION
            || parsed.port == 0
            || !is_hex64(&token)
            || !is_hex64(&team_token)
            // One token for both scopes would undo their separation.
            || token_eq(token.as_bytes(), team_token.as_bytes())
        {
            return None;
        }
        Some(Self {
            port: parsed.port,
            pid: parsed.pid,
            token,
        })
    }

    /// Whether both name the same run of Hangar Note: every start writes a new token, and the
    /// pid and port may stay the same (an AppImage, a reused port), so all three are compared.
    pub fn same_run(&self, other: &Self) -> bool {
        self.pid == other.pid
            && self.port == other.port
            && token_eq(self.token.as_bytes(), other.token.as_bytes())
    }

    /// `endpoint.json` in `dir`; `None` when it is missing, too large, unreadable or invalid.
    /// A FIFO or a link in its place is not read (`hangar_note::read_regular`).
    pub fn read(dir: &Path) -> Option<Self> {
        let bytes = crate::hangar_note::read_regular(&dir.join(ENDPOINT_FILE), MAX_ENDPOINT_BYTES)?;
        Self::parse(&bytes)
    }
}

// ---- Proof ------------------------------------------------------------------------------------

/// 64 lowercase hex digits: the only form a token, a nonce or a proof takes.
pub fn is_hex64(text: &str) -> bool {
    text.len() == HEX_LEN && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

/// The proof key of a token: `SHA-256("hangar-channel-server" || token)`.
pub fn proof_key(token: &str) -> Zeroizing<[u8; OUTPUT]> {
    proof_key_with(KEY_LABEL, token)
}

/// The proof key of a token under `label`: `SHA-256(label || token)`. Hangar Note's server uses
/// [`KEY_LABEL`], Hangar's own (`hangar_channel.rs`) `hangar-app-channel-server`, so an answer of
/// one app's server never passes as the other's, even with equal tokens.
///
/// The key and the pads are wiped, and so are the hashers' state and block buffer when they drop
/// (`sha2`'s `zeroize` feature, see Cargo.toml). Copies the compiler may leave on the stack while
/// moving values, such as the digest `finalize` returns, are not. Accepted: only a process that
/// can read Hangar's memory would find them, and such a process runs as the same user and can read
/// `endpoint.json` (owner only) directly.
pub fn proof_key_with(label: &[u8], token: &str) -> Zeroizing<[u8; OUTPUT]> {
    let mut hasher = Sha256::new();
    hasher.update(label);
    hasher.update(token.as_bytes());
    let mut key = Zeroizing::new([0u8; OUTPUT]);
    key.copy_from_slice(&hasher.finalize());
    key
}

/// HMAC-SHA256 (RFC 2104) over the concatenation of `parts`. Written out on `sha2`, as on Hangar
/// Note's side, rather than taking RustCrypto's `hmac` as a direct dependency for these few lines;
/// the RFC 4231 vectors in the tests pin the construction.
pub fn hmac_sha256(key: &[u8], parts: &[&[u8]]) -> [u8; OUTPUT] {
    let mut block = Zeroizing::new([0u8; BLOCK]);
    if key.len() > BLOCK {
        block[..OUTPUT].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner_pad = Zeroizing::new([0x36u8; BLOCK]);
    let mut outer_pad = Zeroizing::new([0x5cu8; BLOCK]);
    for ((inner, outer), byte) in inner_pad
        .iter_mut()
        .zip(outer_pad.iter_mut())
        .zip(block.iter())
    {
        *inner ^= byte;
        *outer ^= byte;
    }
    let mut inner = Sha256::new();
    inner.update(&inner_pad[..]);
    for part in parts {
        inner.update(part);
    }
    let mut outer = Sha256::new();
    outer.update(&outer_pad[..]);
    outer.update(inner.finalize());
    let mut out = [0u8; OUTPUT];
    out.copy_from_slice(&outer.finalize());
    out
}

/// The proof of an answer with `status` and `body` to the request on `path` that carried `nonce`.
pub fn proof(key: &[u8; OUTPUT], nonce: &str, path: &str, status: u16, body: &[u8]) -> String {
    let status = format!("{status:03}");
    hex(&hmac_sha256(
        key,
        &[nonce.as_bytes(), path.as_bytes(), status.as_bytes(), body],
    ))
}

/// Whether `claimed` proves this answer, compared in constant time.
pub fn verify(
    key: &[u8; OUTPUT],
    nonce: &str,
    path: &str,
    status: u16,
    body: &[u8],
    claimed: &str,
) -> bool {
    is_hex64(claimed)
        && token_eq(
            proof(key, nonce, path, status, body).as_bytes(),
            claimed.as_bytes(),
        )
}

/// A fresh nonce: 32 bytes from the operating system's random source as 64 lowercase hex digits.
fn new_nonce() -> Result<String, ChannelError> {
    let mut bytes = [0u8; NONCE_BYTES];
    getrandom::fill(&mut bytes).map_err(|_| ChannelError::Io(io::ErrorKind::Other))?;
    Ok(hex(&bytes))
}

// ---- HTTP -------------------------------------------------------------------------------------

/// Reads with one deadline for all reads together, so a server sending a byte now and then
/// cannot stretch a limit meant for the whole answer.
struct Deadline<'a> {
    stream: &'a TcpStream,
    until: Instant,
}

impl Read for Deadline<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let left = self.until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(left))?;
        let mut stream = self.stream;
        stream.read(buf)
    }
}

/// One answer as the client reads it.
struct Reply {
    status: u16,
    proof: Option<String>,
    /// The server keeps the connection open for one more request.
    keep_alive: bool,
    /// Wiped when dropped: a search answer carries excerpts of notes.
    body: Zeroizing<Vec<u8>>,
}

impl Reply {
    fn proven(&self, key: &[u8; OUTPUT], path: &str, nonce: &str) -> bool {
        self.proof
            .as_deref()
            .is_some_and(|claimed| verify(key, nonce, path, self.status, &self.body, claimed))
    }
}

/// Reads one answer: its head up to the blank line, byte by byte so nothing beyond it is taken
/// from the socket, then exactly `Content-Length` bytes, at most `max_body`. Anything unusual is
/// a broken answer.
fn read_reply(reader: &mut impl Read, max_body: u64) -> io::Result<Reply> {
    let broken = || io::Error::new(io::ErrorKind::InvalidData, "not an HTTP answer");
    let mut head = Vec::with_capacity(512);
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_ANSWER_HEAD_BYTES {
            return Err(broken());
        }
        let mut byte = [0u8; 1];
        reader.read_exact(&mut byte)?;
        head.push(byte[0]);
    }
    let head = std::str::from_utf8(&head[..head.len() - 4]).map_err(|_| broken())?;
    let mut lines = head.split("\r\n");
    let status_line = lines.next().ok_or_else(broken)?;
    let mut parts = status_line.split(' ');
    let (Some(version), Some(code)) = (parts.next(), parts.next()) else {
        return Err(broken());
    };
    if !version.starts_with("HTTP/1.")
        || code.len() != 3
        || !code.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(broken());
    }
    let status = code.parse().map_err(|_| broken())?;
    let mut proof = None;
    let mut length: Option<u64> = None;
    let mut keep_alive = false;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            return Err(broken());
        };
        // A name is one token (RFC 9112: no white space before the colon, no folded line).
        if name.is_empty()
            || name
                .bytes()
                .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
        {
            return Err(broken());
        }
        let value = value.trim_matches([' ', '\t']);
        if name.eq_ignore_ascii_case(PROOF_HEADER) {
            if proof.replace(value.to_owned()).is_some() {
                return Err(broken());
            }
        } else if name.eq_ignore_ascii_case("content-length") {
            // Digits only: `parse` would also take a leading `+`.
            if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(broken());
            }
            let parsed = value.parse().map_err(|_| broken())?;
            if length.replace(parsed).is_some() {
                return Err(broken());
            }
        } else if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err(broken());
        } else if name.eq_ignore_ascii_case("connection") {
            keep_alive = value.eq_ignore_ascii_case("keep-alive");
        }
    }
    let length = length.ok_or_else(broken)?;
    if length > max_body {
        return Err(broken());
    }
    let size = usize::try_from(length).map_err(|_| broken())?;
    // Allocated at its final size and filled in place, so no growing buffer leaves a copy.
    let mut body = Zeroizing::new(vec![0u8; size]);
    reader.read_exact(&mut body)?;
    Ok(Reply {
        status,
        proof,
        keep_alive,
        body,
    })
}

/// The head of one request. The token goes out only on the real request, after the hello was
/// proven. Built in a buffer of its final size and wiped when dropped.
fn request_head(
    port: u16,
    path: &str,
    nonce: &str,
    token: Option<&str>,
    length: usize,
    keep_alive: bool,
) -> Zeroizing<String> {
    let port = port.to_string();
    let length = length.to_string();
    let parts: [&str; 16] = [
        "POST ",
        path,
        " HTTP/1.1\r\nHost: 127.0.0.1:",
        &port,
        "\r\n",
        if token.is_some() {
            "Authorization: Bearer "
        } else {
            ""
        },
        token.unwrap_or(""),
        if token.is_some() { "\r\n" } else { "" },
        "Content-Type: application/json\r\n",
        NONCE_HEADER,
        ": ",
        nonce,
        "\r\nContent-Length: ",
        &length,
        "\r\nConnection: ",
        if keep_alive { "keep-alive" } else { "close" },
    ];
    let size = parts.iter().map(|part| part.len()).sum::<usize>() + 4;
    let mut head = Zeroizing::new(String::with_capacity(size));
    for part in parts {
        head.push_str(part);
    }
    head.push_str("\r\n\r\n");
    head
}

fn write_request(stream: &TcpStream, head: &str, body: &[u8], limit: Duration) -> io::Result<()> {
    stream.set_write_timeout(Some(limit))?;
    let mut writer = stream;
    writer.write_all(head.as_bytes())?;
    writer.write_all(body)?;
    writer.flush()
}

/// Whether the server still holds the connection open with nothing unread. After the hello, a
/// closed or reset connection, or bytes nobody asked for, end the exchange before the token or
/// any content goes out.
fn still_open(stream: &TcpStream, limit: Duration) -> bool {
    if stream.set_read_timeout(Some(limit)).is_err() {
        return false;
    }
    let mut probe = [0u8; 1];
    match stream.peek(&mut probe) {
        Ok(_) => false,
        Err(error) => matches!(
            error.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
        ),
    }
}

/// A proven answer.
struct Answer {
    status: u16,
    body: Zeroizing<Vec<u8>>,
}

/// What the proven hello must say before the real request goes out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HelloNeeds {
    /// Any proven hello: `search` and `flush` only read or save what Hangar Note holds.
    Nothing,
    /// `notesRoot: "hangar"`: a note written by `capture` or `create` must land in Hangar's own
    /// notes, never in a development folder or with a Hangar Note that does not say (ADR 0027).
    HangarNotes,
}

/// Whether the proven hello's body `{ version: 1, notesRoot }` names Hangar's notes. Its body is
/// covered by the proof, so a program on a stale port cannot claim it. Anything else (no JSON,
/// another version, the field missing as in Hangar Note 0.2.0, `development`) does not.
fn hello_serves_hangar_notes(body: &[u8]) -> bool {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(body) else {
        return false;
    };
    value.get("version").and_then(serde_json::Value::as_u64) == Some(MESSAGE_VERSION)
        && value
            .get("notesRoot")
            .and_then(serde_json::Value::as_str)
            .map(crate::hangar_note::NotesRoot::parse)
            == Some(crate::hangar_note::NotesRoot::Hangar)
}

/// The proven hello on a new connection to 127.0.0.1: the open connection and the answer.
/// Neither the token nor any content goes out.
fn proven_hello(
    endpoint: &Endpoint,
    key: &[u8; OUTPUT],
    timing: &Timing,
) -> Result<(TcpStream, Reply), ChannelError> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, endpoint.port));
    let stream = match TcpStream::connect_timeout(&address, timing.connect) {
        Ok(stream) => stream,
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::ConnectionRefused | io::ErrorKind::TimedOut
            ) =>
        {
            return Err(ChannelError::NotRunning)
        }
        Err(error) => return Err(ChannelError::Io(error.kind())),
    };
    let _ = stream.set_nodelay(true);

    let hello_nonce = new_nonce()?;
    let hello = (|| -> io::Result<Reply> {
        let head = request_head(endpoint.port, HELLO_PATH, &hello_nonce, None, 0, true);
        write_request(&stream, &head, b"", timing.hello)?;
        read_reply(
            &mut Deadline {
                stream: &stream,
                until: Instant::now() + timing.hello,
            },
            MAX_HELLO_BYTES,
        )
    })()
    .map_err(|_| ChannelError::NotProven)?;
    if hello.status != 200 || !hello.proven(key, HELLO_PATH, &hello_nonce) {
        return Err(ChannelError::NotProven);
    }
    Ok((stream, hello))
}

/// Whether a Hangar Note on `endpoint` proves itself: the hello alone, the connection closed
/// after it. Hangar asks this of the app a capture started (`hangar_note_routing.rs`).
pub fn proves_itself(endpoint: &Endpoint, timing: &Timing) -> bool {
    proven_hello(endpoint, &proof_key(&endpoint.token), timing).is_ok()
}

/// One proven exchange on one connection to 127.0.0.1: the hello, then the real request, which
/// goes out only once the hello says what `needs` asks for.
fn exchange(
    endpoint: &Endpoint,
    path: &str,
    body: &[u8],
    needs: HelloNeeds,
    timing: &Timing,
) -> Result<Answer, ChannelError> {
    let key = proof_key(&endpoint.token);
    let (stream, hello) = proven_hello(endpoint, &key, timing)?;
    if needs == HelloNeeds::HangarNotes && !hello_serves_hangar_notes(&hello.body) {
        return Err(ChannelError::NotHangarRoot);
    }
    if !hello.keep_alive {
        return Err(ChannelError::Busy);
    }
    if !still_open(&stream, timing.still_open) {
        return Err(ChannelError::NotProven);
    }

    let nonce = new_nonce()?;
    let reply = (|| -> io::Result<Reply> {
        let head = request_head(
            endpoint.port,
            path,
            &nonce,
            Some(&endpoint.token),
            body.len(),
            false,
        );
        write_request(&stream, &head, body, timing.request)?;
        read_reply(
            &mut Deadline {
                stream: &stream,
                until: Instant::now() + timing.request,
            },
            MAX_ANSWER_BYTES,
        )
    })()
    .map_err(|_| ChannelError::Unconfirmed)?;
    if !reply.proven(&key, path, &nonce) {
        return Err(ChannelError::Unconfirmed);
    }
    Ok(Answer {
        status: reply.status,
        body: reply.body,
    })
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

/// `value` as JSON in a buffer of exactly its size, wiped when dropped: a buffer that grows while
/// serializing leaves copies of a captured text in memory it gave back.
fn to_json_wiped<T: Serialize>(value: &T) -> Result<Zeroizing<Vec<u8>>, ChannelError> {
    let mut count = ByteCount(0);
    serde_json::to_writer(&mut count, value).map_err(|_| ChannelError::Invalid)?;
    let mut bytes = Zeroizing::new(Vec::with_capacity(count.0));
    serde_json::to_writer(&mut *bytes, value).map_err(|_| ChannelError::Invalid)?;
    Ok(bytes)
}

/// Sends `body` to `path` and returns the proven answer's JSON. A proven error answer is
/// [`ChannelError::Refused`] with its code (an unreadable one with [`ErrorCode::Other`]: an error
/// status says the request was not carried out); a proven 200 of another version or without
/// JSON is unexpected, since it may have been.
fn post<T: Serialize>(
    endpoint: &Endpoint,
    path: &str,
    body: &T,
    needs: HelloNeeds,
    timing: &Timing,
) -> Result<serde_json::Value, ChannelError> {
    let bytes = to_json_wiped(body)?;
    let answer = exchange(endpoint, path, &bytes, needs, timing)?;
    let parsed = serde_json::from_slice::<serde_json::Value>(&answer.body);
    if answer.status != 200 {
        let code = parsed
            .ok()
            .as_ref()
            .and_then(|value| value.get("error"))
            .and_then(serde_json::Value::as_str)
            .map_or(ErrorCode::Other, ErrorCode::parse);
        return Err(ChannelError::Refused(code));
    }
    let value = parsed.map_err(|_| ChannelError::Unexpected)?;
    if value.get("version").and_then(serde_json::Value::as_u64) != Some(MESSAGE_VERSION) {
        return Err(ChannelError::Unexpected);
    }
    Ok(value)
}

// ---- Routes -----------------------------------------------------------------------------------

/// A working folder as the contract sends it: absolute, as a string.
fn folder_text(folder: &Path) -> Result<&str, ChannelError> {
    if !folder.is_absolute() {
        return Err(ChannelError::Invalid);
    }
    folder.to_str().ok_or(ChannelError::Invalid)
}

fn checked_text(text: &str) -> Result<&str, ChannelError> {
    if text.len() > MAX_TEXT_BYTES {
        Err(ChannelError::TooLarge)
    } else {
        Ok(text)
    }
}

/// A note ID as Hangar Note answers it: a canonical lowercase UUID.
fn note_id(value: &serde_json::Value) -> Result<String, ChannelError> {
    let id = value
        .get("id")
        .and_then(serde_json::Value::as_str)
        .ok_or(ChannelError::Unexpected)?;
    match uuid::Uuid::parse_str(id) {
        Ok(parsed) if parsed.to_string() == id => Ok(id.to_owned()),
        _ => Err(ChannelError::Unexpected),
    }
}

#[derive(Serialize)]
struct CaptureBody<'a> {
    version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<&'a str>,
    text: &'a str,
}

/// Hands `text` to Hangar Note as a new captured note in `folder` (the General area without
/// one), its heading naming `source` when given (checked by the caller,
/// `hangar_note_routing::capture_source`); the note's ID once it is on disk. Sent only to a
/// Hangar Note whose proven hello names Hangar's notes, else [`ChannelError::NotHangarRoot`].
/// `read-only` comes back as [`ErrorCode::ReadOnly`], and then no note was written.
pub fn capture(
    endpoint: &Endpoint,
    folder: Option<&Path>,
    source: Option<&str>,
    text: &str,
    timing: &Timing,
) -> Result<String, ChannelError> {
    let body = CaptureBody {
        version: MESSAGE_VERSION,
        folder: folder.map(folder_text).transpose()?,
        source,
        text: checked_text(text)?,
    };
    let value = post(endpoint, "/capture", &body, HelloNeeds::HangarNotes, timing)?;
    // A proven 200 counts only with `ok: true` (Hangar Note's security review L1).
    if value.get("ok") != Some(&serde_json::Value::Bool(true)) {
        return Err(ChannelError::Unexpected);
    }
    note_id(&value)
}

#[derive(Serialize)]
struct CreateBody<'a> {
    version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder: Option<&'a str>,
    title: &'a str,
    text: &'a str,
}

/// A new note with `title` and `text` in `folder` (the General area without one); its ID. Sent
/// only to a Hangar Note whose proven hello names Hangar's notes, as [`capture`].
pub fn create(
    endpoint: &Endpoint,
    folder: Option<&Path>,
    title: &str,
    text: &str,
    timing: &Timing,
) -> Result<String, ChannelError> {
    if title.trim().is_empty() {
        return Err(ChannelError::Invalid);
    }
    let body = CreateBody {
        version: MESSAGE_VERSION,
        folder: folder.map(folder_text).transpose()?,
        title,
        text: checked_text(text)?,
    };
    note_id(&post(
        endpoint,
        "/create",
        &body,
        HelloNeeds::HangarNotes,
        timing,
    )?)
}

#[derive(Serialize)]
struct SearchBody<'a> {
    version: u64,
    query: &'a str,
}

/// One search hit of Hangar Note. Fields a newer Hangar Note adds are ignored, and the ones that
/// only decorate a hit (`color`, `onDesktop`, `categories`, the last added after 0.2.0) may be
/// missing.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub folder_key: String,
    /// The working folder of the note's scope, `None` for the General area.
    pub path: Option<PathBuf>,
    pub id: String,
    pub title: String,
    pub excerpt: String,
    pub updated_at: Option<u64>,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub on_desktop: bool,
    /// Category IDs (Hangar Note's ADR 0011).
    #[serde(default)]
    pub categories: Vec<String>,
}

#[derive(Deserialize)]
struct SearchAnswer {
    hits: Vec<SearchHit>,
}

/// Hangar Note's search over its notes.
pub fn search(
    endpoint: &Endpoint,
    query: &str,
    timing: &Timing,
) -> Result<Vec<SearchHit>, ChannelError> {
    let query = query.trim();
    if query.is_empty()
        || query.chars().count() > MAX_QUERY_CHARS
        || query.chars().any(char::is_control)
    {
        return Err(ChannelError::Invalid);
    }
    let body = SearchBody {
        version: MESSAGE_VERSION,
        query,
    };
    let value = post(endpoint, "/search", &body, HelloNeeds::Nothing, timing)?;
    serde_json::from_value::<SearchAnswer>(value)
        .map(|answer| answer.hits)
        .map_err(|_| ChannelError::Unexpected)
}

#[derive(Serialize)]
struct FlushBody {
    version: u64,
}

/// Asks Hangar Note's editors to save; `true` once all of them answered saved.
pub fn flush(endpoint: &Endpoint, timing: &Timing) -> Result<bool, ChannelError> {
    let body = FlushBody {
        version: MESSAGE_VERSION,
    };
    post(endpoint, "/flush", &body, HelloNeeds::Nothing, timing)?
        .get("saved")
        .and_then(serde_json::Value::as_bool)
        .ok_or(ChannelError::Unexpected)
}

/// A small Hangar Note on a real loopback socket for the tests of this client and of
/// `hangar_note_routing.rs`.
#[cfg(test)]
pub(crate) mod test_server {
    use super::*;
    use std::net::{Shutdown, TcpListener};
    use std::sync::{Arc, Mutex};
    use std::thread::{self, JoinHandle};

    pub(crate) const TOKEN: &str =
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    pub(crate) const TEAM: &str =
        "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    pub(crate) const NONCE: &str =
        "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    pub(crate) fn endpoint_json(port: u16, token: &str, team: &str) -> String {
        format!(r#"{{"version":1,"port":{port},"pid":42,"token":"{token}","teamToken":"{team}"}}"#)
    }

    pub(crate) fn endpoint(port: u16) -> Endpoint {
        Endpoint::parse(endpoint_json(port, TOKEN, TEAM).as_bytes()).unwrap()
    }

    /// For servers that answer: a busy computer may take its time.
    pub(crate) const PATIENT: Timing = Timing {
        connect: Duration::from_secs(10),
        hello: Duration::from_secs(10),
        request: Duration::from_secs(10),
        still_open: Duration::from_millis(20),
    };

    /// Short limits, so the test of a silent server ends quickly.
    pub(crate) const FAST: Timing = Timing {
        connect: Duration::from_millis(500),
        hello: Duration::from_millis(300),
        request: Duration::from_millis(300),
        still_open: Duration::from_millis(20),
    };

    // ---- A small server on a real loopback socket ----

    /// How the test server answers.
    #[derive(Clone, Copy, PartialEq, Eq)]
    pub(crate) enum Behavior {
        /// Hangar Note: proves both answers.
        Proven,
        /// A program on a stale port: answers the hello with a proof made from another token.
        WrongProof,
        /// Proves the hello, then closes the connection.
        CloseAfterHello,
        /// Proves the hello but answers it with `Connection: close`.
        HelloCloses,
        /// Proves the hello, then answers the request without a valid proof.
        RequestUnproven,
        /// Proves the request's answer for another path.
        RequestProvenForHello,
        /// Takes the connection and never answers.
        Silent,
    }

    /// The hello of a Hangar Note on Hangar's notes (contract 1 after 0.2.0).
    pub(crate) const HANGAR_HELLO: &str = r#"{"version":1,"notesRoot":"hangar"}"#;
    /// The hello of Hangar Note 0.2.0, which names no notes root.
    pub(crate) const OLD_HELLO: &str = r#"{"version":1}"#;

    pub(crate) struct TestServer {
        pub(crate) port: u16,
        /// Every byte each connection received, one entry per connection.
        received: Arc<Mutex<Vec<Vec<u8>>>>,
        thread: Option<JoinHandle<()>>,
    }

    impl TestServer {
        /// A server whose hello names Hangar's notes.
        pub(crate) fn start(behavior: Behavior, status: u16, body: &'static str) -> Self {
            Self::start_with_hello(behavior, HANGAR_HELLO, status, body)
        }

        pub(crate) fn start_with_hello(
            behavior: Behavior,
            hello: &'static str,
            status: u16,
            body: &'static str,
        ) -> Self {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let received = Arc::new(Mutex::new(Vec::new()));
            let log = received.clone();
            let thread = thread::spawn(move || {
                // One connection is all a client may open; a second one within a short grace
                // after the first would be logged too.
                listener.set_nonblocking(true).unwrap();
                let mut until = Instant::now() + Duration::from_secs(3);
                while Instant::now() < until {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            stream.set_nonblocking(false).unwrap();
                            let index = {
                                let mut log = log.lock().unwrap();
                                log.push(Vec::new());
                                log.len() - 1
                            };
                            serve(&stream, behavior, hello, status, body, &log, index);
                            until = Instant::now() + Duration::from_millis(150);
                        }
                        Err(_) => thread::sleep(Duration::from_millis(5)),
                    }
                }
            });
            Self {
                port,
                received,
                thread: Some(thread),
            }
        }

        /// Waits for the server to stop accepting and returns what each connection received.
        pub(crate) fn finish(mut self) -> Vec<Vec<u8>> {
            if let Some(thread) = self.thread.take() {
                thread.join().unwrap();
            }
            self.received.lock().unwrap().clone()
        }
    }

    /// One request head and body from `stream`, logged; `None` once the client closed.
    pub(crate) fn read_request(
        stream: &TcpStream,
        log: &Mutex<Vec<Vec<u8>>>,
        index: usize,
    ) -> Option<(String, String)> {
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            let mut reader = stream;
            match reader.read(&mut byte) {
                Ok(1) => head.push(byte[0]),
                _ => {
                    log.lock().unwrap()[index].extend_from_slice(&head);
                    return None;
                }
            }
        }
        let text = String::from_utf8(head.clone()).unwrap();
        let header = |name: &str| {
            text.split("\r\n")
                .find_map(|line| {
                    line.split_once(": ")
                        .filter(|(key, _)| key.eq_ignore_ascii_case(name))
                        .map(|(_, value)| value.to_owned())
                })
                .unwrap_or_default()
        };
        let length: usize = header("Content-Length").parse().unwrap();
        let mut body = vec![0u8; length];
        let mut reader = stream;
        reader.read_exact(&mut body).unwrap();
        let mut log = log.lock().unwrap();
        log[index].extend_from_slice(&head);
        log[index].extend_from_slice(&body);
        let path = text.split(' ').nth(1).unwrap().to_owned();
        Some((path, header(NONCE_HEADER)))
    }

    pub(crate) fn answer(
        stream: &TcpStream,
        status: u16,
        proof: &str,
        keep_alive: bool,
        body: &str,
    ) {
        let connection = if keep_alive { "keep-alive" } else { "close" };
        let text = format!(
            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n{PROOF_HEADER}: \
             {proof}\r\nContent-Length: {}\r\nConnection: {connection}\r\n\r\n{body}",
            body.len()
        );
        let mut writer = stream;
        let _ = writer.write_all(text.as_bytes());
    }

    fn serve(
        stream: &TcpStream,
        behavior: Behavior,
        hello: &str,
        status: u16,
        body: &str,
        log: &Mutex<Vec<Vec<u8>>>,
        index: usize,
    ) {
        let key = proof_key(TOKEN);
        let Some((path, nonce)) = read_request(stream, log, index) else {
            return;
        };
        assert_eq!(path, HELLO_PATH);
        match behavior {
            Behavior::Silent => {
                thread::sleep(Duration::from_millis(600));
                return;
            }
            Behavior::WrongProof => {
                let wrong = proof(&proof_key(TEAM), &nonce, &path, 200, hello.as_bytes());
                answer(stream, 200, &wrong, true, hello);
            }
            Behavior::HelloCloses => {
                let good = proof(&key, &nonce, &path, 200, hello.as_bytes());
                answer(stream, 200, &good, false, hello);
            }
            _ => {
                let good = proof(&key, &nonce, &path, 200, hello.as_bytes());
                answer(stream, 200, &good, true, hello);
            }
        }
        if behavior == Behavior::CloseAfterHello {
            let _ = stream.shutdown(Shutdown::Both);
            return;
        }
        // Whatever comes next is logged; a client that stops here sends nothing more.
        let Some((path, nonce)) = read_request(stream, log, index) else {
            return;
        };
        let proven_path = if behavior == Behavior::RequestProvenForHello {
            HELLO_PATH
        } else {
            path.as_str()
        };
        let mut claimed = proof(&key, &nonce, proven_path, status, body.as_bytes());
        if behavior == Behavior::RequestUnproven {
            claimed = "0".repeat(64);
        }
        answer(stream, status, &claimed, false, body);
        // Nothing may follow the request after a hello.
        assert!(read_request(stream, log, index).is_none());
    }

    pub(crate) fn contains(haystack: &[u8], needle: &str) -> bool {
        haystack
            .windows(needle.len())
            .any(|window| window == needle.as_bytes())
    }

    /// The JSON body of the last request a connection received.
    pub(crate) fn request_body(bytes: &[u8]) -> serde_json::Value {
        let start = bytes.windows(4).rposition(|w| w == b"\r\n\r\n").unwrap() + 4;
        serde_json::from_slice(&bytes[start..]).unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::test_server::*;
    use super::*;
    use crate::test_support::TempDir;
    use std::fs;
    use std::net::TcpListener;

    // ---- Proof ----

    /// `proof_key_with` and `hmac_sha256` rely on the hasher wiping its state and block buffer
    /// on drop; this stops compiling when `sha2`'s `zeroize` feature goes missing.
    #[test]
    fn the_hasher_wipes_itself_on_drop() {
        fn wipes_on_drop<T: zeroize::ZeroizeOnDrop>() {}
        wipes_on_drop::<Sha256>();
    }

    /// RFC 4231, test cases 1, 2 and 6 (a key longer than the block is hashed first).
    #[test]
    fn hmac_matches_rfc_4231() {
        assert_eq!(
            hex(&hmac_sha256(&[0x0b; 20], &[b"Hi There"])),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        assert_eq!(
            hex(&hmac_sha256(
                b"Jefe",
                &[b"what do ya ", b"want for nothing?"]
            )),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        assert_eq!(
            hex(&hmac_sha256(
                &[0xaa; 131],
                &[b"Test Using Larger Than Block-Size Key - Hash Key First"]
            )),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
    }

    /// The known answers of the contract (`local-channel.md`, "Server proof"), computed by Hangar
    /// Note with Python's `hashlib` and `hmac`.
    #[test]
    fn the_proof_matches_the_contract_vectors() {
        let key = proof_key(TOKEN);
        assert_eq!(
            hex(&key[..]),
            "501e571ea9dc36ebcfd9e45779491798112bd6db3baa78483afd8961c4eabe0c"
        );
        let ok = "7c4469d30cb086970cbf2786c2d5f0803277d036a002776156c76cb97d3a3b8e";
        assert_eq!(proof(&key, NONCE, HELLO_PATH, 200, br#"{"version":1}"#), ok);
        assert!(verify(
            &key,
            NONCE,
            HELLO_PATH,
            200,
            br#"{"version":1}"#,
            ok
        ));
        assert_eq!(
            proof(
                &key,
                NONCE,
                "/capture",
                409,
                br#"{"version":1,"error":"read-only"}"#
            ),
            "5d5c0f2ff0c3182cb072618dcc7be561d44b0c6cccf116cb84771dfd2d773f19"
        );
        assert_eq!(
            proof(&key, NONCE, "/capture", 200, br#"{"version":1}"#),
            "5e4cc296073f9c10f4df5cbadf517a1a2b727ff4e0f3dcadf7b440cca94559fd"
        );
    }

    #[test]
    fn any_other_status_body_nonce_path_or_spelling_fails() {
        let key = proof_key(TOKEN);
        let body = br#"{"version":1}"#;
        let ok = proof(&key, NONCE, HELLO_PATH, 200, body);
        assert!(!verify(&key, NONCE, HELLO_PATH, 201, body, &ok));
        assert!(!verify(
            &key,
            NONCE,
            HELLO_PATH,
            200,
            br#"{"version":2}"#,
            &ok
        ));
        assert!(!verify(&key, &"0".repeat(64), HELLO_PATH, 200, body, &ok));
        for path in ["/capture", "/v1/hello/", "/V1/hello", "", "/flush"] {
            assert!(!verify(&key, NONCE, path, 200, body, &ok), "{path}");
        }
        assert!(!verify(
            &key,
            NONCE,
            HELLO_PATH,
            200,
            body,
            &ok.to_uppercase()
        ));
        assert!(!verify(&key, NONCE, HELLO_PATH, 200, body, &ok[1..]));
        assert!(!verify(&proof_key(TEAM), NONCE, HELLO_PATH, 200, body, &ok));
    }

    #[test]
    fn nonces_are_fresh_lowercase_hex() {
        let a = new_nonce().unwrap();
        assert!(is_hex64(&a));
        assert_ne!(a, new_nonce().unwrap());
        assert!(!is_hex64(&"A".repeat(64)));
        assert!(!is_hex64(&"g".repeat(64)));
        assert!(!is_hex64(&"a".repeat(63)));
    }

    // ---- endpoint.json ----

    #[test]
    fn a_valid_endpoint_is_read() {
        let parsed = endpoint(4321);
        assert_eq!((parsed.port, parsed.pid), (4321, 42));
        assert_eq!(parsed.token.as_str(), TOKEN);
        // Unknown fields of a newer Hangar Note are fine.
        let mut value: serde_json::Value =
            serde_json::from_str(&endpoint_json(4321, TOKEN, TEAM)).unwrap();
        value["later"] = serde_json::json!(true);
        assert!(Endpoint::parse(value.to_string().as_bytes()).is_some());
    }

    #[test]
    fn a_broken_endpoint_counts_as_not_running() {
        let upper = TOKEN.to_uppercase();
        for text in [
            String::new(),
            "not json".to_owned(),
            endpoint_json(0, TOKEN, TEAM),
            endpoint_json(4321, TOKEN, TOKEN),
            endpoint_json(4321, &upper, TEAM),
            endpoint_json(4321, &TOKEN[1..], TEAM),
            endpoint_json(4321, TOKEN, "short"),
            endpoint_json(4321, TOKEN, TEAM).replace(r#""version":1"#, r#""version":2"#),
            format!(r#"{{"version":1,"port":4321,"pid":42,"token":"{TOKEN}"}}"#),
            endpoint_json(4321, TOKEN, TEAM).replace("4321", "70000"),
        ] {
            assert!(Endpoint::parse(text.as_bytes()).is_none(), "{text}");
        }
    }

    #[test]
    fn the_endpoint_file_is_read_within_its_limit() {
        let dir = TempDir::new("note-endpoint");
        assert!(Endpoint::read(dir.path()).is_none());
        let file = dir.path().join(ENDPOINT_FILE);
        fs::write(&file, endpoint_json(4321, TOKEN, TEAM)).unwrap();
        assert_eq!(Endpoint::read(dir.path()).unwrap().port, 4321);
        let mut large = endpoint_json(4321, TOKEN, TEAM).into_bytes();
        large.resize(usize::try_from(MAX_ENDPOINT_BYTES).unwrap() + 1, b' ');
        fs::write(&file, &large).unwrap();
        assert!(Endpoint::read(dir.path()).is_none());
    }

    #[test]
    fn debug_never_shows_a_token() {
        let shown = format!("{:?}", endpoint(4321));
        assert!(shown.contains("4321"));
        assert!(!shown.contains(TOKEN) && !shown.contains(TEAM), "{shown}");
    }

    #[test]
    fn error_codes_parse_and_group_for_people() {
        assert_eq!(ErrorCode::parse("read-only"), ErrorCode::ReadOnly);
        assert_eq!(ErrorCode::parse("disk-full"), ErrorCode::DiskFull);
        assert_eq!(ErrorCode::parse("something-new"), ErrorCode::Other);
        assert!(ChannelError::Refused(ErrorCode::DiskFull)
            .to_string()
            .starts_with("[hangar_note_storage] "));
        assert!(ChannelError::Refused(ErrorCode::Unauthorized)
            .to_string()
            .starts_with("[hangar_note_refused] "));
        assert!(ChannelError::NotProven
            .to_string()
            .starts_with("[hangar_note_not_running] "));
    }

    // ---- HTTP ----

    #[test]
    fn the_hello_carries_neither_token_nor_body() {
        let hello = request_head(4321, HELLO_PATH, NONCE, None, 0, true);
        assert_eq!(
            hello.as_str(),
            format!(
                "POST /v1/hello HTTP/1.1\r\nHost: 127.0.0.1:4321\r\nContent-Type: \
                 application/json\r\nX-Channel-Nonce: {NONCE}\r\nContent-Length: 0\r\nConnection: \
                 keep-alive\r\n\r\n"
            )
        );
        let request = request_head(4321, "/flush", NONCE, Some(TOKEN), 13, false);
        assert!(request.contains(&format!("\r\nAuthorization: Bearer {TOKEN}\r\n")));
        assert!(request.ends_with("Content-Length: 13\r\nConnection: close\r\n\r\n"));
    }

    #[test]
    fn broken_answers_are_refused() {
        let read = |text: &str| {
            read_reply(&mut text.as_bytes(), MAX_ANSWER_BYTES).map(|reply| reply.status)
        };
        assert_eq!(
            read("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}").unwrap(),
            200
        );
        for text in [
            "HTTP/1.1 200 OK\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 20 OK\r\nContent-Length: 2\r\n\r\n{}",
            "SSH-2.0 x\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nfolded\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n{}",
            // Strict header lines: no white space in or after the name, digits only.
            "HTTP/1.1 200 OK\r\nContent-Length : 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\n Content-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent\tLength: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\n: 2\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: +2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: 0x2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: \r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length: 99999999999999999999999\r\n\r\n{}",
        ] {
            assert!(read(text).is_err(), "{text:?}");
        }
        let big = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
            MAX_ANSWER_BYTES + 1
        );
        assert!(read(&big).is_err());
        let long = format!(
            "HTTP/1.1 200 OK\r\nX: {}\r\n\r\n",
            "a".repeat(MAX_ANSWER_HEAD_BYTES)
        );
        assert!(read(&long).is_err());
    }

    /// The hello's answer is `{"version":1}`: its limit is 1 KiB, not the 4 MiB of a search.
    #[test]
    fn the_hello_answer_has_a_small_body_limit() {
        let answer = |length: u64| {
            let mut text = format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n");
            text.push_str(&"a".repeat(usize::try_from(length).unwrap()));
            text
        };
        assert_eq!(MAX_HELLO_BYTES, 1024);
        assert!(read_reply(&mut answer(MAX_HELLO_BYTES).as_bytes(), MAX_HELLO_BYTES).is_ok());
        assert!(read_reply(&mut answer(MAX_HELLO_BYTES + 1).as_bytes(), MAX_HELLO_BYTES).is_err());
    }

    /// A FIFO or a link in place of `endpoint.json` counts as not running and never blocks.
    #[cfg(unix)]
    #[test]
    fn on_unix_a_fifo_or_link_endpoint_is_not_read() {
        let dir = TempDir::new("note-endpoint-fifo");
        let file = dir.path().join(ENDPOINT_FILE);
        let path = std::ffi::CString::new(file.to_str().unwrap()).unwrap();
        // SAFETY: `path` is a valid NUL-terminated string that lives for the call.
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
        assert!(Endpoint::read(dir.path()).is_none());
        fs::remove_file(&file).unwrap();
        let real = dir.path().join("real.json");
        fs::write(&real, endpoint_json(4321, TOKEN, TEAM)).unwrap();
        std::os::unix::fs::symlink(&real, &file).unwrap();
        assert!(Endpoint::read(dir.path()).is_none());
    }

    #[test]
    fn requests_are_checked_before_anything_is_sent() {
        // Port 1 on loopback: a request that got past its checks would fail as not running.
        let peer = endpoint(1);
        assert_eq!(
            capture(&peer, Some(Path::new("relative")), None, "x", &PATIENT),
            Err(ChannelError::Invalid)
        );
        let large = "x".repeat(MAX_TEXT_BYTES + 1);
        assert_eq!(
            capture(
                &peer,
                Some(&crate::test_support::tmp_root()),
                None,
                &large,
                &PATIENT
            ),
            Err(ChannelError::TooLarge)
        );
        assert_eq!(
            create(&peer, None, "  ", "", &PATIENT),
            Err(ChannelError::Invalid)
        );
        for query in ["", "   ", "a\u{7}b"] {
            assert_eq!(search(&peer, query, &PATIENT), Err(ChannelError::Invalid));
        }
        assert_eq!(
            search(&peer, &"x".repeat(MAX_QUERY_CHARS + 1), &PATIENT),
            Err(ChannelError::Invalid)
        );
    }

    const HIT: &str = r#"{"version":1,"hits":[{"folderKey":"general","path":null,"id":"00000000-0000-4000-8000-000000000001","title":"Plan","excerpt":"marker","updatedAt":5,"color":"mint","onDesktop":false,"later":1}]}"#;

    #[test]
    fn hello_and_request_share_one_proven_connection() {
        let server = TestServer::start(Behavior::Proven, 200, HIT);
        let hits = search(&endpoint(server.port), "marker", &PATIENT).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Plan");
        assert_eq!(hits[0].path, None);
        let received = server.finish();
        assert_eq!(received.len(), 1, "exactly one connection");
        let bytes = &received[0];
        let hello_end = bytes.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let (hello, request) = bytes.split_at(hello_end);
        assert!(!contains(hello, TOKEN) && !contains(hello, "Authorization"));
        assert!(contains(hello, "Connection: keep-alive"));
        assert!(contains(request, &format!("Authorization: Bearer {TOKEN}")));
        assert!(contains(request, "Connection: close"));
        assert!(contains(request, r#"{"version":1,"query":"marker"}"#));
        assert!(!contains(bytes, TEAM));
    }

    #[test]
    fn a_wrong_proof_gets_nothing_but_the_hello() {
        let server = TestServer::start(Behavior::WrongProof, 200, r#"{"version":1}"#);
        let result = capture(
            &endpoint(server.port),
            Some(&crate::test_support::tmp_root()),
            None,
            "secret marker text",
            &PATIENT,
        );
        assert_eq!(result, Err(ChannelError::NotProven));
        let received = server.finish();
        assert_eq!(received.len(), 1);
        assert!(contains(&received[0], HELLO_PATH));
        assert!(!contains(&received[0], TOKEN));
        assert!(!contains(&received[0], "secret marker text"));
        assert!(!contains(&received[0], "/capture"));
    }

    #[test]
    fn a_connection_closed_after_the_hello_gets_nothing_more() {
        let server = TestServer::start(Behavior::CloseAfterHello, 200, r#"{"version":1}"#);
        assert_eq!(
            flush(&endpoint(server.port), &PATIENT),
            Err(ChannelError::NotProven)
        );
        let received = server.finish();
        assert!(!contains(&received[0], TOKEN) && !contains(&received[0], "/flush"));
    }

    #[test]
    fn a_hello_that_closes_is_busy_and_gets_nothing_more() {
        let server = TestServer::start(Behavior::HelloCloses, 200, r#"{"version":1}"#);
        assert_eq!(
            flush(&endpoint(server.port), &PATIENT),
            Err(ChannelError::Busy)
        );
        let received = server.finish();
        assert!(!contains(&received[0], TOKEN) && !contains(&received[0], "/flush"));
    }

    #[test]
    fn an_unproven_answer_counts_as_not_confirmed() {
        let server = TestServer::start(
            Behavior::RequestUnproven,
            200,
            r#"{"version":1,"saved":true}"#,
        );
        assert_eq!(
            flush(&endpoint(server.port), &PATIENT),
            Err(ChannelError::Unconfirmed)
        );
        server.finish();

        let server = TestServer::start(
            Behavior::RequestProvenForHello,
            200,
            r#"{"version":1,"saved":true}"#,
        );
        assert_eq!(
            flush(&endpoint(server.port), &PATIENT),
            Err(ChannelError::Unconfirmed)
        );
        server.finish();
    }

    #[test]
    fn a_silent_program_on_the_port_times_out_as_not_proven() {
        let server = TestServer::start(Behavior::Silent, 200, r#"{"version":1}"#);
        let started = Instant::now();
        assert_eq!(
            flush(&endpoint(server.port), &FAST),
            Err(ChannelError::NotProven)
        );
        assert!(started.elapsed() < Duration::from_secs(2));
        server.finish();
    }

    #[test]
    fn nobody_listening_is_not_running() {
        let port = {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            listener.local_addr().unwrap().port()
        };
        assert_eq!(
            flush(&endpoint(port), &PATIENT),
            Err(ChannelError::NotRunning)
        );
    }

    #[test]
    fn proven_answers_give_their_results_and_codes() {
        let server = TestServer::start(
            Behavior::Proven,
            200,
            r#"{"version":1,"ok":true,"id":"00000000-0000-4000-8000-000000000002"}"#,
        );
        let folder = crate::test_support::tmp_root();
        assert_eq!(
            capture(
                &endpoint(server.port),
                Some(&folder),
                None,
                "marker",
                &PATIENT
            )
            .unwrap(),
            "00000000-0000-4000-8000-000000000002"
        );
        let received = server.finish();
        assert_eq!(
            request_body(&received[0]),
            serde_json::json!({
                "version": 1,
                "folder": folder.to_str().unwrap(),
                "text": "marker",
            })
        );

        let server = TestServer::start(
            Behavior::Proven,
            409,
            r#"{"version":1,"error":"read-only"}"#,
        );
        assert_eq!(
            capture(
                &endpoint(server.port),
                Some(&folder),
                None,
                "marker",
                &PATIENT
            ),
            Err(ChannelError::Refused(ErrorCode::ReadOnly))
        );
        server.finish();

        // A proven 200 without `ok: true` says nothing about whether the note was written.
        let server = TestServer::start(
            Behavior::Proven,
            200,
            r#"{"version":1,"id":"00000000-0000-4000-8000-000000000002"}"#,
        );
        assert_eq!(
            capture(
                &endpoint(server.port),
                Some(&folder),
                None,
                "marker",
                &PATIENT
            ),
            Err(ChannelError::Unexpected)
        );
        server.finish();

        // A proven error status with a body that is no JSON was still refused.
        let server = TestServer::start(Behavior::Proven, 500, "oops");
        assert_eq!(
            capture(
                &endpoint(server.port),
                Some(&folder),
                None,
                "marker",
                &PATIENT
            ),
            Err(ChannelError::Refused(ErrorCode::Other))
        );
        server.finish();

        let server = TestServer::start(
            Behavior::Proven,
            200,
            r#"{"version":1,"id":"00000000-0000-4000-8000-000000000003"}"#,
        );
        assert_eq!(
            create(
                &endpoint(server.port),
                None,
                "Daily review",
                "text",
                &PATIENT
            )
            .unwrap(),
            "00000000-0000-4000-8000-000000000003"
        );
        let received = server.finish();
        assert_eq!(
            request_body(&received[0]),
            serde_json::json!({ "version": 1, "title": "Daily review", "text": "text" })
        );

        let server = TestServer::start(Behavior::Proven, 200, r#"{"version":1,"saved":false}"#);
        assert_eq!(flush(&endpoint(server.port), &PATIENT), Ok(false));
        server.finish();

        // An answer of another message version is not guessed at.
        let server = TestServer::start(Behavior::Proven, 200, r#"{"version":2,"saved":true}"#);
        assert_eq!(
            flush(&endpoint(server.port), &PATIENT),
            Err(ChannelError::Unexpected)
        );
        server.finish();
    }

    /// A proven 200 might have done the work, so it reads as not confirmed, never as refused.
    #[test]
    fn a_proven_200_that_is_not_understood_reads_as_not_confirmed() {
        assert!(ChannelError::Unexpected
            .to_string()
            .starts_with("[hangar_note_unconfirmed] "));
        assert!(ChannelError::NotHangarRoot
            .to_string()
            .starts_with("[hangar_note_refused] "));
    }

    #[test]
    fn the_hello_names_hangars_notes_only_with_notes_root_hangar() {
        assert!(hello_serves_hangar_notes(HANGAR_HELLO.as_bytes()));
        assert!(hello_serves_hangar_notes(
            br#"{"version":1,"notesRoot":"hangar","later":true}"#
        ));
        for body in [
            OLD_HELLO,
            r#"{"version":1,"notesRoot":"development"}"#,
            r#"{"version":1,"notesRoot":"Hangar"}"#,
            r#"{"version":1,"notesRoot":true}"#,
            r#"{"version":2,"notesRoot":"hangar"}"#,
            r#"{"notesRoot":"hangar"}"#,
            "",
            "not json",
        ] {
            assert!(!hello_serves_hangar_notes(body.as_bytes()), "{body}");
        }
    }

    /// Without `notesRoot` (Hangar Note 0.2.0) or with `development`, a capture or a new note
    /// never goes out: the server sees the hello and nothing else. A search still does.
    #[test]
    fn notes_go_only_to_a_hangar_note_on_hangars_notes() {
        let folder = crate::test_support::tmp_root();
        for hello in [OLD_HELLO, r#"{"version":1,"notesRoot":"development"}"#] {
            let server = TestServer::start_with_hello(
                Behavior::Proven,
                hello,
                200,
                r#"{"version":1,"ok":true,"id":"00000000-0000-4000-8000-000000000002"}"#,
            );
            assert_eq!(
                capture(
                    &endpoint(server.port),
                    Some(&folder),
                    None,
                    "marker text",
                    &PATIENT
                ),
                Err(ChannelError::NotHangarRoot)
            );
            let received = server.finish();
            assert_eq!(received.len(), 1);
            assert!(!contains(&received[0], TOKEN), "{hello}");
            assert!(!contains(&received[0], "marker text"), "{hello}");

            let server = TestServer::start_with_hello(
                Behavior::Proven,
                hello,
                200,
                r#"{"version":1,"id":"00000000-0000-4000-8000-000000000002"}"#,
            );
            assert_eq!(
                create(
                    &endpoint(server.port),
                    None,
                    "Review",
                    "marker text",
                    &PATIENT
                ),
                Err(ChannelError::NotHangarRoot)
            );
            let received = server.finish();
            assert!(!contains(&received[0], "/create"), "{hello}");

            let server = TestServer::start_with_hello(Behavior::Proven, hello, 200, HIT);
            assert_eq!(
                search(&endpoint(server.port), "marker", &PATIENT)
                    .unwrap()
                    .len(),
                1
            );
            server.finish();
        }
    }

    /// Contract 1 after 0.2.0: `folder` may be left out (General) and `source` names the origin.
    #[test]
    fn a_capture_carries_its_source_and_may_leave_out_the_folder() {
        let server = TestServer::start(
            Behavior::Proven,
            200,
            r#"{"version":1,"ok":true,"id":"00000000-0000-4000-8000-000000000004"}"#,
        );
        assert_eq!(
            capture(
                &endpoint(server.port),
                None,
                Some("Claude Code"),
                "marker",
                &PATIENT
            )
            .unwrap(),
            "00000000-0000-4000-8000-000000000004"
        );
        let received = server.finish();
        assert_eq!(
            request_body(&received[0]),
            serde_json::json!({ "version": 1, "source": "Claude Code", "text": "marker" })
        );
    }

    /// The fields that only decorate a hit may be missing; `categories` came after 0.2.0.
    #[test]
    fn search_hits_take_missing_and_new_fields() {
        let bare: SearchHit = serde_json::from_str(
            r#"{"folderKey":"general","path":null,"id":"x","title":"t","excerpt":"e","updatedAt":null}"#,
        )
        .unwrap();
        assert_eq!(
            (bare.color.as_str(), bare.on_desktop, bare.categories.len()),
            ("", false, 0)
        );
        let full: SearchHit = serde_json::from_str(
            r#"{"folderKey":"general","path":null,"id":"x","title":"t","excerpt":"e","updatedAt":1,"color":"mint","onDesktop":true,"categories":["c1","c2"],"later":3}"#,
        )
        .unwrap();
        assert_eq!(full.categories, ["c1", "c2"]);
        assert!(full.on_desktop);
    }

    /// Against the Hangar Note running on this machine, read only: a search for a marker that
    /// matches nothing. Run by hand with `cargo test -- --ignored live_hangar_note`.
    #[test]
    #[ignore = "needs a running Hangar Note"]
    fn live_hangar_note_answers_a_proven_search() {
        let dir = crate::hangar_note::data_dir().unwrap();
        let peer = Endpoint::read(&dir).expect("endpoint.json of a running Hangar Note");
        let hits = search(&peer, "zq-hangar-channel-probe-7f3a", &TIMING).unwrap();
        assert!(hits.is_empty());
    }
}
