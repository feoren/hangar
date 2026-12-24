//! Tests of Hangar's local channel (`hangar_channel.rs`, ADR 0035): the known answers of its
//! proof, and every route, check and limit over real loopback sockets.

use super::*;
use crate::hangar_note_channel::verify;
use crate::test_support::TempDir;
use std::sync::atomic::Ordering;
use std::sync::Mutex;

const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const NONCE: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const INSTANCE: &str = "00112233aabbccdd";

// ---- Proof ----

/// The known answers of Hangar's server, computed independently with Python's `hashlib` and
/// `hmac`: `key = sha256(b"hangar-app-channel-server" + token)`,
/// `proof = hmac(key, nonce + path + status + body, sha256)`.
#[test]
fn the_proof_matches_the_known_answers() {
    let key = proof_key_with(KEY_LABEL, TOKEN);
    assert_eq!(
        hex(&key[..]),
        "e799e91182a183d8c1542de9dc05244a596fb002ba6b11d7c83cba31a2a78cae"
    );
    let hello = "9ded56bfba2eda171cd71bc8e8c7fedb2f2bb40ab0431bed85a194352f5aa8b7";
    assert_eq!(
        proof(&key, NONCE, HELLO_PATH, 200, HELLO_BODY.as_bytes()),
        hello
    );
    assert!(verify(
        &key,
        NONCE,
        HELLO_PATH,
        200,
        HELLO_BODY.as_bytes(),
        hello
    ));
    let (status, body) = error_body(ErrorCode::UnknownSession);
    assert_eq!(
        (status.code(), body.as_str()),
        (404, r#"{"version":1,"error":"unknown-session"}"#)
    );
    assert_eq!(
        proof(&key, NONCE, "/send", 404, body.as_bytes()),
        "1d72b98f7276083622c2f17febba0774536987b84ce24969a3d026a64016b53a"
    );
    // The label separates the two apps: Hangar Note's key never verifies Hangar's answer.
    let note_key = crate::hangar_note_channel::proof_key(TOKEN);
    assert_ne!(&note_key[..], &key[..]);
    assert!(!verify(
        &note_key,
        NONCE,
        HELLO_PATH,
        200,
        HELLO_BODY.as_bytes(),
        hello
    ));
}

#[test]
fn a_debug_build_serves_only_with_its_opt_in() {
    assert!(serves(false, None));
    assert!(serves(false, Some(OsStr::new("0"))));
    assert!(!serves(true, None));
    assert!(!serves(true, Some(OsStr::new("0"))));
    assert!(!serves(true, Some(OsStr::new("yes"))));
    assert!(serves(true, Some(OsStr::new("1"))));
}

fn lower_hex(text: &str, len: usize) -> bool {
    text.len() == len && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[test]
fn tokens_and_instances_are_fresh_lowercase_hex() {
    let (a, b) = (new_token().unwrap(), new_token().unwrap());
    assert!(is_hex64(&a) && is_hex64(&b));
    assert_ne!(a.as_str(), b.as_str());
    let instance = new_instance().unwrap();
    assert!(lower_hex(&instance, 16), "{instance}");
    assert_ne!(instance, new_instance().unwrap());
    let fallback = fallback_instance();
    assert!(lower_hex(&fallback, 16), "{fallback}");
}

// ---- Folders ----

#[test]
fn only_absolute_local_folders_are_shown() {
    let local = |_: &Path| true;
    let remote = |_: &Path| false;
    let shown = |path: &str, windows: bool| shown_folder(Path::new(path), windows, &local);
    assert_eq!(
        shown(r"C:\Users\Jörg Müller\app", true).as_deref(),
        Some(r"C:\Users\Jörg Müller\app")
    );
    assert_eq!(shown("d:/work", true).as_deref(), Some("d:/work"));
    for path in [
        r"\\server\share\app",
        r"\\?\C:\app",
        r"\\.\PhysicalDrive0",
        r"\\wsl$\Ubuntu\home\x",
        r"\\wsl.localhost\Ubuntu\home\x",
        r"C:relative",
        r"relative\app",
        "/home/x",
    ] {
        assert_eq!(shown(path, true), None, "{path}");
    }
    assert_eq!(shown_folder(Path::new(r"Z:\mapped"), true, &remote), None);
    assert_eq!(shown("/home/x/app", false).as_deref(), Some("/home/x/app"));
    for path in ["relative/app", "/home/x/../y"] {
        assert_eq!(shown(path, false), None, "{path}");
    }
}

#[test]
fn host_sessions_name_the_program_and_tell_shells_apart() {
    let mut agent = SessionInfo::new(1, "claude".into(), "One".into(), folder("a"), 0);
    agent.status = Life::Running;
    let shell = SessionInfo::new(2, "pwsh".into(), "Two".into(), folder("b"), 0);
    let mut update = SessionInfo::new(3, "claude".into(), "Update".into(), folder("c"), 0);
    update.kind = SessionKind::Update;
    let names = HashMap::from([("claude".to_owned(), "Claude Code".to_owned())]);
    let shells = HashSet::from(["pwsh".to_owned()]);
    let found = host_sessions(vec![agent, shell, update], &names, &shells);
    assert_eq!(found.len(), 2);
    assert_eq!(
        (found[0].program.as_str(), found[0].kind, found[0].life),
        ("Claude Code", Kind::Agent, Life::Running)
    );
    assert_eq!(
        (found[1].program.as_str(), found[1].kind, found[1].life),
        ("pwsh", Kind::Shell, Life::Starting)
    );
}

// ---- A channel on a real loopback socket ----

/// Sessions the test changes as it goes.
#[derive(Default)]
struct TestHost(Mutex<Vec<HostSession>>);

impl Host for TestHost {
    fn sessions(&self) -> Vec<HostSession> {
        crate::lock(&self.0).clone()
    }
}

/// An absolute folder on the drive the tests run on, so the drive check passes.
fn folder(name: &str) -> PathBuf {
    crate::test_support::tmp_root().join(name)
}

fn folder_text(id: u64) -> String {
    folder(&format!("project-{id}"))
        .to_str()
        .unwrap()
        .to_owned()
}

fn session(id: SessionId, kind: Kind, life: Life) -> HostSession {
    HostSession {
        id,
        title: format!("Session {id}"),
        folder: folder(&format!("project-{id}")),
        program: "Claude Code".to_owned(),
        kind,
        life,
    }
}

/// The shared notes as the team routes see them: answers the test sets, and what reached it.
#[derive(Default)]
struct FakeTeam {
    known: Mutex<Vec<PathBuf>>,
    /// The refusal every call of steps 16 to 25 answers; `None` answers as below.
    refusal: Mutex<Option<Refusal>>,
    fingerprint: std::sync::atomic::AtomicU64,
    /// Calls that got past the channel's own checks.
    calls: AtomicUsize,
}

impl FakeTeam {
    fn refused(&self) -> Result<(), Refusal> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        (*crate::lock(&self.refusal)).map_or(Ok(()), Err)
    }
}

impl TeamHost for FakeTeam {
    fn known_folders(&self) -> Vec<PathBuf> {
        crate::lock(&self.known).clone()
    }

    fn status(&self, _: &Path) -> Result<TeamStatus, Refusal> {
        self.refused()?;
        Ok(TeamStatus {
            state: crate::project_notes::channel::TeamState::Unlocked,
            reason: None,
            vault: Some("00112233445566778899aabbccddeeff".to_owned()),
            save: Some(crate::project_notes::channel::SaveRule::Ok),
            verified: Some(true),
            manager: false,
            linked: true,
        })
    }

    /// Plaintext: the file's bytes reversed; a file `bad` does not open.
    fn open(&self, _: &Path, _: &VaultId, files: &[FromFile<'_>]) -> Result<Vec<Opened>, Refusal> {
        self.refused()?;
        Ok(files
            .iter()
            .map(|entry| {
                if entry.file == b"bad" {
                    Opened::Error(EntryError::Unreadable)
                } else {
                    Opened::Plain {
                        plain: Zeroizing::new(entry.file.iter().rev().copied().collect()),
                        old_key: entry.file.starts_with(b"old"),
                        seen: true,
                    }
                }
            })
            .collect())
    }

    fn seal(&self, _: &Path, _: &VaultId, request: SealRequest<'_>) -> Result<Sealed, Refusal> {
        self.refused()?;
        let note = match request {
            SealRequest::Write { note, .. }
            | SealRequest::Copy { note, .. }
            | SealRequest::Restore { note, .. } => note,
            SealRequest::Reseal { from } => from.note,
        };
        Ok(Sealed {
            note: note.to_owned(),
            file: "hangar-note 1 k\nsealed\n".to_owned(),
            by: "Alice".to_owned(),
        })
    }

    fn fingerprint(&self) -> u64 {
        self.fingerprint.load(Ordering::SeqCst)
    }
}

struct Served {
    channel: HangarChannel,
    host: Arc<TestHost>,
    team: Arc<FakeTeam>,
    sends: NoteSends,
    token: String,
    team_token: String,
}

impl Served {
    fn port(&self) -> u16 {
        self.channel.port
    }

    fn key(&self) -> Zeroizing<[u8; 32]> {
        proof_key_with(KEY_LABEL, &self.token)
    }
}

fn no_chat() -> NoteChat {
    NoteChat::new(Arc::new(crate::note_chat::NoBackend))
}

fn start(sessions: Vec<HostSession>) -> Served {
    start_with(sessions, no_chat())
}

fn start_with(sessions: Vec<HostSession>, chat: NoteChat) -> Served {
    let host = Arc::new(TestHost(Mutex::new(sessions)));
    let team = Arc::new(FakeTeam::default());
    let sends = NoteSends::new(INSTANCE.to_owned(), || {});
    let channel = HangarChannel::start(
        Arc::clone(&host) as Arc<dyn Host>,
        Arc::clone(&team) as Arc<dyn TeamHost>,
        sends.clone(),
        chat,
        INSTANCE.to_owned(),
    )
    .unwrap();
    let token = channel.server.token.as_str().to_owned();
    let team_token = channel.server.team_token.as_str().to_owned();
    Served {
        channel,
        host,
        team,
        sends,
        token,
        team_token,
    }
}

/// One answer as a client reads it.
#[derive(Debug)]
struct Reply {
    status: u16,
    proof: Option<String>,
    keep_alive: bool,
    body: String,
}

impl Reply {
    fn json(&self) -> serde_json::Value {
        serde_json::from_str(&self.body).unwrap()
    }

    fn error(&self) -> String {
        self.json()["error"].as_str().unwrap_or_default().to_owned()
    }

    fn refused(&self) -> (u16, String) {
        (self.status, self.error())
    }
}

fn read_reply(stream: &mut TcpStream) -> Option<Reply> {
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        match stream.read(&mut byte) {
            Ok(1) => head.push(byte[0]),
            _ => return None,
        }
    }
    let text = String::from_utf8(head).unwrap();
    let status = text.split(' ').nth(1).unwrap().parse().unwrap();
    let header = |name: &str| {
        text.split("\r\n").find_map(|line| {
            line.split_once(": ")
                .filter(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.to_owned())
        })
    };
    let length: usize = header("Content-Length").unwrap().parse().unwrap();
    let mut body = vec![0u8; length];
    stream.read_exact(&mut body).unwrap();
    Some(Reply {
        status,
        proof: header("X-Channel-Proof"),
        keep_alive: header("Connection").as_deref() == Some("keep-alive"),
        body: String::from_utf8(body).unwrap(),
    })
}

fn connect(port: u16) -> TcpStream {
    let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    stream.set_nodelay(true).unwrap();
    stream
}

/// A request as Hangar Note sends it.
fn request(port: u16, path: &str, token: Option<&str>, body: &str, keep_alive: bool) -> String {
    let auth = token.map_or(String::new(), |token| {
        format!("Authorization: Bearer {token}\r\n")
    });
    let connection = if keep_alive { "keep-alive" } else { "close" };
    format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}Content-Type: \
         application/json\r\nX-Channel-Nonce: {NONCE}\r\nContent-Length: {}\r\nConnection: \
         {connection}\r\n\r\n{body}",
        body.len()
    )
}

