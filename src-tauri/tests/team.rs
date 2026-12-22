//! Team connections end to end: `TeamService` workers with real WebSockets against a small relay
//! on 127.0.0.1 built from the protocol and crypto crates (`EventLog`, `LogVerifier::admit`,
//! `admit_rotation`, `admit_device_remove`, `relay::check_wrap`, `check_registered_keys`), and the
//! account service against a mock of the account API (as in `tests/account.rs`). Nothing here
//! talks to a real server or touches the OS keychain: both keychains are in-memory stores. The
//! relay also passes presence on and compares claims with the protocol crate's `ClaimBoard`.

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_util::{SinkExt as _, StreamExt as _};
use hangar_lib::account::{AccountView, BaseUrl};
use hangar_lib::account_service::{AccountService, Options as AccountOptions};
use hangar_lib::claims::{ChangeKind, Claim, LineRange, OverlapLevel};
use hangar_lib::secrets::{SecretError, SecretStore};
use hangar_lib::team::{
    self, PendingKind, StoredDevice, StoredKeys, TeamConfig, TeamError, TeamSnapshot, TeamStatus,
    Timing,
};
use hangar_lib::team_service::{Options, TeamService};
use hangar_lib::team_share::{LocalSession, SessionState};
use hangar_team_crypto::identity::DevicePublicKeys;
use hangar_team_crypto::memberlog::LogVerifier;
use hangar_team_crypto::possession::{check_restricted, verify_connection_proof, Possession};
use hangar_team_crypto::{Entropy as _, OsEntropy};
use hangar_team_protocol::e2e::{ChainHead, Challenge, PublicKey};
use hangar_team_protocol::hash::KeyedHash;
use hangar_team_protocol::ids::{
    Ciphertext, DeviceId, Epoch, MemberId, Sealed, StreamId, TeamId, UnixMillis,
};
use hangar_team_protocol::log::{EventLog, Replay};
use hangar_team_protocol::overlap::{ClaimBoard, OverlapNotice, SessionClaims};
use hangar_team_protocol::reservation::{
    Intent, Policy, ReservationBook, ReservationEvent, ReservationState,
};
use hangar_team_protocol::wire::{
    decode_client, encode_server, Ack, ClientMessage, Cursor, DeviceInfo, DeviceList,
    DeviceRemoved, ErrorBody, ErrorCode, Holder, KeyRotated, KeyWrapped, MemberLogAppend,
    MemberLogAppended, MemberLogEntries, MemberLogEntry, MemberRemoved, MemberRoleChanged,
    PresenceState, PresenceUpdate, ProtoRange, ReservationExpired, ReservationExpiring,
    ResyncRequired, Role, ServerFrame, ServerMessage, SessionRef, TaskReleaseAnswered,
    TaskReleaseRequestEnded, TaskReleaseRequested, TaskReleased, TaskReserved, Welcome,
};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;
use zeroize::Zeroizing;

const PROJECT: &str = "p1";

fn guard<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

// ------------------------------------------------------------------------------------------
// In-memory keychain and test folders
// ------------------------------------------------------------------------------------------

#[derive(Default)]
struct MemoryStore {
    values: Mutex<HashMap<String, Zeroizing<String>>>,
    /// Refuses to write the keys entries (epoch secrets and log head).
    refuse_keys: AtomicBool,
}

impl MemoryStore {
    fn value(&self, account: &str) -> Option<String> {
        guard(&self.values).get(account).map(|v| v.to_string())
    }
}

impl SecretStore for MemoryStore {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
        Ok(guard(&self.values).get(account).cloned())
    }
    fn exists(&self, account: &str) -> Result<bool, SecretError> {
        Ok(guard(&self.values).contains_key(account))
    }
    fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
        if account.starts_with("keys/") && self.refuse_keys.load(Ordering::SeqCst) {
            return Err(SecretError::Failed("refused by the test".to_owned()));
        }
        guard(&self.values).insert(account.to_owned(), Zeroizing::new(value.to_owned()));
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), SecretError> {
        guard(&self.values).remove(account);
        Ok(())
    }
}

/// A folder under `<repo>/tests/.tmp/`, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let dir = manifest
            .parent()
            .unwrap()
            .join("tests")
            .join(".tmp")
            .join(format!("team-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// ------------------------------------------------------------------------------------------
// Mock of the account API: tokens per user, projects with roles, relay tickets
// ------------------------------------------------------------------------------------------

#[derive(Default)]
struct AccountMock {
    roles: BTreeMap<String, &'static str>,
    relay_url: String,
    tickets: u32,
    /// Who confirms the next device flow on the website.
    device_user: String,
    origin: String,
}

#[derive(Clone)]
struct Website {
    origin: String,
    state: Arc<Mutex<AccountMock>>,
}

impl Website {
    fn start(relay_port: u16) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(AccountMock {
            relay_url: format!("ws://127.0.0.1:{relay_port}/"),
            origin: origin.clone(),
            ..AccountMock::default()
        }));
        let shared = Arc::clone(&state);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { return };
                let state = Arc::clone(&shared);
                std::thread::spawn(move || serve(stream, &state));
            }
        });
        Self { origin, state }
    }

    fn base(&self) -> BaseUrl {
        BaseUrl::parse(&format!("{}/api/v1", self.origin)).unwrap()
    }

    fn tickets(&self) -> u32 {
        guard(&self.state).tickets
    }
}

fn read_request(
    stream: &mut TcpStream,
) -> Option<(String, String, Option<String>, serde_json::Value)> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut data = Vec::new();
    let mut buffer = [0u8; 4096];
    let head_end = loop {
        let read = stream.read(&mut buffer).ok()?;
        if read == 0 {
            return None;
        }
        data.extend_from_slice(&buffer[..read]);
        if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
    };
    let head = String::from_utf8_lossy(&data[..head_end]).to_string();
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let method = first.next()?.to_owned();
    let path = first.next()?.to_owned();
    let mut headers = HashMap::new();
    for line in lines.filter(|l| !l.is_empty()) {
        let (name, value) = line.split_once(':')?;
        headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_owned());
    }
    let length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    while data.len() < head_end + length {
        let read = stream.read(&mut buffer).ok()?;
        if read == 0 {
            return None;
        }
        data.extend_from_slice(&buffer[..read]);
    }
    let body = serde_json::from_slice(&data[head_end..head_end + length])
        .unwrap_or(serde_json::Value::Null);
    let bearer = headers
        .get("authorization")
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_owned);
    Some((method, path, bearer, body))
}

fn respond(stream: &mut TcpStream, status: u16, body: &serde_json::Value) {
    let body = body.to_string();
    let text = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(text.as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
}

/// Tokens name their user: `hgrt_<user>_<n>`, `hgat_<user>_<n>`.
fn user_of(token: &str) -> Option<String> {
    token.split('_').nth(1).map(str::to_owned)
}

fn serve(mut stream: TcpStream, state: &Mutex<AccountMock>) {
    let Some((method, path, bearer, body)) = read_request(&mut stream) else {
        return;
    };
    let user = bearer.as_deref().and_then(user_of);
    match (method.as_str(), path.as_str()) {
        ("POST", "/api/v1/oauth/device") => {
            let origin = guard(state).origin.clone();
            respond(
                &mut stream,
                200,
                &serde_json::json!({
                    "device_code": "mock-device-code",
                    "user_code": "BCDF-GHJK",
                    "verification_uri": format!("{origin}/device"),
                    "expires_in": 600,
                    "interval": 1,
                }),
            );
        }
        ("POST", "/api/v1/oauth/token")
            if body["grant_type"] == "urn:ietf:params:oauth:grant-type:device_code" =>
        {
            let user = guard(state).device_user.clone();
            respond(
                &mut stream,
                200,
                &serde_json::json!({
                    "access_token": format!("hgat_{user}_d"),
                    "token_type": "Bearer",
                    "expires_in": 900,
                    "refresh_token": format!("hgrt_{user}_d"),
                }),
            );
        }
        ("POST", "/api/v1/oauth/token") => {
            let user = body["refresh_token"]
                .as_str()
                .and_then(user_of)
                .unwrap_or_default();
            let n = guard(state).tickets;
            respond(
                &mut stream,
                200,
                &serde_json::json!({
                    "access_token": format!("hgat_{user}_{n}"),
                    "token_type": "Bearer",
                    "expires_in": 900,
                    "refresh_token": format!("hgrt_{user}_{n}"),
                }),
            );
        }
        ("GET", "/api/v1/me") => {
            let user = user.unwrap_or_default();
            respond(
                &mut stream,
                200,
                &serde_json::json!({"id": user, "email": format!("{user}@example.test")}),
            );
        }
        ("GET", "/api/v1/projects") => {
            let mock = guard(state);
            let role = user.and_then(|u| mock.roles.get(&u).copied());
            let owner = mock
                .roles
                .iter()
                .find(|(_, role)| **role == "owner")
                .map(|(user, _)| user.clone());
            drop(mock);
            let projects: Vec<_> = role
                .map(|role| {
                    serde_json::json!({
                        "id": PROJECT,
                        "name": "Project",
                        "role": role,
                        "owner_id": owner,
                    })
                })
                .into_iter()
                .collect();
            respond(
                &mut stream,
                200,
                &serde_json::json!({ "projects": projects }),
            );
        }
        ("GET", "/api/v1/projects/p1/members") => {
            let mock = guard(state);
            if user.as_ref().is_some_and(|u| mock.roles.contains_key(u)) {
                let members: Vec<_> = mock
                    .roles
                    .iter()
                    .map(|(user, role)| serde_json::json!({"id": user, "role": role}))
                    .collect();
                drop(mock);
                respond(&mut stream, 200, &serde_json::json!({ "members": members }));
            } else {
                drop(mock);
                respond(&mut stream, 404, &serde_json::json!({"code": "not_found"}));
            }
        }
        ("POST", "/api/v1/relay-ticket") => {
            let mut mock = guard(state);
            let role = user.as_ref().and_then(|u| mock.roles.get(u).copied());
            match (user, role) {
                (Some(user), Some(role)) => {
                    mock.tickets += 1;
                    let ticket = format!("tk.{user}.{role}.{}", mock.tickets);
                    let url = mock.relay_url.clone();
                    drop(mock);
                    respond(
                        &mut stream,
                        200,
                        &serde_json::json!({"ticket": ticket, "expires_at": 1, "relay_url": url}),
                    );
                }
                _ => respond(&mut stream, 404, &serde_json::json!({"code": "not_found"})),
            }
        }
        _ => respond(&mut stream, 404, &serde_json::json!({})),
    }
}

// ------------------------------------------------------------------------------------------
// The relay
// ------------------------------------------------------------------------------------------

struct Conn {
    holder: Holder,
    out: mpsc::UnboundedSender<Message>,
}

struct RelayState {
    team: TeamId,
    stream: StreamId,
    log: EventLog<ServerMessage>,
    verifier: LogVerifier,
    entries: Vec<MemberLogEntry>,
    devices: BTreeMap<Holder, DeviceInfo>,
    /// (target, epoch, sender, data)
    wrapped: Vec<(Holder, Epoch, Holder, Ciphertext)>,
    epoch: Epoch,
    conns: BTreeMap<u64, Conn>,
    next_conn: u64,
    /// The next hellos answered with `err forbidden` (a stale ticket).
    refuse_hellos: u32,
    /// Every accepted hello: holder, its cursor, whether it got a resync.
    hellos: Vec<(Holder, Option<Cursor>, bool)>,
    renewals: u32,
    /// `key.rotate` frames received, admitted or not.
    rotates: u32,
    /// The newest presence per device, for devices that connect later.
    presence: BTreeMap<Holder, ServerMessage>,
    board: ClaimBoard,
    /// `claim.set` frames received.
    claim_sets: u32,
    /// Reservations, decided as the real relay decides them.
    book: ReservationBook,
    /// The note of the newest applied `task.reserve` per task, with its sender.
    notes: HashMap<KeyedHash, (Holder, Option<Sealed>)>,
    request_notes: HashMap<KeyedHash, Option<Sealed>>,
    /// The versions the relay speaks; it negotiates with each `hello` (`{1, 3}` unless a test
    /// plays an older relay).
    proto: ProtoRange,
    /// The version every accepted `hello` negotiated, in order.
    negotiated: Vec<u16>,
    /// `device.prove` frames that passed.
    proofs: u32,
    /// Kinds refused because the sender did not count as a device of the log, or came before
    /// the version that has them.
    refused: Vec<&'static str>,
}

/// What one connection negotiated and proved for the team (protocol version 3).
#[derive(Default)]
struct ConnProof {
    proto: u16,
    challenge: Option<Challenge>,
    proven: Option<PublicKey>,
}

fn now() -> UnixMillis {
    UnixMillis(
        u64::try_from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis(),
        )
        .unwrap(),
    )
}

