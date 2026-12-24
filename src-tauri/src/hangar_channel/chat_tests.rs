//! Tests of the chat routes (ADR 0052) over real loopback sockets. A run's own life is tested in
//! `note_chat/tests.rs`, the ways to the models beside each of them.

use super::*;
use crate::note_chat::tests::{hang, quick, Fake};
use crate::note_chat::{Backend, End, Failure, Fit, Offer, Offers, Place, Run, Target};
use serde_json::{json, Value};

fn chat(script: impl Fn(&str, &[Message], &Run) -> End + Send + Sync + 'static) -> Served {
    start_with(
        Vec::new(),
        NoteChat::new(Fake::new(script) as Arc<dyn Backend>),
    )
}

fn ask(served: &Served, path: &str, body: &Value) -> Reply {
    exchange(served, path, &body.to_string())
}

fn prompt() -> Value {
    json!([{"role":"system","content":"Be brief."},{"role":"user","content":"Hi"}])
}

fn begin(served: &Served) -> String {
    let reply = ask(
        served,
        CHAT_START_PATH,
        &json!({"version":1,"model":"a","target":"here","messages":prompt()}),
    );
    assert_eq!(reply.status, 200, "{reply:?}");
    let body = reply.json();
    assert_eq!(body["version"], 1);
    let run = body["run"].as_str().unwrap().to_owned();
    assert!(lower_hex(&run, 32));
    run
}

fn next(served: &Served, run: &str, cursor: Value, wait: u64) -> Reply {
    ask(
        served,
        CHAT_NEXT_PATH,
        &json!({"version":1,"run":run,"cursor":cursor,"waitMs":wait}),
    )
}

/// The last answer of a run.
fn last(served: &Served, run: &str) -> Value {
    let mut cursor = Value::Null;
    loop {
        let body = next(served, run, cursor, 5_000).json();
        if body["done"] == true {
            return body;
        }
        cursor = body["cursor"].clone();
    }
}

struct Shown;

impl Backend for Shown {
    fn offers(&self) -> Offers {
        let local = Offer {
            id: "1f".to_owned(),
            name: "qwen3:8b".to_owned(),
            source: "Ollama",
            place: Place::Local,
            network: false,
            fit: Some(Fit::TooLarge),
            loaded: Some(false),
            length_checked: false,
            destination: "aa".to_owned(),
            target: Target::Openrouter {
                model: "C:/secret/path.gguf".to_owned(),
            },
        };
        let cloud = Offer {
            id: "2f".to_owned(),
            name: "Claude Haiku".to_owned(),
            source: "Claude",
            place: Place::Cloud,
            fit: None,
            loaded: None,
            length_checked: true,
            target: Target::Claude,
            ..local.clone()
        };
        Offers {
            models: vec![local, cloud],
            complete: false,
            truncated: true,
        }
    }

    fn answer(&self, _: &Target, _: Vec<Message>, _: &Run) -> End {
        End::Finished
    }
}

#[test]
fn models_show_what_the_contract_names_and_nothing_else() {
    let served = start_with(Vec::new(), NoteChat::new(Arc::new(Shown)));
    let reply = ask(&served, CHAT_MODELS_PATH, &json!({"version":1}));
    assert_eq!(
        (reply.status, reply.json()),
        (
            200,
            json!({"version":1,"complete":false,"truncated":true,"models":[
                {"id":"1f","name":"qwen3:8b","source":"Ollama","place":"local","network":false,
                 "fit":"tooLarge","loaded":false,"lengthChecked":false,"target":"aa"},
                {"id":"2f","name":"Claude Haiku","source":"Claude","place":"cloud",
                 "network":false,"lengthChecked":true,"target":"aa"}]})
        )
    );
}

