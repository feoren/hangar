//! The settings sync (ADR 0048) against a small mock of the account API on 127.0.0.1 (plain
//! HTTP/1.1, one thread per connection): the token refresh, `/me` and `/sync` with the contract's
//! revisions, conflicts and `sync_empty`. Nothing here talks to a real server or touches the OS
//! keychain; every "computer" has its own config folder, home folder and in-memory keychain.

mod common;

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use data_encoding::BASE64URL_NOPAD;
use hangar_lib::account::BaseUrl;
use hangar_lib::account_service::{AccountService, Options as AccountOptions};
use hangar_lib::secrets::{SecretError, SecretStore};
use hangar_lib::settings_sync::{self as sync, Bundle, Item, Kind, SyncCode};
use hangar_lib::settings_sync_service::{
    Choice, Options, RunInput, RunStatus, SettingInput, SettingsSyncError, SettingsSyncService,
};
use hangar_team_crypto::OsEntropy;
use zeroize::Zeroizing;

use common::TempDir;

const ACCOUNT_ID: &str = "7";
const KNOWN: [&str; 3] = ["accent", "theme", "crewSide"];

fn guard<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

// ------------------------------------------------------------------------------------------
// Mock server
// ------------------------------------------------------------------------------------------

#[derive(Default)]
struct MockState {
    /// The stored copy: revision and blob.
    copy: Option<(u64, String)>,
    /// The last revision ever issued; counts on after a delete.
    last_revision: u64,
    /// The server has no `/sync` at all.
    unsupported: bool,
    /// The next PUT finds this blob written by another computer first (409).
    inject: Option<String>,
    /// The next PUT finds the copy deleted meanwhile (409 with `revision: null`).
    vanish_on_put: bool,
    /// Every PUT is a conflict.
    always_conflict: bool,
    /// The next GET of `/sync` waits for this to be released, after it has read the copy.
    get_gate: Option<std::sync::mpsc::Receiver<()>>,
    /// The mock's own address, for the pages the device flow names.
    origin: String,
    /// The account `/me` names; `ACCOUNT_ID` when unset.
    me_id: Option<String>,
    /// The next PUT is answered 429 with this `Retry-After`.
    limit_next_put: Option<u64>,
    puts: Vec<serde_json::Value>,
    gets: u32,
    deletes: u32,
    refreshes: u32,
}

#[derive(Clone)]
struct Mock {
    origin: String,
    state: Arc<Mutex<MockState>>,
}

impl Mock {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(MockState {
            origin: origin.clone(),
            ..MockState::default()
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

    fn state(&self) -> MutexGuard<'_, MockState> {
        guard(&self.state)
    }

    fn blob(&self) -> Option<String> {
        self.state().copy.as_ref().map(|(_, blob)| blob.clone())
    }
}

struct Request {
    method: String,
    path: String,
    body: serde_json::Value,
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut data = Vec::new();
    let mut buffer = [0u8; 8192];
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
    Some(Request { method, path, body })
}

fn respond(stream: &mut TcpStream, status: u16, content_type: &str, body: &str) {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        404 => "Not Found",
        409 => "Conflict",
        _ => "Error",
    };
    let text = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(text.as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
}

fn json(stream: &mut TcpStream, status: u16, value: &serde_json::Value) {
    respond(stream, status, "application/json", &value.to_string());
}

fn problem(stream: &mut TcpStream, status: u16, code: &str, extra: serde_json::Value) {
    let mut value = serde_json::json!({
        "type": format!("urn:hangar:api:problem:{code}"),
        "title": "Problem",
        "status": status,
        "detail": "mock",
        "code": code,
    });
    if let (Some(object), Some(more)) = (value.as_object_mut(), extra.as_object()) {
        object.extend(more.clone());
    }
    respond(
        stream,
        status,
        "application/problem+json",
        &value.to_string(),
    );
}

fn serve(mut stream: TcpStream, shared: &Mutex<MockState>) {
    let Some(request) = read_request(&mut stream) else {
        return;
    };
    let mut state = guard(shared);
    match (request.method.as_str(), request.path.as_str()) {
        ("POST", "/api/v1/oauth/token") => {
            state.refreshes += 1;
            let n = state.refreshes;
            drop(state);
            json(
                &mut stream,
                200,
                &serde_json::json!({
                    "access_token": format!("hgat_mock_access_{n}"),
                    "token_type": "Bearer",
                    "expires_in": 900,
                    "refresh_token": format!("hgrt_mock_refresh_{n}"),
                    "scope": "team",
                }),
            );
        }
        ("POST", "/api/v1/oauth/device") => {
            let origin = state.origin.clone();
            drop(state);
            json(
                &mut stream,
                200,
                &serde_json::json!({
                    "device_code": "mock-device-code-secret",
                    "user_code": "BCDF-GHJK",
                    "verification_uri": format!("{origin}/device"),
                    "verification_uri_complete": format!("{origin}/device?user_code=BCDF-GHJK"),
                    "expires_in": 600,
                    "interval": 1,
                }),
            );
        }
        ("GET", "/api/v1/me") => {
            let me_id = state.me_id.clone().unwrap_or_else(|| ACCOUNT_ID.to_owned());
            drop(state);
            json(
                &mut stream,
                200,
                &serde_json::json!({
                    "id": me_id, "email": "ada@example.test", "name": "Ada", "locale": "de",
                    "seats_account_total": 1, "seats_account_used": 1,
                    "avatar_url": null, "avatar_etag": null,
                }),
            );
        }
        (_, "/api/v1/sync") if state.unsupported => {
            drop(state);
            problem(&mut stream, 404, "not_found", serde_json::json!({}));
        }
        ("GET", "/api/v1/sync") => {
            state.gets += 1;
            let answer = state.copy.clone();
            let gate = state.get_gate.take();
            drop(state);
            if let Some(gate) = gate {
                let _ = gate.recv_timeout(Duration::from_secs(10));
            }
            match answer {
                Some((revision, blob)) => json(
                    &mut stream,
                    200,
                    &serde_json::json!({
                        "revision": revision,
                        "updated_at": "2026-12-18T10:00:00Z",
                        "blob": blob,
                    }),
                ),
                None => problem(&mut stream, 404, "sync_empty", serde_json::json!({})),
            }
        }
        ("PUT", "/api/v1/sync") => {
            state.puts.push(request.body.clone());
            if let Some(seconds) = state.limit_next_put.take() {
                drop(state);
                let text = format!(
                    "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/problem+json\r\n\
                     Retry-After: {seconds}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
                );
                let _ = stream.write_all(text.as_bytes());
                let _ = stream.flush();
                let _ = stream.shutdown(std::net::Shutdown::Write);
                return;
            }
            let base = request.body["base_revision"].as_u64();
            let blob = request.body["blob"].as_str().unwrap_or("").to_owned();
            if state.vanish_on_put {
                state.vanish_on_put = false;
                state.copy = None;
                state.last_revision += 1;
                drop(state);
                problem(
                    &mut stream,
                    409,
                    "sync_conflict",
                    serde_json::json!({ "revision": null }),
                );
                return;
            }
            if let Some(other) = state.inject.take() {
                state.last_revision += 1;
                let revision = state.last_revision;
                state.copy = Some((revision, other));
                drop(state);
                problem(
                    &mut stream,
                    409,
                    "sync_conflict",
                    serde_json::json!({ "revision": revision }),
                );
                return;
            }
            if state.always_conflict {
                state.last_revision += 1;
                let revision = state.last_revision;
                if let Some((current, _)) = state.copy.as_mut() {
                    *current = revision;
                }
                drop(state);
                problem(
                    &mut stream,
                    409,
                    "sync_conflict",
                    serde_json::json!({ "revision": revision }),
                );
                return;
            }
            let stored = state.copy.as_ref().map(|(revision, _)| *revision);
            if stored != base {
                drop(state);
                problem(
                    &mut stream,
                    409,
                    "sync_conflict",
                    serde_json::json!({ "revision": stored }),
                );
                return;
            }
            state.last_revision += 1;
            let revision = state.last_revision;
            state.copy = Some((revision, blob));
            drop(state);
            json(
                &mut stream,
                200,
                &serde_json::json!({ "revision": revision }),
            );
        }
        ("DELETE", "/api/v1/sync") => {
            state.deletes += 1;
            state.copy = None;
            drop(state);
            respond(&mut stream, 204, "application/json", "");
        }
        _ => {
            drop(state);
            problem(&mut stream, 404, "not_found", serde_json::json!({}));
        }
    }
}

// ------------------------------------------------------------------------------------------
// One computer
// ------------------------------------------------------------------------------------------

#[derive(Default)]
struct MemoryStore {
    values: Mutex<HashMap<String, Zeroizing<String>>>,
}

impl SecretStore for MemoryStore {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
        Ok(guard(&self.values).get(account).cloned())
    }

