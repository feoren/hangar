//! The gallery's endpoints (ADR 0049) against a small mock of the website on 127.0.0.1 (plain
//! HTTP/1.1, one thread per connection, `Connection: close`). Nothing here talks to a real server.
//! The mock answers from a table of (method, path) to (status, headers, body) and records every
//! request, so the tests also see which calls carried a token.

mod common;

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use hangar_lib::account::BaseUrl;
use hangar_lib::account_api::{AccountApi, ApiError};
use hangar_lib::account_service::{AccountService, Options};
use hangar_lib::gallery::{sha256_hex, GalleryError, Kind, Meta, Query, Status};
use hangar_lib::gallery_api;
use hangar_lib::gallery_install::{self, Held};
use hangar_lib::gallery_service::GalleryService;
use hangar_lib::secrets::{SecretError, SecretStore};
use serde_json::{json, Value};
use zeroize::Zeroizing;

const ID: &str = "abc123def456";

fn guard<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[derive(Clone)]
struct Reply {
    status: u16,
    headers: Vec<(&'static str, String)>,
    body: String,
}

fn reply(status: u16, body: Value) -> Reply {
    Reply {
        status,
        headers: Vec::new(),
        body: body.to_string(),
    }
}

#[derive(Clone, Debug)]
struct Seen {
    method: String,
    target: String,
    authorization: Option<String>,
    body: String,
}

struct Mock {
    base: BaseUrl,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Mock {
    /// Serves every request with the answer `route` gives for (method, path without query).
    fn start(route: impl Fn(&str, &str) -> Reply + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let route = Arc::new(route);
        let log = Arc::clone(&seen);
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let route = Arc::clone(&route);
                let log = Arc::clone(&log);
                thread::spawn(move || serve(stream, &*route, &log));
            }
        });
        let base = BaseUrl::parse(&format!("http://127.0.0.1:{port}/api/v1")).expect("base url");
        Self { base, seen }
    }

    fn api(&self) -> AccountApi {
        AccountApi::new(self.base.clone()).expect("api")
    }

    fn requests(&self) -> Vec<Seen> {
        guard(&self.seen).clone()
    }
}

fn serve(mut stream: TcpStream, route: &dyn Fn(&str, &str) -> Reply, log: &Mutex<Vec<Seen>>) {
    let mut data = Vec::new();
    let mut chunk = [0_u8; 4096];
    let (head_end, length) = loop {
        let read = stream.read(&mut chunk).unwrap_or(0);
        if read == 0 {
            return;
        }
        data.extend_from_slice(&chunk[..read]);
        if let Some(end) = data.windows(4).position(|window| window == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&data[..end]).to_lowercase();
            let length = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            break (end + 4, length);
        }
    };
    while data.len() < head_end + length {
        let read = stream.read(&mut chunk).unwrap_or(0);
        if read == 0 {
            break;
        }
        data.extend_from_slice(&chunk[..read]);
    }
    let head = String::from_utf8_lossy(&data[..head_end]).to_string();
    let mut lines = head.lines();
    let first = lines.next().unwrap_or_default();
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or_default().to_owned();
    let target = parts.next().unwrap_or_default().to_owned();
    let authorization = lines.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("authorization")
            .then(|| value.trim().to_owned())
    });
    let body = String::from_utf8_lossy(&data[head_end..]).to_string();
    guard(log).push(Seen {
        method: method.clone(),
        target: target.clone(),
        authorization,
        body,
    });
    let path = target.split('?').next().unwrap_or_default();
    let answer = route(&method, path);
    let mut text = format!(
        "HTTP/1.1 {} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        answer.status,
        answer.body.len()
    );
    for (name, value) in &answer.headers {
        text.push_str(&format!("{name}: {value}\r\n"));
    }
    text.push_str("\r\n");
    text.push_str(&answer.body);
    let _ = stream.write_all(text.as_bytes());
}