#[test]
fn an_answer_goes_from_start_to_done() {
    let served = chat(|model, messages, run| {
        assert_eq!((model, messages.len()), ("a", 2));
        run.push("Grüße\n\"Welt\"").unwrap();
        End::Finished
    });
    let run = begin(&served);
    let body = last(&served, &run);
    assert_eq!(
        body,
        json!({"version":1,"cursor":body["cursor"],"text":body["text"],"done":true,
            "reason":"finished"})
    );
    // The same cursor reads the same text again.
    let again = next(&served, &run, body["cursor"].clone(), 0).json();
    assert_eq!((&again["done"], &again["text"]), (&json!(true), &json!("")));
    assert_eq!(again["cursor"], "Grüße\n\"Welt\"".len().to_string());
}

#[test]
fn text_comes_in_order_and_a_poll_without_news_is_empty() {
    let served = chat(|_, _, run| {
        run.push("one").unwrap();
        hang(run)
    });
    let run = begin(&served);
    let first = next(&served, &run, Value::Null, 5_000).json();
    assert_eq!(
        first,
        json!({"version":1,"cursor":"3","text":"one","done":false})
    );
    let quiet = next(&served, &run, json!("3"), 50).json();
    assert_eq!(
        quiet,
        json!({"version":1,"cursor":"3","text":"","done":false})
    );
}

#[test]
fn the_worst_text_stays_below_the_clients_limit() {
    let served = chat(|_, _, run| {
        run.push(&"\u{1}".repeat(100_000)).unwrap();
        End::Finished
    });
    let run = begin(&served);
    let reply = next(&served, &run, Value::Null, 5_000);
    assert!(reply.body.len() < 64 * 1024, "{}", reply.body.len());
    assert!(reply.body.len() > 32 * 1024);
}

#[test]
fn every_end_names_its_reason_and_every_failure_its_code() {
    for (end, reason, code) in [
        (End::Finished, "finished", None),
        (End::Length, "length", None),
        (End::Cancelled, "cancelled", None),
        (
            End::Failed(Failure::Unreachable),
            "failed",
            Some("unreachable"),
        ),
        (End::Failed(Failure::SignIn), "failed", Some("sign-in")),
        (End::Failed(Failure::NoCredit), "failed", Some("no-credit")),
        (
            End::Failed(Failure::RateLimited),
            "failed",
            Some("rate-limited"),
        ),
        (End::Failed(Failure::TooLong), "failed", Some("too-long")),
        (End::Failed(Failure::Rejected), "failed", Some("rejected")),
        (End::Failed(Failure::Outdated), "failed", Some("outdated")),
        (End::Failed(Failure::TimedOut), "failed", Some("timed-out")),
        (End::Failed(Failure::Unsafe), "failed", Some("unsafe")),
        (End::Failed(Failure::Provider), "failed", Some("provider")),
    ] {
        let served = chat(move |_, _, _| end);
        let run = begin(&served);
        let body = last(&served, &run);
        assert_eq!(body["reason"], reason);
        assert_eq!(body.get("code").and_then(Value::as_str), code);
        assert!(code.is_none_or(|code| code.len() <= 32));
    }
}

#[test]
fn cancel_ends_the_run() {
    let served = chat(|_, _, run| hang(run));
    let run = begin(&served);
    let cancel = json!({"version":1,"run":run});
    for _ in 0..2 {
        let reply = ask(&served, CHAT_CANCEL_PATH, &cancel);
        assert_eq!(
            (reply.status, reply.json()),
            (200, json!({"version":1,"ok":true}))
        );
    }
    assert_eq!(last(&served, &run)["reason"], "cancelled");
}

#[test]
fn a_run_nobody_fetches_is_unknown_afterwards() {
    let fake = Fake::new(|_, _, run| hang(run));
    let served = start_with(
        Vec::new(),
        NoteChat::with_limits(Arc::clone(&fake) as Arc<dyn Backend>, quick()),
    );
    let run = begin(&served);
    wait_until("the run starts", || fake.active.load(Ordering::SeqCst) == 1);
    wait_until("the run ends", || fake.active.load(Ordering::SeqCst) == 0);
    let gone = (404, "unknown-run".to_owned());
    wait_until("the run is forgotten", || {
        next(&served, &run, Value::Null, 0).refused() == gone
    });
}