#[derive(Clone)]
struct Relay {
    port: u16,
    state: Arc<Mutex<RelayState>>,
}

fn text(
    id: Option<hangar_team_protocol::ids::OpId>,
    seq: Option<u64>,
    team: &TeamId,
    message: ServerMessage,
) -> Message {
    let frame = ServerFrame {
        id,
        seq: seq.map(hangar_team_protocol::ids::Seq),
        team: Some(team.clone()),
        message,
    };
    Message::text(encode_server(&frame).unwrap())
}

fn ack(keys: Option<Vec<Sealed>>) -> ServerMessage {
    ServerMessage::Ack(Ack {
        blob: None,
        content: None,
        keys,
    })
}

fn err(code: ErrorCode) -> ServerMessage {
    ServerMessage::Err(ErrorBody {
        code,
        retry_after_ms: None,
        holder: None,
    })
}

impl RelayState {
    /// `key.rotated` carries only the receiving device's own wrapped key.
    fn for_holder(&self, message: &ServerMessage, holder: &Holder) -> ServerMessage {
        match message {
            ServerMessage::KeyRotated(rotated) => ServerMessage::KeyRotated(KeyRotated {
                epoch: rotated.epoch,
                wrapped: self
                    .wrapped
                    .iter()
                    .find(|w| w.0 == *holder && w.1 == rotated.epoch)
                    .map(|w| w.3.clone()),
            }),
            other => other.clone(),
        }
    }

    fn log_event(&mut self, message: ServerMessage) {
        let seq = self.log.push(message.clone());
        for conn in self.conns.values() {
            let own = self.for_holder(&message, &conn.holder);
            let _ = conn.out.send(text(None, Some(seq.0), &self.team, own));
        }
    }

    fn close(&self, holder: &Holder, code: u16) {
        for conn in self.conns.values().filter(|c| c.holder == *holder) {
            let _ = conn.out.send(Message::Close(Some(CloseFrame {
                code: CloseCode::from(code),
                reason: "".into(),
            })));
        }
    }

    fn store(&mut self, append: &MemberLogAppend, head: ChainHead, by: &Holder) {
        self.entries.push(MemberLogEntry {
            index: append.index,
            hash: head.hash,
            entry: append.entry.clone(),
            by: by.clone(),
            at: UnixMillis(1),
        });
        self.log_event(ServerMessage::MemberLogAppended(MemberLogAppended {
            index: head.index,
            hash: head.hash,
            by: by.clone(),
        }));
    }

    /// Live state (never logged) to the connections of everyone but `from`.
    fn others(&self, from: &Holder, message: &ServerMessage) {
        for conn in self.conns.values().filter(|c| c.holder != *from) {
            let _ = conn.out.send(text(None, None, &self.team, message.clone()));
        }
    }

    fn deliver(&self, notices: Vec<OverlapNotice>) {
        for notice in notices {
            let message = ServerMessage::ClaimOverlap(notice.overlap);
            for conn in self.conns.values().filter(|c| c.holder == notice.to.holder) {
                let _ = conn.out.send(text(None, None, &self.team, message.clone()));
            }
        }
    }

    /// A device's last connection closed: it is offline and its claims end.
    fn gone(&mut self, holder: &Holder) {
        let events = self.book.presence(holder, false, now());
        self.log_tasks(events);
        if self.conns.values().any(|c| c.holder == *holder) {
            return;
        }
        self.presence.remove(holder);
        let offline = ServerMessage::PresenceUpdate(PresenceUpdate {
            holder: holder.clone(),
            state: PresenceState::Offline,
            status: None,
            at: UnixMillis(2),
        });
        self.others(holder, &offline);
        let notices = self.board.clear_device(holder);
        self.deliver(notices);
    }

    fn reserved(
        &self,
        task: KeyedHash,
        hold: &hangar_team_protocol::reservation::Hold,
    ) -> ServerMessage {
        ServerMessage::TaskReserved(TaskReserved {
            task,
            holder: hold.holder.clone(),
            epoch: hold.epoch,
            since: hold.since,
            expires_at: hold.deadline(&Policy::default()),
            note: self
                .notes
                .get(&task)
                .filter(|(by, _)| *by == hold.holder)
                .and_then(|(_, note)| note.clone()),
        })
    }

    fn task_message(&self, task: KeyedHash, event: ReservationEvent) -> ServerMessage {
        match event {
            ReservationEvent::Reserved {
                holder,
                epoch,
                since,
                expires_at,
            } => ServerMessage::TaskReserved(TaskReserved {
                task,
                note: self
                    .notes
                    .get(&task)
                    .filter(|(by, _)| *by == holder)
                    .and_then(|(_, note)| note.clone()),
                holder,
                epoch,
                since,
                expires_at,
            }),
            ReservationEvent::Released { holder, reason } => {
                ServerMessage::TaskReleased(TaskReleased {
                    task,
                    holder,
                    reason,
                })
            }
            ReservationEvent::Expiring { holder, expires_at } => {
                ServerMessage::ReservationExpiring(ReservationExpiring {
                    task,
                    holder,
                    expires_at,
                })
            }
            ReservationEvent::Expired { holder } => {
                ServerMessage::ReservationExpired(ReservationExpired { task, holder })
            }
            ReservationEvent::ReleaseRequested { holder, requester } => {
                ServerMessage::TaskReleaseRequested(TaskReleaseRequested {
                    task,
                    holder,
                    requester: requester.member,
                    note: self.request_notes.get(&task).cloned().flatten(),
                })
            }
            ReservationEvent::ReleaseAnswered {
                holder,
                requester,
                accepted,
            } => ServerMessage::TaskReleaseAnswered(TaskReleaseAnswered {
                task,
                holder,
                requester: requester.member,
                accepted,
            }),
            ReservationEvent::ReleaseRequestEnded {
                holder,
                requester,
                reason,
            } => ServerMessage::TaskReleaseRequestEnded(TaskReleaseRequestEnded {
                task,
                holder,
                requester: requester.member,
                reason,
            }),
        }
    }

    fn log_tasks(&mut self, events: Vec<(KeyedHash, ReservationEvent)>) {
        for (task, event) in events {
            let message = self.task_message(task, event);
            self.log_event(message);
        }
    }

    /// Applies a reservation intent and answers it like the real relay: the time events and
    /// the intent's events in the log, `ack` or `err` (with the holder on a conflict).
    fn task_intent(&mut self, sender: &Holder, intent: Intent) -> ServerMessage {
        let applied = self.book.apply(sender, intent, now());
        let (events, rejection) = applied.into_events();
        self.log_tasks(events);
        match rejection {
            None => ack(None),
            Some(rejection) => ServerMessage::Err(ErrorBody {
                code: rejection.code(),
                retry_after_ms: rejection.retry_after_ms(now()),
                holder: rejection.holder().cloned(),
            }),
        }
    }

    /// The snapshot of the reservations after `resync_required`, as events without `seq`.
    fn task_snapshot(&self) -> Vec<ServerMessage> {
        let mut messages = Vec::new();
        for (task, entry) in self.book.iter() {
            match entry.state() {
                ReservationState::Held { hold } => messages.push(self.reserved(*task, hold)),
                ReservationState::Expiring { hold, .. } => {
                    messages.push(self.reserved(*task, hold));
                    if let Some(expires_at) = hold.deadline(&Policy::default()) {
                        messages.push(ServerMessage::ReservationExpiring(ReservationExpiring {
                            task: *task,
                            holder: hold.holder.clone(),
                            expires_at,
                        }));
                    }
                }
                ReservationState::ReleaseRequested { hold, request, .. } => {
                    messages.push(self.reserved(*task, hold));
                    messages.push(ServerMessage::TaskReleaseRequested(TaskReleaseRequested {
                        task: *task,
                        holder: hold.holder.clone(),
                        requester: request.requester.member.clone(),
                        note: self.request_notes.get(task).cloned().flatten(),
                    }));
                }
                ReservationState::Free | ReservationState::Expired { .. } => {}
            }
        }
        messages
    }

    fn removed(&mut self, holders: &[Holder]) {
        for holder in holders {
            self.devices.remove(holder);
            self.close(holder, hangar_team_protocol::close::CLOSE_REMOVED);
        }
    }
}

impl Relay {
    async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let team = TeamId::new(PROJECT).unwrap();
        let state = Arc::new(Mutex::new(RelayState {
            verifier: LogVerifier::new(team.clone()),
            team,
            stream: StreamId::new("stream-1").unwrap(),
            log: EventLog::new(StreamId::new("stream-1").unwrap(), 1000),
            entries: Vec::new(),
            devices: BTreeMap::new(),
            wrapped: Vec::new(),
            epoch: Epoch(0),
            conns: BTreeMap::new(),
            next_conn: 0,
            refuse_hellos: 0,
            hellos: Vec::new(),
            renewals: 0,
            rotates: 0,
            presence: BTreeMap::new(),
            board: ClaimBoard::new(),
            claim_sets: 0,
            book: ReservationBook::new(Policy::default(), Epoch(0)),
            notes: HashMap::new(),
            request_notes: HashMap::new(),
            // A relay of version 3 (proof of possession): it keeps no blob listing, so the app of
            // version 4 meets it on 3. Decisions (version 4) run against the engine's in-memory
            // relay in `team_engine.rs`.
            proto: ProtoRange::new(1, 3).unwrap(),
            negotiated: Vec::new(),
            proofs: 0,
            refused: Vec::new(),
        }));
        let shared = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let state = Arc::clone(&shared);
                tauri::async_runtime::spawn(async move { connection(stream, state).await });
            }
        });
        Self { port, state }
    }

    fn state(&self) -> MutexGuard<'_, RelayState> {
        guard(&self.state)
    }

    fn close(&self, member: &str, device: &str, code: u16) {
        let holder = Holder {
            member: MemberId::new(member).unwrap(),
            device: DeviceId::new(device).unwrap(),
        };
        self.state().close(&holder, code);
    }

    /// An event to everyone, in the event log, as the relay would send it.
    fn broadcast(&self, message: ServerMessage) {
        self.state().log_event(message);
    }

    /// The relay forgets the team: a new membership log can start under the same id.
    fn forget(&self) {
        let mut state = self.state();
        let team = state.team.clone();
        state.verifier = LogVerifier::new(team);
        state.entries.clear();
        state.devices.clear();
        state.wrapped.clear();
        state.epoch = Epoch(0);
    }
}