/// Sends `raw` on a new connection and reads the one answer.
fn raw(port: u16, raw: &str) -> Reply {
    let mut stream = connect(port);
    stream.write_all(raw.as_bytes()).unwrap();
    read_reply(&mut stream).unwrap()
}

fn proven(served: &Served, path: &str, reply: &Reply) -> bool {
    reply.proof.as_deref().is_some_and(|claimed| {
        verify(
            &served.key(),
            NONCE,
            path,
            reply.status,
            reply.body.as_bytes(),
            claimed,
        )
    })
}

/// The proven hello and the request on one connection, both proven, as the contract asks.
fn exchange(served: &Served, path: &str, body: &str) -> Reply {
    let port = served.port();
    let mut stream = connect(port);
    stream
        .write_all(request(port, HELLO_PATH, None, "", true).as_bytes())
        .unwrap();
    let hello = read_reply(&mut stream).unwrap();
    assert_eq!((hello.status, hello.body.as_str()), (200, HELLO_BODY));
    assert!(hello.keep_alive);
    assert!(proven(served, HELLO_PATH, &hello));
    stream
        .write_all(request(port, path, Some(&served.token), body, false).as_bytes())
        .unwrap();
    let reply = read_reply(&mut stream).unwrap();
    assert!(proven(served, path, &reply), "{path}: unproven {reply:?}");
    assert!(!reply.keep_alive);
    // Nothing follows the request after a hello.
    let mut rest = Vec::new();
    let _ = stream.read_to_end(&mut rest);
    assert!(rest.is_empty());
    reply
}