    fn exists(&self, account: &str) -> Result<bool, SecretError> {
        Ok(guard(&self.values).contains_key(account))
    }

    fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
        guard(&self.values).insert(account.to_owned(), Zeroizing::new(value.to_owned()));
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), SecretError> {
        guard(&self.values).remove(account);
        Ok(())
    }
}

struct Computer {
    sync: SettingsSyncService,
    store: Arc<MemoryStore>,
    account: AccountService,
    config: TempDir,
    home: TempDir,
    clock: Arc<AtomicU64>,
}

impl Computer {
    /// A signed-in computer (a refresh token in its keychain, as Hangar finds it at start).
    fn new(mock: &Mock) -> Self {
        let account_store = Arc::new(MemoryStore::default());
        guard(&account_store.values).insert(
            mock.base().as_str().to_owned(),
            Zeroizing::new("hgrt_mock_stored".to_owned()),
        );
        let account = AccountService::new(
            mock.base(),
            account_store,
            Arc::new(|_| Ok(())),
            Arc::new(|_| {}),
            AccountOptions::default(),
        );
        let config = TempDir::new("sync-cfg");
        let home = TempDir::new("sync-home");
        let clock = Arc::new(AtomicU64::new(1_000_000));
        let tick = Arc::clone(&clock);
        let mut options = Options::new(
            config.path().to_path_buf(),
            home.path().to_path_buf(),
            Arc::new(|work| work()),
        );
        options.clock = Arc::new(move || tick.load(Ordering::SeqCst));
        run(async {
            account.status().await;
        });
        let store = Arc::new(MemoryStore::default());
        let sync = SettingsSyncService::new(account.clone(), store.clone(), options);
        Self {
            sync,
            store,
            account,
            config,
            home,
            clock,
        }
    }

    fn later(&self) {
        self.clock.fetch_add(60_000, Ordering::SeqCst);
    }

    fn profiles_path(&self) -> std::path::PathBuf {
        self.config.path().join("profiles.toml")
    }

    fn agents_dir(&self) -> std::path::PathBuf {
        self.home.path().join(".claude").join("agents")
    }
}

fn run<F: std::future::Future>(future: F) -> F::Output {
    tauri::async_runtime::block_on(future)
}

fn input(settings: &[(&str, &str)], choice: Option<Choice>) -> RunInput {
    RunInput {
        settings: settings
            .iter()
            .map(|(key, value)| SettingInput {
                key: (*key).to_owned(),
                value: (*value).to_owned(),
            })
            .collect(),
        known_keys: KNOWN.iter().map(|key| (*key).to_owned()).collect(),
        unreadable_keys: Vec::new(),
        misread_keys: Vec::new(),
        choice,
    }
}

/// The opened copy on the server.
fn remote_bundle(mock: &Mock, code: &str) -> Bundle {
    let code = SyncCode::parse(code).unwrap();
    let blob = mock.blob().expect("a copy on the server");
    let sealed = BASE64URL_NOPAD.decode(blob.as_bytes()).unwrap();
    sync::open(&code, ACCOUNT_ID, &sealed).unwrap()
}

fn item_value(bundle: &Bundle, id: &str) -> Option<String> {
    bundle
        .items
        .iter()
        .find(|item| item.id == id && !item.deleted)
        .map(|item| item.value.clone())
}

fn seal_for(code: &str, items: Vec<Item>) -> String {
    let code = SyncCode::parse(code).unwrap();
    let sealed = sync::seal(&code, ACCOUNT_ID, &Bundle::new(items), &mut OsEntropy).unwrap();
    BASE64URL_NOPAD.encode(&sealed)
}

fn setting(key: &str, value: &str, at: u64) -> Item {
    Item {
        id: sync::setting_id(key),
        kind: Kind::Setting,
        value: value.to_owned(),
        modified_at: at,
        deleted: false,
    }
}

const PROFILE: &str =
    "[[profile]]\nid = \"sync-marker\"\nname = \"Sync marker\"\ncommand = \"echo\"\n";
const AGENT: &str =
    "---\nname: my-helper\ndescription: Reports the sync marker.\n---\n\nSYNC-TEST-MARKER\n";

// ------------------------------------------------------------------------------------------
// Tests
// ------------------------------------------------------------------------------------------

#[test]
fn the_first_device_makes_the_code_and_writes_only_what_changed() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        let view = a.sync.status().await;
        assert!(view.available && !view.enabled);
        let enabled = a.sync.enable().await.unwrap();
        let code = enabled.code.expect("a new code to show once");
        assert!(code.starts_with('S') && code.split('-').count() == 8);
        assert!(enabled.view.enabled && enabled.view.has_key && !enabled.view.needs_code);
        assert_eq!(a.sync.show_code().await.unwrap(), code);

        let first = a
            .sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        assert_eq!(first.status, RunStatus::Synced);
        assert!(first.settings.is_empty());
        assert!(first.view.last_sync_at.is_some());
        assert_eq!(mock.state().puts.len(), 1);
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "setting:accent").as_deref(),
            Some("\"blue\"")
        );
        // The server sees the sealed bytes only.
        assert!(!mock.blob().unwrap().contains("blue"));

        // Nothing changed: it reads, and writes nothing (30 writes an hour are all there is).
        a.later();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        assert_eq!(mock.state().puts.len(), 1);

        // A change is written with the revision it builds on.
        a.later();
        a.sync
            .run(input(&[("accent", "\"red\"")], None))
            .await
            .unwrap();
        let puts = mock.state().puts.clone();
        assert_eq!(puts.len(), 2);
        assert!(puts[0]["base_revision"].is_null());
        assert_eq!(puts[1]["base_revision"], 1);
    });
}