async fn connection(stream: tokio::net::TcpStream, state: Arc<Mutex<RelayState>>) {
    let Ok(socket) = tokio_tungstenite::accept_async(stream).await else {
        return;
    };
    let (mut sink, mut source) = socket.split();
    let (out, mut outgoing) = mpsc::unbounded_channel::<Message>();
    tauri::async_runtime::spawn(async move {
        while let Some(message) = outgoing.recv().await {
            let close = matches!(message, Message::Close(_));
            if sink.send(message).await.is_err() || close {
                break;
            }
        }
    });
    let id = {
        let mut state = guard(&state);
        state.next_conn += 1;
        state.next_conn
    };
    let mut bound: Option<(Holder, Role)> = None;
    let mut proof = ConnProof::default();
    while let Some(Ok(message)) = source.next().await {
        let Message::Text(body) = message else {
            if matches!(message, Message::Close(_)) {
                break;
            }
            continue;
        };
        let Ok(frame) = decode_client(body.as_str()) else {
            continue;
        };
        let mut state = guard(&state);
        handle(&mut state, id, &out, &mut bound, &mut proof, frame);
    }
    let mut state = guard(&state);
    if let Some(conn) = state.conns.remove(&id) {
        state.gone(&conn.holder);
    }
}

fn ticket_of(ticket: &str) -> Option<(String, Role)> {
    let mut parts = ticket.split('.');
    let _ = parts.next()?;
    let user = parts.next()?.to_owned();
    let role = match parts.next()? {
        "owner" => Role::Owner,
        "admin" => Role::Admin,
        _ => Role::Member,
    };
    Some((user, role))
}

fn handle(
    state: &mut RelayState,
    conn: u64,
    out: &mpsc::UnboundedSender<Message>,
    bound: &mut Option<(Holder, Role)>,
    proof: &mut ConnProof,
    frame: hangar_team_protocol::wire::ClientFrame,
) {
    let team = state.team.clone();
    let id = Some(frame.id.clone());
    let reply = |message: ServerMessage| {
        let _ = out.send(text(id.clone(), None, &team, message));
    };
    if let ClientMessage::Hello(hello) = &frame.message {
        if state.refuse_hellos > 0 {
            state.refuse_hellos -= 1;
            reply(err(ErrorCode::Forbidden));
            return;
        }
        let Some((user, role)) = ticket_of(hello.ticket.as_str()) else {
            reply(err(ErrorCode::Forbidden));
            return;
        };
        let Some(proto) = hello.proto.negotiate(state.proto) else {
            reply(err(ErrorCode::OutdatedClient));
            return;
        };
        state.negotiated.push(proto);
        let holder = Holder {
            member: MemberId::new(user).unwrap(),
            device: hello.device.clone(),
        };
        *bound = Some((holder.clone(), role));
        // A new challenge with every welcome; the connection starts unproven.
        let challenge = (proto >= 3).then(|| {
            let mut bytes = [0u8; 32];
            OsEntropy.fill(&mut bytes).unwrap();
            Challenge::from_bytes(bytes)
        });
        *proof = ConnProof {
            proto,
            challenge,
            proven: None,
        };
        state.conns.insert(
            conn,
            Conn {
                holder: holder.clone(),
                out: out.clone(),
            },
        );
        let welcome = ServerMessage::Welcome(Welcome {
            proto,
            stream: state.stream.clone(),
            head: state.log.head(),
            member: holder.member.clone(),
            epoch: state.epoch,
            challenge,
        });
        let replay: Result<Vec<(u64, ServerMessage)>, _> =
            match state.log.replay(hello.last_seq.as_ref()) {
                Replay::Events(events) => Ok(events
                    .into_iter()
                    .map(|(seq, event)| (seq.0, state.for_holder(event, &holder)))
                    .collect()),
                Replay::Resync(reason) => Err(reason),
            };
        // The others' presence, as the relay sends it to every new connection.
        let presence: Vec<ServerMessage> = state
            .presence
            .iter()
            .filter(|(from, _)| **from != holder)
            .map(|(_, update)| update.clone())
            .collect();
        match replay {
            Ok(events) => {
                state
                    .hellos
                    .push((holder.clone(), hello.last_seq.clone(), false));
                reply(welcome);
                for (seq, event) in events {
                    let _ = out.send(text(None, Some(seq), &team, event));
                }
                for update in presence {
                    let _ = out.send(text(None, None, &team, update));
                }
            }
            Err(reason) => {
                state
                    .hellos
                    .push((holder.clone(), hello.last_seq.clone(), true));
                reply(ServerMessage::ResyncRequired(ResyncRequired {
                    stream: state.stream.clone(),
                    head: state.log.head(),
                    reason,
                }));
                for message in state.task_snapshot() {
                    let _ = out.send(text(None, None, &team, message));
                }
                reply(welcome);
                for update in presence {
                    let _ = out.send(text(None, None, &team, update));
                }
            }
        }
        let events = state.book.presence(&holder, true, now());
        state.log_tasks(events);
        return;
    }
    if matches!(frame.message, ClientMessage::Ping) {
        reply(ack(None));
        return;
    }
    let Some((sender, role)) = bound.clone() else {
        reply(err(ErrorCode::BadRequest));
        return;
    };
    // As the relay of version 3: a kind newer than the connection's version is `badRequest`,
    // and a device that does not count as a device of the log (`check_restricted`) may only
    // register, prove itself and read.
    if frame.message.since() > proof.proto {
        state.refused.push(frame.message.kind());
        reply(err(ErrorCode::BadRequest));
        return;
    }
    let possession = Possession::of_connection(proof.proto, proof.proven.as_ref());
    if check_restricted(state.verifier.state(), &sender, possession, &frame.message).is_err() {
        state.refused.push(frame.message.kind());
        reply(err(ErrorCode::Forbidden));
        return;
    }
    match frame.message {
        ClientMessage::DeviceProve(prove) => {
            let checked = proof.challenge.as_ref().and_then(|challenge| {
                verify_connection_proof(&state.team, &sender, proof.proto, challenge, &prove).ok()
            });
            match checked {
                Some(key) => {
                    state.proofs += 1;
                    proof.proven = Some(key);
                    reply(ack(None));
                }
                None => reply(err(ErrorCode::Forbidden)),
            }
        }
        ClientMessage::TicketRenew(_) => {
            state.renewals += 1;
            reply(ack(None));
        }
        ClientMessage::DeviceKeys(keys) => {
            state.devices.insert(
                sender.clone(),
                DeviceInfo {
                    holder: sender.clone(),
                    sign: keys.sign,
                    kem: keys.kem,
                    proof: keys.proof,
                    at: UnixMillis(1),
                },
            );
            reply(ack(None));
        }
        ClientMessage::DevicesGet => reply(ServerMessage::Devices(DeviceList {
            devices: state.devices.values().cloned().collect(),
        })),
        ClientMessage::MemberLogGet(get) => {
            let entries: Vec<_> = state
                .entries
                .iter()
                .filter(|e| e.index > get.after)
                .cloned()
                .collect();
            reply(ServerMessage::MemberLogEntries(MemberLogEntries::page(
                entries,
            )));
        }
        ClientMessage::MemberLogAppend(append) => {
            let devices = state.devices.clone();
            let registered = |holder: &Holder| {
                devices.get(holder).map(|d| DevicePublicKeys {
                    sign: d.sign,
                    kem: d.kem,
                })
            };
            let admitted = hangar_team_crypto::relay::check_registered_keys(&append, registered)
                .and_then(|()| state.verifier.admit(&append, &sender, role));
            match admitted {
                Ok(admitted) => {
                    reply(ack(None));
                    state.store(&append, admitted.head, &sender);
                    if let Some(first) = admitted.removed.first() {
                        let member = first.member.clone();
                        state.log_event(ServerMessage::MemberRemoved(MemberRemoved { member }));
                        state.removed(&admitted.removed);
                    }
                }
                Err(error) => reply(err(error.code())),
            }
        }
        ClientMessage::KeyRotate(rotate) => {
            state.rotates += 1;
            let checked = hangar_team_protocol::e2e::check_rotate(role, state.epoch, &rotate)
                .map_err(|e| e.code())
                .and_then(|()| {
                    state
                        .verifier
                        .admit_rotation(&rotate, &sender, role)
                        .map_err(|e| e.code())
                });
            match checked {
                Ok(admitted) => {
                    for wrapped in &rotate.wrapped {
                        state.wrapped.push((
                            wrapped.holder.clone(),
                            rotate.epoch,
                            sender.clone(),
                            wrapped.data.clone(),
                        ));
                    }
                    state.epoch = rotate.epoch;
                    let events = state.book.rotate(rotate.epoch, now()).unwrap_or_default();
                    state.log_tasks(events);
                    reply(ack(None));
                    state.store(&rotate.log, admitted.head, &sender);
                    state.log_event(ServerMessage::KeyRotated(KeyRotated {
                        epoch: rotate.epoch,
                        wrapped: None,
                    }));
                }
                Err(code) => reply(err(code)),
            }
        }
        ClientMessage::KeyWrap(wrap) => {
            if wrap.epoch != state.epoch {
                reply(err(ErrorCode::StaleEpoch));
                return;
            }
            let from: Vec<Holder> = state
                .wrapped
                .iter()
                .filter(|w| w.0 == wrap.wrapped.holder && w.1 == wrap.epoch)
                .map(|w| w.2.clone())
                .collect();
            let Some(verified) = state.verifier.state() else {
                reply(err(ErrorCode::BadRequest));
                return;
            };
            match hangar_team_crypto::relay::check_wrap(verified, role, &sender, &wrap, &from) {
                Ok(()) => {
                    let target = wrap.wrapped.holder.clone();
                    state
                        .wrapped
                        .push((target.clone(), wrap.epoch, sender, wrap.wrapped.data));
                    reply(ack(None));
                    let note = ServerMessage::KeyWrapped(KeyWrapped {
                        epoch: wrap.epoch,
                        holder: target.clone(),
                    });
                    for conn in state.conns.values().filter(|c| c.holder == target) {
                        let _ = conn.out.send(text(None, None, &team, note.clone()));
                    }
                }
                Err(error) => reply(err(error.code())),
            }
        }
        ClientMessage::KeyGet(get) => {
            let keys: Vec<Sealed> = state
                .wrapped
                .iter()
                .filter(|w| w.0 == sender && w.1 == get.epoch)
                .map(|w| Sealed {
                    epoch: get.epoch,
                    data: w.3.clone(),
                })
                .collect();
            if keys.is_empty() {
                reply(err(ErrorCode::NotFound));
            } else {
                reply(ack(Some(keys)));
            }
        }
        ClientMessage::DeviceRemove(remove) => {
            match state.verifier.admit_device_remove(&remove, &sender, role) {
                Ok(admitted) => {
                    reply(ack(None));
                    state.store(&remove.log, admitted.head, &sender);
                    state.log_event(ServerMessage::DeviceRemoved(DeviceRemoved {
                        holder: remove.holder.clone(),
                    }));
                    state.removed(&admitted.removed);
                }
                Err(error) => reply(err(error.code())),
            }
        }
        ClientMessage::PresenceSet(set) => {
            reply(ack(None));
            let update = ServerMessage::PresenceUpdate(PresenceUpdate {
                holder: sender.clone(),
                state: set.state,
                status: set.status,
                at: UnixMillis(1),
            });
            state.others(&sender, &update);
            state.presence.insert(sender, update);
        }
        ClientMessage::ClaimSet(set) => {
            state.claim_sets += 1;
            reply(ack(None));
            let notices = state.board.set(
                SessionRef {
                    holder: sender,
                    session: set.session,
                },
                SessionClaims {
                    repo: set.repo,
                    epoch: set.epoch,
                    files: set.files,
                    detail: set.detail,
                },
            );
            state.deliver(notices);
        }
        ClientMessage::ClaimClear(clear) => {
            reply(ack(None));
            let notices = state.board.clear(&SessionRef {
                holder: sender,
                session: clear.session,
            });
            state.deliver(notices);
        }
        ClientMessage::TaskReserve(reserve) => {
            let before = state
                .notes
                .insert(reserve.task, (sender.clone(), reserve.note.clone()));
            let intent = Intent::Reserve {
                task: reserve.task,
                epoch: reserve.epoch,
                prev: reserve.prev,
            };
            let answer = state.task_intent(&sender, intent);
            if matches!(answer, ServerMessage::Err(_)) {
                match before {
                    Some(before) => state.notes.insert(reserve.task, before),
                    None => state.notes.remove(&reserve.task),
                };
            }
            reply(answer);
        }
        ClientMessage::TaskRelease(task) => {
            reply(state.task_intent(&sender, Intent::Release { task: task.task }));
        }
        ClientMessage::Heartbeat(beat) => {
            reply(state.task_intent(&sender, Intent::Heartbeat { tasks: beat.tasks }));
        }
        ClientMessage::TaskReleaseRequest(request) => {
            let before = state.request_notes.insert(request.task, request.note);
            let answer = state.task_intent(&sender, Intent::RequestRelease { task: request.task });
            if matches!(answer, ServerMessage::Err(_)) {
                match before {
                    Some(before) => state.request_notes.insert(request.task, before),
                    None => state.request_notes.remove(&request.task),
                };
            }
            reply(answer);
        }
        ClientMessage::TaskReleaseWithdraw(task) => {
            reply(state.task_intent(&sender, Intent::WithdrawRelease { task: task.task }));
        }
        ClientMessage::TaskReleaseAnswer(answer) => {
            reply(state.task_intent(
                &sender,
                Intent::AnswerRelease {
                    task: answer.task,
                    requester: answer.requester,
                    accept: answer.accept,
                },
            ));
        }
        _ => reply(ack(None)),
    }
}