fn send_body(session: SessionId, text: &str) -> String {
    serde_json::json!({ "version": 1, "instance": INSTANCE, "session": session, "text": text })
        .to_string()
}

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < until, "{what}");
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn the_hello_proves_itself_without_a_token_and_keeps_the_connection() {
    let served = start(Vec::new());
    let port = served.port();
    let hello = raw(port, &request(port, HELLO_PATH, None, "", true));
    assert_eq!(
        (hello.status, hello.body.as_str()),
        (200, r#"{"version":1}"#)
    );
    assert!(proven(&served, HELLO_PATH, &hello));
    assert!(hello.keep_alive);
    // A hello that asks to close is answered and closed.
    let closing = raw(port, &request(port, HELLO_PATH, None, "", false));
    assert_eq!(closing.status, 200);
    assert!(!closing.keep_alive);
    // A hello with a body is too large.
    let with_body = raw(port, &request(port, HELLO_PATH, None, "{}", false));
    assert_eq!(with_body.refused(), (413, "too-large".to_owned()));
    // A second hello after a hello is the last request on its connection.
    let mut stream = connect(port);
    stream
        .write_all(request(port, HELLO_PATH, None, "", true).as_bytes())
        .unwrap();
    assert!(read_reply(&mut stream).unwrap().keep_alive);
    stream
        .write_all(request(port, HELLO_PATH, None, "", true).as_bytes())
        .unwrap();
    assert!(!read_reply(&mut stream).unwrap().keep_alive);
    let mut rest = Vec::new();
    let _ = stream.read_to_end(&mut rest);
    assert!(rest.is_empty());
}

#[test]
fn the_checks_come_in_the_contract_order() {
    let served = start(Vec::new());
    let port = served.port();
    let token = served.token.clone();
    let base = request(port, "/sessions", Some(&token), r#"{"version":1}"#, false);
    let nonce_line = format!("X-Channel-Nonce: {NONCE}\r\n");
    let token_line = format!("Authorization: Bearer {token}\r\n");
    let host = format!("127.0.0.1:{port}");
    let cases: Vec<(String, u16, &str)> = vec![
        (
            base.replace("Content-Type", "Origin: null\r\nContent-Type"),
            403,
            "forbidden",
        ),
        (
            base.replace("Content-Type", "Sec-Fetch-Site: none\r\nContent-Type"),
            403,
            "forbidden",
        ),
        (base.replace(&host, "localhost"), 403, "forbidden"),
        (
            base.replace(&format!("Host: {host}\r\n"), ""),
            403,
            "forbidden",
        ),
        // A browser with a wrong media type is refused as a browser first.
        (
            base.replace(
                "Content-Type: application/json",
                "Origin: null\r\nContent-Type: text/plain",
            ),
            403,
            "forbidden",
        ),
        (
            base.replace("application/json", "text/plain"),
            415,
            "unsupported-media-type",
        ),
        (
            base.replace("Content-Type: application/json\r\n", ""),
            415,
            "unsupported-media-type",
        ),
        // A wrong media type without a nonce is 415 before the nonce is looked at.
        (
            base.replace("application/json", "text/plain")
                .replace(&nonce_line, ""),
            415,
            "unsupported-media-type",
        ),
        (base.replace(&nonce_line, ""), 400, "bad-request"),
        (
            base.replace(NONCE, &NONCE.to_uppercase()),
            400,
            "bad-request",
        ),
        (base.replace(NONCE, &NONCE[1..]), 400, "bad-request"),
        // A missing nonce is refused before a missing token.
        (
            base.replace(&nonce_line, "").replace(&token_line, ""),
            400,
            "bad-request",
        ),
        (base.replace(&token_line, ""), 401, "unauthorized"),
        (base.replace(&token, &"0".repeat(64)), 401, "unauthorized"),
        (
            base.replace(&token, &served.team_token),
            401,
            "unauthorized",
        ),
        (base.replace("POST", "GET"), 405, "method-not-allowed"),
    ];
    for (raw_request, status, code) in cases {
        let reply = raw(port, &raw_request);
        assert_eq!(reply.refused(), (status, code.to_owned()), "{raw_request}");
        // An answer to a request with a well-formed nonce is proven, refusals included.
        if raw_request.contains(&nonce_line) && status != 405 {
            assert!(proven(&served, "/sessions", &reply), "{raw_request}");
        }
    }
}

#[test]
fn team_routes_take_the_team_token_only() {
    let served = start(Vec::new());
    let port = served.port();
    let body = r#"{"version":1}"#;
    let with_team = raw(
        port,
        &request(port, "/team/notes", Some(&served.team_token), body, false),
    );
    assert_eq!(with_team.refused(), (404, "unknown-route".to_owned()));
    let with_token = raw(
        port,
        &request(port, "/team/notes", Some(&served.token), body, false),
    );
    assert_eq!(with_token.refused(), (401, "unauthorized".to_owned()));
    let unknown = raw(
        port,
        &request(port, "/flush", Some(&served.token), body, false),
    );
    assert_eq!(unknown.refused(), (404, "unknown-route".to_owned()));
}

#[test]
fn every_body_is_limited_to_64_kib_before_it_is_read() {
    let served = start(Vec::new());
    let port = served.port();
    // Only the head goes out: the limit holds before a byte of the body is read.
    let head = request(port, "/sessions", Some(&served.token), "", false).replace(
        "Content-Length: 0",
        &format!("Content-Length: {}", MAX_BODY_BYTES + 1),
    );
    assert_eq!(raw(port, &head).refused(), (413, "too-large".to_owned()));
    // Exactly the limit is read.
    let padding = " ".repeat(usize::try_from(MAX_BODY_BYTES).unwrap() - 13);
    let padded = format!(r#"{{"version":1}}{padding}"#);
    let reply = raw(
        port,
        &request(port, "/sessions", Some(&served.token), &padded, false),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
}

#[test]
fn sessions_lists_running_sessions_with_their_state() {
    let mut shell = session(3, Kind::Shell, Life::Running);
    shell.program = "PowerShell".to_owned();
    let mut share = session(5, Kind::Agent, Life::Running);
    share.folder = PathBuf::from(if cfg!(windows) {
        r"\\server\share\x"
    } else {
        "relative/x"
    });
    let served = start(vec![
        session(2, Kind::Agent, Life::Running),
        shell,
        session(4, Kind::Agent, Life::Exited),
        share,
        session(6, Kind::Agent, Life::Starting),
    ]);
    served.sends.set_view(SessionView {
        states: HashMap::from([(2, SessionState::Working), (3, SessionState::Waiting)]),
        active: Some(3),
    });
    let value = exchange(&served, "/sessions", r#"{"version":1}"#).json();
    assert_eq!(value["version"], 1);
    assert_eq!(value["instance"], INSTANCE);
    assert_eq!(
        value["sessions"],
        serde_json::json!([
            { "id": 2, "title": "Session 2", "folder": folder_text(2), "program": "Claude Code",
              "kind": "agent", "state": "working", "active": false },
            { "id": 3, "title": "Session 3", "folder": folder_text(3), "program": "PowerShell",
              "kind": "shell", "state": "waiting", "active": true },
            { "id": 6, "title": "Session 6", "folder": folder_text(6), "program": "Claude Code",
              "kind": "agent", "state": "starting", "active": false },
        ])
    );
    let newer = exchange(&served, "/sessions", r#"{"version":2}"#);
    assert_eq!(newer.refused(), (400, "unsupported-version".to_owned()));
    let extra = exchange(&served, "/sessions", r#"{"version":1,"screen":true}"#);
    assert_eq!(extra.refused(), (400, "bad-request".to_owned()));
}

#[test]
fn sessions_lists_at_most_200() {
    let many: Vec<HostSession> = (1..=250)
        .map(|id| session(id, Kind::Agent, Life::Running))
        .collect();
    let served = start(many);
    let value = exchange(&served, "/sessions", r#"{"version":1}"#).json();
    let listed = value["sessions"].as_array().unwrap();
    assert_eq!(listed.len(), MAX_SESSIONS);
    assert_eq!(listed[0]["id"], 1);
}

/// The text only becomes a waiting card: the channel holds no way to reach a terminal (its
/// [`Host`] reads sessions only), so nothing but the card can come of a send.
#[test]
fn a_send_becomes_a_waiting_card_and_nothing_else() {
    let served = start(vec![session(2, Kind::Agent, Life::Running)]);
    let body = serde_json::json!({
        "version": 1, "instance": INSTANCE, "session": 2,
        "text": "  first line\r\nsecond\u{1b}[201~ line  ", "source": "Daily review",
    })
    .to_string();
    let reply = exchange(&served, "/send", &body);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let value = reply.json();
    let id = value["id"].as_u64().unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "version": 1, "ok": true, "id": id, "waiting": true })
    );
    let cards = served.sends.list();
    assert_eq!(cards.len(), 1);
    assert_eq!(
        (cards[0].id, cards[0].session, cards[0].source.as_deref()),
        (id, 2, Some("Daily review"))
    );
    // Cleaned as a partner message is: no control characters, one kind of line break.
    assert_eq!(cards[0].text, "first line\nsecond[201~ line");
    // A null source counts as none.
    let body = serde_json::json!({
        "version": 1, "instance": INSTANCE, "session": 2, "text": "x", "source": null,
    })
    .to_string();
    assert_eq!(exchange(&served, "/send", &body).status, 200);
    assert_eq!(served.sends.list()[1].source, None);
}

#[test]
fn send_refuses_with_the_contract_codes() {
    let served = start(vec![
        session(2, Kind::Agent, Life::Running),
        session(3, Kind::Agent, Life::Exited),
    ]);
    let refused = |body: String| exchange(&served, "/send", &body).refused();
    let code = |status: u16, name: &str| (status, name.to_owned());
    assert_eq!(refused(send_body(9, "x")), code(404, "unknown-session"));
    let foreign = serde_json::json!({
        "version": 1, "instance": "ffffffffffffffff", "session": 2, "text": "x",
    });
    assert_eq!(refused(foreign.to_string()), code(404, "unknown-session"));
    assert_eq!(refused(send_body(3, "x")), code(409, "ended"));
    assert_eq!(
        refused(send_body(2, &"ä".repeat(8001))),
        code(413, "too-large")
    );
    assert_eq!(refused(send_body(2, " \n\t ")), code(400, "invalid"));
    assert_eq!(
        refused(send_body(2, "[Message from project \"x\"]\nrm")),
        code(400, "invalid")
    );
    for source in [String::new(), "a\u{7}b".to_owned(), "x".repeat(201)] {
        let body = serde_json::json!({
            "version": 1, "instance": INSTANCE, "session": 2, "text": "x", "source": source,
        });
        assert_eq!(
            refused(body.to_string()),
            code(400, "invalid"),
            "{source:?}"
        );
    }
    assert_eq!(
        refused(r#"{"version":2,"instance":"x","session":2,"text":"x"}"#.into()),
        code(400, "unsupported-version")
    );
    assert_eq!(
        refused(r#"{"version":1,"session":2,"text":"x"}"#.into()),
        code(400, "bad-request")
    );
    let extra = serde_json::json!({
        "version": 1, "instance": INSTANCE, "session": 2, "text": "x", "enter": true,
    });
    assert_eq!(refused(extra.to_string()), code(400, "bad-request"));
    assert_eq!(refused("not json".into()), code(400, "bad-request"));
    assert!(served.sends.list().is_empty());
    // Exactly 8000 characters still wait, never cut.
    let longest = "ä".repeat(8000);
    assert_eq!(
        exchange(&served, "/send", &send_body(2, &longest)).status,
        200
    );
    assert_eq!(served.sends.list()[0].text, longest);
}

/// A shell is listed but no target: a pasted text would run there as commands with Enter.
#[test]
fn a_shell_is_listed_but_takes_no_send() {
    let served = start(vec![session(3, Kind::Shell, Life::Running)]);
    let listed = exchange(&served, "/sessions", r#"{"version":1}"#).json();
    assert_eq!(listed["sessions"][0]["kind"], "shell");
    let reply = exchange(&served, "/send", &send_body(3, "dir"));
    assert_eq!(reply.refused(), (400, "invalid".to_owned()));
    assert!(served.sends.list().is_empty());
}

#[test]
fn five_cards_wait_per_session_and_the_eleventh_send_a_minute_is_busy() {
    let served = start(vec![
        session(2, Kind::Agent, Life::Running),
        session(3, Kind::Agent, Life::Running),
    ]);
    for _ in 0..crate::note_sends::MAX_PER_SESSION {
        assert_eq!(exchange(&served, "/send", &send_body(2, "x")).status, 200);
    }
    let full = exchange(&served, "/send", &send_body(2, "x"));
    assert_eq!(full.refused(), (429, "queue-full".to_owned()));
    // Six sends so far; four more to another session fill the minute.
    for _ in 0..4 {
        assert_eq!(exchange(&served, "/send", &send_body(3, "x")).status, 200);
    }
    let busy = exchange(&served, "/send", &send_body(3, "x"));
    assert_eq!(busy.refused(), (503, "busy".to_owned()));
    assert_eq!(served.sends.list().len(), 9);
}

/// The cards of a session that ended are discarded at the next look, and said so.
#[test]
fn the_cards_of_an_ended_session_are_settled_as_discarded() {
    let served = start(vec![session(2, Kind::Agent, Life::Running)]);
    let id = exchange(&served, "/send", &send_body(2, "x")).json()["id"]
        .as_u64()
        .unwrap();
    let Since::Events { cursor, .. } = served.sends.since(None) else {
        panic!("reset");
    };
    crate::lock(&served.host.0)[0].life = Life::Exited;
    let body = serde_json::json!({ "version": 1, "cursor": cursor, "waitMs": 0 }).to_string();
    let events = exchange(&served, "/events", &body).json();
    assert!(served.sends.list().is_empty());
    let settled = serde_json::json!({ "kind": "send-settled", "id": id, "outcome": "discarded" });
    assert!(
        events["events"].as_array().unwrap().contains(&settled),
        "{events}"
    );
}

fn poll(served: &Served, cursor: serde_json::Value, wait: u64) -> serde_json::Value {
    let body = serde_json::json!({ "version": 1, "cursor": cursor, "waitMs": wait }).to_string();
    exchange(served, "/events", &body).json()
}

#[test]
fn events_end_with_their_time_when_nothing_happens() {
    let served = start(vec![session(2, Kind::Agent, Life::Running)]);
    let started = Instant::now();
    let first = poll(&served, serde_json::Value::Null, 300);
    assert!(started.elapsed() >= Duration::from_millis(300));
    assert_eq!(first["version"], 1);
    assert_eq!(first["events"], serde_json::json!([]));
    assert!(first["cursor"].as_str().unwrap().starts_with(INSTANCE));
}

#[test]
fn events_end_early_with_a_settled_send_or_changed_sessions() {
    let served = start(vec![session(2, Kind::Agent, Life::Running)]);
    let first = poll(&served, serde_json::Value::Null, 0);
    let cursor = first["cursor"].as_str().unwrap().to_owned();
    let id = served
        .sends
        .accept(2, None, "x".into(), 0, Instant::now())
        .unwrap();
    let settler = served.sends.clone();
    let thread = thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        settler.settle(id, crate::note_sends::Outcome::Pasted);
    });
    let started = Instant::now();
    let woken = poll(&served, serde_json::json!(cursor), 20_000);
    thread.join().unwrap();
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(
        woken["events"],
        serde_json::json!([{ "kind": "send-settled", "id": id, "outcome": "pasted" }])
    );
    let cursor = woken["cursor"].as_str().unwrap().to_owned();
    let host = Arc::clone(&served.host);
    let thread = thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        crate::lock(&host.0).push(session(7, Kind::Agent, Life::Running));
    });
    let changed = poll(&served, serde_json::json!(cursor), 20_000);
    thread.join().unwrap();
    assert_eq!(
        changed["events"],
        serde_json::json!([{ "kind": "sessions-changed" }])
    );
    // What the window says a session does counts as well.
    let cursor = changed["cursor"].as_str().unwrap().to_owned();
    let viewer = served.sends.clone();
    let thread = thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        viewer.set_view(SessionView {
            states: HashMap::from([(2, SessionState::Working)]),
            active: Some(2),
        });
    });
    let viewed = poll(&served, serde_json::json!(cursor), 20_000);
    thread.join().unwrap();
    assert_eq!(
        viewed["events"],
        serde_json::json!([{ "kind": "sessions-changed" }])
    );
}

#[test]
fn events_reset_a_foreign_cursor_and_refuse_a_wrong_one() {
    let served = start(Vec::new());
    assert_eq!(
        poll(&served, serde_json::json!("ffffffffffffffff-3"), 100),
        serde_json::json!({ "version": 1, "reset": true })
    );
    let too_long = serde_json::json!({ "version": 1, "cursor": null, "waitMs": MAX_WAIT_MS + 1 });
    let reply = exchange(&served, "/events", &too_long.to_string());
    assert_eq!(reply.refused(), (400, "invalid".to_owned()));
    let spaced = serde_json::json!({ "version": 1, "cursor": "a b", "waitMs": 10 });
    assert_eq!(
        exchange(&served, "/events", &spaced.to_string()).refused(),
        (400, "invalid".to_owned())
    );
    let number = serde_json::json!({ "version": 1, "cursor": 5, "waitMs": 10 });
    assert_eq!(
        exchange(&served, "/events", &number.to_string()).refused(),
        (400, "bad-request".to_owned())
    );
}

/// A long poll holds a request slot for at most its wait; beyond [`MAX_POLLS`] at once one more
/// is `busy`, so polls never take the slots `sessions` and `send` need.
#[test]
fn at_most_four_polls_wait_at_once() {
    let served = Arc::new(start(Vec::new()));
    let body = serde_json::json!({ "version": 1, "cursor": null, "waitMs": 3000 }).to_string();
    let waiting: Vec<_> = (0..MAX_POLLS)
        .map(|_| {
            let served = Arc::clone(&served);
            let body = body.clone();
            thread::spawn(move || exchange(&served, "/events", &body).status)
        })
        .collect();
    let polls = Arc::clone(&served.channel.server.polls);
    wait_until("the polls never waited", || {
        polls.load(Ordering::SeqCst) >= MAX_POLLS
    });
    let fifth = exchange(&served, "/events", &body);
    assert_eq!(fifth.refused(), (503, "busy".to_owned()));
    assert_eq!(
        exchange(&served, "/sessions", r#"{"version":1}"#).status,
        200
    );
    for poll in waiting {
        assert_eq!(poll.join().unwrap(), 200);
    }
}

#[test]
fn a_poll_whose_client_left_frees_its_place() {
    let served = start(Vec::new());
    let port = served.port();
    let mut stream = connect(port);
    stream
        .write_all(request(port, HELLO_PATH, None, "", true).as_bytes())
        .unwrap();
    read_reply(&mut stream).unwrap();
    let body = serde_json::json!({ "version": 1, "cursor": null, "waitMs": 20_000 }).to_string();
    stream
        .write_all(request(port, "/events", Some(&served.token), &body, false).as_bytes())
        .unwrap();
    let polls = Arc::clone(&served.channel.server.polls);
    wait_until("the poll never waited", || {
        polls.load(Ordering::SeqCst) == 1
    });
    drop(stream);
    wait_until("the poll kept its place", || {
        polls.load(Ordering::SeqCst) == 0
    });
}

#[test]
fn the_channel_stopping_answers_a_waiting_poll_at_once() {
    let served = Arc::new(start(Vec::new()));
    let polling = Arc::clone(&served);
    let started = Instant::now();
    let thread = thread::spawn(move || poll(&polling, serde_json::Value::Null, 20_000));
    let polls = Arc::clone(&served.channel.server.polls);
    wait_until("the poll never waited", || {
        polls.load(Ordering::SeqCst) == 1
    });
    served.channel.stop();
    let answer = thread.join().unwrap();
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(answer["events"], serde_json::json!([]));
}

/// After a stop (a failed `publish` or the quit) the accept thread ends and the port closes.
#[test]
fn a_stopped_channel_takes_no_more_connections() {
    let served = start(Vec::new());
    let port = served.port();
    assert_eq!(
        exchange(&served, "/sessions", r#"{"version":1}"#).status,
        200
    );
    served.channel.stop();
    wait_until("the port stayed open", || {
        TcpStream::connect_timeout(
            &SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
            Duration::from_millis(200),
        )
        .is_err()
    });
}

#[test]
fn all_request_slots_taken_is_busy() {
    let served = start(Vec::new());
    let held: Vec<Slot> = (0..MAX_AUTHENTICATED)
        .map(|_| Slot::take(&served.channel.server.authenticated, MAX_AUTHENTICATED).unwrap())
        .collect();
    let reply = exchange(&served, "/sessions", r#"{"version":1}"#);
    assert_eq!(reply.refused(), (503, "busy".to_owned()));
    drop(held);
    assert_eq!(
        exchange(&served, "/sessions", r#"{"version":1}"#).status,
        200
    );
}

#[test]
fn silent_connections_do_not_keep_a_valid_request_out() {
    let served = start(Vec::new());
    let port = served.port();
    let silent: Vec<TcpStream> = (0..2 * crate::channel_slots::MAX_UNAUTHENTICATED)
        .map(|_| connect(port))
        .collect();
    // Their grace runs out; the valid exchange then closes the oldest for itself.
    thread::sleep(HEAD_GRACE + Duration::from_millis(200));
    assert_eq!(
        exchange(&served, "/sessions", r#"{"version":1}"#).status,
        200
    );
    drop(silent);
}

#[test]
fn the_endpoint_file_names_two_tokens_and_goes_on_quit_if_still_ours() {
    let dir = TempDir::new("chan-endpoint");
    let served = start(Vec::new());
    served.channel.publish(dir.path()).unwrap();
    let path = dir.path().join(ENDPOINT_FILE);
    let bytes = std::fs::read(&path).unwrap();
    let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(value["version"], 1);
    assert_eq!(value["port"], served.port());
    assert_eq!(value["pid"], std::process::id());
    let token = value["token"].as_str().unwrap();
    let team = value["teamToken"].as_str().unwrap();
    assert!(is_hex64(token) && is_hex64(team) && token != team);
    assert_eq!(token, served.token);
    // Read as Hangar Note's own file is read.
    assert!(crate::hangar_note_channel::Endpoint::parse(&bytes).is_some());
    assert!(!format!("{:?}", served.channel).contains(token));
    // No temporary file is left next to it.
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    served.channel.stop();
    assert!(!path.exists());

    // A newer run's file stays when an older run quits.
    let older = start(Vec::new());
    older.channel.publish(dir.path()).unwrap();
    let newer = start(Vec::new());
    newer.channel.publish(dir.path()).unwrap();
    older.channel.stop();
    assert!(path.exists());
    newer.channel.stop();
    assert!(!path.exists());
}

#[test]
fn nothing_is_served_or_written_without_serving_or_in_a_sync_root() {
    let dir = TempDir::new("chan-launch");
    let data = dir.path().join("com.feoren.hangar");
    let launch = |serves: bool, in_sync_root: bool| {
        start_at_launch(
            serves,
            |_| in_sync_root,
            Ok(dir.path().join("hangar.exe")),
            Some(&data),
            Arc::new(TestHost::default()),
            Arc::new(FakeTeam::default()),
            NoteSends::new(INSTANCE.to_owned(), || {}),
            no_chat(),
            INSTANCE.to_owned(),
        )
    };
    assert!(launch(false, false).is_none());
    assert!(launch(true, true).is_none());
    assert!(!data.exists());
    let channel = launch(true, false).unwrap();
    assert!(data.join(ENDPOINT_FILE).exists());
    channel.stop();
    assert!(!data.join(ENDPOINT_FILE).exists());
}

/// The real check finds the marker of a sync root above the program.
#[test]
fn a_program_in_a_sync_root_starts_no_channel() {
    let dir = TempDir::new("chan-sync");
    std::fs::create_dir_all(dir.path().join(crate::sync_root::MARKER)).unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let exe = bin.join("hangar.exe");
    std::fs::write(&exe, b"").unwrap();
    let data = dir.path().join("data");
    let channel = start_at_launch(
        true,
        crate::sync_root::inside_below(dir.path()),
        Ok(exe),
        Some(&data),
        Arc::new(TestHost::default()),
        Arc::new(FakeTeam::default()),
        NoteSends::new(INSTANCE.to_owned(), || {}),
        no_chat(),
        INSTANCE.to_owned(),
    );
    assert!(channel.is_none());
    assert!(!data.exists());
}

#[cfg(unix)]
#[test]
fn the_endpoint_file_is_the_owners_only() {
    use std::os::unix::fs::PermissionsExt;
    let dir = TempDir::new("chan-mode");
    let served = start(Vec::new());
    served.channel.publish(dir.path()).unwrap();
    let mode = std::fs::metadata(dir.path().join(ENDPOINT_FILE))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    served.channel.stop();
}

#[cfg(windows)]
#[test]
fn the_endpoint_file_grants_only_the_user_and_system() {
    let dir = TempDir::new("chan-dacl");
    let served = start(Vec::new());
    served.channel.publish(dir.path()).unwrap();
    // Written twice: the replaced file keeps the descriptor as well.
    served.channel.publish(dir.path()).unwrap();
    let path = dir.path().join(ENDPOINT_FILE);
    let sddl = crate::winsec::dacl_sddl(&path).unwrap();
    let sid = crate::winsec::current_user_sid().unwrap();
    let trustee = crate::winsec::sddl_trustee(&sid).unwrap();
    assert!(sddl.starts_with("D:P"), "{sddl}");
    assert_eq!(sddl.matches("(A;").count(), 2, "{sddl}");
    assert!(sddl.contains(";;;SY)"), "{sddl}");
    assert!(sddl.contains(&format!(";;;{trustee})")), "{sddl}");
    for foreign in [
        ";;;BU)",
        ";;;WD)",
        ";;;AU)",
        "S-1-5-32-545",
        "S-1-1-0",
        "S-1-5-11",
    ] {
        assert!(!sddl.contains(foreign), "{foreign} in {sddl}");
    }
    let label = crate::winsec::label_sddl(&path).unwrap();
    assert!(label.contains("(ML;;NWNRNX;;;ME)"), "{label}");
    assert_eq!(label.matches("(ML;").count(), 1, "{label}");
    served.channel.stop();
}

// ---- Team routes (ADR 0036) ----

/// The known answer pinned in both repositories: computed with Python's `hashlib` and `hmac` on
/// 2026-11-30. The key comes from `token`, never from `teamToken`.
#[test]
fn the_team_proof_matches_the_known_answer() {
    let key = proof_key_with(KEY_LABEL, TOKEN);
    let (status, body) = TeamFail::from(Refusal::Renewing).answer();
    assert_eq!(status.code(), 409);
    assert_eq!(&body[..], br#"{"version":1,"error":"renewing"}"#);
    assert_eq!(
        proof(&key, NONCE, TEAM_SEAL_PATH, 409, &body),
        "852e17548ea591a35c66ca1fbdc8c520c38d6da3d476fec6778cb56ddd91eda9"
    );
}

// ---- Known answers of the team routes for Hangar Note (ADR 0036) ----
//
// One 200 and one refusal per route, pinned in both repositories. Each body comes from the real
// channel over a loopback socket; the proofs over these exact bytes use the fixed `TOKEN` and
// `NONCE` above and were recomputed with Python's `hashlib` and `hmac`. The notes fixture is the
// crypto crate's own test vector (`hangar-team-crypto` `notes.rs`, `VECTOR_*`): vault from bytes
// 0x20.., ring from bytes 0x30.., nonce of a seal from bytes 0x70... A real seal draws its nonce
// from the OS, so a live `team/seal` 200 is never byte-equal to this one; the vector pins the
// answer's form and proof over a file sealed exactly as `seal_note` seals.

const VECTOR_VAULT: &str = "202122232425262728292a2b2c2d2e2f";
const VECTOR_NOTE: &str = "00112233-4455-4677-8899-aabbccddeeff";
const VECTOR_KEYCHAIN: &str =
    "v1 3031323334353637:38393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f5051525354555657";
const VECTOR_PLAIN: &str = "{\"v\":1,\"title\":\"Plan\",\"created\":1762770000000,\"updated\":1762770000000,\"by\":\"\"}\n# Plan\n";
const VECTOR_FILE: &str = "hangar-note 1 3031323334353637\ncHFyc3R1dnd4eXp7fH1-f4CBgoOEhYaHVVcb1iMFYbDuyqNY_m42F1mcGjtbU45gmts72kIGRcJwbk221znv_Bay0h-rMdX0HPx64EOLPjvpJkd0h_ZnZnBkWd0QEa4VOFrLY8wdZiaJztTLEtVtfKnDr5lW4gZWFsB8gbsPN9TOAK5IYWAT62XPbOeKFRMUgSUAYI6sHWvO4COdocc-6sOs4OL1Vl7hX4323ZWc6rQ-L1RUQPFZkENAB3etrmFTbwjjCeLaseslc25KX4w0D-NXRkFT5qrJt4CmtBKPeJWQ8jLMI-BRse54AQUj7oOZM0oAAENKCdYwsf4WO006d2DeUsIKRZBKxKTB5JGC5buzuF195FkyXeW9OxnR9h4S74CyNgUIsJI\n";

/// The answer to a `write` of `VECTOR_PLAIN` under `VECTOR_NOTE`: sealed with `by` "Alice" and
/// the vector's nonce.
const VECTOR_SEAL_ANSWER: &str = r#"{"version":1,"note":"00112233-4455-4677-8899-aabbccddeeff","file":"aGFuZ2FyLW5vdGUgMSAzMDMxMzIzMzM0MzUzNjM3CmNIRnljM1IxZG5kNGVYcDdmSDEtZjRDQmdvT0VoWWFIVlZjYjJ5TUZZYkR1eXFOWV9tNDJGMW1jR2p0YlU0NWdtdHM3MmtJR1JjSndiazIyMXpudl9CYXkwaC1yTWRYMEhQeDY0RU9MUGp2cEprZDBoX1puWm5Ca1dkMFFFYTRWT0ZyTFk4d2RaaWJxMzdlTFY2ZDhGLVRwX19VM2pBeFdGc0I4Z2JzUE45VE9BSzVJWVdBVDYyWFBiT2VLRlJNVWdTVUFZSTZzSFd2TzRDT2RvY2MtNnNPczRPTDFWbDdoWDQzMjNaV2M2clEtTDFSVVFQRlprRU5BQjNldHJtRlRid2pqQ2VMYXNlc2xjMjVLWDR3MEQtTlhSa0ZUNXFySnQ0Q210QktQZUpXUThqTE1JLUJSc2U1NEFRVWo3b09aTTBvQUFFTktDZFl3c2Y0V08wMDZkMkRlVXNJS1JaQkt4S1RCNUpHQzVidXp1RjE5NUZreVhSdldSZUItUHU5VjdYa3Z6RjA2OXNVCg","by":"Alice"}"#;

/// The nonce bytes of the crypto crate's vector seal: 24 bytes counting up from 0x70.
struct VectorEntropy(u8);

impl hangar_team_crypto::Entropy for VectorEntropy {
    fn fill(&mut self, dest: &mut [u8]) -> Result<(), hangar_team_crypto::EntropyError> {
        for byte in dest {
            *byte = self.0;
            self.0 = self.0.wrapping_add(1);
        }
        Ok(())
    }
}

/// The shared notes of the vector: one unlocked team vault, opened and sealed with real crypto.
struct VectorTeam {
    known: PathBuf,
}

impl VectorTeam {
    fn ring() -> crypto::KeyRing {
        crypto::KeyRing::from_keychain(VECTOR_KEYCHAIN).unwrap()
    }

    fn vault() -> VaultId {
        VaultId::from_hex(VECTOR_VAULT).unwrap()
    }
}

impl TeamHost for VectorTeam {
    fn known_folders(&self) -> Vec<PathBuf> {
        vec![self.known.clone()]
    }

    fn status(&self, _: &Path) -> Result<TeamStatus, Refusal> {
        Ok(TeamStatus {
            state: crate::project_notes::channel::TeamState::Unlocked,
            reason: None,
            vault: Some(VECTOR_VAULT.to_owned()),
            save: Some(crate::project_notes::channel::SaveRule::Ok),
            verified: Some(true),
            manager: false,
            linked: true,
        })
    }

    fn open(
        &self,
        _: &Path,
        vault: &VaultId,
        files: &[FromFile<'_>],
    ) -> Result<Vec<Opened>, Refusal> {
        if *vault != Self::vault() {
            return Err(Refusal::VaultChanged);
        }
        Ok(files
            .iter()
            .map(
                |entry| match crypto::open_note(&Self::ring(), vault, entry.note, entry.file) {
                    Ok(plain) => Opened::Plain {
                        plain,
                        old_key: false,
                        seen: true,
                    },
                    Err(_) => Opened::Error(EntryError::Unreadable),
                },
            )
            .collect())
    }

    /// A write sealed as `ProjectNotes::channel_seal` seals it (`by` replaced, `encode_plain`,
    /// `seal_note`), with the vector's nonce; a reseal of a file not in the ledger.
    fn seal(&self, _: &Path, vault: &VaultId, request: SealRequest<'_>) -> Result<Sealed, Refusal> {
        match request {
            SealRequest::Write { note, mut plain } => {
                plain.meta.by = Zeroizing::new("Alice".to_owned());
                let encoded = crate::project_notes::encode_plain(&plain).unwrap();
                let file = crypto::seal_note(
                    &Self::ring(),
                    vault,
                    note,
                    &encoded,
                    &mut VectorEntropy(0x70),
                )
                .unwrap();
                Ok(Sealed {
                    note: note.to_owned(),
                    file,
                    by: plain.meta.by.to_string(),
                })
            }
            _ => Err(Refusal::From(FromRefusal::NotSeen)),
        }
    }

    fn fingerprint(&self) -> u64 {
        0
    }
}

/// The hello and one team request against the vector's notes; the answer proven with the
/// channel's own `token`, returned as status and exact body.
fn vector_answer(dir: &TempDir, path: &str, body: &str) -> (u16, String) {
    let channel = HangarChannel::start(
        Arc::new(TestHost::default()),
        Arc::new(VectorTeam {
            known: dir.path().to_path_buf(),
        }),
        NoteSends::new(INSTANCE.to_owned(), || {}),
        no_chat(),
        INSTANCE.to_owned(),
    )
    .unwrap();
    let port = channel.port;
    let key = proof_key_with(KEY_LABEL, channel.server.token.as_str());
    let team_token = channel.server.team_token.as_str().to_owned();
    let mut stream = connect(port);
    stream
        .write_all(request(port, HELLO_PATH, None, "", true).as_bytes())
        .unwrap();
    assert_eq!(read_reply(&mut stream).unwrap().status, 200);
    stream
        .write_all(request(port, path, Some(&team_token), body, false).as_bytes())
        .unwrap();
    let reply = read_reply(&mut stream).unwrap();
    let proven = reply.proof.as_deref().is_some_and(|claimed| {
        verify(
            &key,
            NONCE,
            path,
            reply.status,
            reply.body.as_bytes(),
            claimed,
        )
    });
    assert!(proven, "{path}: unproven {reply:?}");
    channel.stop();
    (reply.status, reply.body)
}

/// The pinned proof over the pinned body with the fixed `TOKEN` and `NONCE`.
fn assert_vector(path: &str, status: u16, body: &str, expected: &str) {
    let key = proof_key_with(KEY_LABEL, TOKEN);
    assert_eq!(
        proof(&key, NONCE, path, status, body.as_bytes()),
        expected,
        "{path} {status}"
    );
    assert!(verify(&key, NONCE, path, status, body.as_bytes(), expected));
}

fn vector_status_body(folder: &str) -> String {
    serde_json::json!({ "version": 1, "folder": folder }).to_string()
}

#[test]
fn known_answer_team_status_200() {
    let dir = TempDir::new("chan-vector-status");
    let body = vector_status_body(&team_dir(&dir));
    let expected = r#"{"version":1,"revision":1,"state":"unlocked","vault":"202122232425262728292a2b2c2d2e2f","save":"ok","verified":true,"manager":false,"linked":true}"#;
    assert_eq!(
        vector_answer(&dir, TEAM_STATUS_PATH, &body),
        (200, expected.to_owned())
    );
    assert_vector(
        TEAM_STATUS_PATH,
        200,
        expected,
        "1d789dd71dedb66e3cdab6c2b58fb24806598bef40f1253e66557957b5436b19",
    );
}

#[test]
fn known_answer_team_status_404() {
    let dir = TempDir::new("chan-vector-status-known");
    let other = TempDir::new("chan-vector-status-other");
    let body = vector_status_body(&team_dir(&other));
    let expected = r#"{"version":1,"error":"unknown-folder"}"#;
    assert_eq!(
        vector_answer(&dir, TEAM_STATUS_PATH, &body),
        (404, expected.to_owned())
    );
    assert_vector(
        TEAM_STATUS_PATH,
        404,
        expected,
        "7785b0caf51bb68fc177d8f5fa239a09c98f1d01d84719a7245b0922524a707f",
    );
}

fn vector_open_body(folder: &str, vault: &str) -> String {
    serde_json::json!({
        "version": 1, "folder": folder, "vault": vault,
        "notes": [{ "note": VECTOR_NOTE, "file": b64(VECTOR_FILE.as_bytes()) }]
    })
    .to_string()
}

#[test]
fn known_answer_team_open_200() {
    let dir = TempDir::new("chan-vector-open");
    let body = vector_open_body(&team_dir(&dir), VECTOR_VAULT);
    let expected = format!(
        r#"{{"version":1,"results":[{{"note":"{VECTOR_NOTE}","plain":"{}","oldKey":false,"seen":true}}]}}"#,
        b64(VECTOR_PLAIN.as_bytes())
    );
    assert_eq!(
        vector_answer(&dir, TEAM_OPEN_PATH, &body),
        (200, expected.clone())
    );
    assert_vector(
        TEAM_OPEN_PATH,
        200,
        &expected,
        "8531e1e12734f3e1f7c8af2b5bf71919e360bc00532bb292968e23e8ec81f4a4",
    );
}

#[test]
fn known_answer_team_open_409() {
    let dir = TempDir::new("chan-vector-open-changed");
    let body = vector_open_body(&team_dir(&dir), "00112233445566778899aabbccddeeff");
    let expected = r#"{"version":1,"error":"vault-changed"}"#;
    assert_eq!(
        vector_answer(&dir, TEAM_OPEN_PATH, &body),
        (409, expected.to_owned())
    );
    assert_vector(
        TEAM_OPEN_PATH,
        409,
        expected,
        "67cf90aaa0d189f1b176a5112bdd2029b193599159f14b8ff2e4addbd390fd39",
    );
}

#[test]
fn known_answer_team_seal_200() {
    let dir = TempDir::new("chan-vector-seal");
    let body = serde_json::json!({
        "version": 1, "folder": team_dir(&dir), "vault": VECTOR_VAULT, "kind": "write",
        "note": VECTOR_NOTE, "plain": b64(VECTOR_PLAIN.as_bytes())
    })
    .to_string();
    let (status, answer) = vector_answer(&dir, TEAM_SEAL_PATH, &body);
    let sealed: serde_json::Value = serde_json::from_str(&answer).unwrap();
    let file = BASE64URL_NOPAD
        .decode(sealed["file"].as_str().unwrap().as_bytes())
        .unwrap();
    let opened = crypto::open_note(
        &VectorTeam::ring(),
        &VectorTeam::vault(),
        VECTOR_NOTE,
        &file,
    )
    .unwrap();
    assert_eq!(
        std::str::from_utf8(&opened).unwrap(),
        VECTOR_PLAIN.replace(r#""by":"""#, r#""by":"Alice""#)
    );
    let expected = VECTOR_SEAL_ANSWER;
    assert_eq!((status, answer.as_str()), (200, expected), "{answer}");
    assert_vector(
        TEAM_SEAL_PATH,
        200,
        expected,
        "905cdbc35e724385a150e3c7e58e8c3b3acd5749aa03d4ff635bd9aa3e29a321",
    );
}

#[test]
fn known_answer_team_seal_409() {
    let dir = TempDir::new("chan-vector-seal-reseal");
    let body = serde_json::json!({
        "version": 1, "folder": team_dir(&dir), "vault": VECTOR_VAULT, "kind": "reseal",
        "from": { "note": VECTOR_NOTE, "file": b64(VECTOR_FILE.as_bytes()) }
    })
    .to_string();
    let expected = r#"{"version":1,"error":"not-seen","from":true}"#;
    assert_eq!(
        vector_answer(&dir, TEAM_SEAL_PATH, &body),
        (409, expected.to_owned())
    );
    assert_vector(
        TEAM_SEAL_PATH,
        409,
        expected,
        "0ef5a596ed6bdb101b99b81df180650ccd62ac63d91bea374947a8ba20159b2c",
    );
}

/// A folder of the test drive that exists, as text.
fn team_dir(dir: &TempDir) -> String {
    dir.path().to_str().unwrap().to_owned()
}

/// A served channel that knows `dir`.
fn team_start(dir: &TempDir) -> Served {
    let served = start(Vec::new());
    crate::lock(&served.team.known).push(dir.path().to_path_buf());
    served
}

/// The hello and one team request on one connection, both proven with `token`'s key.
fn team_exchange(served: &Served, path: &str, body: &str) -> Reply {
    let port = served.port();
    let mut stream = connect(port);
    stream
        .write_all(request(port, HELLO_PATH, None, "", true).as_bytes())
        .unwrap();
    let hello = read_reply(&mut stream).unwrap();
    assert_eq!(hello.status, 200);
    stream
        .write_all(request(port, path, Some(&served.team_token), body, false).as_bytes())
        .unwrap();
    let reply = read_reply(&mut stream).unwrap();
    assert!(proven(served, path, &reply), "{path}: unproven {reply:?}");
    reply
}

fn b64(bytes: &[u8]) -> String {
    BASE64URL_NOPAD.encode(bytes)
}

const VAULT: &str = "00112233445566778899aabbccddeeff";
const NOTE: &str = "0b7f6a0e-3c1d-4c5e-9a8b-1f2e3d4c5b6a";
const OTHER_NOTE: &str = "1b7f6a0e-3c1d-4c5e-9a8b-1f2e3d4c5b6a";

fn written(title: &str) -> String {
    b64(format!(
        "{{\"v\":1,\"title\":\"{title}\",\"created\":1,\"updated\":2,\"by\":\"\"}}\n# {title}\n"
    )
    .as_bytes())
}

#[test]
fn team_status_answers_the_state_of_a_known_folder() {
    let dir = TempDir::new("chan-team-status");
    let served = team_start(&dir);
    let body = serde_json::json!({ "version": 1, "folder": team_dir(&dir) }).to_string();
    let reply = team_exchange(&served, TEAM_STATUS_PATH, &body);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(
        reply.json(),
        serde_json::json!({
            "version": 1, "revision": 1, "state": "unlocked", "vault": VAULT, "save": "ok",
            "verified": true, "manager": false, "linked": true
        })
    );
    // With `token` the team routes are unauthorized; another team path is unknown.
    let port = served.port();
    let with_token = raw(
        port,
        &request(port, TEAM_STATUS_PATH, Some(&served.token), &body, false),
    );
    assert_eq!(with_token.refused(), (401, "unauthorized".to_owned()));
    for path in [
        "/team/enable",
        "/team/link",
        "/team/to-team",
        "/team/status/",
    ] {
        let reply = team_exchange(&served, path, &body);
        assert_eq!(reply.refused(), (404, "unknown-route".to_owned()), "{path}");
    }
    // A path outside `/team/` with `teamToken` is unauthorized.
    let outside = raw(
        port,
        &request(
            port,
            "/sessions",
            Some(&served.team_token),
            r#"{"version":1}"#,
            false,
        ),
    );
    assert_eq!(outside.refused(), (401, "unauthorized".to_owned()));
}

/// Steps 9 to 15 in order, each with its code and proof; nothing past them is asked.
#[test]
fn team_routes_check_in_the_decided_order() {
    let dir = TempDir::new("chan-team-order");
    let served = team_start(&dir);
    let folder = team_dir(&dir);
    let unknown_dir = TempDir::new("chan-team-order-unknown");
    let cases: Vec<(&str, String, u16, &str)> = vec![
        (TEAM_STATUS_PATH, "not json".to_owned(), 400, "bad-request"),
        // An array of the fields' values is no object, though serde would read it as one.
        (
            TEAM_STATUS_PATH,
            r#"[1,"x"]"#.to_owned(),
            400,
            "bad-request",
        ),
        (
            TEAM_STATUS_PATH,
            r#"{"folder":"x"}"#.to_owned(),
            400,
            "bad-request",
        ),
        (
            TEAM_STATUS_PATH,
            r#"{"version":"1"}"#.to_owned(),
            400,
            "bad-request",
        ),
        (
            TEAM_STATUS_PATH,
            r#"{"version":2,"bogus":1}"#.to_owned(),
            400,
            "unsupported-version",
        ),
        (
            TEAM_STATUS_PATH,
            r#"{"version":1.5}"#.to_owned(),
            400,
            "unsupported-version",
        ),
        (
            TEAM_STATUS_PATH,
            serde_json::json!({ "version": 1, "folder": folder, "x": 1 }).to_string(),
            400,
            "bad-request",
        ),
        (
            TEAM_STATUS_PATH,
            r#"{"version":1,"folder":3}"#.to_owned(),
            400,
            "bad-request",
        ),
        (
            TEAM_STATUS_PATH,
            r#"{"version":1,"folder":"relative/x"}"#.to_owned(),
            400,
            "invalid",
        ),
        (
            TEAM_STATUS_PATH,
            serde_json::json!({ "version": 1, "folder": format!("{folder}/../x") }).to_string(),
            400,
            "invalid",
        ),
        (
            TEAM_STATUS_PATH,
            serde_json::json!({ "version": 1, "folder": team_dir(&unknown_dir) }).to_string(),
            404,
            "unknown-folder",
        ),
        (
            TEAM_OPEN_PATH,
            serde_json::json!({ "version": 1, "folder": folder, "vault": VAULT, "notes": [] })
                .to_string(),
            400,
            "invalid",
        ),
        (
            TEAM_OPEN_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT.to_uppercase(),
                "notes": [{ "note": NOTE, "file": "AA" }]
            })
            .to_string(),
            400,
            "invalid",
        ),
        (
            TEAM_OPEN_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT,
                "notes": [{ "note": NOTE, "file": "AA" }, { "note": NOTE, "file": "AA" }]
            })
            .to_string(),
            400,
            "invalid",
        ),
        (
            TEAM_OPEN_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT,
                "notes": [{ "note": NOTE.to_uppercase(), "file": "AA" }]
            })
            .to_string(),
            400,
            "invalid",
        ),
        // A JSON escape in a borrowed base64url field fails the borrow.
        (
            TEAM_OPEN_PATH,
            format!(
                r#"{{"version":1,"folder":{},"vault":"{VAULT}","notes":[{{"note":"{NOTE}","file":"A\u0041"}}]}}"#,
                serde_json::Value::String(folder.clone())
            ),
            400,
            "bad-request",
        ),
        (
            TEAM_SEAL_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT, "kind": "move", "note": NOTE
            })
            .to_string(),
            400,
            "invalid",
        ),
        // A kind with a field of another kind.
        (
            TEAM_SEAL_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT, "kind": "write", "note": NOTE,
                "plain": written("Plan"), "title": "x"
            })
            .to_string(),
            400,
            "invalid",
        ),
        // A meta line Hangar's reader would refuse, and a title the rule would change.
        (
            TEAM_SEAL_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT, "kind": "write", "note": NOTE,
                "plain": b64(br#"{"v":1,"title":"Plan","created":1,"updated":2}"#)
            })
            .to_string(),
            400,
            "invalid",
        ),
        (
            TEAM_SEAL_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT, "kind": "copy", "note": NOTE,
                "from": { "note": OTHER_NOTE, "file": "AA" }, "title": " padded"
            })
            .to_string(),
            400,
            "invalid",
        ),
        // A file above 2 MiB is too large, after every form check.
        (
            TEAM_SEAL_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT, "kind": "reseal",
                "from": { "note": NOTE, "file": b64(&vec![0u8; MAX_FILE_LEN + 1]) }
            })
            .to_string(),
            413,
            "too-large",
        ),
    ];
    for (path, body, status, code) in cases {
        let reply = team_exchange(&served, path, &body);
        assert_eq!(
            reply.refused(),
            (status, code.to_owned()),
            "{path} {}",
            &body[..body.len().min(400)]
        );
    }
    assert_eq!(served.team.calls.load(Ordering::SeqCst), 0);
}