#[test]
fn a_second_computer_joins_with_the_code_and_receives_everything() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    std::fs::write(a.profiles_path(), PROFILE).unwrap();
    std::fs::create_dir_all(a.agents_dir()).unwrap();
    std::fs::write(a.agents_dir().join("my-helper.md"), AGENT).unwrap();
    let code = run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(
                &[("accent", "\"blue\""), ("crewSide", "\"left\"")],
                None,
            ))
            .await
            .unwrap();
        code
    });

    let b = Computer::new(&mock);
    run(async {
        let joined = b.sync.enable().await.unwrap();
        assert!(joined.code.is_none());
        assert!(joined.view.enabled && joined.view.needs_code);
        // Not allowed to sync before the code is entered.
        assert!(matches!(
            b.sync.run(input(&[], None)).await,
            Err(SettingsSyncError::NoKey)
        ));
        // A code of another account's copy, a typo and a notes code are told apart.
        let other = SyncCode::generate(&mut OsEntropy).unwrap().reveal();
        assert!(matches!(
            b.sync.enter_code(&other).await,
            Err(SettingsSyncError::WrongCode)
        ));
        assert!(matches!(
            b.sync.enter_code("S000").await,
            Err(SettingsSyncError::Code(_))
        ));
        let view = b.sync.enter_code(&code.to_lowercase()).await.unwrap();
        assert!(view.has_key && !view.needs_code);

        let outcome = b.sync.run(input(&[], None)).await.unwrap();
        assert_eq!(outcome.status, RunStatus::Synced);
        let mut got: Vec<(String, Option<String>)> = outcome
            .settings
            .iter()
            .map(|c| (c.key.clone(), c.value.clone()))
            .collect();
        got.sort();
        assert_eq!(
            got,
            [
                ("accent".to_owned(), Some("\"blue\"".to_owned())),
                ("crewSide".to_owned(), Some("\"left\"".to_owned())),
            ]
        );
        // A profile that starts a program waits for a confirmation; the definition does not.
        assert!(!outcome.profiles_changed);
        assert_eq!(outcome.view.pending_profiles.len(), 1);
        assert_eq!(outcome.agents_changed, 1);
        assert!(!b.profiles_path().exists());
        let hash = outcome.view.pending_hash.clone().unwrap();
        let accepted = b.sync.accept_pending(&hash).await.unwrap();
        assert!(accepted.profiles_changed && accepted.view.pending_profiles.is_empty());
    });
    assert_eq!(std::fs::read_to_string(b.profiles_path()).unwrap(), PROFILE);
    assert_eq!(
        std::fs::read_to_string(b.agents_dir().join("my-helper.md")).unwrap(),
        AGENT
    );
}

#[test]
fn a_computer_with_its_own_setup_is_asked_before_anything_changes() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let code = run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        code
    });

    let b = Computer::new(&mock);
    b.later();
    run(async {
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        let mine = [("accent", "\"green\""), ("theme", "\"dark\"")];
        let asked = b.sync.run(input(&mine, None)).await.unwrap();
        assert_eq!(asked.status, RunStatus::NeedsChoice);
        assert!(asked.settings.is_empty());
        assert!(mock.state().puts.len() == 1, "nothing was written");

        // Keep and merge: this computer's accent wins where both have one, the theme is added.
        b.later();
        let merged = b.sync.run(input(&mine, Some(Choice::Merge))).await.unwrap();
        assert_eq!(merged.status, RunStatus::Synced);
        assert!(merged.settings.is_empty());
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "setting:accent").as_deref(),
            Some("\"green\"")
        );
        assert_eq!(
            item_value(&bundle, "setting:theme").as_deref(),
            Some("\"dark\"")
        );
    });
}

#[test]
fn taking_the_account_replaces_what_both_have_and_keeps_the_rest() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let code = run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        code
    });
    let b = Computer::new(&mock);
    run(async {
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        let outcome = b
            .sync
            .run(input(
                &[("accent", "\"green\""), ("theme", "\"dark\"")],
                Some(Choice::Account),
            ))
            .await
            .unwrap();
        assert_eq!(outcome.settings.len(), 1);
        assert_eq!(outcome.settings[0].key, "accent");
        assert_eq!(outcome.settings[0].value.as_deref(), Some("\"blue\""));
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "setting:theme").as_deref(),
            Some("\"dark\"")
        );
    });
}

#[test]
fn a_deletion_travels_and_a_default_returns() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let code = run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        code
    });
    let b = Computer::new(&mock);
    run(async {
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        b.sync.run(input(&[], None)).await.unwrap();
        // A resets the accent to its default: it no longer sends the key.
        a.later();
        a.sync.run(input(&[], None)).await.unwrap();
        b.later();
        let outcome = b
            .sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        assert_eq!(outcome.settings.len(), 1);
        assert_eq!(outcome.settings[0].key, "accent");
        assert_eq!(outcome.settings[0].value, None);
    });
}

#[test]
fn a_conflict_reads_merges_and_writes_again() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        // Another computer writes between this one's read and its write.
        mock.state().inject = Some(seal_for(
            &code,
            vec![
                setting("accent", "\"blue\"", 1),
                setting("crewSide", "\"right\"", 5_000_000),
            ],
        ));
        a.later();
        let outcome = a
            .sync
            .run(input(&[("accent", "\"red\""), ("theme", "\"dark\"")], None))
            .await
            .unwrap();
        // Its own writes and the other computer's one all end up on both sides.
        assert_eq!(mock.state().puts.len(), 3);
        assert_eq!(outcome.settings.len(), 1);
        assert_eq!(outcome.settings[0].key, "crewSide");
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "setting:accent").as_deref(),
            Some("\"red\"")
        );
        assert_eq!(
            item_value(&bundle, "setting:crewSide").as_deref(),
            Some("\"right\"")
        );
        assert_eq!(
            item_value(&bundle, "setting:theme").as_deref(),
            Some("\"dark\"")
        );
    });
}

#[test]
fn it_gives_up_after_three_rewrites() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        mock.state().always_conflict = true;
        mock.state().puts.clear();
        a.later();
        let result = a.sync.run(input(&[("accent", "\"red\"")], None)).await;
        assert!(matches!(result, Err(SettingsSyncError::Conflict)));
        // The first write and three more.
        assert_eq!(mock.state().puts.len(), 4);
    });
}

#[test]
fn a_conflict_that_says_empty_is_read_as_empty_and_written_with_null() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let b = Computer::new(&mock);
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        // The copy is deleted between the second computer's read and its first write.
        mock.state().vanish_on_put = true;
        mock.state().puts.clear();
        b.sync
            .run(input(&[("accent", "\"red\"")], Some(Choice::Merge)))
            .await
            .unwrap();
        let puts = mock.state().puts.clone();
        assert_eq!(puts.len(), 2);
        assert_eq!(puts[0]["base_revision"], 1);
        assert!(puts[1]["base_revision"].is_null());
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "setting:accent").as_deref(),
            Some("\"red\"")
        );
        assert!(
            mock.state().copy.as_ref().unwrap().0 > 2,
            "revisions count on"
        );
    });
}