// ------------------------------------------------------------------------------------------
// Devices: an account and a team service each, with their own keychains and folders
// ------------------------------------------------------------------------------------------

struct Device {
    team: TeamService,
    account: AccountService,
    keychain: Arc<MemoryStore>,
    dir: Arc<TempDir>,
    base: String,
    snapshots: Arc<Mutex<Vec<TeamSnapshot>>>,
}

fn timing() -> Timing {
    Timing {
        renew_every: Duration::from_millis(300),
        max_age: Duration::from_secs(120),
        ping_every: Duration::from_secs(1),
        silence: Duration::from_secs(10),
        devices_every: Duration::from_millis(100),
        connect_timeout: Duration::from_secs(5),
        backoff_unit: Duration::from_millis(20),
        stable_after: Duration::from_secs(30),
        lock_retry: Duration::from_millis(50),
        website_every: Duration::from_millis(200),
        members_every: Duration::from_secs(600),
    }
}

impl Device {
    fn new(website: &Website, user: &str, name: &str) -> Self {
        Self::with(
            website,
            user,
            Arc::new(MemoryStore::default()),
            Arc::new(TempDir::new(name)),
        )
    }

    /// A second Hangar window of the same build on the same computer: same keychain, folders.
    fn twin(&self, website: &Website, user: &str) -> Self {
        Self::with(
            website,
            user,
            Arc::clone(&self.keychain),
            Arc::clone(&self.dir),
        )
    }

    fn with(website: &Website, user: &str, keychain: Arc<MemoryStore>, dir: Arc<TempDir>) -> Self {
        let accounts = Arc::new(MemoryStore::default());
        accounts
            .set(website.base().as_str(), &format!("hgrt_{user}_0"))
            .unwrap();
        let account = AccountService::new(
            website.base(),
            accounts,
            Arc::new(|_: &reqwest::Url| Ok(())),
            Arc::new(|_: &AccountView| {}),
            AccountOptions {
                unit: Duration::from_millis(10),
                ..AccountOptions::default()
            },
        );
        let snapshots = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&snapshots);
        let team = TeamService::new(
            account.clone(),
            Arc::clone(&keychain) as Arc<dyn SecretStore>,
            Arc::new(move |snapshot: &TeamSnapshot| guard(&seen).push(snapshot.clone())),
            Options {
                config_dir: Some(dir.0.join("config")),
                state_dir: Some(dir.0.join("local")),
                timing: timing(),
                ..Options::default()
            },
        );
        Self {
            team,
            account,
            keychain,
            dir,
            base: website.base().as_str().to_owned(),
            snapshots,
        }
    }

    fn key(&self) -> String {
        team::team_key(&self.base, PROJECT)
    }

    /// The projects this build shares, as `team.json` says.
    fn enabled(&self) -> Vec<String> {
        TeamConfig::load(&self.dir.0.join("config"))
            .unwrap()
            .enabled_for(team::KEYCHAIN_SERVICE, &self.base)
            .to_vec()
    }

    fn state_file(&self) -> PathBuf {
        team::LocalState::path(
            &self.dir.0.join("local"),
            team::KEYCHAIN_SERVICE,
            &self.key(),
        )
    }

    async fn attention(&self, reason: team::AttentionReason) {
        let want = TeamStatus::NeedsAttention { reason };
        self.until(&format!("{want:?}"), |s| *s == want).await;
    }

    fn keys(&self) -> Option<StoredKeys> {
        self.keychain
            .value(&team::keys_account(&self.key()))
            .and_then(|text| StoredKeys::decode(&text))
    }

    fn has_device(&self) -> bool {
        self.keychain
            .value(&team::device_account(&self.key()))
            .is_some()
    }

    fn status(&self) -> TeamStatus {
        self.team.status(PROJECT)
    }

    async fn until(&self, what: &str, test: impl Fn(&TeamStatus) -> bool) -> TeamStatus {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let status = self.status();
            if test(&status) {
                return status;
            }
            assert!(Instant::now() < deadline, "{what}: still {status:?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Waits for the connection; a device another one admitted asks the person first, who
    /// compares the safety numbers and confirms (checked on its own in the first test).
    async fn connected(&self, epoch: u32, members: usize, devices: usize) {
        let want = TeamStatus::Connected {
            epoch,
            members,
            devices,
        };
        let status = self
            .until(&format!("{want:?}"), |s| {
                *s == want || matches!(s, TeamStatus::ConfirmAdmission { .. })
            })
            .await;
        if let TeamStatus::ConfirmAdmission {
            log_index,
            safety_number,
            ..
        } = status
        {
            self.team
                .confirm_admission(PROJECT, log_index, safety_number)
                .await
                .unwrap();
            self.until(&format!("{want:?}"), |s| *s == want).await;
        }
    }

    async fn waiting(&self) -> Vec<String> {
        match self
            .until("waiting for confirmation", |s| {
                matches!(s, TeamStatus::WaitingForConfirmation { .. })
            })
            .await
        {
            TeamStatus::WaitingForConfirmation { safety_number } => safety_number,
            _ => unreachable!(),
        }
    }

    async fn pending(&self, count: usize) -> Vec<hangar_lib::team::PendingConfirmation> {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let pending = self.team.pending();
            if pending.len() == count {
                return pending;
            }
            assert!(Instant::now() < deadline, "pending: {pending:?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

async fn until(what: &str, test: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !test() {
        assert!(Instant::now() < deadline, "{what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn run<F: std::future::Future<Output = ()>>(future: F) {
    tauri::async_runtime::block_on(future);
}

// ------------------------------------------------------------------------------------------
// Tests
// ------------------------------------------------------------------------------------------

#[test]
fn owner_creates_the_team_devices_and_members_join_and_a_removal_rotates() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        {
            let mut mock = guard(&website.state);
            mock.roles.insert("alice".to_owned(), "owner");
            mock.roles.insert("bob".to_owned(), "member");
        }
        // The owner turns sharing on: team and first epoch.
        let a1 = Device::new(&website, "alice", "a1");
        assert_eq!(a1.status(), TeamStatus::Off);
        let started = a1.team.enable(PROJECT).await.unwrap();
        assert!(
            matches!(started, TeamStatus::Connecting { .. }),
            "{started:?}"
        );
        a1.connected(1, 1, 1).await;
        assert!(a1.has_device());
        let a1_keys = a1.keys().unwrap();
        assert!(a1_keys.epochs.contains_key(&Epoch(1)));
        assert_eq!(a1_keys.head.map(|h| h.index), Some(2));
        assert_eq!(a1.enabled(), [PROJECT.to_owned()]);
        assert!(guard(&a1.snapshots).iter().any(|s| s
            .teams
            .iter()
            .any(|t| matches!(t.status, TeamStatus::Connected { .. }))));

        // Alice's second device waits; the first shows the same safety number and endorses it.
        let a2 = Device::new(&website, "alice", "a2");
        a2.team.enable(PROJECT).await.unwrap();
        let shown = a2.waiting().await;
        let pending = a1.pending(1).await;
        assert_eq!(pending[0].kind, PendingKind::OwnDevice);
        assert_eq!(pending[0].member, "alice");
        assert_eq!(pending[0].safety_number, shown);
        a1.team.confirm(&pending[0].id).await.unwrap();
        // Before it shares anything, the new device shows who admitted it: the person compares
        // the admitting device's safety number and the log's with that device.
        let admission = a2
            .until("the admission to confirm", |s| {
                matches!(s, TeamStatus::ConfirmAdmission { .. })
            })
            .await;
        let TeamStatus::ConfirmAdmission {
            member,
            device,
            safety_number,
            log_index,
            log_safety_number,
        } = admission
        else {
            unreachable!()
        };
        assert!(a2.keys().is_some_and(|k| !k.admitted));
        // The first device shows its own endorsement once its view has caught up with the log;
        // the person compares both screens at the same log entry.
        until(
            "the first device's view of the admission's log entry",
            || activity(&a1).is_some_and(|a| a.log.is_some_and(|log| log.index == log_index)),
        )
        .await;
        let first = activity(&a1).unwrap();
        let this = first.devices.iter().find(|d| d.this).unwrap();
        assert_eq!(
            (member.as_str(), device.as_str()),
            ("alice", this.device.as_str())
        );
        assert_eq!(
            this.safety_number, safety_number,
            "the same number on both screens"
        );
        let log = first.log.unwrap();
        assert_eq!(
            (log.index, log.safety_number),
            (log_index, log_safety_number)
        );
        a2.team
            .confirm_admission(PROJECT, log_index, safety_number)
            .await
            .unwrap();
        a2.connected(1, 1, 2).await;
        assert!(
            a2.keys().is_some_and(|k| k.admitted),
            "stored with the head"
        );
        assert_eq!(
            a2.keys().unwrap().epochs.get(&Epoch(1)),
            a1.keys().unwrap().epochs.get(&Epoch(1)),
            "the second device holds the same epoch secret"
        );

        // Bob, a new member, is added by the owner.
        let b1 = Device::new(&website, "bob", "b1");
        b1.team.enable(PROJECT).await.unwrap();
        b1.waiting().await;
        let pending = a1.pending(1).await;
        assert_eq!(pending[0].kind, PendingKind::NewMember);
        assert_eq!(pending[0].member, "bob");
        // An unknown request is refused.
        assert!(a1.team.confirm("unknown").await.is_err());
        a1.team.confirm(&pending[0].id).await.unwrap();
        b1.connected(1, 2, 3).await;
        a1.connected(1, 2, 3).await;
        // Protocol version 3 all the way: every connection proved possession of its device's
        // key, so the relay, which restricts unproven and unlisted devices, refused nothing
        // (newcomers waiting for their admission only register and read).
        {
            let state = relay.state();
            assert!(state.refused.is_empty(), "{:?}", state.refused);
            assert!(
                state.negotiated.iter().all(|&v| v == 3),
                "{:?}",
                state.negotiated
            );
            assert!(state.proofs >= 3, "{}", state.proofs);
            assert_eq!(state.proofs as usize, state.negotiated.len());
        }

        // Bob is removed on the website and the relay says so: the owner's device reads the
        // website's member list, removes bob from the log and rotates; bob's device sees the
        // removal confirmed by the website, wipes his keys and stops sharing.
        guard(&website.state).roles.remove("bob");
        relay.broadcast(ServerMessage::MemberRemoved(MemberRemoved {
            member: MemberId::new("bob").unwrap(),
        }));
        b1.until("bob removed", |s| *s == TeamStatus::Removed).await;
        a1.connected(2, 1, 2).await;
        a2.connected(2, 1, 2).await;
        assert_eq!(
            a2.keys().unwrap().epochs.get(&Epoch(2)),
            a1.keys().unwrap().epochs.get(&Epoch(2))
        );
        until("bob's keys wiped", || !b1.has_device()).await;
        assert!(b1.keys().is_none());
        assert!(b1.enabled().is_empty(), "sharing turned off with the keys");

        // Turning sharing off closes the connection and keeps the device.
        assert_eq!(a2.team.disable(PROJECT).await.unwrap(), TeamStatus::Off);
        assert_eq!(a2.status(), TeamStatus::Off);
        assert!(a2.has_device());
        a1.team.shutdown();
    });
}

/// A relay of protocol version 2 (released before the proof of possession) meets this app on
/// version 2: no challenge, no `device.prove`, no version 3 kind, and the team forms as before,
/// also with the relay's rule for devices the log does not list, which applies on every version.
#[test]
fn a_relay_of_version_two_is_served_without_the_proof() {
    run(async {
        let relay = Relay::start().await;
        relay.state().proto = ProtoRange::new(1, 2).unwrap();
        let website = Website::start(relay.port);
        {
            let mut mock = guard(&website.state);
            mock.roles.insert("alice".to_owned(), "owner");
            mock.roles.insert("bob".to_owned(), "member");
        }
        let a1 = Device::new(&website, "alice", "v2a");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        let b1 = Device::new(&website, "bob", "v2b");
        b1.team.enable(PROJECT).await.unwrap();
        b1.waiting().await;
        let pending = a1.pending(1).await;
        a1.team.confirm(&pending[0].id).await.unwrap();
        b1.connected(1, 2, 2).await;
        {
            let state = relay.state();
            assert!(state.refused.is_empty(), "{:?}", state.refused);
            assert!(
                state.negotiated.iter().all(|&v| v == 2),
                "{:?}",
                state.negotiated
            );
            assert_eq!(state.proofs, 0);
        }
        a1.team.shutdown();
        b1.team.shutdown();
    });
}

#[test]
fn reconnects_resume_renew_and_follow_the_close_codes() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "r1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        let device = guard(&relay.state).hellos[0].0.device.as_str().to_owned();
        // Tickets are renewed on the live connection.
        until("ticket renewed", || relay.state().renewals >= 1).await;

        // A dropped connection reconnects with a fresh ticket and resumes from its cursor.
        let hellos = relay.state().hellos.len();
        let head = relay.state().log.head();
        relay.close("alice", &device, 1001);
        until("reconnected", || relay.state().hellos.len() > hellos).await;
        {
            let state = relay.state();
            let (_, cursor, resynced) = state.hellos.last().unwrap();
            assert_eq!(cursor.as_ref().map(|c| c.seq), Some(head));
            assert!(!resynced, "resumed without a snapshot");
        }
        a1.connected(1, 1, 1).await;

        // A stale ticket on hello: a fresh ticket, one retry, connected again.
        let tickets = website.tickets();
        let hellos = relay.state().hellos.len();
        relay.state().refuse_hellos = 1;
        relay.close("alice", &device, 1011);
        until("retried after forbidden", || {
            relay.state().hellos.len() > hellos
        })
        .await;
        assert!(website.tickets() >= tickets + 2);
        a1.connected(1, 1, 1).await;

        // 4401: role changed, a fresh ticket at once.
        let hellos = relay.state().hellos.len();
        relay.close("alice", &device, 4401);
        until("reconnected after 4401", || {
            relay.state().hellos.len() > hellos
        })
        .await;
        a1.connected(1, 1, 1).await;

        // 4403: removed, no reconnect; the device keeps its keys.
        relay.close("alice", &device, 4403);
        a1.until("removed", |s| *s == TeamStatus::Removed).await;
        let hellos = relay.state().hellos.len();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(
            relay.state().hellos.len(),
            hellos,
            "no reconnect after 4403"
        );
        assert!(a1.has_device());

        // Turned off and on again it connects. A 4404 for a project the website still lists is
        // the relay's word alone: nothing is deleted.
        a1.team.disable(PROJECT).await.unwrap();
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        relay.close("alice", &device, 4404);
        a1.attention(team::AttentionReason::Refused).await;
        assert!(a1.has_device());
        assert_eq!(a1.enabled(), [PROJECT.to_owned()]);

        // Deleted on the website too: the team's local state goes and sharing turns off.
        a1.team.disable(PROJECT).await.unwrap();
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        guard(&website.state).roles.remove("alice");
        relay.close("alice", &device, 4404);
        a1.until("deleted", |s| *s == TeamStatus::ProjectDeleted)
            .await;
        until("local state dropped", || !a1.has_device()).await;
        assert!(a1.enabled().is_empty());
    });
}