#[test]
fn every_wrong_request_has_its_code() {
    let served = chat(|_, _, run| hang(run));
    let run = begin(&served);
    let start = |model: &str, messages: Value| json!({"version":1,"model":model,"target":"here","messages":messages});
    let one = |role: &str, content: Value| json!([{"role":role,"content":content}]);
    let next =
        |cursor: Value, wait: u64| json!({"version":1,"run":run,"cursor":cursor,"waitMs":wait});
    let many: Vec<Value> = (0..65)
        .map(|_| json!({"role":"user","content":"x"}))
        .collect();
    for (path, body, status, code) in [
        (
            CHAT_MODELS_PATH,
            json!({"version":2}),
            400,
            "unsupported-version",
        ),
        (CHAT_MODELS_PATH, json!({}), 400, "bad-request"),
        (
            CHAT_MODELS_PATH,
            json!({"version":1,"more":1}),
            400,
            "bad-request",
        ),
        (
            CHAT_START_PATH,
            json!({"version":2,"new":1}),
            400,
            "unsupported-version",
        ),
        (
            CHAT_START_PATH,
            json!({"version":1,"model":"a"}),
            400,
            "bad-request",
        ),
        (
            CHAT_START_PATH,
            json!({"version":1,"model":"a","messages":prompt()}),
            400,
            "bad-request",
        ),
        (
            CHAT_START_PATH,
            start("a", one("tool", json!("x"))),
            400,
            "bad-request",
        ),
        (
            CHAT_START_PATH,
            start("a", one("user", json!(1))),
            400,
            "bad-request",
        ),
        (CHAT_START_PATH, start("a", json!([])), 400, "invalid"),
        (
            CHAT_START_PATH,
            start("a", one("user", json!(" "))),
            400,
            "invalid",
        ),
        (
            CHAT_START_PATH,
            start("a", one("assistant", json!("x"))),
            400,
            "invalid",
        ),
        (CHAT_START_PATH, start("a", json!(many)), 400, "invalid"),
        (CHAT_START_PATH, start("c", prompt()), 404, "unknown-model"),
        (CHAT_NEXT_PATH, next(json!("-1"), 0), 400, "invalid"),
        (CHAT_NEXT_PATH, next(json!("99"), 0), 400, "invalid"),
        (CHAT_NEXT_PATH, next(json!(""), 0), 400, "invalid"),
        (
            CHAT_NEXT_PATH,
            next(json!("99999999999999999999999"), 0),
            400,
            "invalid",
        ),
        (CHAT_NEXT_PATH, next(json!(3), 0), 400, "bad-request"),
        (
            CHAT_NEXT_PATH,
            next(Value::Null, MAX_WAIT_MS + 1),
            400,
            "invalid",
        ),
        (
            CHAT_NEXT_PATH,
            json!({"version":1,"run":"0","cursor":null,"waitMs":0}),
            404,
            "unknown-run",
        ),
        (
            CHAT_CANCEL_PATH,
            json!({"version":1,"run":"0"}),
            404,
            "unknown-run",
        ),
        (CHAT_CANCEL_PATH, json!({"version":1}), 400, "bad-request"),
        ("/chat/other", json!({"version":1}), 404, "unknown-route"),
    ] {
        let reply = ask(&served, path, &body);
        assert_eq!(reply.refused(), (status, code.to_owned()), "{path} {body}");
    }
}

