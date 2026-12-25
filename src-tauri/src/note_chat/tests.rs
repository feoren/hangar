//! Tests of a run's life (`note_chat.rs`): its text, its cursor, its limits and its ends. The fake
//! backend and the fake server here also serve the tests of the ways and of the channel's routes.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::AtomicUsize;

use super::*;

pub(crate) fn wait_until(what: &str, done: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(30);
    while !done() {
        assert!(Instant::now() < until, "{what}");
        thread::sleep(Duration::from_millis(5));
    }
}

pub(crate) fn message(role: Role, content: &str) -> Message {
    Message {
        role,
        content: Zeroizing::new(content.to_owned()),
    }
}

pub(crate) fn user(content: &str) -> Vec<Message> {
    vec![message(Role::User, content)]
}

pub(crate) fn offer(id: &str) -> Offer {
    Offer {
        id: id.to_owned(),
        name: format!("Model {id}"),
        source: "Ollama",
        place: Place::Local,
        network: false,
        fit: Some(Fit::Good),
        loaded: Some(true),
        length_checked: true,
        destination: "here".to_owned(),
        target: Target::Local {
            server: crate::start_model::LocalServer::Ollama,
            model: id.to_owned(),
            base: String::new(),
        },
    }
}

type Script = Box<dyn Fn(&str, &[Message], &Run) -> End + Send + Sync>;

/// Offers `a`, `b` and the cloud model `cloud`, and answers as the test says.
pub(crate) struct Fake {
    pub complete: AtomicBool,
    pub active: Arc<AtomicUsize>,
    script: Script,
}

impl Fake {
    pub fn new(
        script: impl Fn(&str, &[Message], &Run) -> End + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            complete: AtomicBool::new(true),
            active: Arc::default(),
            script: Box::new(script),
        })
    }
}

impl Backend for Fake {
    fn offers(&self) -> Offers {
        Offers {
            models: vec![
                offer("a"),
                offer("b"),
                Offer {
                    place: Place::Cloud,
                    ..offer("cloud")
                },
            ],
            complete: self.complete.load(Ordering::SeqCst),
            truncated: false,
        }
    }

    fn answer(&self, target: &Target, messages: Vec<Message>, run: &Run) -> End {
        let Target::Local { model, .. } = target else {
            return End::Failed(Failure::Rejected);
        };
        self.active.fetch_add(1, Ordering::SeqCst);
        let end = (self.script)(model, &messages, run);
        self.active.fetch_sub(1, Ordering::SeqCst);
        end
    }
}

/// Produces nothing until the run must end.
pub(crate) fn hang(run: &Run) -> End {
    loop {
        if let Some(end) = run.stopped() {
            return end;
        }
        thread::sleep(Duration::from_millis(5));
    }
}

pub(crate) fn quick() -> Limits {
    Limits {
        idle: Duration::from_millis(300),
        stall: Duration::from_millis(400),
        run: Duration::from_secs(20),
    }
}

fn soon() -> Instant {
    Instant::now() + Duration::from_secs(10)
}

fn next(chat: &NoteChat, run: &str, cursor: u64) -> Piece {
    chat.next(run, cursor, soon(), &mut || true)
        .ok()
        .flatten()
        .unwrap()
}

/// Everything up to the end.
fn read_all(chat: &NoteChat, run: &str) -> (String, End) {
    let (mut text, mut cursor) = (String::new(), 0);
    loop {
        let piece = next(chat, run, cursor);
        assert!(piece.text.len() <= MAX_PIECE_BYTES);
        text.push_str(&piece.text);
        cursor = piece.cursor;
        if let Some(end) = piece.end {
            return (text, end);
        }
    }
}

// ---- A server on 127.0.0.1 ----

/// One request a [`Server`] got.
#[derive(Clone)]
pub(crate) struct Got {
    pub path: String,
    pub head: String,
    pub body: Vec<u8>,
}

impl Got {
    pub fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).unwrap()
    }
}

/// Answers each request with what the test's function writes; counts the clients that hung up.
pub(crate) struct Server {
    pub base: String,
    pub got: Arc<Mutex<Vec<Got>>>,
    pub hung_up: Arc<AtomicUsize>,
}