#[test]
fn an_unreadable_keys_entry_stops_instead_of_forgetting_the_verified_history() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "k1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        a1.team.disable(PROJECT).await.unwrap();

        // Starting over would drop the verified log head; the team stops for the person instead.
        a1.keychain
            .set(&team::keys_account(&a1.key()), "garbage")
            .unwrap();
        a1.team.enable(PROJECT).await.unwrap();
        a1.until("keychain attention", |s| {
            *s == TeamStatus::NeedsAttention {
                reason: team::AttentionReason::Keychain,
            }
        })
        .await;
        assert!(a1.has_device(), "the device identity stays");
        assert_eq!(
            a1.keychain.value(&team::keys_account(&a1.key())).as_deref(),
            Some("garbage"),
            "the entry is left for the person to look at"
        );
        a1.team.shutdown();
    });
}

#[test]
fn an_unreadable_device_entry_stops_and_is_never_overwritten() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "d1");
        a1.keychain
            .set(&team::device_account(&a1.key()), "garbage")
            .unwrap();
        a1.team.enable(PROJECT).await.unwrap();
        a1.until("keychain attention", |s| {
            *s == TeamStatus::NeedsAttention {
                reason: team::AttentionReason::Keychain,
            }
        })
        .await;
        assert_eq!(
            a1.keychain
                .value(&team::device_account(&a1.key()))
                .as_deref(),
            Some("garbage"),
            "the device entry is not replaced by a new identity"
        );
        assert!(relay.state().hellos.is_empty(), "no device registered");
        a1.team.shutdown();
    });
}

#[test]
fn relay_events_without_a_log_entry_or_the_website_wipe_nothing() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "e1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        let holder = relay.state().hellos[0].0.clone();
        let hellos = relay.state().hellos.len();
        // The relay claims a removal and a lower role; neither the log nor the website agrees.
        relay.broadcast(ServerMessage::DeviceRemoved(DeviceRemoved {
            holder: holder.clone(),
        }));
        relay.broadcast(ServerMessage::MemberRemoved(MemberRemoved {
            member: holder.member.clone(),
        }));
        relay.broadcast(ServerMessage::MemberRoleChanged(MemberRoleChanged {
            member: holder.member.clone(),
            role: Role::Member,
        }));
        tokio::time::sleep(Duration::from_millis(500)).await;
        a1.connected(1, 1, 1).await;
        assert!(a1.has_device());
        assert!(a1.keys().unwrap().epochs.contains_key(&Epoch(1)));
        assert_eq!(a1.enabled(), [PROJECT.to_owned()]);
        assert_eq!(relay.state().hellos.len(), hellos, "no reconnect either");
        a1.team.shutdown();
    });
}

#[test]
fn a_sign_in_restarts_signed_out_teams_and_a_server_change_stops_the_old_ones() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "s1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;

        // Signed out: the connection closes at once, not only at the next ticket renewal.
        a1.account.sign_out().await.unwrap();
        assert_eq!(
            a1.status(),
            TeamStatus::NeedsAttention {
                reason: team::AttentionReason::SignedOut
            }
        );
        until("the signed out connection closed", || {
            relay.state().conns.is_empty()
        })
        .await;
        // Signed in again (device flow): the team connects on its own.
        guard(&website.state).device_user = "alice".to_owned();
        a1.account.sign_in().await.unwrap();
        a1.connected(1, 1, 1).await;

        // Another server: the old server's connection closes.
        let other_relay = Relay::start().await;
        let other = Website::start(other_relay.port);
        a1.account
            .set_base_url(Some(other.base().as_str().to_owned()))
            .await
            .unwrap();
        until("the old connection closed", || {
            relay.state().conns.is_empty()
        })
        .await;
        assert_eq!(a1.team.status(PROJECT), TeamStatus::Off);
        assert!(a1.team.snapshot().teams.is_empty());
        a1.team.shutdown();
    });
}

#[test]
fn a_second_window_waits_while_the_first_runs_the_team() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let first = Device::new(&website, "alice", "w1");
        first.team.enable(PROJECT).await.unwrap();
        first.connected(1, 1, 1).await;
        let hellos = relay.state().hellos.len();

        let second = first.twin(&website, "alice");
        second.team.enable(PROJECT).await.unwrap();
        second.attention(team::AttentionReason::OtherInstance).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            relay.state().hellos.len(),
            hellos,
            "only one window connects"
        );

        // The first window turns sharing off: the second takes over with the same device.
        first.team.disable(PROJECT).await.unwrap();
        second.connected(1, 1, 1).await;
        {
            let state = relay.state();
            assert_eq!(state.hellos.last().unwrap().0, state.hellos[0].0);
        }
        second.team.shutdown();
    });
}

/// The clone of the shared repository on each test device (its git common folder key).
const FOLDER: &str = "c:/src/shop/.git";
/// Another clone of the same repository (a private fork, say) on the same device.
const FORK: &str = "c:/src/shop-fork/.git";

/// One running session of this device in the repository `root`, changing `files`.
fn local(id: u64, agent: &str, root: &str, files: &[(&str, u32, u32)]) -> LocalSession {
    local_in(id, agent, root, FOLDER, files)
}

fn local_in(
    id: u64,
    agent: &str,
    root: &str,
    folder: &str,
    files: &[(&str, u32, u32)],
) -> LocalSession {
    LocalSession {
        id,
        agent: agent.to_owned(),
        title: format!("{agent} at work"),
        state: SessionState::Working,
        repo: root.to_owned(),
        folder: folder.to_owned(),
        repo_name: "shop".to_owned(),
        base: Some("b".repeat(40)),
        claims: files
            .iter()
            .map(|&(path, start, end)| Claim {
                path: path.to_owned(),
                kind: ChangeKind::Modified,
                whole_file: false,
                ranges: vec![LineRange { start, end }],
                area: path.split_once('/').map(|(area, _)| area.to_owned()),
            })
            .collect(),
        truncated: false,
    }
}