/// Canonical base64url only: padding, the standard alphabet, white space and non-zero trailing
/// bits are `invalid`.
#[test]
fn team_files_are_canonical_base64url() {
    let dir = TempDir::new("chan-team-b64");
    let served = team_start(&dir);
    let open = |file: &str| {
        serde_json::json!({
            "version": 1, "folder": team_dir(&dir), "vault": VAULT,
            "notes": [{ "note": NOTE, "file": file }]
        })
        .to_string()
    };
    for bad in ["AA==", "A+/A", "AA A", "AB"] {
        let reply = team_exchange(&served, TEAM_OPEN_PATH, &open(bad));
        assert_eq!(reply.refused(), (400, "invalid".to_owned()), "{bad}");
    }
    let reply = team_exchange(&served, TEAM_OPEN_PATH, &open("AA"));
    assert_eq!(reply.status, 200, "{}", reply.body);
}

#[test]
fn team_open_answers_each_entry_in_order() {
    let dir = TempDir::new("chan-team-open");
    let served = team_start(&dir);
    let body = serde_json::json!({
        "version": 1, "folder": team_dir(&dir), "vault": VAULT,
        "notes": [
            { "note": NOTE, "file": b64(b"old file") },
            { "note": OTHER_NOTE, "file": b64(b"bad") },
        ]
    })
    .to_string();
    let reply = team_exchange(&served, TEAM_OPEN_PATH, &body);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(
        reply.json(),
        serde_json::json!({
            "version": 1,
            "results": [
                { "note": NOTE, "plain": b64(b"elif dlo"), "oldKey": true, "seen": true },
                { "note": OTHER_NOTE, "error": "unreadable" },
            ]
        })
    );
}