impl Server {
    pub fn start(answer: impl Fn(&Got, &mut TcpStream) + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let got: Arc<Mutex<Vec<Got>>> = Arc::default();
        let hung_up: Arc<AtomicUsize> = Arc::default();
        let answer = Arc::new(answer);
        let (requests, gone) = (Arc::clone(&got), Arc::clone(&hung_up));
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (answer, requests, gone) = (
                    Arc::clone(&answer),
                    Arc::clone(&requests),
                    Arc::clone(&gone),
                );
                thread::spawn(move || {
                    let mut stream = stream;
                    let Some(request) = read_request(&mut stream) else {
                        return;
                    };
                    lock(&requests).push(request.clone());
                    answer(&request, &mut stream);
                    let _ = stream.shutdown(std::net::Shutdown::Write);
                    let _ = std::io::copy(&mut stream, &mut std::io::sink());
                    gone.fetch_add(1, Ordering::SeqCst);
                });
            }
        });
        Self { base, got, hung_up }
    }

    /// Every request gets `status` and `body`.
    pub fn fixed(status: u16, body: &str) -> Self {
        let body = body.to_owned();
        Self::start(move |_, stream| reply(stream, status, &body))
    }

    pub fn requests(&self) -> Vec<Got> {
        lock(&self.got).clone()
    }
}

fn read_request(stream: &mut TcpStream) -> Option<Got> {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).ok()?;
        head.push(byte[0]);
    }
    let head = String::from_utf8(head).ok()?.to_ascii_lowercase();
    let length = head
        .lines()
        .find_map(|line| line.strip_prefix("content-length: ")?.parse().ok())
        .unwrap_or(0);
    let mut body = vec![0u8; length];
    stream.read_exact(&mut body).ok()?;
    Some(Got {
        path: head.split(' ').nth(1)?.to_owned(),
        head,
        body,
    })
}

pub(crate) fn reply(stream: &mut TcpStream, status: u16, body: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

/// The head of a stream whose end is the end of the connection.
pub(crate) fn begin(stream: &mut TcpStream) {
    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
}

// ---- A run ----

#[test]
fn a_prompt_needs_messages_in_order_and_none_empty() {
    let system = || message(Role::System, "s");
    let person = || message(Role::User, "u");
    let model = || message(Role::Assistant, "a");
    assert!(valid_prompt(&[person()]));
    assert!(valid_prompt(&[system(), person(), model(), person()]));
    assert!(!valid_prompt(&[]));
    assert!(!valid_prompt(&[system()]));
    assert!(!valid_prompt(&[person(), model()]));
    assert!(!valid_prompt(&[person(), system(), person()]));
    assert!(!valid_prompt(&[message(Role::User, " \n")]));
    assert!(valid_prompt(&vec![person(); MAX_MESSAGES]));
    assert!(!valid_prompt(&vec![person(); MAX_MESSAGES + 1]));
}

#[test]
fn the_text_arrives_in_order_and_an_old_cursor_reads_it_again() {
    let (tell, told) = std::sync::mpsc::channel::<&'static str>();
    let told = Mutex::new(told);
    let chat = NoteChat::new(Fake::new(move |model, messages, run| {
        assert_eq!((model, messages[0].content.as_str()), ("b", "hi"));
        for text in lock(&told).iter() {
            run.push(text).unwrap();
        }
        End::Finished
    }));
    let run = chat.start("b", "here", user("hi")).unwrap();
    assert_eq!(run.len(), 32);
    tell.send("Grüße ").unwrap();
    let first = next(&chat, &run, 0);
    assert_eq!((first.text.as_str(), first.end), ("Grüße ", None));
    assert_eq!(first.cursor, "Grüße ".len() as u64);
    // The answer got lost: the same cursor gives the same text.
    assert_eq!(next(&chat, &run, 0).text.as_str(), "Grüße ");
    tell.send("Welt").unwrap();
    let second = next(&chat, &run, first.cursor);
    assert_eq!(second.text.as_str(), "Welt");
    // Confirmed text is gone, a place inside a character or past the end never was one.
    for wrong in [0, 3, second.cursor + 1, u64::MAX] {
        let refused = chat.next(&run, wrong, soon(), &mut || true).err();
        assert_eq!(refused, Some(Refusal::Cursor), "{wrong}");
    }
    drop(tell);
    let last = next(&chat, &run, second.cursor);
    assert_eq!((last.text.as_str(), last.end), ("", Some(End::Finished)));
    assert_eq!(last.cursor, second.cursor);
    assert_eq!(
        next(&chat, &run, second.cursor).end,
        Some(End::Finished),
        "the end can be read again"
    );
}

#[test]
fn a_poll_waits_only_as_long_as_asked_and_ends_with_its_client() {
    let chat = NoteChat::new(Fake::new(|_, _, run| hang(run)));
    let run = chat.start("a", "here", user("hi")).unwrap();
    let from = Instant::now();
    let until = from + Duration::from_millis(150);
    let piece = chat.next(&run, 0, until, &mut || true).unwrap().unwrap();
    assert_eq!(
        (piece.text.as_str(), piece.cursor, piece.end),
        ("", 0, None)
    );
    assert!(from.elapsed() >= Duration::from_millis(150));
    assert!(chat.next(&run, 0, soon(), &mut || false).unwrap().is_none());
}

#[test]
fn a_full_buffer_holds_the_provider_back_and_nothing_is_lost() {
    let pushed = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&pushed);
    let chat = NoteChat::new(Fake::new(move |_, _, run| {
        for index in 0..500 {
            if let Err(end) = run.push(&format!("{index:04}{}", "ä".repeat(498))) {
                return end;
            }
            count.fetch_add(1, Ordering::SeqCst);
        }
        End::Finished
    }));
    let run = chat.start("a", "here", user("hi")).unwrap();
    wait_until("the buffer fills", || {
        pushed.load(Ordering::SeqCst) == MAX_BUFFER_BYTES / 1000
    });
    thread::sleep(Duration::from_millis(150));
    assert_eq!(pushed.load(Ordering::SeqCst), MAX_BUFFER_BYTES / 1000);
    let (text, end) = read_all(&chat, &run);
    assert_eq!(end, End::Finished);
    let wanted: String = (0..500)
        .map(|index| format!("{index:04}{}", "ä".repeat(498)))
        .collect();
    assert!(text == wanted, "the text differs");
}