fn entry(id: &str) -> Value {
    json!({
        "id": id, "kind": "subagent", "name": "Demo", "summary": "Reads code",
        "tags": ["git"], "author_name": "Ann", "language": "en", "version": 1,
        "downloads": 4, "license": "MIT-0",
        "created_at": "2026-12-18T10:00:00Z", "updated_at": "2026-12-18T10:00:00Z",
    })
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
}

fn query() -> Query {
    Query {
        kind: Some(Kind::Subagent),
        q: "demo".to_owned(),
        tag: "git".to_owned(),
        newest: false,
        page: 2,
    }
}

#[test]
fn a_list_reads_the_page_and_sends_its_query_without_a_token() {
    let mock = Mock::start(|_, _| reply(200, json!({ "entries": [entry(ID)], "next_page": 3 })));
    let page = runtime()
        .block_on(gallery_api::list(&mock.api(), &query()))
        .expect("transport")
        .expect("answer");
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.next_page, Some(3));
    let seen = mock.requests();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "GET");
    assert!(seen[0].target.starts_with("/api/v1/gallery?"));
    for pair in [
        "kind=subagent",
        "q=demo",
        "tag=git",
        "sort=popular",
        "page=2",
    ] {
        assert!(
            seen[0].target.contains(pair),
            "{} lacks {pair}",
            seen[0].target
        );
    }
    assert_eq!(seen[0].authorization, None);
}

#[test]
fn a_bare_404_means_the_server_has_no_gallery_but_a_coded_one_is_a_missing_entry() {
    let bare = Mock::start(|_, _| reply(404, json!({})));
    let answer = runtime()
        .block_on(gallery_api::list(&bare.api(), &query()))
        .expect("transport");
    assert_eq!(answer.err(), Some(GalleryError::Unavailable));

    let coded = Mock::start(|_, _| reply(404, json!({ "code": "entry_not_found" })));
    let answer = runtime()
        .block_on(gallery_api::detail(&coded.api(), ID))
        .expect("transport");
    assert_eq!(answer.err(), Some(GalleryError::EntryNotFound));
}

#[test]
fn an_id_that_is_no_id_never_reaches_the_server() {
    let mock = Mock::start(|_, _| reply(200, json!({})));
    let answer = runtime()
        .block_on(gallery_api::detail(&mock.api(), "../me"))
        .expect("transport");
    assert_eq!(answer.err(), Some(GalleryError::EntryNotFound));
    assert!(mock.requests().is_empty());
}

#[test]
fn the_detail_carries_content_and_digest() {
    let mock = Mock::start(|_, _| {
        let mut body = entry(ID);
        body["description"] = json!("D");
        body["content"] = json!("text");
        body["sha256"] = json!("0".repeat(64));
        reply(200, body)
    });
    let found = runtime()
        .block_on(gallery_api::detail(&mock.api(), ID))
        .expect("transport")
        .expect("answer");
    assert_eq!(found.content, "text");
    assert_eq!(found.sha256.len(), 64);
}

fn status_of(status: u16, body: Value, retry_after: Option<&'static str>) -> GalleryError {
    let mock = Mock::start(move |_, _| {
        let mut answer = reply(status, body.clone());
        if let Some(value) = retry_after {
            answer.headers.push(("Retry-After", value.to_owned()));
        }
        answer
    });
    runtime()
        .block_on(gallery_api::submit(&mock.api(), "token-marker", &json!({})))
        .expect("transport")
        .expect_err("the website refused")
}