#[test]
fn a_whole_note_fits_and_more_is_refused_unread() {
    let served = chat(|_, messages, _| {
        assert_eq!(messages[0].content.len(), 1024 * 1024);
        End::Finished
    });
    let body = |length: usize| {
        json!({"version":1,"model":"a","target":"here","messages":[
            {"role":"user","content":"\n".repeat(length - 1) + "x"}]})
        .to_string()
    };
    let reply = exchange(&served, CHAT_START_PATH, &body(1024 * 1024));
    assert_eq!(reply.status, 200);
    let run = reply.json()["run"].as_str().unwrap().to_owned();
    assert_eq!(last(&served, &run)["reason"], "finished");
    let port = served.port();
    let refused = |path: &str, length: u64| {
        let head = format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {}\r\n\
             Content-Type: application/json\r\nX-Channel-Nonce: {NONCE}\r\n\
             Content-Length: {length}\r\nConnection: close\r\n\r\n",
            served.token
        );
        raw(port, &head).refused()
    };
    let too_large = (413, "too-large".to_owned());
    assert_eq!(refused(CHAT_START_PATH, MAX_CHAT_BODY_BYTES + 1), too_large);
    for path in [CHAT_MODELS_PATH, CHAT_NEXT_PATH, CHAT_CANCEL_PATH] {
        assert_eq!(refused(path, MAX_BODY_BYTES + 1), too_large);
    }
}