#[test]
fn an_answer_longer_than_a_note_ends_as_length() {
    let chat = NoteChat::new(Fake::new(|_, _, run| {
        let text = "x".repeat(1000);
        loop {
            if let Err(end) = run.push(&text) {
                return end;
            }
        }
    }));
    let run = chat.start("a", "here", user("hi")).unwrap();
    let (text, end) = read_all(&chat, &run);
    assert_eq!(end, End::Length);
    let total = text.len() as u64;
    assert!(total <= MAX_ANSWER_BYTES && total > MAX_ANSWER_BYTES - 4);
}

#[test]
fn a_cancel_ends_the_run_and_can_be_repeated() {
    let fake = Fake::new(|_, _, run| {
        run.push("half").unwrap();
        hang(run)
    });
    let chat = NoteChat::new(Arc::clone(&fake) as Arc<dyn Backend>);
    let run = chat.start("a", "here", user("hi")).unwrap();
    assert_eq!(next(&chat, &run, 0).text.as_str(), "half");
    chat.cancel(&run).unwrap();
    chat.cancel(&run).unwrap();
    assert_eq!(next(&chat, &run, 4).end, Some(End::Cancelled));
    assert_eq!(fake.active.load(Ordering::SeqCst), 0);
    assert_eq!(chat.cancel("0"), Err(Refusal::UnknownRun));
    // One that finished stays finished.
    let done = NoteChat::new(Fake::new(|_, _, _| End::Finished));
    let run = done.start("a", "here", user("hi")).unwrap();
    assert_eq!(next(&done, &run, 0).end, Some(End::Finished));
    done.cancel(&run).unwrap();
    assert_eq!(next(&done, &run, 0).end, Some(End::Finished));
}

#[test]
fn a_cancel_frees_a_provider_that_waits_for_a_full_buffer() {
    let fake = Fake::new(|_, _, run| {
        let text = "x".repeat(1000);
        loop {
            if let Err(end) = run.push(&text) {
                return end;
            }
        }
    });
    let chat = NoteChat::new(Arc::clone(&fake) as Arc<dyn Backend>);
    let run = chat.start("a", "here", user("hi")).unwrap();
    thread::sleep(Duration::from_millis(100));
    chat.cancel(&run).unwrap();
    wait_until("the run ends", || fake.active.load(Ordering::SeqCst) == 0);
}

#[test]
fn a_run_nobody_asks_for_ends_and_is_forgotten() {
    let fake = Fake::new(|_, _, run| hang(run));
    // Long enough that a busy computer gets from the start to the poll and past its answer.
    let limits = Limits {
        idle: Duration::from_secs(3),
        ..quick()
    };
    let chat = NoteChat::with_limits(Arc::clone(&fake) as Arc<dyn Backend>, limits);
    let run = chat.start("a", "here", user("hi")).unwrap();
    // A waiting poll is somebody asking, however long it takes.
    let until = Instant::now() + limits.idle + Duration::from_secs(1);
    assert!(chat.next(&run, 0, until, &mut || true).unwrap().is_some());
    assert_eq!(fake.active.load(Ordering::SeqCst), 1);
    wait_until("the run ends", || fake.active.load(Ordering::SeqCst) == 0);
    wait_until("the run is forgotten", || lock(&chat.runs).is_empty());
    assert_eq!(chat.cancel(&run), Err(Refusal::UnknownRun));
}

