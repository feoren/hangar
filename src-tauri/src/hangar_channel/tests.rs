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

struct Served {
    channel: HangarChannel,
    host: Arc<TestHost>,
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

fn start(sessions: Vec<HostSession>) -> Served {
    let host = Arc::new(TestHost(Mutex::new(sessions)));
    let sends = NoteSends::new(INSTANCE.to_owned(), || {});
    let channel = HangarChannel::start(
        Arc::clone(&host) as Arc<dyn Host>,
        sends.clone(),
        INSTANCE.to_owned(),
    )
    .unwrap();
    let token = channel.server.token.as_str().to_owned();
    let team_token = channel.server.team_token.as_str().to_owned();
    Served {
        channel,
        host,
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
            NoteSends::new(INSTANCE.to_owned(), || {}),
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
        NoteSends::new(INSTANCE.to_owned(), || {}),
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