#[test]
fn teammates_see_each_others_sessions_and_a_shared_file_down_to_the_lines() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        {
            let mut mock = guard(&website.state);
            mock.roles.insert("alice".to_owned(), "owner");
            mock.roles.insert("bob".to_owned(), "member");
        }
        let a1 = Device::new(&website, "alice", "p-a1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        let b1 = Device::new(&website, "bob", "p-b1");
        b1.team.enable(PROJECT).await.unwrap();
        b1.waiting().await;
        let pending = a1.pending(1).await;
        a1.team.confirm(&pending[0].id).await.unwrap();
        b1.connected(1, 2, 2).await;

        let root = "a".repeat(40);
        a1.team.set_local(vec![
            local(1, "Claude Code", &root, &[("src/auth.rs", 10, 12)]),
            // A fork with the same root commit in another folder: never shared by the link
            // of the first folder.
            local_in(2, "Aider", &root, FORK, &[("src/private.rs", 1, 2)]),
        ]);
        b1.team.set_local(vec![local(
            5,
            "Codex",
            &root,
            &[("src/Auth.rs", 14, 15), ("docs/notes.md", 1, 1)],
        )]);
        // The repository is not linked yet: each device is present, but shares no session.
        until("bob sees alice", || {
            b1.team
                .snapshot()
                .teams
                .first()
                .is_some_and(|t| t.activity.peers.len() == 1)
        })
        .await;
        assert!(b1.team.snapshot().teams[0].activity.peers[0]
            .sessions
            .is_empty());
        assert_eq!(relay.state().claim_sets, 0, "no claims before linking");
        assert_eq!(b1.team.snapshot().repos[0].root, root);
        assert_eq!(b1.team.snapshot().repos[0].folder, FOLDER);
        assert_eq!(a1.team.snapshot().repos.len(), 2, "each folder is a choice");
        // Only a project with sharing on can be linked, and only with a valid project id.
        assert!(matches!(
            a1.team.link_repo("other", &root, FOLDER, true),
            Err(TeamError::UnknownProject)
        ));
        assert!(matches!(
            a1.team.link_repo(&"x".repeat(500), &root, FOLDER, true),
            Err(TeamError::UnknownProject)
        ));

        // Both link it: presence lists the sessions, the relay matches the file by its keyed
        // hash and each side refines the overlap to the lines with the other's sealed detail.
        a1.team.link_repo(PROJECT, &root, FOLDER, true).unwrap();
        b1.team.link_repo(PROJECT, &root, FOLDER, true).unwrap();
        until("bob sees alice's session", || {
            b1.team.snapshot().teams[0].activity.peers[0]
                .sessions
                .iter()
                .any(|s| s.agent == "Claude Code" && s.files == ["src/auth.rs"])
        })
        .await;
        until("alice sees the overlapping lines", || {
            a1.team.snapshot().teams[0]
                .activity
                .overlaps
                .iter()
                .any(|o| {
                    o.session_id == 1
                        && o.level == OverlapLevel::OverlappingLines
                        && o.lines == [LineRange { start: 10, end: 15 }]
                        && o.agent == "Codex"
                })
        })
        .await;
        // Only the linked folder: the fork's session stays on this device.
        let seen = b1.team.snapshot().teams[0].activity.peers[0].clone();
        assert_eq!(seen.sessions.len(), 1, "{seen:?}");
        // The website lists no display name: the teammates get none, never the e-mail.
        assert_eq!(seen.name, "");
        let files = a1.team.teammate_files(&root, FOLDER);
        let auth = files.iter().find(|f| f.key == "src/auth.rs").unwrap();
        assert_eq!(
            auth.who, "#bob (Codex)",
            "the member id stands in for the name"
        );
        assert!(a1.team.teammate_files(&"c".repeat(40), FOLDER).is_empty());
        assert!(
            a1.team.teammate_files(&root, FORK).is_empty(),
            "a clone not linked to the project is not paused by its teammates"
        );
        assert_eq!(a1.team.snapshot().teams[0].activity.linked[0].name, "shop");

        // A link from before folders were bound (root commit only) can be removed on its own;
        // the folder link stays.
        let config_dir = a1.dir.0.join("config");
        let mut config = TeamConfig::load(&config_dir).unwrap();
        let legacy = team::LinkedRepo {
            root: "d".repeat(40),
            folder: None,
            name: "old".to_owned(),
        };
        config.link(team::KEYCHAIN_SERVICE, &a1.base, PROJECT, &legacy, true);
        config.save(&config_dir).unwrap();
        assert_eq!(a1.team.snapshot().teams[0].activity.linked.len(), 2);
        a1.team.unlink_legacy_repo(PROJECT, &legacy.root).unwrap();
        let linked = a1.team.snapshot().teams[0].activity.linked.clone();
        assert_eq!(linked.len(), 1, "{linked:?}");
        assert_eq!(linked[0].folder.as_deref(), Some(FOLDER));

        // Bob turns sharing off: his device goes offline, the overlap ends on Alice's device.
        b1.team.disable(PROJECT).await.unwrap();
        until("bob gone", || {
            let snapshot = a1.team.snapshot();
            snapshot.teams[0].activity.peers.is_empty()
                && snapshot.teams[0].activity.overlaps.is_empty()
        })
        .await;
        assert!(a1.team.teammate_files(&root, FOLDER).is_empty());
        a1.team.shutdown();
    });
}

#[test]
fn a_device_never_acts_for_another_person_on_the_same_keychain() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        {
            let mut mock = guard(&website.state);
            mock.roles.insert("alice".to_owned(), "owner");
            mock.roles.insert("bob".to_owned(), "member");
        }
        let a1 = Device::new(&website, "alice", "other-account");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        let device = a1.keychain.value(&team::device_account(&a1.key())).unwrap();
        assert_eq!(
            StoredDevice::decode(&device).unwrap().member.as_deref(),
            Some("alice"),
            "bound to the account of its first welcome"
        );
        let keys = a1.keychain.value(&team::keys_account(&a1.key())).unwrap();

        // Bob signs in on the same computer and keychain: the team waits, nothing is touched.
        a1.account.sign_out().await.unwrap();
        guard(&website.state).device_user = "bob".to_owned();
        a1.account.sign_in().await.unwrap();
        a1.attention(team::AttentionReason::OtherAccount).await;
        assert_eq!(
            a1.keychain.value(&team::device_account(&a1.key())),
            Some(device.clone())
        );
        assert_eq!(
            a1.keychain.value(&team::keys_account(&a1.key())),
            Some(keys)
        );
        assert_eq!(a1.enabled(), [PROJECT.to_owned()], "sharing stays on");

        // Alice signs in again: her device connects as before.
        a1.account.sign_out().await.unwrap();
        guard(&website.state).device_user = "alice".to_owned();
        a1.account.sign_in().await.unwrap();
        a1.connected(1, 1, 1).await;
        assert_eq!(
            a1.keychain.value(&team::device_account(&a1.key())),
            Some(device)
        );
        a1.team.shutdown();
    });
}

#[test]
fn an_unreadable_settings_file_is_never_written_over() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "settings-broken");
        let config = a1.dir.0.join("config");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(config.join(team::CONFIG_FILE), "{ broken").unwrap();
        let error = a1.team.enable(PROJECT).await.unwrap_err();
        assert!(matches!(error, TeamError::Config(_)), "{error:?}");
        assert_eq!(
            std::fs::read_to_string(config.join(team::CONFIG_FILE)).unwrap(),
            "{ broken"
        );
        assert_eq!(a1.status(), TeamStatus::Off);
        assert!(relay.state().hellos.is_empty());
    });
}

#[test]
fn signing_out_and_in_again_hands_the_team_over_without_a_wait() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "handover");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        for _ in 0..3 {
            let seen = guard(&a1.snapshots).len();
            a1.account.sign_out().await.unwrap();
            guard(&website.state).device_user = "alice".to_owned();
            a1.account.sign_in().await.unwrap();
            a1.connected(1, 1, 1).await;
            let other = TeamStatus::NeedsAttention {
                reason: team::AttentionReason::OtherInstance,
            };
            assert!(
                !guard(&a1.snapshots)[seen..]
                    .iter()
                    .any(|s| s.teams.iter().any(|t| t.status == other)),
                "the new worker met the old one's lock file"
            );
        }
        a1.team.shutdown();
    });
}

#[test]
fn a_refused_keys_write_sends_no_key_rotate() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "f1");
        a1.keychain.refuse_keys.store(true, Ordering::SeqCst);
        a1.team.enable(PROJECT).await.unwrap();
        a1.attention(team::AttentionReason::Keychain).await;
        assert_eq!(
            relay.state().rotates,
            0,
            "no epoch without its stored secret"
        );
        assert_eq!(relay.state().epoch, Epoch(0));
        a1.team.shutdown();
    });
}

#[test]
fn a_failed_state_write_ends_the_connection_before_anything_else() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "f2");
        // A folder where the state file belongs: every write fails.
        std::fs::create_dir_all(a1.state_file()).unwrap();
        a1.team.enable(PROJECT).await.unwrap();
        until("reconnected after the failed write", || {
            relay.state().hellos.len() >= 2
        })
        .await;
        assert!(
            relay.state().devices.is_empty(),
            "nothing was sent after the failed write"
        );
        assert!(!matches!(a1.status(), TeamStatus::Connected { .. }));
        a1.team.shutdown();
    });
}

#[test]
fn a_rewritten_history_stops_the_team() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "h1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        let verified = a1.keys().unwrap().head;
        a1.team.disable(PROJECT).await.unwrap();

        // The relay forgets the team, and another device builds a new log under its id.
        relay.forget();
        let m1 = Device::new(&website, "alice", "h2");
        m1.team.enable(PROJECT).await.unwrap();
        m1.connected(1, 1, 1).await;

        a1.team.enable(PROJECT).await.unwrap();
        a1.attention(team::AttentionReason::HistoryMismatch).await;
        assert_eq!(a1.keys().unwrap().head, verified, "the verified head stays");
        m1.team.shutdown();
        a1.team.shutdown();
    });
}

#[test]
fn an_unreadable_state_file_stops_instead_of_starting_empty() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        guard(&website.state)
            .roles
            .insert("alice".to_owned(), "owner");
        let a1 = Device::new(&website, "alice", "u1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        a1.team.disable(PROJECT).await.unwrap();
        std::fs::write(a1.state_file(), "{ not json").unwrap();
        a1.team.enable(PROJECT).await.unwrap();
        a1.attention(team::AttentionReason::Storage).await;
        assert_eq!(
            std::fs::read_to_string(a1.state_file()).unwrap(),
            "{ not json",
            "the file is left for the person"
        );
        a1.team.shutdown();
    });
}

/// The team's view of the project on a device.
fn activity(device: &Device) -> Option<hangar_lib::team_share::TeamActivity> {
    device
        .team
        .snapshot()
        .teams
        .into_iter()
        .find(|t| t.project_id == PROJECT)
        .map(|t| t.activity)
}