#[test]
fn a_run_ends_after_its_whole_time() {
    let limits = Limits {
        run: Duration::from_millis(200),
        ..Limits::default()
    };
    let chat = NoteChat::with_limits(Fake::new(|_, _, run| hang(run)), limits);
    let run = chat.start("a", "here", user("hi")).unwrap();
    assert_eq!(
        next(&chat, &run, 0).end,
        Some(End::Failed(Failure::TimedOut))
    );
}

#[test]
fn only_a_few_runs_at_once_and_only_known_models() {
    let fake = Fake::new(|_, _, run| hang(run));
    let chat = NoteChat::new(Arc::clone(&fake) as Arc<dyn Backend>);
    assert_eq!(
        chat.start("c", "here", user("hi")).err(),
        Some(Refusal::UnknownModel)
    );
    fake.complete.store(false, Ordering::SeqCst);
    assert_eq!(
        chat.start("c", "here", user("hi")).err(),
        Some(Refusal::Busy),
        "its check may still run"
    );
    let runs: Vec<String> = (0..MAX_RUNS)
        .map(|_| chat.start("a", "here", user("hi")).unwrap())
        .collect();
    assert_eq!(
        chat.start("a", "here", user("hi")).err(),
        Some(Refusal::Busy)
    );
    chat.cancel(&runs[0]).unwrap();
    assert_eq!(next(&chat, &runs[0], 0).end, Some(End::Cancelled));
    // An ended run holds no place, also while its end can still be read.
    chat.start("a", "here", user("hi")).unwrap();
}

#[test]
fn only_so_many_runs_are_remembered() {
    let limits = Limits {
        // The first must still be remembered when the last one starts.
        idle: Duration::from_secs(8),
        ..Limits::default()
    };
    let chat = NoteChat::with_limits(Fake::new(|_, _, _| End::Finished), limits);
    for _ in 0..MAX_REMEMBERED {
        let run = chat.start("a", "here", user("hi")).unwrap();
        assert_eq!(next(&chat, &run, 0).end, Some(End::Finished));
    }
    assert_eq!(
        chat.start("a", "here", user("hi")).err(),
        Some(Refusal::Busy)
    );
    wait_until("they are forgotten", || lock(&chat.runs).is_empty());
    chat.start("a", "here", user("hi")).unwrap();
}

#[test]
fn cloud_starts_are_bounded_per_hour() {
    let from = Instant::now();
    let after = |seconds: u64| from + Duration::from_secs(seconds);
    let mut recent = VecDeque::new();
    for second in 0..CLOUD_STARTS as u64 {
        assert_eq!(count_cloud_start(&mut recent, after(second)), Ok(()));
    }
    // An hour is long: the wait named is never more than a minute.
    let refused = count_cloud_start(&mut recent, after(100));
    assert_eq!(refused, Err(Refusal::Later(MAX_RETRY_MS)));
    let refused = count_cloud_start(&mut recent, after(3599));
    assert_eq!(refused, Err(Refusal::Later(1000)));
    assert_eq!(count_cloud_start(&mut recent, after(3600)), Ok(()));
    assert!(count_cloud_start(&mut recent, after(3600)).is_err());
}

#[test]
fn a_panic_in_a_way_ends_its_run() {
    let chat = NoteChat::new(Fake::new(|_, _, _| panic!("a test's panic")));
    let run = chat.start("a", "here", user("hi")).unwrap();
    wait_until("the run is gone", || lock(&chat.runs).is_empty());
    assert_eq!(chat.cancel(&run), Err(Refusal::UnknownRun));
    chat.start("a", "here", user("hi")).unwrap();
}

#[test]
fn stop_ends_every_run_and_takes_no_more() {
    let fake = Fake::new(|_, _, run| hang(run));
    let chat = NoteChat::new(Arc::clone(&fake) as Arc<dyn Backend>);
    chat.start("a", "here", user("hi")).unwrap();
    chat.start("b", "here", user("hi")).unwrap();
    wait_until("both run", || fake.active.load(Ordering::SeqCst) == 2);
    chat.stop();
    assert_eq!(fake.active.load(Ordering::SeqCst), 0);
    assert_eq!(
        chat.start("a", "here", user("hi")).err(),
        Some(Refusal::Busy)
    );
}