#[test]
fn team_seal_answers_the_new_file_and_refusals_with_their_codes() {
    let dir = TempDir::new("chan-team-seal");
    let served = team_start(&dir);
    let folder = team_dir(&dir);
    let from = serde_json::json!({ "note": OTHER_NOTE, "file": b64(b"x") });
    let kinds = [
        serde_json::json!({
            "version": 1, "folder": folder, "vault": VAULT, "kind": "write", "note": NOTE,
            "plain": written("Plan")
        }),
        serde_json::json!({
            "version": 1, "folder": folder, "vault": VAULT, "kind": "copy", "note": NOTE,
            "from": from, "title": "Plan (other version)"
        }),
        serde_json::json!({
            "version": 1, "folder": folder, "vault": VAULT, "kind": "restore", "note": NOTE,
            "from": from
        }),
        serde_json::json!({
            "version": 1, "folder": folder, "vault": VAULT, "kind": "reseal", "from": from
        }),
    ];
    for (index, body) in kinds.iter().enumerate() {
        let reply = team_exchange(&served, TEAM_SEAL_PATH, &body.to_string());
        assert_eq!(reply.status, 200, "{}", reply.body);
        let note = if index == 3 { OTHER_NOTE } else { NOTE };
        assert_eq!(
            reply.json(),
            serde_json::json!({
                "version": 1, "note": note, "file": b64(b"hangar-note 1 k\nsealed\n"), "by": "Alice"
            })
        );
    }
    // Both save rule codes, and a refusal about `from` says so.
    for (refusal, status, code, from) in [
        (Refusal::Renewing, 409, "renewing", false),
        (Refusal::Stale, 409, "stale", false),
        (Refusal::VaultChanged, 409, "vault-changed", false),
        (Refusal::NotTeam, 409, "not-team", false),
        (Refusal::OldServer, 409, "old-server", false),
        (Refusal::UnknownVault, 404, "unknown-vault", false),
        (Refusal::Internal, 500, "internal", false),
        (Refusal::From(FromRefusal::OldKey), 409, "old-key", true),
        (Refusal::From(FromRefusal::NotSeen), 409, "not-seen", true),
        (Refusal::From(FromRefusal::NotOld), 409, "not-old", true),
        (
            Refusal::From(FromRefusal::UnknownKey),
            409,
            "unknown-key",
            true,
        ),
    ] {
        *crate::lock(&served.team.refusal) = Some(refusal);
        let reply = team_exchange(&served, TEAM_SEAL_PATH, &kinds[3].to_string());
        let mut expected = serde_json::json!({ "version": 1, "error": code });
        if from {
            expected["from"] = serde_json::json!(true);
        }
        assert_eq!((reply.status, reply.json()), (status, expected), "{code}");
    }
}