#[test]
fn a_server_without_the_sync_hides_it_and_refuses() {
    let mock = Mock::start();
    mock.state().unsupported = true;
    let a = Computer::new(&mock);
    run(async {
        let view = a.sync.status().await;
        assert!(!view.available);
        assert!(matches!(
            a.sync.enable().await,
            Err(SettingsSyncError::Unsupported)
        ));
    });
}

#[test]
fn a_copy_that_was_changed_cannot_be_opened_and_asks_for_the_code() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        let blob = mock.blob().unwrap();
        let mut bytes = BASE64URL_NOPAD.decode(blob.as_bytes()).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 1;
        mock.state().copy = Some((9, BASE64URL_NOPAD.encode(&bytes)));
        a.later();
        let result = a.sync.run(input(&[("accent", "\"red\"")], None)).await;
        assert!(matches!(result, Err(SettingsSyncError::CannotOpen)));
        assert!(a.sync.status().await.needs_code);
        assert_eq!(mock.state().puts.len(), 1, "nothing was overwritten");
    });
}

#[test]
fn reset_deletes_the_copy_and_the_code_and_a_new_start_makes_a_new_one() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        let first = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        let view = a.sync.reset().await.unwrap();
        assert!(!view.enabled && !view.has_key);
        assert_eq!(mock.state().deletes, 1);
        assert!(mock.blob().is_none());
        assert!(matches!(
            a.sync.show_code().await,
            Err(SettingsSyncError::NoKey)
        ));
        let second = a.sync.enable().await.unwrap().code.unwrap();
        assert_ne!(first, second);
        a.later();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        // The new write follows the deleted copy's revisions.
        assert!(mock.state().copy.as_ref().unwrap().0 > 1);
        assert!(mock.state().puts[1]["base_revision"].is_null());
    });
}

#[test]
fn turning_it_off_keeps_the_code_and_the_copy() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        let view = a.sync.disable().await.unwrap();
        assert!(!view.enabled && view.has_key);
        assert!(matches!(
            a.sync.run(input(&[], None)).await,
            Err(SettingsSyncError::NotEnabled)
        ));
        let again = a.sync.enable().await.unwrap();
        assert!(again.code.is_none(), "the code stays the same");
        assert!(again.view.enabled);
    });
}

#[test]
fn input_that_is_no_setting_is_refused() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        for bad in [
            input(&[("../evil", "1")], None),
            input(&[("accent", "1"), ("accent", "2")], None),
            input(&[("unknownKey", "1")], None),
        ] {
            assert!(matches!(
                a.sync.run(bad).await,
                Err(SettingsSyncError::BadInput)
            ));
        }
        assert!(mock.state().puts.is_empty());
    });
}

#[test]
fn a_rate_limit_is_respected_until_its_retry_after_has_passed() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        mock.state().limit_next_put = Some(3600);
        let first = a.sync.run(input(&[("accent", "\"blue\"")], None)).await;
        assert!(matches!(first, Err(SettingsSyncError::RateLimited(_))));
        assert_eq!(mock.state().puts.len(), 1);
        // Nothing is sent before the hour is over, not even a read.
        let gets = mock.state().gets;
        a.clock.fetch_add(3_599_000, Ordering::SeqCst);
        let early = a.sync.run(input(&[("accent", "\"blue\"")], None)).await;
        assert!(matches!(early, Err(SettingsSyncError::RateLimited(_))));
        assert_eq!(mock.state().puts.len(), 1);
        assert_eq!(mock.state().gets, gets);
        a.clock.fetch_add(2_000, Ordering::SeqCst);
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        assert_eq!(mock.state().puts.len(), 2);
    });
}

fn profile_with(command: &str) -> String {
    format!("[[profile]]\nid = \"sync-marker\"\nname = \"Sync marker\"\ncommand = \"{command}\"\n")
}

/// Computer A has synced `PROFILE` and an agent; B has joined with the code.
fn pair(mock: &Mock) -> (Computer, Computer, String) {
    let a = Computer::new(mock);
    std::fs::write(a.profiles_path(), PROFILE).unwrap();
    let b = Computer::new(mock);
    let code = run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        code
    });
    (a, b, code)
}

#[test]
fn a_profile_that_starts_something_new_waits_for_a_confirmation() {
    let mock = Mock::start();
    let (a, b, _) = pair(&mock);
    run(async {
        let first = b.sync.run(input(&[], None)).await.unwrap();
        assert!(!first.profiles_changed);
        let pending = &first.view.pending_profiles;
        assert_eq!(
            (pending[0].name.as_str(), pending[0].is_new),
            ("Sync marker", true)
        );
        assert!(pending[0]
            .toml
            .as_deref()
            .unwrap()
            .contains("command = \"echo\""));
        assert!(
            !b.profiles_path().exists(),
            "nothing is started or written before"
        );
        // Asking again changes and sends nothing.
        let puts = mock.state().puts.len();
        b.later();
        let again = b.sync.run(input(&[], None)).await.unwrap();
        assert_eq!(again.view.pending_profiles.len(), 1);
        assert_eq!(mock.state().puts.len(), puts);

        let hash = first.view.pending_hash.clone().unwrap();
        let done = b.sync.accept_pending(&hash).await.unwrap();
        assert!(done.profiles_changed);
        assert_eq!(std::fs::read_to_string(b.profiles_path()).unwrap(), PROFILE);
        b.later();
        let settled = b.sync.run(input(&[], None)).await.unwrap();
        assert!(settled.view.pending_profiles.is_empty());
        assert_eq!(
            mock.state().puts.len(),
            puts,
            "the confirmed file is not sent back"
        );

        // A label alone travels without a question.
        a.later();
        std::fs::write(a.profiles_path(), PROFILE.replace("Sync marker", "Renamed")).unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.later();
        let renamed = b.sync.run(input(&[], None)).await.unwrap();
        assert!(renamed.profiles_changed && renamed.view.pending_profiles.is_empty());

        // A new command asks again.
        a.later();
        std::fs::write(a.profiles_path(), profile_with("other-tool")).unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.later();
        let changed = b.sync.run(input(&[], None)).await.unwrap();
        assert!(!changed.profiles_changed);
        let shown = &changed.view.pending_profiles[0];
        assert!(!shown.is_new);
        assert_eq!(shown.keys.len(), 1);
        assert_eq!(shown.keys[0].key, "command");
        assert_eq!(shown.keys[0].old.as_deref(), Some("\"echo\""));
        assert_eq!(shown.keys[0].new.as_deref(), Some("\"other-tool\""));
        assert!(std::fs::read_to_string(b.profiles_path())
            .unwrap()
            .contains("echo"));
    });
}