#[test]
fn a_reservation_goes_to_the_first_and_is_handed_over_on_request() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        {
            let mut mock = guard(&website.state);
            mock.roles.insert("alice".to_owned(), "owner");
            mock.roles.insert("bob".to_owned(), "member");
        }
        let a1 = Device::new(&website, "alice", "t-a1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        let b1 = Device::new(&website, "bob", "t-b1");
        b1.team.enable(PROJECT).await.unwrap();
        b1.waiting().await;
        let pending = a1.pending(1).await;
        a1.team.confirm(&pending[0].id).await.unwrap();
        b1.connected(1, 2, 2).await;
        let root = "a".repeat(40);
        a1.team.set_local(vec![local(
            1,
            "Claude Code",
            &root,
            &[("src/pay/a.rs", 1, 2)],
        )]);
        b1.team
            .set_local(vec![local(5, "Codex", &root, &[("docs/x.md", 1, 1)])]);
        a1.team.link_repo(PROJECT, &root, FOLDER, true).unwrap();
        b1.team.link_repo(PROJECT, &root, FOLDER, true).unwrap();

        // Alice reserves a task for her session, with the folder it covers.
        let task = hangar_lib::team_service::Task {
            title: "Fix checkout".to_owned(),
            session: Some(1),
            area: Some("src/pay".to_owned()),
        };
        a1.team.reserve_task(PROJECT, task).await.unwrap();
        until("bob sees alice's reservation", || {
            activity(&b1).is_some_and(|a| a.tasks.iter().any(|t| t.title == "Fix checkout"))
        })
        .await;
        // The gate on Bob's device pauses an edit in that folder of a linked clone only.
        let tasks = b1.team.team_tasks(&root, FOLDER);
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].area.as_deref(), Some("src/pay"));
        assert!(!tasks[0].mine);
        assert!(b1.team.team_tasks(&root, FORK).is_empty());

        // Bob wants the same task: Alice was first.
        let task = hangar_lib::team_service::Task {
            title: "fix checkout".to_owned(),
            session: None,
            area: None,
        };
        b1.team.reserve_task(PROJECT, task).await.unwrap();
        until("bob waits for alice", || {
            activity(&b1).is_some_and(|a| {
                a.attempts.len() == 1
                    && a.attempts[0].state == hangar_lib::team_tasks::AttemptState::Blocked
            })
        })
        .await;
        let hash = activity(&b1).unwrap().attempts[0].task.clone();
        // Bob asks; Alice gets the request and hands the task over.
        b1.team.ask_release(PROJECT, &hash).await.unwrap();
        until("alice is asked", || {
            activity(&a1).is_some_and(|a| a.tasks.iter().any(|t| t.request.is_some()))
        })
        .await;
        a1.team
            .answer_release(PROJECT, &hash, "bob", true)
            .await
            .unwrap();
        until("bob holds the task", || {
            activity(&b1).is_some_and(|a| a.tasks.len() == 1 && a.tasks[0].mine)
        })
        .await;
        let notices = activity(&b1).unwrap().notices;
        assert!(notices
            .iter()
            .any(|n| n.kind == hangar_lib::team_tasks::NoticeKind::ReleaseAccepted));
        until("alice reads bob's note", || {
            activity(&a1).is_some_and(|a| {
                a.tasks.len() == 1
                    && a.tasks[0].member == "bob"
                    && a.tasks[0].title == "fix checkout"
            })
        })
        .await;

        // Bob's sharing off and on: a new engine takes the relay's snapshot and knows its hold.
        b1.team.disable(PROJECT).await.unwrap();
        b1.team.enable(PROJECT).await.unwrap();
        b1.connected(1, 2, 2).await;
        until("bob's hold back from the snapshot", || {
            activity(&b1).is_some_and(|a| {
                a.tasks.len() == 1 && a.tasks[0].mine && a.tasks[0].title == "fix checkout"
            })
        })
        .await;
        assert!(
            relay.state().hellos.last().unwrap().2,
            "the new engine resynced"
        );
        // Released: gone everywhere.
        b1.team.release_task(PROJECT, &hash).await.unwrap();
        until("released", || {
            activity(&a1).is_some_and(|a| a.tasks.is_empty())
                && activity(&b1).is_some_and(|a| a.tasks.is_empty())
        })
        .await;
        a1.team.shutdown();
        b1.team.shutdown();
    });
}

// ------------------------------------------------------------------------------------------
// A mixed team: a Claude Code session and a Codex session in one shared project
// ------------------------------------------------------------------------------------------

/// The real Hangar executable, which Codex's hook command starts as `hangar gate-hook`.
const HELPER: &str = env!("CARGO_BIN_EXE_hangar");

/// Text only a build with the `gate-hook` helper contains. A stale `hangar.exe` from a shared
/// target dir lacks it, and starting that would launch the whole app (as in `tests/gate_hook.rs`).
const HELPER_MARKER: &[u8] = b"usage: hangar gate-hook <gemini before-tool";

fn guard_helper() {
    static CHECKED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    let found = *CHECKED.get_or_init(|| {
        let bytes = std::fs::read(HELPER).unwrap();
        bytes
            .windows(HELPER_MARKER.len())
            .any(|window| window == HELPER_MARKER)
    });
    assert!(
        found,
        "stale hangar binary without the gate helper: {HELPER}"
    );
}

/// One device's agent gate, wired to its team service the way `lib.rs` wires the app's: the
/// teammates' files and the team's reservations come from `TeamService`, the device's own
/// worktree and claims from the arguments.
struct DeviceGate {
    service: hangar_lib::gate_service::GateService,
    work: TempDir,
    _settings: TempDir,
}

fn device_gate(
    device: &Device,
    name: &str,
    session: u64,
    title: &str,
    root: &str,
    files: &[&str],
) -> DeviceGate {
    let work = TempDir::new(&format!("{name}-work"));
    let settings = TempDir::new(&format!("{name}-gate"));
    let worktrees = Arc::new(vec![hangar_lib::claims::WorktreeClaims {
        repo: FOLDER.to_owned(),
        root_key: hangar_lib::git::path_key(&work.0),
        name: "shop".to_owned(),
        root_commit: Some(root.to_owned()),
        base: Some("b".repeat(40)),
        sessions: vec![session],
        claims: files
            .iter()
            .map(|path| Claim {
                path: (*path).to_owned(),
                kind: ChangeKind::Modified,
                whole_file: false,
                ranges: vec![LineRange { start: 1, end: 2 }],
                area: path.split_once('/').map(|(area, _)| area.to_owned()),
            })
            .collect(),
        truncated: false,
    }]);
    let title = title.to_owned();
    let service = hangar_lib::gate_service::GateService::new(
        settings.0.clone(),
        move || Arc::clone(&worktrees),
        move || [(session, title.clone())].into_iter().collect(),
        |_| {},
    );
    service.configure(true);
    service.set_helper(PathBuf::from(HELPER));
    let teammates = device.team.clone();
    service.set_teammates(move |repo, folder| teammates.teammate_files(repo, folder));
    let tasks = device.team.clone();
    service.set_team_tasks(move |repo, folder| tasks.team_tasks(repo, folder));
    DeviceGate {
        service,
        work,
        _settings: settings,
    }
}

/// The catalog's own entry, as the app starts it: nothing switched on for the test.
fn shipped_agent(id: &str) -> hangar_lib::agent_catalog::Agent {
    let entry = hangar_lib::agent_catalog::builtin()
        .unwrap()
        .into_iter()
        .find(|a| a.id == id)
        .unwrap();
    hangar_lib::agent_catalog::Agent::from_catalog(entry)
}

fn launch_of(plan: hangar_lib::manager::GatePlan) -> hangar_lib::manager::GateLaunch {
    match plan {
        hangar_lib::manager::GatePlan::Launch(launch) => launch,
        hangar_lib::manager::GatePlan::Skip => panic!("skipped"),
        hangar_lib::manager::GatePlan::Unavailable(status) => panic!("unavailable: {status:?}"),
    }
}

fn launch_env(launch: &hangar_lib::manager::GateLaunch, name: &str) -> String {
    launch
        .env
        .iter()
        .find(|(n, _)| n == name)
        .map(|(_, value)| value.to_string())
        .unwrap()
}

/// A Codex session's start: its `-c` hook layer and the command Codex's hook runs.
struct CodexStart {
    hooks: toml::Value,
    command: String,
    gate: String,
}

fn codex_start(gate: &DeviceGate, session: u64) -> CodexStart {
    use hangar_lib::manager::LaunchGate as _;
    let launch = launch_of(gate.service.prepare(
        session,
        &shipped_agent("codex"),
        std::path::Path::new("codex.exe"),
        &[],
        Some("0.171.0"),
        std::path::Path::new(""),
    ));
    assert_eq!(launch.prepend[0], "--dangerously-bypass-hook-trust");
    assert_eq!(launch.prepend[1], "-c");
    let (key, value) = launch.prepend[2].split_once('=').unwrap();
    assert_eq!(key, "hooks.PreToolUse", "{:?}", launch.prepend);
    let parsed: toml::Table = toml::from_str(&format!("v = {value}")).unwrap();
    let hooks = parsed["v"].clone();
    let command = hooks[0]["hooks"][0]["command"].as_str().unwrap().to_owned();
    CodexStart {
        hooks,
        command,
        gate: launch_env(&launch, hangar_lib::hook_recipes::HELPER_ENV),
    }
}

/// A Claude Code session's start: its `--settings` hooks and the token of its HTTP hooks.
struct ClaudeStart {
    settings: serde_json::Value,
    token: String,
    port: u16,
}

fn claude_start(gate: &DeviceGate, session: u64) -> ClaudeStart {
    use hangar_lib::manager::LaunchGate as _;
    let launch = launch_of(gate.service.prepare(
        session,
        &shipped_agent("claude"),
        std::path::Path::new("claude.exe"),
        &[],
        None,
        std::path::Path::new(""),
    ));
    assert_eq!(launch.args[0], "--settings");
    ClaudeStart {
        settings: serde_json::from_str(&launch.args[1]).unwrap(),
        token: launch_env(&launch, "HANGAR_HOOK_TOKEN"),
        port: gate.service.port().unwrap(),
    }
}

/// Codex's hook input for an `apply_patch`, in the shape recorded live with Codex 0.167.2
/// (docs/wiki/raw/2026-11-12-codex-gate-live-measurement.md): LF line ends, paths relative to
/// `cwd`.
fn codex_input(cwd: &std::path::Path, patch: &str) -> String {
    serde_json::json!({
        "session_id": "01a1d106-0000-7000-8000-000000000001",
        "turn_id": "01a1d106-0000-7000-8000-000000000002",
        "transcript_path": "rollout-test.jsonl",
        "cwd": cwd,
        "hook_event_name": "PreToolUse",
        "model": "gpt-test",
        "permission_mode": "bypassPermissions",
        "tool_name": "apply_patch",
        "tool_input": { "command": patch },
        "tool_use_id": "exec-1",
    })
    .to_string()
}

/// Claude Code's `PreToolUse` input for a `Write`, in the shape recorded live
/// (docs/wiki/raw/2026-11-09-claude-http-hook-measurement.md): an absolute `file_path` with the
/// platform's separators.
fn claude_write(cwd: &std::path::Path, file: &str) -> String {
    let path = cwd.join(file.replace('/', std::path::MAIN_SEPARATOR_STR));
    serde_json::json!({
        "session_id": "0f8fad5b-d9cb-469f-a165-70867728950e",
        "transcript_path": "session.jsonl",
        "cwd": cwd,
        "permission_mode": "acceptEdits",
        "effort": { "level": "medium" },
        "hook_event_name": "PreToolUse",
        "tool_name": "Write",
        "tool_input": { "file_path": path, "content": "one" },
        "tool_use_id": "toolu_1",
    })
    .to_string()
}

/// Claude Code's `UserPromptSubmit` input, with the keys the live measurement recorded.
fn claude_prompt(cwd: &std::path::Path) -> String {
    serde_json::json!({
        "session_id": "0f8fad5b-d9cb-469f-a165-70867728950e",
        "transcript_path": "session.jsonl",
        "cwd": cwd,
        "hook_event_name": "UserPromptSubmit",
        "permission_mode": "acceptEdits",
        "prompt": "Continue.",
        "prompt_id": "prompt-1",
    })
    .to_string()
}

/// What a hook command gave its agent: exit code, stdout, stderr.
type HookOutput = (Option<i32>, String, String);

/// Runs Codex's hook command the way Codex 0.167.2 starts it (`cmd.exe /C` on Windows, `sh -c`
/// elsewhere), with `HANGAR_GATE` set and `input` on stdin. Killed after 60 s.
fn run_codex_hook(command_line: &str, gate: &str, input: &str) -> HookOutput {
    guard_helper();
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt as _;
        let mut command = std::process::Command::new("cmd.exe");
        command.raw_arg(format!("/D /S /C \"{command_line}\""));
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = std::process::Command::new("sh");
        command.args(["-c", command_line]);
        command
    };
    command
        .env(hangar_lib::hook_recipes::HELPER_ENV, gate)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = command.spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let input = input.to_owned();
    std::thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let stdout = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = out.read_to_string(&mut text);
        text
    });
    let stderr = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = err.read_to_string(&mut text);
        text
    });
    let deadline = Instant::now() + Duration::from_secs(60);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            #[cfg(windows)]
            let _ = std::process::Command::new("taskkill")
                .args(["/T", "/F", "/PID", &child.id().to_string()])
                .status();
            let _ = child.kill();
            panic!("the Codex hook did not finish within 60 s");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    (
        status.code(),
        stdout.join().unwrap(),
        stderr.join().unwrap(),
    )
}