#[test]
fn every_error_code_of_the_adr_becomes_its_error() {
    assert_eq!(
        status_of(
            400,
            json!({ "code": "invalid_request", "field": "summary" }),
            None
        ),
        GalleryError::InvalidRequest(Some("summary".to_owned()))
    );
    assert_eq!(
        status_of(413, json!({ "code": "too_large" }), None),
        GalleryError::TooLarge
    );
    assert_eq!(
        status_of(
            422,
            json!({ "code": "secret_found", "kinds": ["githubToken", "privateKey"] }),
            None
        ),
        GalleryError::SecretFound(vec!["githubToken".to_owned(), "privateKey".to_owned()])
    );
    assert_eq!(
        status_of(422, json!({ "code": "home_path" }), None),
        GalleryError::HomePath
    );
    assert_eq!(
        status_of(
            422,
            json!({ "code": "invalid_content", "problems": ["shape"] }),
            None
        ),
        GalleryError::InvalidContent(vec!["shape".to_owned()])
    );
    assert_eq!(
        status_of(404, json!({ "code": "entry_not_found" }), None),
        GalleryError::EntryNotFound
    );
    assert_eq!(
        status_of(429, json!({ "code": "rate_limited" }), Some("86400")),
        GalleryError::RateLimited(Some(86_400))
    );
    assert!(matches!(
        status_of(500, json!({ "detail": "boom" }), None),
        GalleryError::Server(_)
    ));
}

#[test]
fn a_server_cannot_put_text_of_its_own_into_the_kind_lists() {
    let error = status_of(
        422,
        json!({ "code": "secret_found", "kinds": ["ok_name", "has spaces and prose", ""] }),
        None,
    );
    assert_eq!(error, GalleryError::SecretFound(vec!["ok_name".to_owned()]));
}

#[test]
fn authenticated_calls_carry_the_token_and_the_public_ones_do_not() {
    let mock = Mock::start(|method, path| match (method, path) {
        ("POST", "/api/v1/gallery") => reply(201, json!({ "id": ID, "status": "pending" })),
        ("GET", "/api/v1/gallery/mine") => reply(
            200,
            json!({ "entries": [{
                "id": ID, "kind": "skill", "name": "Mine", "summary": "S", "tags": [],
                "author_name": "Me", "language": "en", "version": 1, "downloads": 0,
                "license": "MIT-0", "created_at": "2026-12-18T10:00:00Z",
                "updated_at": "2026-12-18T10:00:00Z", "status": "approved", "reason": null,
                "update": { "status": "pending", "reason": null, "submitted_at": "2026-12-19T10:00:00Z" }
            }] }),
        ),
        ("DELETE", _) => Reply {
            status: 204,
            headers: Vec::new(),
            body: String::new(),
        },
        ("POST", _) => Reply {
            status: 204,
            headers: Vec::new(),
            body: String::new(),
        },
        _ => reply(404, json!({})),
    });
    let api = mock.api();
    let rt = runtime();
    let sent = json!({ "kind": "skill", "name": "Mine" });

    let submitted = rt
        .block_on(gallery_api::submit(&api, "token-marker", &sent))
        .expect("transport")
        .expect("answer");
    assert_eq!(submitted.id, ID);
    assert_eq!(submitted.status, Status::Pending);

    let own = rt
        .block_on(gallery_api::mine(&api, "token-marker"))
        .expect("transport")
        .expect("answer");
    assert_eq!(own.len(), 1);
    assert_eq!(own[0].status, Status::Approved);
    assert_eq!(
        own[0].update.as_ref().map(|update| update.status),
        Some(Status::Pending)
    );

    rt.block_on(gallery_api::report(&api, "token-marker", ID, "Looks wrong"))
        .expect("transport")
        .expect("answer");
    rt.block_on(gallery_api::delete(&api, "token-marker", ID))
        .expect("transport")
        .expect("answer");
    rt.block_on(gallery_api::count_install(&api, ID))
        .expect("transport")
        .expect("answer");

    let seen = mock.requests();
    assert_eq!(seen.len(), 5);
    let bearer = Some("Bearer token-marker".to_owned());
    for request in &seen[..4] {
        assert_eq!(
            request.authorization, bearer,
            "{} {}",
            request.method, request.target
        );
    }
    // Counting a download is public: no token goes with it.
    assert_eq!(seen[4].authorization, None);
    assert_eq!(seen[0].body, sent.to_string());
    assert!(seen[2].body.contains("Looks wrong"));
}