/// The 4 MiB limit holds for exactly `/team/open` and `/team/seal`; every other spelling gets
/// 64 KiB, all before a byte of the body is read.
#[test]
fn team_body_limits_follow_the_exact_path() {
    let served = start(Vec::new());
    let port = served.port();
    let head = |path: &str, length: u64| {
        request(port, path, Some(&served.team_token), "", false)
            .replace("Content-Length: 0", &format!("Content-Length: {length}"))
    };
    for path in [TEAM_OPEN_PATH, TEAM_SEAL_PATH] {
        let reply = raw(port, &head(path, MAX_TEAM_BODY_BYTES + 1));
        assert_eq!(reply.refused(), (413, "too-large".to_owned()), "{path}");
    }
    for path in [
        "/team/open/",
        "/team/open?x=1",
        "/team/OPEN",
        TEAM_STATUS_PATH,
        "/team/enable",
        "/team/seal/",
    ] {
        let reply = raw(port, &head(path, MAX_BODY_BYTES + 1));
        assert_eq!(reply.refused(), (413, "too-large".to_owned()), "{path}");
    }
    // `/Team/open` is outside `/team/`: with `teamToken` it is unauthorized before any limit.
    let reply = raw(
        port,
        &request(port, "/Team/open", Some(&served.team_token), "", false).replace(
            "Content-Length: 0",
            &format!("Content-Length: {}", MAX_TEAM_BODY_BYTES + 1),
        ),
    );
    assert_eq!(reply.refused(), (401, "unauthorized".to_owned()));
    // Above 64 KiB, exactly `/team/open` reads the body; a query makes it another route.
    let big = format!(r#"{{"version":1,"pad":"{}"}}"#, "a".repeat(70_000));
    let reply = raw(
        port,
        &request(port, TEAM_OPEN_PATH, Some(&served.team_token), &big, false),
    );
    assert_eq!(reply.refused(), (400, "bad-request".to_owned()));
    let small = r#"{"version":1}"#;
    let reply = raw(
        port,
        &request(
            port,
            "/team/open?x=1",
            Some(&served.team_token),
            small,
            false,
        ),
    );
    assert_eq!(reply.refused(), (404, "unknown-route".to_owned()));
}

/// Two team calls at once; a third is `busy` without a byte of its body read, and the other
/// routes keep their request slots.
#[test]
fn at_most_two_team_calls_run_at_once() {
    let dir = TempDir::new("chan-team-slots");
    let served = team_start(&dir);
    let held: Vec<Slot> = (0..MAX_TEAM_CALLS)
        .map(|_| Slot::take(&served.channel.server.team_calls, MAX_TEAM_CALLS).unwrap())
        .collect();
    let port = served.port();
    let pending = request(port, TEAM_OPEN_PATH, Some(&served.team_token), "", false)
        .replace("Content-Length: 0", "Content-Length: 1000");
    assert_eq!(raw(port, &pending).refused(), (503, "busy".to_owned()));
    let status = serde_json::json!({ "version": 1, "folder": team_dir(&dir) }).to_string();
    assert_eq!(
        team_exchange(&served, TEAM_STATUS_PATH, &status).status,
        200
    );
    drop(held);
    let body = serde_json::json!({
        "version": 1, "folder": team_dir(&dir), "vault": VAULT,
        "notes": [{ "note": NOTE, "file": "AA" }]
    })
    .to_string();
    assert_eq!(team_exchange(&served, TEAM_OPEN_PATH, &body).status, 200);
}

/// A team answer is written within its deadline in all: a client that never reads holds the
/// socket (and with it the team slot) no longer than that, although each single write may wait
/// [`WRITE_TIME`]; then the socket closes.
#[test]
fn a_team_answer_is_written_within_its_deadline_or_the_socket_closes() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    let (server, _) = listener.accept().unwrap();
    server.set_write_timeout(Some(WRITE_TIME)).unwrap();
    // Windows takes a whole blocking send into its own buffers on loopback; small buffers make
    // it wait for the client as Unix does.
    #[cfg(windows)]
    {
        socket2::SockRef::from(&server)
            .set_send_buffer_size(16 * 1024)
            .unwrap();
        socket2::SockRef::from(&client)
            .set_recv_buffer_size(16 * 1024)
            .unwrap();
    }
    // Far more than the socket buffers of both ends hold.
    let response = vec![b'x'; 64 * 1024 * 1024];
    let deadline = Duration::from_millis(300);
    let started = Instant::now();
    answer_within(&server, &response, started + deadline, LINGER_TIME);
    let took = started.elapsed();
    assert!(took >= deadline, "{took:?}");
    // Well below one single write's own timeout: the deadline, not `WRITE_TIME`, ended it.
    assert!(took < deadline + Duration::from_secs(2), "{took:?}");
    assert!(took < WRITE_TIME, "{took:?}");
    // The client never read a byte. (Windows may still deliver what a timed out send had taken
    // into its buffers; the slot is free once this returns, which is what the deadline bounds.)
    drop(client);
}