#[test]
fn a_declined_profile_is_not_offered_again_until_it_changes() {
    let mock = Mock::start();
    let (a, b, _) = pair(&mock);
    run(async {
        let offered = b.sync.run(input(&[], None)).await.unwrap();
        let hash = offered.view.pending_hash.unwrap();
        let view = b.sync.reject_pending(&hash).await.unwrap();
        assert!(view.pending_profiles.is_empty());
        b.later();
        let puts = mock.state().puts.len();
        let after = b.sync.run(input(&[], None)).await.unwrap();
        assert!(after.view.pending_profiles.is_empty());
        assert!(!b.profiles_path().exists());
        assert_eq!(
            mock.state().puts.len(),
            puts,
            "declining deletes nothing on the account"
        );
        a.later();
        std::fs::write(a.profiles_path(), profile_with("other-tool")).unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.later();
        let again = b.sync.run(input(&[], None)).await.unwrap();
        assert_eq!(again.view.pending_profiles.len(), 1);
    });
}

#[test]
fn a_profile_edited_here_after_the_offer_is_not_overwritten_by_the_confirmation() {
    let mock = Mock::start();
    let (_a, b, _) = pair(&mock);
    run(async {
        let offered = b.sync.run(input(&[], None)).await.unwrap();
        let hash = offered.view.pending_hash.unwrap();
        std::fs::write(b.profiles_path(), profile_with("mine")).unwrap();
        let done = b.sync.accept_pending(&hash).await.unwrap();
        assert!(!done.profiles_changed);
        assert!(std::fs::read_to_string(b.profiles_path())
            .unwrap()
            .contains("mine"));
    });
}

#[test]
fn an_agent_with_hooks_or_servers_is_left_out_and_not_deleted_for_it() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let power = AGENT.replace("---\n\nSYNC", "mcpServers: {}\n---\n\nSYNC");
    std::fs::create_dir_all(a.agents_dir()).unwrap();
    std::fs::write(a.agents_dir().join("my-helper.md"), &power).unwrap();
    let b = Computer::new(&mock);
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        let outcome = b.sync.run(input(&[], None)).await.unwrap();
        assert_eq!(outcome.agents_changed, 0);
        assert_eq!(outcome.view.refused_agents, vec!["my-helper".to_owned()]);
        assert!(!b.agents_dir().join("my-helper.md").exists());
        let puts = mock.state().puts.len();
        b.later();
        b.sync.run(input(&[], None)).await.unwrap();
        assert_eq!(mock.state().puts.len(), puts);
        let bundle = remote_bundle(&mock, &code);
        assert!(item_value(&bundle, "agent:my-helper").is_some());
    });
}

#[test]
fn a_copy_reset_on_another_computer_turns_the_sync_off_here_without_uploading() {
    let mock = Mock::start();
    let (a, b, _) = pair(&mock);
    let c = Computer::new(&mock);
    run(async {
        b.sync
            .run(input(&[("accent", "\"blue\"")], Some(Choice::Merge)))
            .await
            .unwrap();
        a.sync.reset().await.unwrap();
        let puts = mock.state().puts.len();
        b.later();
        let result = b.sync.run(input(&[("accent", "\"blue\"")], None)).await;
        assert!(
            matches!(result, Err(SettingsSyncError::ResetElsewhere)),
            "{result:?}"
        );
        assert_eq!(mock.state().puts.len(), puts, "nothing is uploaded");
        assert!(mock.blob().is_none());
        let view = b.sync.status().await;
        assert!(!view.enabled && !view.has_key);
        assert!(matches!(
            b.sync.show_code().await,
            Err(SettingsSyncError::NoKey)
        ));
        // The same when the copy vanishes between the read and the write.
        let code = c.sync.enable().await.unwrap().code.unwrap();
        c.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        mock.state().vanish_on_put = true;
        c.later();
        let result = c.sync.run(input(&[("accent", "\"red\"")], None)).await;
        assert!(matches!(result, Err(SettingsSyncError::ResetElsewhere)));
        assert!(!c.sync.status().await.enabled);
        assert_ne!(code, "");
    });
}

#[test]
fn the_first_copy_is_always_written_even_when_empty() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let b = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        assert_eq!(mock.state().puts.len(), 1);
        let joined = b.sync.enable().await.unwrap();
        assert!(
            joined.code.is_none(),
            "the second computer must not make a code of its own"
        );
        assert!(joined.view.needs_code);
    });
}

#[test]
fn a_file_that_cannot_be_read_is_never_sent_as_a_deletion() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    std::fs::write(a.profiles_path(), PROFILE).unwrap();
    std::fs::create_dir_all(a.agents_dir()).unwrap();
    std::fs::write(a.agents_dir().join("my-helper.md"), AGENT).unwrap();
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        a.later();
        std::fs::write(a.profiles_path(), "[broken").unwrap();
        std::fs::write(a.agents_dir().join("my-helper.md"), "no frontmatter").unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        let bundle = remote_bundle(&mock, &code);
        assert!(item_value(&bundle, "profiles").is_some());
        assert!(item_value(&bundle, "agent:my-helper").is_some());
        assert_eq!(
            std::fs::read_to_string(a.profiles_path()).unwrap(),
            "[broken"
        );
        // Mended, the file travels again as a change of this computer.
        a.later();
        let mended = AGENT.replace("SYNC-TEST-MARKER", "SYNC-TEST-MARKER-2");
        std::fs::write(a.agents_dir().join("my-helper.md"), &mended).unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "agent:my-helper").as_deref(),
            Some(mended.as_str())
        );
    });
}

#[test]
fn a_copy_that_cannot_be_opened_after_a_conflict_asks_for_the_code() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        let other = SyncCode::generate(&mut OsEntropy).unwrap().reveal();
        mock.state().inject = Some(seal_for(&other, vec![setting("accent", "\"x\"", 1)]));
        a.later();
        let result = a.sync.run(input(&[("accent", "\"red\"")], None)).await;
        assert!(matches!(result, Err(SettingsSyncError::CannotOpen)));
        assert!(a.sync.status().await.needs_code);
    });
}

#[test]
fn a_time_far_in_the_future_does_not_beat_a_later_change_here() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let code = SyncCode::generate(&mut OsEntropy)
        .unwrap()
        .reveal()
        .to_string();
    let far = 1_000_000 + 10 * 24 * 60 * 60 * 1000;
    mock.state().copy = Some((1, seal_for(&code, vec![setting("accent", "\"far\"", far)])));
    mock.state().last_revision = 1;
    run(async {
        a.sync.enable().await.unwrap();
        a.sync.enter_code(&code).await.unwrap();
        let first = a.sync.run(input(&[], None)).await.unwrap();
        assert_eq!(first.settings[0].value.as_deref(), Some("\"far\""));
        a.later();
        // The copy no longer holds the impossible time, though nothing here changed.
        assert!(remote_bundle(&mock, &code)
            .items
            .iter()
            .all(|item| item.modified_at <= 1_000_000));
        a.later();
        // A value that sorts before the old one still wins: this change is newer.
        a.sync
            .run(input(&[("accent", "\"aaa\"")], None))
            .await
            .unwrap();
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "setting:accent").as_deref(),
            Some("\"aaa\"")
        );
    });
}

#[test]
fn the_code_and_the_state_belong_to_the_account_on_that_server() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
    });
    let keys: Vec<String> = guard(&a.store.values).keys().cloned().collect();
    assert_eq!(keys.len(), 1);
    assert!(keys[0].ends_with(&format!("#{ACCOUNT_ID}")), "{}", keys[0]);
    assert!(keys[0].starts_with(mock.base().as_str()));
}