#[test]
fn a_refused_token_comes_back_as_a_transport_error_for_the_refresh() {
    let mock = Mock::start(|_, _| reply(401, json!({})));
    let answer = runtime().block_on(gallery_api::mine(&mock.api(), "token-marker"));
    assert!(matches!(answer, Err(ApiError::Unauthorized)));
}

#[test]
fn an_answer_that_is_no_page_is_a_bad_response() {
    let mock = Mock::start(|_, _| reply(200, json!({ "unexpected": true })));
    let answer = runtime()
        .block_on(gallery_api::list(&mock.api(), &query()))
        .expect("transport");
    assert_eq!(answer.err(), Some(GalleryError::BadResponse));
}

#[test]
fn a_redirect_is_not_followed() {
    let mock = Mock::start(|_, _| Reply {
        status: 302,
        headers: vec![("Location", "http://127.0.0.1:1/elsewhere".to_owned())],
        body: String::new(),
    });
    let answer = runtime()
        .block_on(gallery_api::mine(&mock.api(), "token-marker"))
        .expect("transport");
    assert!(answer.is_err());
    assert_eq!(mock.requests().len(), 1);
}

// ---------------------------------------------------------------------------------------------
// The service: taking and sharing with the rules the window cannot skip
// ---------------------------------------------------------------------------------------------

/// A keychain in memory; the gallery tests never sign in.
#[derive(Default)]
struct MemoryStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemoryStore {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
        Ok(guard(&self.0).get(account).cloned().map(Zeroizing::new))
    }

    fn exists(&self, account: &str) -> Result<bool, SecretError> {
        Ok(guard(&self.0).contains_key(account))
    }

    fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
        guard(&self.0).insert(account.to_owned(), value.to_owned());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), SecretError> {
        guard(&self.0).remove(account);
        Ok(())
    }
}

/// The service on a mock that serves one entry, with a config and a home folder of its own.
struct Bench {
    mock: Mock,
    service: GalleryService,
    dir: common::TempDir,
}

impl Bench {
    fn new(kind: &'static str, content: &'static str) -> Self {
        let mock = Mock::start(move |method, _| {
            if method == "POST" {
                return reply(204, json!({}));
            }
            let mut body = entry(ID);
            body["kind"] = json!(kind);
            body["content"] = json!(content);
            body["sha256"] = json!(sha256_hex(content));
            reply(200, body)
        });
        let dir = common::TempDir::new("gal-service");
        for folder in ["config", "home"] {
            std::fs::create_dir_all(dir.path().join(folder)).unwrap();
        }
        let account = AccountService::new(
            mock.base.clone(),
            Arc::new(MemoryStore::default()),
            Arc::new(|_| Ok(())),
            Arc::new(|_| {}),
            Options::default(),
        );
        let config = dir.path().join("config");
        let profiles = config.clone();
        let service = GalleryService::new(
            account,
            config.clone(),
            config,
            dir.path().join("home"),
            Arc::new(move |record_dir, table, entry| {
                gallery_install::add_profile(record_dir, &profiles, table, entry, &[], &|_| false)
            }),
        );
        Self { mock, service, dir }
    }

    fn take(
        &self,
        seen: &str,
        confirmed: bool,
    ) -> Result<gallery_install::Installed, GalleryError> {
        runtime().block_on(self.service.take(ID, seen, confirmed))
    }

    fn profiles(&self) -> Option<String> {
        std::fs::read_to_string(self.dir.path().join("config/profiles.toml")).ok()
    }

    fn agent_file(&self) -> std::path::PathBuf {
        self.dir.path().join("home/.claude/agents/demo-agent.md")
    }
}

const RISKY_AGENT: &str =
    "---\nname: demo-agent\ndescription: Reads code\nhooks: x\n---\nBe careful.\n";