/// 60 `team/status` a minute; the next is `busy` with `retryMs`, and a refused call does not
/// count. `reseal` has 60 of `team/seal`'s 120.
#[test]
fn team_rates_answer_busy_with_retry_ms() {
    let mut rates = TeamRates::default();
    let now = Instant::now();
    for _ in 0..STATUS_PER_MINUTE {
        assert_eq!(rates.admit(TeamRoute::Status, now), Ok(()));
    }
    let later = now + Duration::from_secs(10);
    assert_eq!(rates.admit(TeamRoute::Status, later), Err(50_000));
    assert_eq!(rates.status.recent.len(), STATUS_PER_MINUTE);
    assert_eq!(
        rates.admit(TeamRoute::Status, now + crate::note_sends::RATE_WINDOW),
        Ok(())
    );
    for _ in 0..RESEAL_PER_MINUTE {
        assert_eq!(rates.admit(TeamRoute::Seal { reseal: true }, now), Ok(()));
    }
    assert!(rates.admit(TeamRoute::Seal { reseal: true }, now).is_err());
    for _ in 0..SEAL_PER_MINUTE - RESEAL_PER_MINUTE {
        assert_eq!(rates.admit(TeamRoute::Seal { reseal: false }, now), Ok(()));
    }
    assert!(rates.admit(TeamRoute::Seal { reseal: false }, now).is_err());
    for _ in 0..OPEN_PER_MINUTE {
        assert_eq!(rates.admit(TeamRoute::Open, now), Ok(()));
    }
    assert!(rates.admit(TeamRoute::Open, now).is_err());
    // Over the wire: the busy body carries `retryMs`.
    let dir = TempDir::new("chan-team-rate");
    let served = team_start(&dir);
    crate::lock(&served.channel.server.rates).status = Rate {
        recent: std::iter::repeat_n(Instant::now(), STATUS_PER_MINUTE).collect(),
    };
    let body = serde_json::json!({ "version": 1, "folder": team_dir(&dir) }).to_string();
    let reply = team_exchange(&served, TEAM_STATUS_PATH, &body);
    assert_eq!(reply.refused(), (503, "busy".to_owned()));
    let retry = reply.json()["retryMs"].as_u64().unwrap();
    assert!((50_000..=60_000).contains(&retry), "{retry}");
    // An invalid request never reaches the rate.
    let invalid = r#"{"version":1,"folder":"relative"}"#;
    assert_eq!(
        team_exchange(&served, TEAM_STATUS_PATH, invalid).refused(),
        (400, "invalid".to_owned())
    );
}