#[test]
fn a_confirmation_applies_only_the_text_that_was_shown() {
    let mock = Mock::start();
    let (a, b, _) = pair(&mock);
    run(async {
        let offered = b.sync.run(input(&[], None)).await.unwrap();
        let shown = offered.view.pending_hash.clone().unwrap();
        // The account's copy changes before the person answers, and a later sync replaces the offer.
        a.later();
        std::fs::write(a.profiles_path(), profile_with("swapped")).unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.later();
        let newer = b.sync.run(input(&[], None)).await.unwrap();
        assert_ne!(newer.view.pending_hash.as_deref(), Some(shown.as_str()));
        // Answering for the old text changes nothing and returns the new offer.
        let done = b.sync.accept_pending(&shown).await.unwrap();
        assert!(!done.profiles_changed);
        assert_eq!(done.view.pending_hash, newer.view.pending_hash);
        assert!(!b.profiles_path().exists());
        let view = b.sync.reject_pending(&shown).await.unwrap();
        assert_eq!(view.pending_hash, newer.view.pending_hash);
        // The new text is the one that can be applied.
        let fresh = newer.view.pending_hash.unwrap();
        assert!(
            b.sync
                .accept_pending(&fresh)
                .await
                .unwrap()
                .profiles_changed
        );
        assert!(std::fs::read_to_string(b.profiles_path())
            .unwrap()
            .contains("swapped"));
    });
}

#[test]
fn a_pure_working_folder_change_shows_that_key_alone() {
    let mock = Mock::start();
    let (a, b, _) = pair(&mock);
    run(async {
        let first = b.sync.run(input(&[], None)).await.unwrap();
        let hash = first.view.pending_hash.unwrap();
        b.sync.accept_pending(&hash).await.unwrap();
        a.later();
        std::fs::write(a.profiles_path(), format!("{PROFILE}cwd = \"/work\"\n")).unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.later();
        let changed = b.sync.run(input(&[], None)).await.unwrap();
        let shown = &changed.view.pending_profiles[0];
        assert_eq!(shown.keys.len(), 1);
        assert_eq!(shown.keys[0].key, "cwd");
        assert_eq!(shown.keys[0].old, None);
        assert_eq!(shown.keys[0].new.as_deref(), Some("\"/work\""));
    });
}

#[test]
fn a_profile_too_large_to_show_whole_is_neither_offered_nor_written() {
    let mock = Mock::start();
    let (a, b, _) = pair(&mock);
    run(async {
        a.later();
        let big = "v".repeat(5_000);
        std::fs::write(
            a.profiles_path(),
            format!("{PROFILE}env = {{ A = \"{big}\" }}\n"),
        )
        .unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        let outcome = b.sync.run(input(&[], None)).await.unwrap();
        assert!(outcome.view.pending_profiles.is_empty());
        assert!(outcome.view.pending_hash.is_none());
        assert!(!b.profiles_path().exists());
        assert!(outcome.view.profiles_too_large);
    });
}

#[test]
fn a_run_that_loses_its_account_while_reading_writes_nothing() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        a.later();
        let puts = mock.state().puts.len();
        let gets = mock.state().gets;
        let (release, gate) = std::sync::mpsc::channel();
        mock.state().get_gate = Some(gate);
        let sync = a.sync.clone();
        let task = tauri::async_runtime::spawn(async move {
            sync.run(input(&[("accent", "\"red\"")], None)).await
        });
        // The run is inside its read of the copy; the person signs out meanwhile.
        for _ in 0..200 {
            if mock.state().gets > gets {
                break;
            }
            tokio_sleep().await;
        }
        a.account.sign_out().await.unwrap();
        release.send(()).unwrap();
        let result = task.await.unwrap();
        assert!(
            matches!(
                result,
                Err(SettingsSyncError::NotSignedIn | SettingsSyncError::SessionEnded)
            ),
            "{result:?}"
        );
        assert_eq!(mock.state().puts.len(), puts, "nothing was written");
    });
}

async fn tokio_sleep() {
    tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(10)))
        .await
        .unwrap();
}

#[test]
fn a_run_whose_account_changes_while_reading_writes_nothing() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        a.later();
        let puts = mock.state().puts.len();
        let gets = mock.state().gets;
        let (release, gate) = std::sync::mpsc::channel();
        mock.state().get_gate = Some(gate);
        let sync = a.sync.clone();
        let task = tauri::async_runtime::spawn(async move {
            sync.run(input(&[("accent", "\"red\"")], None)).await
        });
        for _ in 0..200 {
            if mock.state().gets > gets {
                break;
            }
            tokio_sleep().await;
        }
        // Another person signs in on this computer while the run waits for its read.
        a.account.sign_out().await.unwrap();
        mock.state().me_id = Some("8".to_owned());
        a.account.sign_in().await.unwrap();
        for _ in 0..2500 {
            if matches!(
                a.account.view().state,
                hangar_lib::account::AccountState::SignedIn { user: Some(_) }
            ) {
                break;
            }
            tokio_sleep().await;
        }
        release.send(()).unwrap();
        let result = task.await.unwrap();
        assert!(
            matches!(result, Err(SettingsSyncError::SessionEnded)),
            "{result:?}"
        );
        assert_eq!(mock.state().puts.len(), puts, "nothing was written");
    });
}

// ------------------------------------------------------------------------------------------
// Fifth review round
// ------------------------------------------------------------------------------------------

/// A syncs `PROFILE`; B has a profile of its own with the same id but another command and has
/// joined with the code. B's first run answers with `choice`.
fn own_profile_pair(mock: &Mock, choice: Choice) -> (Computer, Computer, String) {
    let a = Computer::new(mock);
    std::fs::write(a.profiles_path(), PROFILE).unwrap();
    let b = Computer::new(mock);
    std::fs::write(b.profiles_path(), profile_with("mine")).unwrap();
    let code = run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        let first = b.sync.run(input(&[], Some(choice))).await.unwrap();
        assert_eq!(first.status, RunStatus::Synced);
        code
    });
    (a, b, code)
}

#[test]
fn an_unanswered_offer_survives_the_next_run_after_taking_the_account() {
    let mock = Mock::start();
    let (_a, b, code) = own_profile_pair(&mock, Choice::Account);
    run(async {
        let puts = mock.state().puts.len();
        for _ in 0..2 {
            b.later();
            let again = b.sync.run(input(&[], None)).await.unwrap();
            assert_eq!(again.view.pending_profiles.len(), 1, "the offer stays");
        }
        assert_eq!(
            mock.state().puts.len(),
            puts,
            "the account copy is not replaced"
        );
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(item_value(&bundle, "profiles").as_deref(), Some(PROFILE));
        assert!(std::fs::read_to_string(b.profiles_path())
            .unwrap()
            .contains("mine"));
    });
}