#[test]
fn chat_takes_the_channels_token_only() {
    let served = chat(|_, _, _| End::Finished);
    let port = served.port();
    for token in [None, Some(TOKEN), Some(served.team_token.as_str())] {
        let reply = raw(
            port,
            &request(port, CHAT_MODELS_PATH, token, r#"{"version":1}"#, false),
        );
        assert_eq!(reply.refused(), (401, "unauthorized".to_owned()));
    }
}

#[test]
fn a_third_run_is_busy_until_one_ends() {
    let served = chat(|_, _, run| hang(run));
    let (first, _) = (begin(&served), begin(&served));
    let body = json!({"version":1,"model":"a","target":"here","messages":prompt()});
    let reply = ask(&served, CHAT_START_PATH, &body);
    assert_eq!(reply.refused(), (503, "busy".to_owned()));
    assert!(reply.json().get("retryMs").is_none());
    ask(&served, CHAT_CANCEL_PATH, &json!({"version":1,"run":first}));
    assert_eq!(last(&served, &first)["reason"], "cancelled");
    begin(&served);
}

#[test]
fn too_many_starts_in_a_minute_say_when_to_come_back() {
    let served = chat(|_, _, _| End::Finished);
    for _ in 0..CHAT_STARTS_PER_MINUTE {
        let run = begin(&served);
        last(&served, &run);
    }
    let body = json!({"version":1,"model":"a","target":"here","messages":prompt()});
    let reply = ask(&served, CHAT_START_PATH, &body);
    assert_eq!(reply.refused(), (503, "busy".to_owned()));
    let wait = reply.json()["retryMs"].as_u64().unwrap();
    assert!((1..=60_000).contains(&wait));
}

#[test]
fn cloud_models_have_a_limit_per_hour_and_local_ones_do_not() {
    let limits = crate::note_chat::Limits {
        idle: Duration::from_millis(1),
        ..quick()
    };
    let backend = Fake::new(|_, _, _| End::Finished);
    let served = start_with(
        Vec::new(),
        NoteChat::with_limits(backend as Arc<dyn Backend>, limits),
    );
    let chat = &served.channel.server.chat;
    // Past the channel's own limit per minute, which is not the one tested here.
    for _ in 0..crate::note_chat::CLOUD_STARTS {
        wait_until("a place is free", || {
            chat.start("cloud", "here", crate::note_chat::tests::user("hi"))
                .is_ok()
        });
    }
    thread::sleep(Duration::from_millis(300));
    let body = |model: &str| json!({"version":1,"model":model,"target":"here","messages":prompt()});
    let reply = ask(&served, CHAT_START_PATH, &body("cloud"));
    assert_eq!(reply.refused(), (503, "busy".to_owned()));
    assert_eq!(reply.json()["retryMs"], crate::note_chat::MAX_RETRY_MS);
    assert_eq!(ask(&served, CHAT_START_PATH, &body("a")).status, 200);
}

/// Opens a poll that stays, and returns its connection.
fn waiting_poll(served: &Served, run: &str) -> TcpStream {
    let port = served.port();
    let body = json!({"version":1,"run":run,"cursor":null,"waitMs":20_000}).to_string();
    let mut stream = connect(port);
    let request = request(port, CHAT_NEXT_PATH, Some(&served.token), &body, false);
    stream.write_all(request.as_bytes()).unwrap();
    stream
}

#[test]
fn waiting_polls_are_few_and_go_with_their_clients() {
    let served = chat(|_, _, run| hang(run));
    let run = begin(&served);
    let polls: Vec<TcpStream> = (0..MAX_CHAT_POLLS)
        .map(|_| waiting_poll(&served, &run))
        .collect();
    let count = || served.channel.server.chat_polls.load(Ordering::SeqCst);
    wait_until("the polls wait", || count() == MAX_CHAT_POLLS);
    assert_eq!(
        next(&served, &run, Value::Null, 0).refused(),
        (503, "busy".to_owned())
    );
    drop(polls);
    wait_until("the polls end", || count() == 0);
}

#[test]
fn a_start_beside_two_others_is_busy_before_its_body() {
    let served = chat(|_, _, _| End::Finished);
    let port = served.port();
    let head = format!(
        "POST {CHAT_START_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {}\r\n\
         Content-Type: application/json\r\nX-Channel-Nonce: {NONCE}\r\n\
         Content-Length: 1000\r\nConnection: close\r\n\r\n",
        served.token
    );
    let _open: Vec<TcpStream> = (0..MAX_CHAT_STARTS)
        .map(|_| {
            let mut stream = connect(port);
            stream.write_all(head.as_bytes()).unwrap();
            stream
        })
        .collect();
    let starts = || served.channel.server.chat_starts.load(Ordering::SeqCst);
    wait_until("both wait for a body", || starts() == MAX_CHAT_STARTS);
    assert_eq!(raw(port, &head).refused(), (503, "busy".to_owned()));
}

#[test]
fn stop_answers_the_polls_and_ends_the_runs() {
    let fake = Fake::new(|_, _, run| hang(run));
    let served = start_with(
        Vec::new(),
        NoteChat::new(Arc::clone(&fake) as Arc<dyn Backend>),
    );
    let run = begin(&served);
    let mut poll = waiting_poll(&served, &run);
    let count = || served.channel.server.chat_polls.load(Ordering::SeqCst);
    wait_until("the poll waits", || count() == 1);
    served.channel.stop();
    assert_eq!(fake.active.load(Ordering::SeqCst), 0);
    assert_eq!(read_reply(&mut poll).unwrap().json()["reason"], "cancelled");
}

/// A Hangar without these routes answered every unknown path like this, and an older Hangar Note
/// never asks for them: the new ones must not change either.
#[test]
fn an_older_side_sees_the_channel_it_knows() {
    let served = start(Vec::new());
    let version = json!({"version":1});
    let unknown = (404, "unknown-route".to_owned());
    for path in ["/chat", "/chat/models/", "/chat/Models", "/chatter", "/x"] {
        assert_eq!(ask(&served, path, &version).refused(), unknown, "{path}");
    }
    let sessions = ask(&served, "/sessions", &version);
    assert_eq!(
        sessions.json(),
        json!({"version":1,"instance":INSTANCE,"sessions":[]})
    );
    // No way to any model: an empty list, not an error.
    let models = ask(&served, CHAT_MODELS_PATH, &version);
    assert_eq!(
        models.json(),
        json!({"version":1,"models":[],"complete":true,"truncated":false})
    );
}

#[test]
fn a_start_for_another_destination_sends_nothing() {
    let served = chat(|_, _, _| panic!("nothing may be sent"));
    let reply = ask(
        &served,
        CHAT_START_PATH,
        &json!({"version":1,"model":"a","target":"0000","messages":prompt()}),
    );
    assert_eq!(reply.refused(), (409, "target-changed".to_owned()));
}
