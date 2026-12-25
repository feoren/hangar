//! Tests of the offers and of the HTTP ways, against a server on 127.0.0.1.

use std::collections::HashMap;
use std::io::Write;
use std::net::TcpStream;
use std::sync::atomic::{AtomicUsize, Ordering};

use zeroize::Zeroizing;

use super::*;
use crate::note_chat::http::OPENROUTER_MAX_TOKENS;
use crate::note_chat::tests::{begin, reply, user, wait_until, Got, Server};
use crate::note_chat::{Limits, Role};
use crate::secrets::SecretError;
use crate::test_support::TempDir;

#[derive(Default)]
struct Keychain(Mutex<HashMap<String, String>>);

impl SecretStore for Keychain {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
        Ok(lock(&self.0).get(account).cloned().map(Zeroizing::new))
    }
    fn exists(&self, account: &str) -> Result<bool, SecretError> {
        Ok(lock(&self.0).contains_key(account))
    }
    fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
        lock(&self.0).insert(account.to_owned(), value.to_owned());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), SecretError> {
        lock(&self.0).remove(account);
        Ok(())
    }
}

fn state_of(server: LocalServer, path: &str) -> LocalLlmState {
    let body = match server {
        LocalServer::Ollama => format!(r#"{{"models":[{{"name":"{path}"}}]}}"#),
        _ => format!(r#"{{"data":[{{"id":"{path}"}}]}}"#),
    };
    let models = match server {
        LocalServer::Ollama => crate::local_llm::parse_ollama_tags(body.as_bytes()),
        _ => crate::local_llm::parse_llamaapp_models(body.as_bytes()),
    }
    .unwrap();
    let running = crate::local_llm::ServerState {
        running: true,
        models,
        ..Default::default()
    };
    let mut state = LocalLlmState::default();
    match server {
        LocalServer::Ollama => state.ollama = running,
        LocalServer::Lmstudio => state.lmstudio = running,
        LocalServer::Llamaapp => state.llamaapp = running,
        LocalServer::Strata => state.strata = running,
        LocalServer::Unsloth => state.unsloth = running,
        LocalServer::Magnitude => state.magnitude = running,
    }
    state
}

struct Setup {
    providers: Providers,
    book: Arc<LocalAddressBook>,
    store: Arc<Keychain>,
    lists: Arc<AtomicUsize>,
    _dir: TempDir,
}

fn setup(state: LocalLlmState, listed: Option<Vec<&str>>) -> Setup {
    let dir = TempDir::new("note-chat-providers");
    let book = Arc::new(LocalAddressBook::load(dir.path()));
    let store = Arc::new(Keychain::default());
    let lists: Arc<AtomicUsize> = Arc::default();
    let count = Arc::clone(&lists);
    let listed: Option<Vec<ListedModel>> = listed.map(|ids| {
        ids.into_iter()
            .map(|id| ListedModel {
                model: crate::cloud_models::CloudModel {
                    id: id.to_owned(),
                    label: format!("Label of {id}"),
                    reasoning: false,
                },
                canonical: None,
                price: None,
            })
            .collect()
    });
    let mut providers = Providers::new(
        Box::new(move |_| state.clone()),
        Arc::clone(&book),
        Arc::new(LocalKeys::new(Arc::clone(&store) as Arc<dyn SecretStore>)),
        Arc::clone(&store) as Arc<dyn SecretStore>,
        Arc::new(move || {
            count.fetch_add(1, Ordering::SeqCst);
            listed.clone()
        }),
        None,
    );
    // The app's client takes HTTPS only; the test's server speaks HTTP.
    providers.cloud_client = http::client(true);
    Setup {
        providers,
        book,
        store,
        lists,
        _dir: dir,
    }
}

/// Nobody fetches while a way runs here, so only the silence of the server counts; a busy
/// computer may take its time to answer.
fn patient() -> Limits {
    Limits {
        idle: Duration::from_secs(60),
        stall: Duration::from_secs(60),
        ..Limits::default()
    }
}

/// For servers that never answer.
fn hasty() -> Limits {
    Limits {
        stall: Duration::from_secs(2),
        ..Limits::default()
    }
}

fn local(server: LocalServer, model: &str) -> Target {
    Target::Local {
        server,
        model: model.to_owned(),
        base: String::new(),
    }
}

fn at(here: bool) -> impl Fn(LocalServer) -> (bool, String) {
    move |_| (here, "http://server".to_owned())
}

/// Runs `target` to its end: the text and the end.
fn run(setup: &Setup, target: &Target, limits: Limits) -> (String, End) {
    let run = Run::new(limits);
    let mut messages = user("the note");
    messages.insert(
        0,
        Message {
            role: Role::System,
            content: Zeroizing::new("the prompt".to_owned()),
        },
    );
    let mut target = target.clone();
    if let Target::Local { server, base, .. } = &mut target {
        if base.is_empty() {
            *base = setup.book.current().base(*server).to_owned();
        }
    }
    let end = setup.providers.answer(&target, messages, &run);
    run.finish(end);
    let piece = run.next(0, Instant::now(), &mut || true).unwrap().unwrap();
    (piece.text.to_string(), piece.end.unwrap())
}

/// A server of `kind` at a fake address answering `answer`, and one run against it.
fn against(kind: LocalServer, server: &Server) -> (String, End) {
    against_within(kind, server, patient())
}

fn against_within(kind: LocalServer, server: &Server, limits: Limits) -> (String, End) {
    let setup = setup(state_of(kind, "m"), None);
    setup.book.set(kind, Some(&server.base)).unwrap();
    run(&setup, &local(kind, "m"), limits)
}

fn ollama(answer: impl Fn(&Got, &mut TcpStream) + Send + Sync + 'static) -> Server {
    Server::start(move |got, stream| {
        if got.path == "/api/version" {
            reply(stream, 200, r#"{"version":"0.12.6"}"#);
        } else {
            answer(got, stream);
        }
    })
}

const OPENAI: &str = ": comment\n\nevent: x\ndata: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":null,\"reasoning\":\"think\"},\"finish_reason\":null}]}\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"Gr\u{fc}\u{df}e\"}}]}\n\ndata:{\"choices\":[{\"delta\":{\"content\":\" Welt\"},\"finish_reason\":\"stop\"}]}\n\ndata: {\"choices\":[],\"usage\":{}}\n\ndata: [DONE]\n\n";

// ---- Offers ----

#[test]
fn running_servers_offer_their_chat_models_only() {
    let tags = r#"{"models":[
        {"name":"qwen3:8b","size":5200000000},
        {"name":"big:cloud","remote_host":"https://example.org"},
        {"name":"nomic-embed-text"},
        {"name":"bge","capabilities":["embedding"]},
        {"name":"gemma","capabilities":["completion","vision"]}]}"#;
    let mut state = LocalLlmState::default();
    state.ollama.running = true;
    state.ollama.models = crate::local_llm::parse_ollama_tags(tags.as_bytes()).unwrap();
    state.ollama.models[0].loaded = true;
    state.ollama.models[0].fit.level = FitLevel::Yellow;
    // Known from before, but not answering now.
    state.strata.models = state.ollama.models.clone();
    let offers = local_offers(&state, at(true));
    let names: Vec<_> = offers.iter().map(|offer| offer.name.as_str()).collect();
    assert_eq!(names, ["qwen3:8b", "gemma"]);
    let first = &offers[0];
    assert_eq!((first.source, first.place), ("Ollama", Place::Local));
    assert_eq!((first.fit, first.loaded), (Some(Fit::Slower), Some(true)));
    assert!(!first.network);
    // On another computer the light says nothing.
    let far = local_offers(&state, at(false));
    assert_eq!((far[0].network, far[0].fit), (true, Some(Fit::Unknown)));
}

#[test]
fn every_light_has_its_word() {
    for (level, fit) in [
        (FitLevel::Green, Fit::Good),
        (FitLevel::Yellow, Fit::Slower),
        (FitLevel::Red, Fit::TooLarge),
        (FitLevel::Unknown, Fit::Unknown),
    ] {
        let mut state = state_of(LocalServer::Lmstudio, "m");
        state.lmstudio.models[0].fit.level = level;
        assert_eq!(local_offers(&state, at(true))[0].fit, Some(fit));
    }
}

#[test]
fn ids_are_stable_and_names_show_no_folder() {
    let id = offer_id("Ollama", "qwen3:8b");
    assert_eq!(id, offer_id("Ollama", "qwen3:8b"));
    assert_eq!(id.len(), 32);
    assert_ne!(id, offer_id("LM Studio", "qwen3:8b"));
    for (label, shown) in [
        ("qwen/qwen3-8b", "qwen/qwen3-8b"),
        (r"C:\Users\someone\models\a.gguf", "a.gguf"),
        ("C:/Users/someone/a.gguf", "a.gguf"),
        ("/home/someone/a.gguf", "a.gguf"),
        ("~/a.gguf", "a.gguf"),
        ("  ", "id"),
    ] {
        assert_eq!(shown_name(label, "id"), shown);
    }
    assert_eq!(shown_name(&"x".repeat(500), "id").len(), MAX_NAME_CHARS);
}

#[test]
fn a_long_list_is_cut_and_keeps_the_cloud_models() {
    let names: Vec<String> = (0..200)
        .map(|index| format!(r#"{{"name":"m{index}"}}"#))
        .collect();
    let mut state = LocalLlmState::default();
    state.ollama.running = true;
    state.ollama.models = crate::local_llm::parse_ollama_tags(
        format!(r#"{{"models":[{}]}}"#, names.join(",")).as_bytes(),
    )
    .unwrap();
    let setup = setup(state, Some(vec![OPENROUTER_MODELS[0]]));
    setup
        .store
        .set(CloudProvider::Openrouter.account(), "key")
        .unwrap();
    let offers = setup.providers.offers();
    assert!(offers.truncated);
    assert_eq!(offers.models.len(), MAX_OFFERS);
    let last = offers.models.last().unwrap();
    assert_eq!((last.source, last.length_checked), ("OpenRouter", true));
}

#[test]
fn openrouter_offers_exactly_one_model_while_its_key_is_stored() {
    let setup = setup(
        LocalLlmState::default(),
        Some(vec![
            "someone/huge",
            OPENROUTER_MODELS[2],
            OPENROUTER_MODELS[1],
        ]),
    );
    let none = setup.providers.offers();
    assert!(none.models.is_empty() && none.complete && !none.truncated);
    assert_eq!(setup.lists.load(Ordering::SeqCst), 0, "no key, no request");
    let account = CloudProvider::Openrouter.account();
    setup.store.set(account, "key").unwrap();
    let offers = setup.providers.offers();
    assert!(offers.complete);
    assert_eq!(offers.models.len(), 1);
    let one = &offers.models[0];
    assert_eq!(one.place, Place::Cloud);
    assert_eq!((one.fit, one.loaded), (None, None));
    assert_eq!(
        one.target,
        Target::Openrouter {
            model: OPENROUTER_MODELS[1].to_owned()
        }
    );
    setup.providers.offers();
    assert_eq!(setup.lists.load(Ordering::SeqCst), 1, "the answer is kept");
    setup.store.delete(account).unwrap();
    assert!(setup.providers.offers().models.is_empty());
}

#[test]
fn openrouter_without_a_known_small_model_offers_none() {
    for listed in [Some(vec!["someone/huge"]), None] {
        let setup = setup(LocalLlmState::default(), listed);
        setup
            .store
            .set(CloudProvider::Openrouter.account(), "key")
            .unwrap();
        let offers = setup.providers.offers();
        assert!(offers.models.is_empty() && offers.complete);
    }
}

#[test]
fn a_slow_check_is_not_waited_for_and_runs_once() {
    let checked = Checked::<u8>::new();
    let (go, wait) = std::sync::mpsc::channel::<()>();
    let slow = move || wait.recv().ok().map(|()| 7);
    assert_eq!(checked.get(Duration::from_millis(20), slow), Err(()));
    let second = || panic!("a second check beside the first");
    assert_eq!(checked.get(Duration::from_millis(20), second), Err(()));
    go.send(()).unwrap();
    assert_eq!(checked.get(Duration::from_secs(10), || None), Ok(Some(7)));
    // A check that panics counts as closed.
    let broken = Checked::<u8>::new();
    assert_eq!(
        broken.get(Duration::from_secs(10), || panic!("x")),
        Ok(None)
    );
}

// ---- Answers ----

#[test]
fn every_openai_server_streams_from_its_own_route() {
    for (kind, path) in [
        (LocalServer::Lmstudio, "/v1/chat/completions"),
        (LocalServer::Llamaapp, "/v1/chat/completions"),
        (LocalServer::Strata, "/v1/chat/completions"),
        (LocalServer::Unsloth, "/v1/chat/completions"),
        (LocalServer::Magnitude, "/inference/v1/chat/completions"),
    ] {
        let server = Server::start(|_, stream| {
            begin(stream);
            // In pieces that cut a character and a line.
            for piece in OPENAI.as_bytes().chunks(7) {
                stream.write_all(piece).unwrap();
                stream.flush().unwrap();
            }
        });
        let (text, end) = against(kind, &server);
        assert_eq!((text.as_str(), end), ("Grüße Welt", End::Finished));
        let got = server.requests();
        assert_eq!((got.len(), got[0].path.as_str()), (1, path));
        assert_eq!(
            got[0].json(),
            serde_json::json!({"model":"m","stream":true,"messages":[
                {"role":"system","content":"the prompt"},{"role":"user","content":"the note"}]})
        );
        assert!(!got[0].head.contains("authorization"));
    }
}

#[test]
fn ollama_streams_from_its_own_route_and_must_not_cut() {
    let server = ollama(|_, stream| {
        begin(stream);
        let _ = stream.write_all("{\"message\":{\"role\":\"assistant\",\"content\":\"\",\"thinking\":\"hm\"},\"done\":false}\n{\"message\":{\"content\":\"Grüße\"},\"done\":false}\n\n{\"message\":{\"content\":\"\"},\"done\":true,\"done_reason\":\"stop\"}".as_bytes());
    });
    let (text, end) = against(LocalServer::Ollama, &server);
    assert_eq!((text.as_str(), end), ("Grüße", End::Finished));
    let got = server.requests();
    assert_eq!(got[1].path, "/api/chat");
    let body = got[1].json();
    assert_eq!(body["truncate"], false);
    assert_eq!(body["shift"], false);
    assert_eq!(body["stream"], true);
}

#[test]
fn an_ollama_that_would_cut_gets_no_text() {
    for version in [r#"{"version":"0.12.5"}"#, r#"{"version":"x"}"#, "{}", "no"] {
        let server = Server::fixed(200, version);
        let (_, end) = against(LocalServer::Ollama, &server);
        assert_eq!(end, End::Failed(Failure::Outdated), "{version}");
        assert_eq!(server.requests().len(), 1);
    }
    assert!(new_enough(br#"{"version":"0.13.0-rc1"}"#));
    assert!(new_enough(br#"{"version":"1.0.0"}"#));
}

#[test]
fn a_length_limit_is_told_apart() {
    let server = Server::fixed(
        200,
        "data: {\"choices\":[{\"delta\":{\"content\":\"a\"},\"finish_reason\":\"length\"}]}\n\n",
    );
    assert_eq!(
        against(LocalServer::Strata, &server),
        ("a".to_owned(), End::Length)
    );
    let server = ollama(|_, stream| {
        reply(
            stream,
            200,
            r#"{"message":{"content":"a"},"done":true,"done_reason":"length"}"#,
        );
    });
    assert_eq!(
        against(LocalServer::Ollama, &server),
        ("a".to_owned(), End::Length)
    );
}

#[test]
fn every_refusal_becomes_its_fixed_code() {
    for (status, body, failure) in [
        (400, "bad", Failure::Rejected),
        (404, "no model", Failure::Rejected),
        (
            400,
            r#"{"error":{"type":"exceed_context_size_error"}}"#,
            Failure::TooLong,
        ),
        (
            400,
            r#"{"error":{"code":"context_length_exceeded"}}"#,
            Failure::TooLong,
        ),
        (
            500,
            "the prompt is longer than the context length",
            Failure::TooLong,
        ),
        (413, "", Failure::TooLong),
        (401, "", Failure::SignIn),
        (403, "", Failure::SignIn),
        (402, "", Failure::NoCredit),
        (429, "", Failure::RateLimited),
        (408, "", Failure::TimedOut),
        (504, "", Failure::TimedOut),
        (500, "", Failure::Provider),
        (503, "", Failure::Provider),
        // Never followed.
        (302, "", Failure::Rejected),
    ] {
        let server = Server::fixed(status, body);
        let (text, end) = against(LocalServer::Lmstudio, &server);
        assert_eq!(end, End::Failed(failure), "{status} {body}");
        assert_eq!(text, "");
    }
}

#[test]
fn an_error_inside_the_stream_ends_it_with_the_text_so_far() {
    let word = "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n";
    for (tail, failure) in [
        (
            "data: {\"error\":{\"code\":429,\"message\":\"m\"}}\n\n",
            Failure::RateLimited,
        ),
        ("data: {\"error\":{\"code\":402}}\n\n", Failure::NoCredit),
        (
            "data: {\"error\":{\"code\":\"server_error\"}}\n\n",
            Failure::Provider,
        ),
        (
            "data: {\"error\":{\"message\":\"context length exceeded\"}}\n\n",
            Failure::TooLong,
        ),
        (
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"error\"}]}\n\n",
            Failure::Provider,
        ),
        (
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"content_filter\"}]}\n\n",
            Failure::Rejected,
        ),
        ("data: no json\n\n", Failure::Provider),
        // Broken off before it said it was done.
        ("", Failure::Provider),
    ] {
        let server = Server::fixed(200, &format!("{word}{tail}"));
        assert_eq!(
            against(LocalServer::Lmstudio, &server),
            ("a".to_owned(), End::Failed(failure)),
            "{tail}"
        );
    }
    let server = ollama(|_, stream| reply(stream, 200, r#"{"error":"it broke"}"#));
    assert_eq!(
        against(LocalServer::Ollama, &server).1,
        End::Failed(Failure::Provider)
    );
}

#[test]
fn a_line_without_end_is_refused() {
    let server = Server::fixed(200, &"x".repeat(3 * 1024 * 1024));
    assert_eq!(
        against(LocalServer::Lmstudio, &server).1,
        End::Failed(Failure::Provider)
    );
}

#[test]
fn a_silent_or_missing_server_is_not_waited_for_forever() {
    let silent = Server::start(|_, _| thread::sleep(Duration::from_secs(6)));
    assert_eq!(
        against_within(LocalServer::Lmstudio, &silent, hasty()).1,
        End::Failed(Failure::TimedOut)
    );
    let halfway = Server::start(|_, stream| {
        begin(stream);
        thread::sleep(Duration::from_secs(6));
    });
    assert_eq!(
        against_within(LocalServer::Lmstudio, &halfway, hasty()).1,
        End::Failed(Failure::TimedOut)
    );
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    for kind in [LocalServer::Lmstudio, LocalServer::Ollama] {
        let setup = setup(state_of(kind, "m"), None);
        let gone = format!("http://127.0.0.1:{port}");
        setup.book.set(kind, Some(&gone)).unwrap();
        let (_, end) = run(&setup, &local(kind, "m"), Limits::default());
        assert_eq!(end, End::Failed(Failure::Unreachable));
    }
}

#[test]
fn a_cancel_closes_the_connection() {
    let server = Server::start(|_, stream| {
        begin(stream);
        // Until the client is gone.
        while stream.write_all(b": still here\n").is_ok() {
            thread::sleep(Duration::from_millis(10));
        }
    });
    let setup = setup(state_of(LocalServer::Lmstudio, "m"), None);
    setup
        .book
        .set(LocalServer::Lmstudio, Some(&server.base))
        .unwrap();
    let chat = crate::note_chat::NoteChat::new(Arc::new(setup.providers));
    let offer = chat.offers().models.remove(0);
    let run = chat
        .start(&offer.id, &offer.destination, user("hi"))
        .unwrap();
    wait_until("the request arrives", || !server.requests().is_empty());
    assert_eq!(server.hung_up.load(Ordering::SeqCst), 0);
    let from = Instant::now();
    chat.cancel(&run).unwrap();
    wait_until("the connection closes", || {
        server.hung_up.load(Ordering::SeqCst) == 1
    });
    assert!(from.elapsed() < Duration::from_secs(2));
}

#[test]
fn a_local_key_goes_only_where_it_was_entered_and_only_when_asked_for() {
    let server = Server::start(|got, stream| {
        if got.head.contains("authorization: bearer secret") {
            reply(stream, 200, OPENAI);
        } else {
            reply(stream, 401, "");
        }
    });
    let kind = LocalServer::Unsloth;
    let setup = setup(state_of(kind, "m"), None);
    setup.book.set(kind, Some(&server.base)).unwrap();
    setup.providers.keys.set(kind, "secret").unwrap();
    // Not entered for this address: never sent.
    let (_, end) = run(&setup, &local(kind, "m"), patient());
    assert_eq!(end, End::Failed(Failure::SignIn));
    assert!(server
        .requests()
        .iter()
        .all(|got| !got.head.contains("authorization")));
    setup.book.bind_key(kind).unwrap();
    let (text, end) = run(&setup, &local(kind, "m"), patient());
    assert_eq!((text.as_str(), end), ("Grüße Welt", End::Finished));
}

#[test]
fn magnitude_gets_no_name_it_would_replace() {
    let server = Server::fixed(200, OPENAI);
    let kind = LocalServer::Magnitude;
    let setup = setup(state_of(kind, "other"), None);
    setup.book.set(kind, Some(&server.base)).unwrap();
    let (_, end) = run(&setup, &local(kind, "m"), patient());
    assert_eq!(end, End::Failed(Failure::Unreachable));
    assert!(server.requests().is_empty());
}

#[test]
fn openrouter_gets_the_key_and_a_bounded_answer() {
    let server = Server::fixed(200, OPENAI);
    let mut setup = setup(LocalLlmState::default(), None);
    setup.providers.openrouter_base = server.base.clone();
    let target = Target::Openrouter {
        model: OPENROUTER_MODELS[0].to_owned(),
    };
    let (_, end) = run(&setup, &target, patient());
    assert_eq!(end, End::Failed(Failure::SignIn), "the key is gone");
    assert!(server.requests().is_empty());
    setup
        .store
        .set(CloudProvider::Openrouter.account(), "Secret")
        .unwrap();
    let (text, end) = run(&setup, &target, patient());
    assert_eq!((text.as_str(), end), ("Grüße Welt", End::Finished));
    let got = &server.requests()[0];
    assert_eq!(got.path, "/chat/completions");
    assert!(got.head.contains("authorization: bearer secret"));
    assert_eq!(got.json()["max_tokens"], OPENROUTER_MAX_TOKENS);
    assert_eq!(got.json()["model"], OPENROUTER_MODELS[0]);
    // The account's own defaults could shorten the text or search the web with it. The local
    // servers' whole body is compared above: they get none of this.
    assert_eq!(
        got.json()["plugins"],
        serde_json::json!([{"id":"context-compression","enabled":false},
            {"id":"web","enabled":false}])
    );
}

#[test]
fn a_block_by_openrouter_is_no_missing_sign_in() {
    let stream = "data: {\"error\":{\"code\":403,\"message\":\"m\"}}\n\n";
    for (status, body, failure) in [
        (403, "blocked", Failure::Rejected),
        (401, "", Failure::SignIn),
        (200, stream, Failure::Rejected),
    ] {
        let server = Server::fixed(status, body);
        let mut setup = setup(LocalLlmState::default(), None);
        setup.providers.openrouter_base = server.base.clone();
        setup
            .store
            .set(CloudProvider::Openrouter.account(), "key")
            .unwrap();
        let target = Target::Openrouter {
            model: OPENROUTER_MODELS[0].to_owned(),
        };
        let (_, end) = run(&setup, &target, patient());
        assert_eq!(end, End::Failed(failure), "{status}");
    }
}

#[test]
fn only_servers_known_to_refuse_a_long_text_say_so() {
    for (server, checked) in [
        (LocalServer::Ollama, true),
        (LocalServer::Llamaapp, false),
        (LocalServer::Lmstudio, false),
        (LocalServer::Strata, false),
        (LocalServer::Unsloth, false),
        (LocalServer::Magnitude, false),
    ] {
        let offers = local_offers(&state_of(server, "m"), at(true));
        assert_eq!(offers[0].length_checked, checked, "{server:?}");
    }
}

#[test]
fn the_apps_cloud_client_refuses_plain_http() {
    let server = Server::fixed(200, OPENAI);
    let mut setup = setup(LocalLlmState::default(), None);
    setup.providers.cloud_client = http::client(false);
    setup.providers.openrouter_base = server.base.clone();
    setup
        .store
        .set(CloudProvider::Openrouter.account(), "key")
        .unwrap();
    let target = Target::Openrouter {
        model: OPENROUTER_MODELS[0].to_owned(),
    };
    let (_, end) = run(&setup, &target, patient());
    assert_eq!(end, End::Failed(Failure::Unreachable));
    assert!(server.requests().is_empty());
}

#[test]
fn an_address_changed_after_the_start_gets_nothing() {
    let server = ollama(|_, _| panic!("nothing may be sent"));
    let setup = setup(state_of(LocalServer::Ollama, "m"), None);
    setup
        .book
        .set(LocalServer::Ollama, Some(&server.base))
        .unwrap();
    let target = Target::Local {
        server: LocalServer::Ollama,
        model: "m".to_owned(),
        base: "http://192.0.2.1:11434".to_owned(),
    };
    let (_, end) = run(&setup, &target, patient());
    assert_eq!(end, End::Failed(Failure::Unreachable));
    // A panic in the server's thread alone would look the same from here.
    assert!(server.requests().is_empty());
    let before = setup.providers.offers().models[0].destination.clone();
    setup.book.set(LocalServer::Ollama, None).unwrap();
    assert_ne!(setup.providers.offers().models[0].destination, before);
}

#[test]
fn an_ollama_model_that_moved_to_the_cloud_gets_nothing() {
    let server = ollama(|_, stream| reply(stream, 200, ""));
    let mut setup = setup(state_of(LocalServer::Ollama, "m"), None);
    setup
        .book
        .set(LocalServer::Ollama, Some(&server.base))
        .unwrap();
    let shown = state_of(LocalServer::Ollama, "m");
    let mut now = shown.clone();
    now.ollama.models = crate::local_llm::parse_ollama_tags(
        br#"{"models":[{"name":"m","remote_host":"https://ollama.com"}]}"#,
    )
    .unwrap();
    setup.providers.local = Box::new(move |fresh| if fresh { now.clone() } else { shown.clone() });
    assert_eq!(setup.providers.offers().models.len(), 1);
    let (_, end) = run(&setup, &local(LocalServer::Ollama, "m"), patient());
    assert_eq!(end, End::Failed(Failure::Unreachable));
    assert!(server.requests().is_empty());
}

#[test]
fn a_key_ollama_refused_is_not_sent_again() {
    let server = Server::fixed(401, "");
    let kind = LocalServer::Ollama;
    let setup = setup(state_of(kind, "m"), None);
    setup.book.set(kind, Some(&server.base)).unwrap();
    setup.providers.keys.set(kind, "secret").unwrap();
    setup.book.bind_key(kind).unwrap();
    for _ in 0..2 {
        let (_, end) = run(&setup, &local(kind, "m"), patient());
        assert_eq!(end, End::Failed(Failure::SignIn));
    }
    let requests = server.requests();
    let keyed = requests
        .iter()
        .filter(|got| got.head.contains("authorization"));
    assert_eq!(keyed.count(), 1);
}