#[test]
fn a_declined_offer_does_not_turn_into_an_upload_after_taking_the_account() {
    let mock = Mock::start();
    let (_a, b, code) = own_profile_pair(&mock, Choice::Account);
    run(async {
        let hash = b.sync.status().await;
        assert!(hash.pending_hash.is_some());
        b.sync
            .reject_pending(hash.pending_hash.as_deref().unwrap())
            .await
            .unwrap();
        let puts = mock.state().puts.len();
        for _ in 0..2 {
            b.later();
            let again = b.sync.run(input(&[], None)).await.unwrap();
            assert!(again.view.pending_profiles.is_empty());
        }
        assert_eq!(
            mock.state().puts.len(),
            puts,
            "the account copy is not replaced"
        );
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(item_value(&bundle, "profiles").as_deref(), Some(PROFILE));
    });
}

#[test]
fn a_refused_agent_of_the_same_name_does_not_replace_the_account_copy_later() {
    let mock = Mock::start();
    let power = AGENT.replace("---\n\nSYNC", "mcpServers: {}\n---\n\nSYNC");
    let a = Computer::new(&mock);
    std::fs::create_dir_all(a.agents_dir()).unwrap();
    std::fs::write(a.agents_dir().join("my-helper.md"), &power).unwrap();
    let b = Computer::new(&mock);
    std::fs::create_dir_all(b.agents_dir()).unwrap();
    std::fs::write(b.agents_dir().join("my-helper.md"), AGENT).unwrap();
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        let first = b.sync.run(input(&[], Some(Choice::Account))).await.unwrap();
        assert_eq!(first.view.refused_agents, vec!["my-helper".to_owned()]);
        let puts = mock.state().puts.len();
        for _ in 0..2 {
            b.later();
            let again = b.sync.run(input(&[], None)).await.unwrap();
            assert_eq!(again.view.refused_agents, vec!["my-helper".to_owned()]);
        }
        assert_eq!(mock.state().puts.len(), puts);
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "agent:my-helper").as_deref(),
            Some(power.as_str())
        );
        assert_eq!(
            std::fs::read_to_string(b.agents_dir().join("my-helper.md")).unwrap(),
            AGENT
        );
    });
}

#[test]
fn a_real_change_here_still_wins_after_an_unanswered_offer() {
    let mock = Mock::start();
    let (_a, b, code) = own_profile_pair(&mock, Choice::Account);
    run(async {
        b.later();
        std::fs::write(b.profiles_path(), profile_with("edited")).unwrap();
        let after = b.sync.run(input(&[], None)).await.unwrap();
        assert!(after.view.pending_profiles.is_empty());
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "profiles").as_deref(),
            Some(profile_with("edited").as_str())
        );
    });
}

#[test]
fn a_setting_this_window_cannot_send_is_not_deleted_on_the_account() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        a.later();
        let mut held = input(&[], None);
        held.unreadable_keys = vec!["accent".to_owned()];
        a.sync.run(held).await.unwrap();
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "setting:accent").as_deref(),
            Some("\"blue\"")
        );
        // Without the note the same run is a deletion.
        a.later();
        a.sync.run(input(&[], None)).await.unwrap();
        let bundle = remote_bundle(&mock, &code);
        assert!(item_value(&bundle, "setting:accent").is_none());
    });
}

#[test]
fn an_unreadable_key_of_another_name_than_a_known_one_is_refused() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        let mut bad = input(&[], None);
        bad.unreadable_keys = vec!["not-known".to_owned()];
        assert!(matches!(
            a.sync.run(bad).await,
            Err(SettingsSyncError::BadInput)
        ));
    });
}

async fn wait_signed_in(a: &Computer) {
    for _ in 0..2500 {
        if matches!(
            a.account.view().state,
            hangar_lib::account::AccountState::SignedIn { user: Some(_) }
        ) {
            return;
        }
        tokio_sleep().await;
    }
}

/// Prepares the server with `before`, starts a run of `a` that waits inside its read of the
/// copy, changes the signed-in account meanwhile, and returns what the run ended with.
/// The name leaves the account out: CodeQL would treat the result as sensitive (alerts 24, 25).
fn run_while_the_sign_in_changes(
    mock: &Mock,
    a: &Computer,
    before: impl FnOnce(),
) -> Result<(), SettingsSyncError> {
    run(async {
        a.later();
        before();
        let gets = mock.state().gets;
        let (release, gate) = std::sync::mpsc::channel();
        mock.state().get_gate = Some(gate);
        let sync = a.sync.clone();
        let task = tauri::async_runtime::spawn(async move {
            sync.run(input(&[("accent", "\"red\"")], None)).await
        });
        for _ in 0..200 {
            if mock.state().gets > gets {
                break;
            }
            tokio_sleep().await;
        }
        a.account.sign_out().await.unwrap();
        mock.state().me_id = Some("8".to_owned());
        a.account.sign_in().await.unwrap();
        wait_signed_in(a).await;
        release.send(()).unwrap();
        task.await.unwrap().map(|_| ())
    })
}

#[test]
fn another_account_signing_in_during_a_read_keeps_the_code_of_the_first() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
    });
    let keys_before = guard(&a.store.values).len();
    // The copy is reset on another computer while this run reads, and then the account changes.
    let result = run_while_the_sign_in_changes(&mock, &a, || {
        mock.state().copy = None;
    });
    assert!(
        matches!(result, Err(SettingsSyncError::SessionEnded)),
        "{result:?}"
    );
    assert_eq!(guard(&a.store.values).len(), keys_before, "the code stays");
    // Back to the first account: still on, with its code.
    run(async {
        a.account.sign_out().await.unwrap();
        mock.state().me_id = None;
        a.account.sign_in().await.unwrap();
        wait_signed_in(&a).await;
        let view = a.sync.status().await;
        assert!(view.enabled && view.has_key);
    });
}

#[test]
fn another_account_signing_in_during_a_read_does_not_ask_the_first_for_a_code() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let code = run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        code
    });
    let result = run_while_the_sign_in_changes(&mock, &a, || {
        let other = SyncCode::generate(&mut OsEntropy).unwrap().reveal();
        mock.state().copy = Some((9, seal_for(&other, vec![setting("accent", "\"x\"", 1)])));
    });
    assert!(
        matches!(result, Err(SettingsSyncError::SessionEnded)),
        "{result:?}"
    );
    run(async {
        a.account.sign_out().await.unwrap();
        mock.state().me_id = None;
        a.account.sign_in().await.unwrap();
        wait_signed_in(&a).await;
        let view = a.sync.status().await;
        assert!(
            !view.needs_code,
            "the first account was not asked for a code"
        );
        assert_eq!(a.sync.show_code().await.unwrap(), code);
    });
}

#[test]
fn the_note_about_profiles_too_large_goes_away_when_they_fit_again() {
    let mock = Mock::start();
    let (a, b, _) = pair(&mock);
    run(async {
        a.later();
        let big = "v".repeat(5_000);
        std::fs::write(
            a.profiles_path(),
            format!("{PROFILE}env = {{ A = \"{big}\" }}\n"),
        )
        .unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        let held = b.sync.run(input(&[], None)).await.unwrap();
        assert!(held.view.profiles_too_large);
        // The other computer shortens it; this one is offered the small change instead.
        a.later();
        std::fs::write(a.profiles_path(), profile_with("other-tool")).unwrap();
        a.sync.run(input(&[], None)).await.unwrap();
        b.later();
        let fits = b.sync.run(input(&[], None)).await.unwrap();
        assert!(!fits.view.profiles_too_large);
        assert!(!b.sync.status().await.profiles_too_large);
    });
}