/// One POST to the gate endpoint as Claude Code's HTTP hook sends it; status and body.
fn post_claude_hook(port: u16, route: &str, token: &str, body: &str) -> (u16, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(60)))
        .unwrap();
    let request = format!(
        "POST {route} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
         Authorization: Bearer {token}\r\nContent-Type: application/json\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).unwrap();
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    let (head, body) = answer.split_once("\r\n\r\n").unwrap_or((&answer, ""));
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    (status, body.to_owned())
}

/// Waits until `gate` holds an edit, checks it with `held`, answers it with a deny and returns
/// what the hook (`hook`, still waiting for that answer) gave its agent. A hook that ends
/// before its edit is held fails with its own output.
async fn deny_held<T: std::fmt::Debug + Send + 'static>(
    gate: &DeviceGate,
    hook: std::thread::JoinHandle<T>,
    held: impl Fn(&hangar_lib::gate::PendingDecision),
) -> T {
    let deadline = Instant::now() + Duration::from_secs(30);
    let pending = loop {
        if let Some(pending) = gate.service.snapshot().pending.first().cloned() {
            break pending;
        }
        if hook.is_finished() {
            let output = hook.join().unwrap();
            panic!("the hook ended without the gate holding its edit: {output:?}");
        }
        assert!(Instant::now() < deadline, "no held edit");
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    held(&pending);
    assert!(gate
        .service
        .answer(pending.id, hangar_lib::gate::Answer::Deny));
    while !hook.is_finished() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    hook.join().unwrap()
}

/// The reason in Codex's deny: exit 0, the JSON on stdout, nothing on stderr (the answer Codex
/// 0.167.2 was measured to block on).
fn codex_denied(output: &HookOutput) -> String {
    let (code, stdout, stderr) = output;
    assert_eq!(*code, Some(0), "{output:?}");
    assert!(stderr.is_empty(), "{output:?}");
    let json: serde_json::Value = serde_json::from_str(stdout).unwrap();
    let decision = &json["hookSpecificOutput"];
    assert_eq!(decision["hookEventName"], "PreToolUse", "{json}");
    assert_eq!(decision["permissionDecision"], "deny", "{json}");
    decision["permissionDecisionReason"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// The reason in Claude Code's deny over HTTP.
fn claude_denied(output: &(u16, String)) -> String {
    assert_eq!(output.0, 200, "{output:?}");
    let json: serde_json::Value = serde_json::from_str(&output.1).unwrap();
    assert_eq!(json["hookSpecificOutput"]["permissionDecision"], "deny");
    json["hookSpecificOutput"]["permissionDecisionReason"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// Alice runs a Claude Code session, Bob a Codex session, both in clones of the same repository
/// linked to one shared project. Each device runs its own agent gate fed by its own team
/// service, and each agent's hook runs as that agent starts it: Claude Code's HTTP hooks from its
/// `--settings`, Codex's command from its `-c` layer through the real `hangar gate-hook codex`
/// helper. A file the other person's session changes, and the area of the other person's
/// reservation, hold the edit in both directions until the person answers; the agent reads who
/// and why in the deny. Claude Code also gets the teammates' files and reservations as context
/// with every prompt; Codex has no context hook in its start (`context_inject = false`), so it
/// learns of them only from a deny.
#[test]
fn a_claude_code_and_a_codex_session_hold_each_others_files_and_reservations() {
    run(async {
        let relay = Relay::start().await;
        let website = Website::start(relay.port);
        {
            let mut mock = guard(&website.state);
            mock.roles.insert("alice".to_owned(), "owner");
            mock.roles.insert("bob".to_owned(), "member");
        }
        let a1 = Device::new(&website, "alice", "mix-a1");
        a1.team.enable(PROJECT).await.unwrap();
        a1.connected(1, 1, 1).await;
        let b1 = Device::new(&website, "bob", "mix-b1");
        b1.team.enable(PROJECT).await.unwrap();
        b1.waiting().await;
        let pending = a1.pending(1).await;
        a1.team.confirm(&pending[0].id).await.unwrap();
        b1.connected(1, 2, 2).await;

        // Alice's Claude Code session changes src/auth.rs, Bob's Codex session docs/notes.md.
        let root = "a".repeat(40);
        a1.team.set_local(vec![local(
            1,
            "Claude Code",
            &root,
            &[("src/auth.rs", 1, 2)],
        )]);
        b1.team
            .set_local(vec![local(5, "Codex", &root, &[("docs/notes.md", 1, 2)])]);
        a1.team.link_repo(PROJECT, &root, FOLDER, true).unwrap();
        b1.team.link_repo(PROJECT, &root, FOLDER, true).unwrap();
        let alice = device_gate(
            &a1,
            "mix-a",
            1,
            "Claude Code at work",
            &root,
            &["src/auth.rs"],
        );
        let bob = device_gate(&b1, "mix-b", 5, "Codex at work", &root, &["docs/notes.md"]);
        until("each device knows the other's file", || {
            b1.team
                .teammate_files(&root, FOLDER)
                .iter()
                .any(|f| f.key == "src/auth.rs")
                && a1
                    .team
                    .teammate_files(&root, FOLDER)
                    .iter()
                    .any(|f| f.key == "docs/notes.md")
        })
        .await;

        // Both start as the catalog ships them: Codex with its edit hook and no context hook,
        // Claude Code with the edit hook and the prompt hook for context.
        let codex = codex_start(&bob, 5);
        assert!(!shipped_agent("codex").capabilities.context_inject);
        assert_eq!(codex.hooks.as_array().unwrap().len(), 1);
        assert_eq!(codex.hooks[0]["matcher"].as_str(), Some("apply_patch"));
        let claude = claude_start(&alice, 1);
        assert!(shipped_agent("claude").capabilities.context_inject);
        assert!(
            claude.settings["hooks"]["UserPromptSubmit"].is_array(),
            "{}",
            claude.settings
        );

        // Codex: a patch of a file nobody else changes goes ahead at once, silently.
        let free = run_codex_hook(
            &codex.command,
            &codex.gate,
            &codex_input(
                &bob.work.0,
                "*** Begin Patch\n*** Add File: src/new.rs\n+x\n*** End Patch",
            ),
        );
        assert_eq!(free.0, Some(0), "{free:?}");
        assert!(free.1.is_empty(), "{free:?}");

        // Codex -> Claude Code: Bob's Codex patches Alice's file; Bob's gate holds it, naming
        // Alice's session, and Bob says no.
        let hook = {
            let (command, gate) = (codex.command.clone(), codex.gate.clone());
            let input = codex_input(
                &bob.work.0,
                "*** Begin Patch\n*** Update File: src/auth.rs\n@@\n-a\n+b\n*** End Patch",
            );
            std::thread::spawn(move || run_codex_hook(&command, &gate, &input))
        };
        let output = deny_held(&bob, hook, |held| {
            assert_eq!(held.session_id, 5);
            assert_eq!(held.teammates, ["#alice (Claude Code)"], "{held:?}");
        })
        .await;
        let reason = codex_denied(&output);
        assert!(
            reason.contains("src/auth.rs") && reason.contains("#alice (Claude Code)"),
            "{reason}"
        );

        // Claude Code -> Codex: Alice's Claude Code writes Bob's file; Alice's gate holds it.
        let hook = {
            let body = claude_write(&alice.work.0, "docs/notes.md");
            let (port, token) = (claude.port, claude.token.clone());
            std::thread::spawn(move || post_claude_hook(port, "/v1/pre-tool-use", &token, &body))
        };
        let output = deny_held(&alice, hook, |held| {
            assert_eq!(held.session_id, 1);
            assert_eq!(held.teammates, ["#bob (Codex)"], "{held:?}");
        })
        .await;
        let reason = claude_denied(&output);
        assert!(
            reason.contains("docs/notes.md") && reason.contains("#bob (Codex)"),
            "{reason}"
        );

        // Reservations, one each, with the folder they cover.
        a1.team
            .reserve_task(
                PROJECT,
                hangar_lib::team_service::Task {
                    title: "Fix checkout".to_owned(),
                    session: Some(1),
                    area: Some("src/pay".to_owned()),
                },
            )
            .await
            .unwrap();
        b1.team
            .reserve_task(
                PROJECT,
                hangar_lib::team_service::Task {
                    title: "Write the guide".to_owned(),
                    session: Some(5),
                    area: Some("docs/guide".to_owned()),
                },
            )
            .await
            .unwrap();
        until("both reservations on both devices", || {
            [&a1, &b1].iter().all(|device| {
                let tasks = device.team.team_tasks(&root, FOLDER);
                tasks.len() == 2 && tasks.iter().filter(|t| t.mine).count() == 1
            })
        })
        .await;

        // Codex inside Alice's reservation: held, the reason names the task and its holder.
        let hook = {
            let (command, gate) = (codex.command.clone(), codex.gate.clone());
            let input = codex_input(
                &bob.work.0,
                "*** Begin Patch\n*** Add File: src/pay/cart.rs\n+x\n*** End Patch",
            );
            std::thread::spawn(move || run_codex_hook(&command, &gate, &input))
        };
        let output = deny_held(&bob, hook, |held| {
            assert_eq!(held.reserved.len(), 1, "{held:?}");
            assert_eq!(held.reserved[0].title, "Fix checkout");
            assert_eq!(held.reserved[0].who, "#alice");
        })
        .await;
        let reason = codex_denied(&output);
        // Told as a reserved task, not as a change: nobody changes the file. For Codex, which
        // takes no context, this reason is the only place it learns of the reservation.
        assert!(
            reason.contains("File: \"src/pay/cart.rs\".")
                && reason.contains("in a task a teammate reserved")
                && reason.contains("Reserved tasks: [\"Fix checkout\" by \"#alice\"]."),
            "{reason}"
        );
        assert!(
            !reason.contains("changing") && !reason.contains("Other sessions"),
            "{reason}"
        );
        // Codex inside Bob's own reservation goes ahead.
        let own = run_codex_hook(
            &codex.command,
            &codex.gate,
            &codex_input(
                &bob.work.0,
                "*** Begin Patch\n*** Add File: docs/guide/intro.md\n+x\n*** End Patch",
            ),
        );
        assert_eq!(own.0, Some(0), "{own:?}");
        assert!(own.1.is_empty(), "{own:?}");

        // Claude Code inside Bob's reservation: held the same way.
        let hook = {
            let body = claude_write(&alice.work.0, "docs/guide/setup.md");
            let (port, token) = (claude.port, claude.token.clone());
            std::thread::spawn(move || post_claude_hook(port, "/v1/pre-tool-use", &token, &body))
        };
        let output = deny_held(&alice, hook, |held| {
            assert_eq!(held.reserved.len(), 1, "{held:?}");
            assert_eq!(held.reserved[0].title, "Write the guide");
            assert_eq!(held.reserved[0].who, "#bob");
        })
        .await;
        let reason = claude_denied(&output);
        assert!(
            reason.contains("Reserved tasks: [\"Write the guide\" by \"#bob\"].")
                && !reason.contains("changing"),
            "{reason}"
        );
        // Claude Code inside Alice's own reservation goes ahead.
        assert_eq!(
            post_claude_hook(
                claude.port,
                "/v1/pre-tool-use",
                &claude.token,
                &claude_write(&alice.work.0, "src/pay/total.rs"),
            ),
            (200, String::new())
        );

        // Context: Claude Code's prompt hook names Bob's Codex file and both reservations.
        let (status, body) = post_claude_hook(
            claude.port,
            "/v1/user-prompt-submit",
            &claude.token,
            &claude_prompt(&alice.work.0),
        );
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        let context = json["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap();
        for expected in [
            "docs/notes.md",
            "#bob (Codex)",
            "Write the guide",
            "Fix checkout",
        ] {
            assert!(context.contains(expected), "{expected} missing: {context}");
        }

        a1.team.shutdown();
        b1.team.shutdown();
    });
}