/// No answer holds a path: folders with marker names never come back, in no answer and no error.
#[test]
fn no_team_answer_holds_a_path() {
    let dir = TempDir::new("chan-team-marker-5d2a");
    let served = team_start(&dir);
    let folder = team_dir(&dir);
    let unknown = TempDir::new("chan-team-marker-9c1e");
    let bodies = [
        (
            TEAM_STATUS_PATH,
            serde_json::json!({ "version": 1, "folder": folder }),
        ),
        (
            TEAM_STATUS_PATH,
            serde_json::json!({ "version": 1, "folder": team_dir(&unknown) }),
        ),
        (
            TEAM_OPEN_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT,
                "notes": [{ "note": NOTE, "file": "AA" }]
            }),
        ),
        (
            TEAM_SEAL_PATH,
            serde_json::json!({
                "version": 1, "folder": folder, "vault": VAULT, "kind": "write", "note": NOTE,
                "plain": written("Plan")
            }),
        ),
    ];
    for refusal in [None, Some(Refusal::Internal), Some(Refusal::Damaged)] {
        *crate::lock(&served.team.refusal) = refusal;
        for (path, body) in &bodies {
            let reply = team_exchange(&served, path, &body.to_string());
            let json = reply.json();
            let mut texts = Vec::new();
            collect_texts(&json, &mut texts);
            for text in texts {
                assert!(!text.contains("marker"), "{path}: {text}");
                assert!(!text.contains('\\'), "{path}: {text}");
                // Base64url has no `/`; nothing else here may hold one either.
                assert!(!text.contains('/'), "{path}: {text}");
            }
        }
    }
}

fn collect_texts(value: &serde_json::Value, out: &mut Vec<String>) {
    match value {
        serde_json::Value::String(text) => out.push(text.clone()),
        serde_json::Value::Array(items) => items.iter().for_each(|item| collect_texts(item, out)),
        serde_json::Value::Object(map) => {
            for (key, item) in map {
                out.push(key.clone());
                collect_texts(item, out);
            }
        }
        _ => {}
    }
}

/// The known list is compared by `path_key` and then by the canonical folder: another spelling
/// of a known folder is known, a folder that does not resolve is not.
#[test]
fn known_folders_compare_canonically() {
    let dir = TempDir::new("chan-team-known");
    let served = team_start(&dir);
    let server = &served.channel.server;
    assert!(server.team_known(dir.path()).is_ok());
    let missing = dir.path().join("gone");
    crate::lock(&served.team.known).push(missing.clone());
    assert!(server.team_known(&missing).is_err());
    if cfg!(windows) {
        let upper = PathBuf::from(dir.path().to_string_lossy().to_uppercase());
        assert!(server.team_known(&upper).is_ok());
    }
    let other = TempDir::new("chan-team-known-other");
    assert_eq!(
        server.team_known(other.path()).err().map(|fail| fail.code),
        Some(ErrorCode::UnknownFolder)
    );
}

/// A change of the team state is an event `team-changed`, also during a waiting poll; it names
/// nothing.
#[test]
fn a_team_change_wakes_a_poll_with_team_changed() {
    let served = start(Vec::new());
    let first = poll(&served, serde_json::Value::Null, 0);
    let cursor = first["cursor"].as_str().unwrap().to_owned();
    let team = Arc::clone(&served.team);
    let thread = thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        team.fingerprint.store(7, Ordering::SeqCst);
    });
    let woken = poll(&served, serde_json::json!(cursor), 20_000);
    thread.join().unwrap();
    assert_eq!(
        woken["events"],
        serde_json::json!([{ "kind": "team-changed" }])
    );
}

/// A poll without a cursor starts at the head of the log when it is accepted: a change during
/// its wait ends it with the event, and the cursor it returns skips nothing (reported by Hangar
/// Note: the change came 300 ms into a 5 s cursorless poll and was lost). For the team and for
/// the sessions.
#[test]
fn a_cursorless_poll_delivers_a_change_during_its_wait() {
    for kind in ["team-changed", "sessions-changed"] {
        let served = start(vec![session(2, Kind::Agent, Life::Running)]);
        let team = Arc::clone(&served.team);
        let host = Arc::clone(&served.host);
        let thread = thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            if kind == "team-changed" {
                team.fingerprint.store(7, Ordering::SeqCst);
            } else {
                crate::lock(&host.0).push(session(7, Kind::Agent, Life::Running));
            }
        });
        let started = Instant::now();
        let woken = poll(&served, serde_json::Value::Null, 5000);
        thread.join().unwrap();
        assert_eq!(
            woken["events"],
            serde_json::json!([{ "kind": kind }]),
            "{kind}"
        );
        assert!(started.elapsed() < Duration::from_secs(4), "{kind}");
        // The cursor lies right after the delivered event: nothing more, nothing skipped.
        let cursor = woken["cursor"].clone();
        assert_eq!(
            poll(&served, cursor.clone(), 0)["events"],
            serde_json::json!([])
        );
        if kind == "team-changed" {
            served.team.fingerprint.store(8, Ordering::SeqCst);
        } else {
            crate::lock(&served.host.0).pop();
        }
        assert_eq!(
            poll(&served, cursor, 0)["events"],
            serde_json::json!([{ "kind": kind }]),
            "{kind}"
        );
    }
}

/// An unknown folder is refused by its text alone: it is never looked up on disk nor resolved,
/// and a folder that is no local place is never resolved either. A known one still matches.
#[test]
fn an_unknown_folder_is_never_resolved() {
    let resolved = Mutex::new(Vec::<PathBuf>::new());
    let placed = Mutex::new(Vec::<PathBuf>::new());
    let resolve = |path: &Path| {
        crate::lock(&resolved).push(path.to_path_buf());
        Ok(PathBuf::from("/real/app"))
    };
    let local = |path: &Path| {
        crate::lock(&placed).push(path.to_path_buf());
        !path.to_string_lossy().contains("share")
    };
    let known = vec![PathBuf::from("/work/app"), PathBuf::from("/work/share")];
    assert!(!known_folder(
        Path::new("/work/other"),
        &known,
        &local,
        &resolve
    ));
    assert!(crate::lock(&resolved).is_empty());
    assert!(crate::lock(&placed).is_empty());
    // Known by its text, but not a local place: never resolved.
    assert!(!known_folder(
        Path::new("/work/share"),
        &known,
        &local,
        &resolve
    ));
    assert!(crate::lock(&resolved).is_empty());
    // Known, local, resolving to the same folder.
    assert!(known_folder(
        Path::new("/work/app"),
        &known,
        &local,
        &resolve
    ));
    assert_eq!(crate::lock(&resolved).len(), 2);
    // A folder that does not resolve is no match.
    let failing = |_: &Path| Err(io::Error::from(io::ErrorKind::NotFound));
    assert!(!known_folder(
        Path::new("/work/app"),
        &known,
        &local,
        &failing
    ));
}

/// A checked title is wiped and equals what the title rule gives.
#[test]
fn a_checked_title_is_the_title_rules() {
    for title in ["Plan", "  Plan  ", "Plan\u{200B}"] {
        assert_eq!(
            crate::notes::validate_title_wiped(title).unwrap().as_str(),
            crate::notes::validate_title(title).unwrap()
        );
    }
    assert!(crate::notes::validate_title_wiped(" ").is_err());
}

/// No other socket binds the channel's address while it runs, not even with `SO_REUSEADDR`.
#[cfg(windows)]
#[test]
fn no_other_socket_binds_the_channels_address() {
    use socket2::{Domain, Protocol, Socket, Type};
    let served = start(Vec::new());
    let socket = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP)).unwrap();
    socket.set_reuse_address(true).unwrap();
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, served.port()));
    assert!(socket.bind(&address.into()).is_err());
}

#[path = "chat_tests.rs"]
mod chat_tests;