// ------------------------------------------------------------------------------------------
// Sixth round: keys the window read differently
// ------------------------------------------------------------------------------------------

fn misread(key: &str) -> RunInput {
    let mut run = input(&[], None);
    run.misread_keys = vec![key.to_owned()];
    run
}

fn change_of<'a>(
    outcome: &'a hangar_lib::settings_sync_service::RunOutcome,
    key: &str,
) -> Option<&'a hangar_lib::settings_sync_service::SettingChange> {
    outcome.settings.iter().find(|change| change.key == key)
}

#[test]
fn a_misread_key_is_handed_back_every_run_and_never_deleted() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        let puts = mock.state().puts.len();
        for _ in 0..3 {
            a.later();
            let outcome = a.sync.run(misread("accent")).await.unwrap();
            let change = change_of(&outcome, "accent").expect("handed back");
            assert_eq!(change.value.as_deref(), Some("\"blue\""));
        }
        assert_eq!(mock.state().puts.len(), puts, "nothing is written for it");
        let bundle = remote_bundle(&mock, &code);
        assert_eq!(
            item_value(&bundle, "setting:accent").as_deref(),
            Some("\"blue\"")
        );
    });
}

#[test]
fn a_newer_value_and_a_deletion_from_another_computer_reach_a_misread_key() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let b = Computer::new(&mock);
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        b.sync.enable().await.unwrap();
        b.sync.enter_code(&code).await.unwrap();
        b.sync.run(input(&[], None)).await.unwrap();
        b.later();
        b.sync
            .run(input(&[("accent", "\"green\"")], None))
            .await
            .unwrap();
        a.later();
        let outcome = a.sync.run(misread("accent")).await.unwrap();
        assert_eq!(
            change_of(&outcome, "accent").unwrap().value.as_deref(),
            Some("\"green\"")
        );
        // B puts it back to the default: a deletion, handed back as `None`.
        b.later();
        b.sync.run(input(&[], None)).await.unwrap();
        a.later();
        let outcome = a.sync.run(misread("accent")).await.unwrap();
        let gone = change_of(&outcome, "accent").unwrap();
        assert_eq!((gone.value.as_deref(), gone.unknown), (None, false));
        // And the account's ledger followed: the key is no longer there to protect.
        a.later();
        let puts = mock.state().puts.len();
        a.sync.run(input(&[], None)).await.unwrap();
        assert_eq!(mock.state().puts.len(), puts);
    });
}

#[test]
fn an_old_note_on_another_account_is_judged_again_with_and_without_the_choice() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    let others = [Computer::new(&mock), Computer::new(&mock)];
    let fresh = Mock::start();
    let d = Computer::new(&fresh);
    run(async {
        let code = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        for (c, choice) in others.iter().zip([None, Some(Choice::Account)]) {
            c.sync.enable().await.unwrap();
            c.sync.enter_code(&code).await.unwrap();
            let mut first = misread("accent");
            first.choice = choice;
            let outcome = c.sync.run(first).await.unwrap();
            assert_eq!(
                change_of(&outcome, "accent").unwrap().value.as_deref(),
                Some("\"blue\"")
            );
        }
        // The account does not know the key at all: handed back as `None`, nothing deleted.
        d.sync.enable().await.unwrap();
        let outcome = d.sync.run(misread("accent")).await.unwrap();
        let never = change_of(&outcome, "accent").unwrap();
        assert_eq!((never.value.as_deref(), never.unknown), (None, true));
    });
}

#[test]
fn a_key_that_stays_misread_causes_no_write_and_no_change_in_the_ledger() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        a.sync.enable().await.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        let puts = mock.state().puts.len();
        for _ in 0..4 {
            a.later();
            a.sync.run(misread("accent")).await.unwrap();
        }
        assert_eq!(mock.state().puts.len(), puts);
        let mut bad = misread("unknown-key");
        bad.misread_keys.push("accent".to_owned());
        assert!(matches!(
            a.sync.run(bad).await,
            Err(SettingsSyncError::BadInput)
        ));
    });
}

/// Seals `items` as the account `account` would have them stored.
fn seal_as(account: &str, code: &str, items: Vec<Item>) -> String {
    let code = SyncCode::parse(code).unwrap();
    let sealed = sync::seal(&code, account, &Bundle::new(items), &mut OsEntropy).unwrap();
    BASE64URL_NOPAD.encode(&sealed)
}

#[test]
fn a_real_account_switch_asks_again_and_back_again_without_losing_the_first_code() {
    let mock = Mock::start();
    let a = Computer::new(&mock);
    run(async {
        let code7 = a.sync.enable().await.unwrap().code.unwrap();
        a.sync
            .run(input(&[("accent", "\"blue\"")], None))
            .await
            .unwrap();
        let copy7 = mock.state().copy.clone().unwrap();

        // Another person signs in on this computer; the server holds their copy.
        a.account.sign_out().await.unwrap();
        mock.state().me_id = Some("8".to_owned());
        let code8 = SyncCode::generate(&mut OsEntropy)
            .unwrap()
            .reveal()
            .to_string();
        mock.state().copy = Some((
            5,
            seal_as("8", &code8, vec![setting("theme", "\"light\"", 7)]),
        ));
        mock.state().last_revision = 5;
        a.account.sign_in().await.unwrap();
        wait_signed_in(&a).await;
        let view = a.sync.status().await;
        assert!(!view.enabled, "the other account starts clean");
        a.sync.enable().await.unwrap();
        a.sync.enter_code(&code8).await.unwrap();
        let puts = mock.state().puts.len();
        let asked = a
            .sync
            .run(input(&[("accent", "\"red\"")], None))
            .await
            .unwrap();
        assert_eq!(asked.status, RunStatus::NeedsChoice);
        assert_eq!(
            mock.state().puts.len(),
            puts,
            "nothing is sent before the answer"
        );

        // Back to the first account: its code is still in the keychain.
        a.account.sign_out().await.unwrap();
        mock.state().me_id = None;
        mock.state().copy = Some(copy7);
        a.account.sign_in().await.unwrap();
        wait_signed_in(&a).await;
        let view = a.sync.status().await;
        assert!(view.has_key && !view.enabled);
        assert_eq!(a.sync.show_code().await.unwrap(), code7);
        a.sync.enable().await.unwrap();
        let again = a
            .sync
            .run(input(&[("accent", "\"red\"")], None))
            .await
            .unwrap();
        assert_eq!(again.status, RunStatus::NeedsChoice);
        let merged = a
            .sync
            .run(input(&[("accent", "\"red\"")], Some(Choice::Merge)))
            .await
            .unwrap();
        assert_eq!(merged.status, RunStatus::Synced);
        let bundle = remote_bundle(&mock, &code7);
        assert_eq!(
            item_value(&bundle, "setting:accent").as_deref(),
            Some("\"red\"")
        );
    });
}