const PLAIN_AGENT: &str = "---\nname: demo-agent\ndescription: Reads code\n---\nBe careful.\n";
const PROFILE: &str = "[[profile]]\nid = \"demo\"\nname = \"Demo\"\ncommand = \"demo-cli\"\n";

#[test]
fn a_risky_entry_is_not_taken_without_the_confirmation() {
    let bench = Bench::new("subagent", RISKY_AGENT);
    let seen = sha256_hex(RISKY_AGENT);
    assert_eq!(bench.take(&seen, false), Err(GalleryError::Confirm));
    assert!(!bench.agent_file().exists());
    assert!(bench.mock.requests().iter().all(|r| r.method == "GET"));

    assert_eq!(bench.take(&seen, true).unwrap().name, "demo-agent");
    assert!(bench.agent_file().exists());
}

#[test]
fn an_entry_that_changed_since_it_was_read_is_not_taken() {
    let bench = Bench::new("subagent", PLAIN_AGENT);
    // Also when the person confirmed: they confirmed another text.
    for confirmed in [false, true] {
        assert_eq!(
            bench.take(&sha256_hex("the text read before"), confirmed),
            Err(GalleryError::Changed)
        );
    }
    assert!(!bench.agent_file().exists());
    assert!(bench.mock.requests().iter().all(|r| r.method == "GET"));
}

#[test]
fn an_own_text_that_changed_since_the_preview_is_not_sent() {
    let bench = Bench::new("subagent", PLAIN_AGENT);
    std::fs::create_dir_all(bench.agent_file().parent().unwrap()).unwrap();
    std::fs::write(bench.agent_file(), PLAIN_AGENT).unwrap();
    let rt = runtime();
    let name = || "demo-agent".to_owned();
    let seen = rt
        .block_on(bench.service.prepare_share(Kind::Subagent, name()))
        .unwrap()
        .sha256;
    let meta = || Meta {
        name: "Demo".to_owned(),
        summary: "Reads code".to_owned(),
        description: String::new(),
        tags: Vec::new(),
        language: "en".to_owned(),
        replaces: None,
    };
    let submit = || rt.block_on(bench.service.submit(Kind::Subagent, name(), &seen, meta()));
    // The unchanged text passes the digest check and stops at the missing sign-in.
    assert_eq!(submit().err(), Some(GalleryError::NotSignedIn));
    std::fs::write(bench.agent_file(), format!("{PLAIN_AGENT}One more line.\n")).unwrap();
    assert_eq!(submit().err(), Some(GalleryError::Changed));
    assert!(bench.mock.requests().is_empty());
}

#[test]
fn a_taken_profile_is_held_until_the_person_starts_it() {
    let bench = Bench::new("profile", PROFILE);
    let taken = bench.take(&sha256_hex(PROFILE), true).unwrap();
    assert_eq!((taken.name.as_str(), taken.started), ("demo", false));
    assert!(bench.profiles().unwrap().contains("demo-cli"));
    assert_eq!(
        bench.service.held_profiles(),
        Held::Only(vec!["demo".to_owned()])
    );
    bench.service.mark_started("demo");
    assert_eq!(bench.service.held_profiles(), Held::Only(Vec::new()));
}

#[test]
fn a_profile_is_not_taken_while_the_record_cannot_be_read() {
    let bench = Bench::new("profile", PROFILE);
    let record = bench
        .dir
        .path()
        .join("config")
        .join(gallery_install::RECORD_FILE);
    std::fs::write(&record, "{ broken").unwrap();
    assert!(matches!(
        bench.take(&sha256_hex(PROFILE), true),
        Err(GalleryError::RecordDamaged(_))
    ));
    assert!(!bench.profiles().unwrap_or_default().contains("demo-cli"));
    assert_eq!(std::fs::read_to_string(&record).unwrap(), "{ broken");
    assert!(bench.service.held_profiles().holds("demo"));
    assert!(bench.mock.requests().iter().all(|r| r.method == "GET"));
}
