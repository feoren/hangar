//! Routes the terminal capture and the daily review to Hangar Note when it is ready for them
//! (ADR 0027); otherwise Hangar writes them itself, as before. Search, excerpts and `flush` stay
//! with Hangar.
//!
//! The one rule everything here follows: Hangar takes its own way only when nothing can have
//! been written by Hangar Note, so a note never lands twice. That is: Hangar Note is not
//! installed, not running or not proven; its proven hello does not name Hangar's notes; it stays
//! busy after one retry; it answered `read-only`; or the request was refused before anything was
//! sent. After a request that went out without a proven answer, or a proven 200 Hangar does not
//! understand, it may have arrived: the person decides ("Save in Hangar instead"). Any other
//! refusal is shown as an error.
//!
//! When Hangar Note is installed but not running, a capture starts it with its command line
//! (`hangar-note capture`, the text on stdin), but only when its `install.json` says it serves
//! Hangar's notes: an older version knows neither `--source` nor a capture without a folder.
//! A new note of the daily review has no command line and goes Hangar's own way then.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Serialize, Serializer};

use crate::desktop::CaptureRun;
use crate::hangar_note::{self, Install, Launch, LaunchCommand};
use crate::hangar_note_channel::{self as channel, ChannelError, Endpoint, ErrorCode};

/// How long Hangar waits before it asks a busy Hangar Note once more.
pub const BUSY_RETRY: Duration = Duration::from_millis(250);

/// Exit codes of `hangar-note capture` (Hangar Note's `local-channel.md`, "Command line").
pub const EXIT_SAVED: i32 = 0;
pub const EXIT_FAILED: i32 = 1;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_READ_ONLY: i32 = 3;
pub const EXIT_NOT_DELIVERED: i32 = 4;

/// Why nothing went to Hangar Note; each one leaves Hangar's own way open.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotSent {
    NotInstalled,
    NotRunning,
    /// Something on Hangar Note's port did not prove itself; only a nonce went out.
    NotProven,
    /// Proven, but its hello does not name Hangar's notes (0.2.0, or a development folder).
    NotHangarRoot,
    /// Still busy after the retry.
    Busy,
    /// Hangar Note answered `read-only`: it wrote nothing.
    ReadOnly,
    /// Refused by Hangar before sending (a relative folder, a title the rule refuses).
    Invalid,
    /// A local failure before anything was sent (no random nonce, no connection, no process).
    Local,
    /// Hangar Note refused it before writing anything: a proven `bad-request`,
    /// `unsupported-version` or `invalid` (an older Hangar Note does not know `source` or a
    /// capture without a folder), or its command line ended with 1 or 2.
    Refused,
}

/// Where a capture or a new note ended up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Delivery {
    /// In Hangar Note, on disk; `id` is `None` when its command line confirmed it (exit 0).
    Saved { id: Option<String> },
    /// Hangar Note started with the text and shows it; it holds the text itself. Never repeated,
    /// never written by Hangar too.
    Started,
    /// Nothing reached Hangar Note: Hangar writes it itself.
    UseOwn(NotSent),
    /// The request went out, but nothing says whether Hangar Note carried it out.
    MaybeDelivered,
    /// Hangar Note refused it; shown as an error, not written by Hangar either.
    Failed(ErrorCode),
}

/// The core of the routing: what an answer of the channel means for the note.
pub fn classify(error: &ChannelError) -> Delivery {
    match error {
        ChannelError::NotRunning => Delivery::UseOwn(NotSent::NotRunning),
        ChannelError::NotProven => Delivery::UseOwn(NotSent::NotProven),
        ChannelError::NotHangarRoot => Delivery::UseOwn(NotSent::NotHangarRoot),
        ChannelError::Busy | ChannelError::Refused(ErrorCode::Busy) => {
            Delivery::UseOwn(NotSent::Busy)
        }
        ChannelError::Refused(ErrorCode::ReadOnly) => Delivery::UseOwn(NotSent::ReadOnly),
        // The contract answers these before anything is written.
        ChannelError::Refused(
            ErrorCode::BadRequest | ErrorCode::UnsupportedVersion | ErrorCode::Invalid,
        ) => Delivery::UseOwn(NotSent::Refused),
        ChannelError::Refused(code) => Delivery::Failed(*code),
        // A proven 200 that Hangar does not understand may well have written the note.
        ChannelError::Unconfirmed | ChannelError::Unexpected => Delivery::MaybeDelivered,
        ChannelError::Invalid => Delivery::UseOwn(NotSent::Invalid),
        // Hangar's own notes take no more than Hangar Note does; the person learns why.
        ChannelError::TooLarge => Delivery::Failed(ErrorCode::TooLarge),
        // Only the connect and the nonces fail this way, before any content goes out.
        ChannelError::Io(_) => Delivery::UseOwn(NotSent::Local),
    }
}

/// What a `hangar-note capture` that Hangar started says about the note.
pub fn cli_exit(run: CaptureRun) -> Delivery {
    match run {
        CaptureRun::Exited(Some(EXIT_SAVED)) => Delivery::Saved { id: None },
        CaptureRun::Exited(Some(EXIT_READ_ONLY)) => Delivery::UseOwn(NotSent::ReadOnly),
        // Refused, or the channel broke before the text; a wrong call or input: nothing written.
        CaptureRun::Exited(Some(EXIT_FAILED | EXIT_USAGE)) => Delivery::UseOwn(NotSent::Refused),
        CaptureRun::Running => Delivery::Started,
        // Exit 4 (sent, not confirmed), a code this version does not know, a signal, or a
        // process Hangar lost sight of: the text may have arrived.
        CaptureRun::Exited(_) | CaptureRun::Unknown => Delivery::MaybeDelivered,
    }
}

/// A session title as the `source` of a capture, by Hangar Note's rule of a title
/// (`capture::validate_source`, `notes::validate_title`): invisible characters dropped, trimmed,
/// cut to [`crate::notes::MAX_TITLE_CHARS`] characters; `None` when nothing or a control
/// character is left, and the capture goes without a source.
pub fn capture_source(title: &str) -> Option<String> {
    let visible = crate::text::without_invisible(title);
    let cut: String = visible
        .trim()
        .chars()
        .take(crate::notes::MAX_TITLE_CHARS)
        .collect();
    crate::notes::validate_title(&cut).ok()
}

/// Hangar Note as the routing sees it. [`System`] is the real one; the tests put a fake in.
pub trait NoteApp {
    /// The checked `install.json`, `None` when Hangar Note is not installed.
    fn install(&self) -> Option<Install>;
    fn capture(
        &self,
        folder: Option<&Path>,
        source: Option<&str>,
        text: &str,
    ) -> Result<String, ChannelError>;
    fn create(&self, title: &str, text: &str) -> Result<String, ChannelError>;
    /// Starts `hangar-note capture` with `text` on stdin; an error only when it did not start.
    fn start_capture(&self, command: &LaunchCommand, text: String) -> io::Result<CaptureRun>;
    fn pause(&self, duration: Duration);
}

/// The installed Hangar Note of this user, its `endpoint.json` read again for each request.
pub struct System;

impl System {
    fn endpoint() -> Result<Endpoint, ChannelError> {
        hangar_note::data_dir()
            .and_then(|dir| Endpoint::read(&dir))
            .ok_or(ChannelError::NotRunning)
    }
}

impl NoteApp for System {
    fn install(&self) -> Option<Install> {
        hangar_note::install()
    }

    fn capture(
        &self,
        folder: Option<&Path>,
        source: Option<&str>,
        text: &str,
    ) -> Result<String, ChannelError> {
        channel::capture(&Self::endpoint()?, folder, source, text, &channel::TIMING)
    }

    fn create(&self, title: &str, text: &str) -> Result<String, ChannelError> {
        channel::create(&Self::endpoint()?, None, title, text, &channel::TIMING)
    }

    fn start_capture(&self, command: &LaunchCommand, text: String) -> io::Result<CaptureRun> {
        let dir = hangar_note::data_dir();
        let before = dir.as_deref().and_then(Endpoint::read);
        let ready = || {
            dir.as_deref()
                .is_some_and(|dir| new_app_proves_itself(dir, before.as_ref(), &channel::TIMING))
        };
        crate::desktop::run_hangar_note_capture(command, text, &ready)
    }

    fn pause(&self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

/// Whether the capture Hangar started became the app: `endpoint.json` in `dir` names another run
/// than `before` (what it named before the start; a crashed run may have left one behind) and
/// that run proves itself. A slow Hangar Note that was running all along keeps its file, so it is
/// never taken for a new one: Hangar waits for the command line's exit code then.
pub fn new_app_proves_itself(
    dir: &Path,
    before: Option<&Endpoint>,
    timing: &channel::Timing,
) -> bool {
    let Some(now) = Endpoint::read(dir) else {
        return false;
    };
    if before.is_some_and(|before| before.same_run(&now)) {
        return false;
    }
    channel::proves_itself(&now, timing)
}

/// One request, and once more after [`BUSY_RETRY`] when Hangar Note was busy: a busy answer
/// comes before anything is written, so the retry cannot make a second note.
fn with_retry(app: &impl NoteApp, send: impl Fn() -> Result<String, ChannelError>) -> Delivery {
    let once = || match send() {
        Ok(id) => Delivery::Saved { id: Some(id) },
        Err(error) => classify(&error),
    };
    match once() {
        Delivery::UseOwn(NotSent::Busy) => {
            app.pause(BUSY_RETRY);
            once()
        }
        other => other,
    }
}

/// Terminal output captured from a session titled `title`: a new note in Hangar Note, in
/// `folder` or else in the General area.
pub fn capture(app: &impl NoteApp, folder: Option<PathBuf>, title: &str, text: String) -> Delivery {
    let Some(install) = app.install() else {
        return Delivery::UseOwn(NotSent::NotInstalled);
    };
    let source = capture_source(title);
    let delivery = with_retry(app, || {
        app.capture(folder.as_deref(), source.as_deref(), &text)
    });
    match delivery {
        Delivery::UseOwn(NotSent::NotRunning | NotSent::NotProven)
            if install.serves_hangar_notes() =>
        {
            start_with_capture(app, &install, folder, source, text)
        }
        other => other,
    }
}

/// Starts the installed Hangar Note with the capture on stdin.
fn start_with_capture(
    app: &impl NoteApp,
    install: &Install,
    folder: Option<PathBuf>,
    source: Option<String>,
    text: String,
) -> Delivery {
    let Ok(command) = hangar_note::command(&install.exe, &Launch::Capture { folder, source })
    else {
        return Delivery::UseOwn(NotSent::Invalid);
    };
    match app.start_capture(&command, text) {
        Ok(run) => cli_exit(run),
        Err(error) => {
            eprintln!("hangar: Hangar Note did not start for a capture: {error}");
            Delivery::UseOwn(NotSent::Local)
        }
    }
}

/// A new note with `title` and `text` in Hangar Note's General area (the daily review). The
/// title is checked first by the rule of a title; without a valid one Hangar writes it itself.
pub fn create(app: &impl NoteApp, title: &str, text: &str) -> Delivery {
    if app.install().is_none() {
        return Delivery::UseOwn(NotSent::NotInstalled);
    }
    let Ok(title) = crate::notes::validate_title(title) else {
        return Delivery::UseOwn(NotSent::Invalid);
    };
    with_retry(app, || app.create(&title, text))
}

/// The answer to the window: `{ kind: "saved", id }`, `{ kind: "started" }` or
/// `{ kind: "own" }` (Hangar writes it itself).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Routed {
    Saved { id: Option<String> },
    Started,
    Own,
}

/// Why the window gets no [`Routed`]. The errors without a code come before anything was sent,
/// so the window takes its own way for them; the coded ones it shows (`backendError.ts`).
#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum RouteError {
    #[error("Only the main window may do this")]
    WrongWindow,
    #[error("The window is not focused")]
    NotFocused,
    /// Shared notes never go to Hangar Note before its phase 3.
    #[error("Shared notes stay in Hangar")]
    Shared,
    #[error("[hangar_note_unconfirmed] Hangar Note did not confirm the request")]
    MaybeDelivered,
    #[error("{}", .0.message())]
    Failed(ErrorCode),
}

impl Serialize for RouteError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// The window's answer for `delivery`.
pub fn answer(delivery: Delivery) -> Result<Routed, RouteError> {
    match delivery {
        Delivery::Saved { id } => Ok(Routed::Saved { id }),
        Delivery::Started => Ok(Routed::Started),
        Delivery::UseOwn(_) => Ok(Routed::Own),
        Delivery::MaybeDelivered => Err(RouteError::MaybeDelivered),
        Delivery::Failed(code) => Err(RouteError::Failed(code)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hangar_note::NotesRoot;
    use crate::hangar_note_channel::test_server::{
        endpoint, Behavior, TestServer, HANGAR_HELLO, OLD_HELLO, PATIENT,
    };
    use std::cell::{Cell, RefCell};
    use std::collections::VecDeque;

    const ID: &str = "00000000-0000-4000-8000-000000000007";

    fn install(notes_root: Option<NotesRoot>) -> Install {
        Install {
            exe: crate::test_support::tmp_root()
                .join("Hangar Note")
                .join(if cfg!(windows) {
                    "hangar-note.exe"
                } else {
                    "hangar-note"
                }),
            app_version: Some("0.3.0".into()),
            notes_root,
            caps: crate::hangar_note::NoteAppCaps::default(),
        }
    }

    /// One request the fake channel received: folder, source, title.
    type Asked = (Option<PathBuf>, Option<String>, Option<String>);

    /// A Hangar Note whose channel answers from a script, one answer per request.
    struct Fake {
        install: Option<Install>,
        answers: RefCell<VecDeque<Result<String, ChannelError>>>,
        start: Option<CaptureRun>,
        requests: Cell<usize>,
        starts: RefCell<Vec<(Vec<String>, String)>>,
        pauses: RefCell<Vec<Duration>>,
        /// What the channel was asked: folder, source, title.
        sent: RefCell<Vec<Asked>>,
    }

    impl Fake {
        fn new(install: Option<Install>, answers: Vec<Result<String, ChannelError>>) -> Self {
            Self {
                install,
                answers: RefCell::new(answers.into()),
                start: None,
                requests: Cell::new(0),
                starts: RefCell::new(Vec::new()),
                pauses: RefCell::new(Vec::new()),
                sent: RefCell::new(Vec::new()),
            }
        }

        fn with_start(mut self, run: CaptureRun) -> Self {
            self.start = Some(run);
            self
        }

        fn next(&self) -> Result<String, ChannelError> {
            self.requests.set(self.requests.get() + 1);
            self.answers
                .borrow_mut()
                .pop_front()
                .unwrap_or(Err(ChannelError::NotRunning))
        }
    }

    impl NoteApp for Fake {
        fn install(&self) -> Option<Install> {
            self.install.clone()
        }

        fn capture(
            &self,
            folder: Option<&Path>,
            source: Option<&str>,
            _text: &str,
        ) -> Result<String, ChannelError> {
            self.sent.borrow_mut().push((
                folder.map(Path::to_path_buf),
                source.map(str::to_owned),
                None,
            ));
            self.next()
        }

        fn create(&self, title: &str, _text: &str) -> Result<String, ChannelError> {
            self.sent
                .borrow_mut()
                .push((None, None, Some(title.to_owned())));
            self.next()
        }

        fn start_capture(&self, command: &LaunchCommand, text: String) -> io::Result<CaptureRun> {
            let args = command
                .args()
                .iter()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            self.starts.borrow_mut().push((args, text));
            self.start
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no program"))
        }

        fn pause(&self, duration: Duration) {
            self.pauses.borrow_mut().push(duration);
        }
    }

    /// The own way as the window takes it: a counter of `own` answers.
    #[derive(Default)]
    struct OwnSink(usize);

    impl OwnSink {
        fn take(&mut self, delivery: Delivery) -> Result<Routed, RouteError> {
            let routed = answer(delivery);
            if routed == Ok(Routed::Own) {
                self.0 += 1;
            }
            routed
        }
    }

    #[test]
    fn classify_covers_every_channel_answer() {
        use std::io::ErrorKind;
        let cases = [
            (
                ChannelError::NotRunning,
                Delivery::UseOwn(NotSent::NotRunning),
            ),
            (
                ChannelError::NotProven,
                Delivery::UseOwn(NotSent::NotProven),
            ),
            (
                ChannelError::NotHangarRoot,
                Delivery::UseOwn(NotSent::NotHangarRoot),
            ),
            (ChannelError::Busy, Delivery::UseOwn(NotSent::Busy)),
            (
                ChannelError::Refused(ErrorCode::Busy),
                Delivery::UseOwn(NotSent::Busy),
            ),
            (
                ChannelError::Refused(ErrorCode::ReadOnly),
                Delivery::UseOwn(NotSent::ReadOnly),
            ),
            (ChannelError::Unconfirmed, Delivery::MaybeDelivered),
            (ChannelError::Unexpected, Delivery::MaybeDelivered),
            (ChannelError::Invalid, Delivery::UseOwn(NotSent::Invalid)),
            (
                ChannelError::TooLarge,
                Delivery::Failed(ErrorCode::TooLarge),
            ),
            (
                ChannelError::Io(ErrorKind::PermissionDenied),
                Delivery::UseOwn(NotSent::Local),
            ),
        ];
        for (error, expected) in cases {
            assert_eq!(classify(&error), expected, "{error:?}");
        }
        // Refusals that Hangar Note's contract answers before anything is written: the own way.
        for code in [
            ErrorCode::BadRequest,
            ErrorCode::UnsupportedVersion,
            ErrorCode::Invalid,
        ] {
            assert_eq!(
                classify(&ChannelError::Refused(code)),
                Delivery::UseOwn(NotSent::Refused),
                "{code:?}"
            );
        }
        // Every other refusal is an error to show, never the own way.
        for code in [
            ErrorCode::Unauthorized,
            ErrorCode::Forbidden,
            ErrorCode::UnknownRoute,
            ErrorCode::MethodNotAllowed,
            ErrorCode::LengthRequired,
            ErrorCode::TooLarge,
            ErrorCode::UnsupportedMediaType,
            ErrorCode::HeadersTooLarge,
            ErrorCode::NotImplemented,
            ErrorCode::UnknownNote,
            ErrorCode::Internal,
            ErrorCode::Denied,
            ErrorCode::DiskFull,
            ErrorCode::NotFound,
            ErrorCode::Io,
            ErrorCode::Other,
        ] {
            assert_eq!(
                classify(&ChannelError::Refused(code)),
                Delivery::Failed(code),
                "{code:?}"
            );
        }
    }

    #[test]
    fn cli_exit_covers_every_code_and_a_running_app() {
        assert_eq!(
            cli_exit(CaptureRun::Exited(Some(0))),
            Delivery::Saved { id: None }
        );
        // Hangar Note's command line wrote nothing on 1 (refused, or the channel broke before
        // the text) and on 2 (call or input wrong): Hangar keeps the note itself.
        assert_eq!(
            cli_exit(CaptureRun::Exited(Some(1))),
            Delivery::UseOwn(NotSent::Refused)
        );
        assert_eq!(
            cli_exit(CaptureRun::Exited(Some(2))),
            Delivery::UseOwn(NotSent::Refused)
        );
        assert_eq!(
            cli_exit(CaptureRun::Exited(Some(3))),
            Delivery::UseOwn(NotSent::ReadOnly)
        );
        assert_eq!(
            cli_exit(CaptureRun::Exited(Some(4))),
            Delivery::MaybeDelivered
        );
        assert_eq!(cli_exit(CaptureRun::Running), Delivery::Started);
        for unknown in [
            CaptureRun::Exited(Some(5)),
            CaptureRun::Exited(Some(-1)),
            CaptureRun::Exited(None),
            CaptureRun::Unknown,
        ] {
            assert_eq!(cli_exit(unknown), Delivery::MaybeDelivered, "{unknown:?}");
        }
    }

    #[test]
    fn the_window_gets_saved_started_own_or_a_coded_error() {
        let shown = |delivery| serde_json::to_value(answer(delivery).unwrap()).unwrap();
        assert_eq!(
            shown(Delivery::Saved {
                id: Some(ID.into())
            }),
            serde_json::json!({ "kind": "saved", "id": ID })
        );
        assert_eq!(
            shown(Delivery::Saved { id: None }),
            serde_json::json!({ "kind": "saved", "id": null })
        );
        assert_eq!(
            shown(Delivery::Started),
            serde_json::json!({ "kind": "started" })
        );
        assert_eq!(
            shown(Delivery::UseOwn(NotSent::Busy)),
            serde_json::json!({ "kind": "own" })
        );
        let error = |delivery| answer(delivery).unwrap_err().to_string();
        assert!(error(Delivery::MaybeDelivered).starts_with("[hangar_note_unconfirmed] "));
        assert!(error(Delivery::Failed(ErrorCode::DiskFull)).starts_with("[hangar_note_storage] "));
        assert!(
            error(Delivery::Failed(ErrorCode::TooLarge)).starts_with("[hangar_note_too_large] ")
        );
        // The window's own way for the checks before sending: no code.
        for refused in [
            RouteError::WrongWindow,
            RouteError::NotFocused,
            RouteError::Shared,
        ] {
            assert!(!refused.to_string().starts_with('['), "{refused}");
        }
    }

    /// The own way is taken exactly once where nothing can have been written, and never where
    /// it might have been.
    #[test]
    fn the_own_way_is_taken_once_only_when_nothing_was_written() {
        let hangar = || Some(install(Some(NotesRoot::Hangar)));
        let old = || Some(install(None));
        let cases: Vec<(&str, Fake, usize)> = vec![
            (
                "unconfirmed",
                Fake::new(hangar(), vec![Err(ChannelError::Unconfirmed)]),
                0,
            ),
            (
                "unexpected after 200",
                Fake::new(hangar(), vec![Err(ChannelError::Unexpected)]),
                0,
            ),
            (
                "storage",
                Fake::new(
                    hangar(),
                    vec![Err(ChannelError::Refused(ErrorCode::DiskFull))],
                ),
                0,
            ),
            (
                "too large",
                Fake::new(
                    hangar(),
                    vec![Err(ChannelError::Refused(ErrorCode::TooLarge))],
                ),
                0,
            ),
            ("not installed", Fake::new(None, vec![]), 1),
            (
                "not running, old install",
                Fake::new(old(), vec![Err(ChannelError::NotRunning)]),
                1,
            ),
            (
                "not proven, old install",
                Fake::new(old(), vec![Err(ChannelError::NotProven)]),
                1,
            ),
            (
                "not running, start fails",
                Fake::new(hangar(), vec![Err(ChannelError::NotRunning)]),
                1,
            ),
            (
                "not Hangar's notes",
                Fake::new(hangar(), vec![Err(ChannelError::NotHangarRoot)]),
                1,
            ),
            (
                "busy after the retry",
                Fake::new(
                    hangar(),
                    vec![
                        Err(ChannelError::Busy),
                        Err(ChannelError::Refused(ErrorCode::Busy)),
                    ],
                ),
                1,
            ),
            (
                "read only",
                Fake::new(
                    hangar(),
                    vec![Err(ChannelError::Refused(ErrorCode::ReadOnly))],
                ),
                1,
            ),
            ("saved", Fake::new(hangar(), vec![Ok(ID.into())]), 0),
            (
                "busy, then saved",
                Fake::new(hangar(), vec![Err(ChannelError::Busy), Ok(ID.into())]),
                0,
            ),
        ];
        for (name, app, expected) in cases {
            let mut sink = OwnSink::default();
            let _ = sink.take(capture(&app, None, "Claude Code", "marker".into()));
            assert_eq!(sink.0, expected, "{name}");
            assert!(app.requests.get() <= 2, "{name}");
        }
    }

    #[test]
    fn a_busy_hangar_note_is_asked_once_more_after_a_pause() {
        let app = Fake::new(
            Some(install(Some(NotesRoot::Hangar))),
            vec![Err(ChannelError::Busy), Ok(ID.into())],
        );
        assert_eq!(
            capture(&app, None, "x", "t".into()),
            Delivery::Saved {
                id: Some(ID.into())
            }
        );
        assert_eq!(app.requests.get(), 2);
        assert_eq!(*app.pauses.borrow(), [BUSY_RETRY]);
        // Unconfirmed is never asked again.
        let app = Fake::new(
            Some(install(Some(NotesRoot::Hangar))),
            vec![Err(ChannelError::Unconfirmed), Ok(ID.into())],
        );
        assert_eq!(
            capture(&app, None, "x", "t".into()),
            Delivery::MaybeDelivered
        );
        assert_eq!(app.requests.get(), 1);
        assert!(app.pauses.borrow().is_empty());
    }

    /// A stopped Hangar Note starts with the capture only when `install.json` names Hangar's
    /// notes; the text goes on stdin, never into argv.
    #[test]
    fn a_stopped_hangar_note_starts_with_the_capture_only_on_hangars_notes() {
        let folder = crate::test_support::tmp_root().join("Jörg's project");
        for (root, started) in [
            (Some(NotesRoot::Hangar), true),
            (Some(NotesRoot::Other), false),
            (None, false),
        ] {
            for error in [ChannelError::NotRunning, ChannelError::NotProven] {
                let app = Fake::new(Some(install(root)), vec![Err(error.clone())])
                    .with_start(CaptureRun::Running);
                let delivery = capture(
                    &app,
                    Some(folder.clone()),
                    " Claude\u{200B} Code ",
                    "marker-text".into(),
                );
                if started {
                    assert_eq!(delivery, Delivery::Started, "{error:?}");
                    let starts = app.starts.borrow();
                    let (args, text) = &starts[0];
                    assert_eq!(
                        args,
                        &[
                            "capture".to_owned(),
                            "--folder".into(),
                            folder.to_string_lossy().into_owned(),
                            "--source".into(),
                            "Claude Code".into(),
                        ]
                    );
                    assert_eq!(text, "marker-text");
                    assert!(!args.iter().any(|arg| arg.contains("marker")));
                } else {
                    assert_eq!(delivery, classify(&error), "{root:?} {error:?}");
                    assert!(app.starts.borrow().is_empty());
                }
            }
        }
        // Exit codes of the started command line.
        for (run, expected) in [
            (CaptureRun::Exited(Some(0)), Delivery::Saved { id: None }),
            (
                CaptureRun::Exited(Some(3)),
                Delivery::UseOwn(NotSent::ReadOnly),
            ),
            (CaptureRun::Exited(Some(4)), Delivery::MaybeDelivered),
        ] {
            let app = Fake::new(
                Some(install(Some(NotesRoot::Hangar))),
                vec![Err(ChannelError::NotRunning)],
            )
            .with_start(run);
            assert_eq!(capture(&app, None, "", "t".into()), expected);
            // General without a folder and no source for an empty title.
            assert_eq!(app.starts.borrow()[0].0, ["capture"]);
        }
        // A program that does not start leaves the own way open.
        let app = Fake::new(
            Some(install(Some(NotesRoot::Hangar))),
            vec![Err(ChannelError::NotRunning)],
        );
        assert_eq!(
            capture(&app, None, "x", "t".into()),
            Delivery::UseOwn(NotSent::Local)
        );
        // A busy or read-only Hangar Note is running: it is never started a second time.
        for error in [
            ChannelError::Refused(ErrorCode::ReadOnly),
            ChannelError::NotHangarRoot,
        ] {
            let app = Fake::new(Some(install(Some(NotesRoot::Hangar))), vec![Err(error)])
                .with_start(CaptureRun::Running);
            let _ = capture(&app, None, "x", "t".into());
            assert!(app.starts.borrow().is_empty());
        }
    }

    #[test]
    fn the_source_follows_the_rule_of_a_title() {
        assert_eq!(
            capture_source("Claude Code").as_deref(),
            Some("Claude Code")
        );
        assert_eq!(capture_source("  Review \t").as_deref(), Some("Review"));
        assert_eq!(
            capture_source("Re\u{200B}view\u{202E}").as_deref(),
            Some("Review")
        );
        assert_eq!(
            capture_source("Team \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}").as_deref(),
            Some("Team \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}")
        );
        let longest = "ä".repeat(crate::notes::MAX_TITLE_CHARS);
        assert_eq!(capture_source(&longest).as_deref(), Some(longest.as_str()));
        // Too long is cut, not dropped.
        assert_eq!(
            capture_source(&format!("{longest}xyz")).as_deref(),
            Some(longest.as_str())
        );
        for none in [
            "",
            "   ",
            "\u{200B}",
            "\u{FEFF} \u{2060}",
            "a\nb",
            "a\rb",
            "a\u{0}b",
            "a\u{1b}[2Jb",
            "a\u{7f}b",
            "a\u{85}b",
            "a\u{2028}b",
            "a\u{2029}b",
        ] {
            assert_eq!(capture_source(none), None, "{none:?}");
        }
        // An invalid title sends the capture without a source.
        let app = Fake::new(Some(install(Some(NotesRoot::Hangar))), vec![Ok(ID.into())]);
        let _ = capture(&app, None, "a\nb", "t".into());
        assert_eq!(app.sent.borrow()[0].1, None);
    }

    #[test]
    fn a_new_note_follows_the_rule_of_a_title_and_never_starts_hangar_note() {
        let hangar = || Some(install(Some(NotesRoot::Hangar)));
        let app = Fake::new(hangar(), vec![Ok(ID.into())]);
        assert_eq!(
            create(&app, " Daily\u{200B} review ", "text"),
            Delivery::Saved {
                id: Some(ID.into())
            }
        );
        assert_eq!(app.sent.borrow()[0].2.as_deref(), Some("Daily review"));
        for title in ["", " \u{200B} ", "a\u{2028}b", "a\tb"] {
            let app = Fake::new(hangar(), vec![Ok(ID.into())]);
            assert_eq!(
                create(&app, title, "text"),
                Delivery::UseOwn(NotSent::Invalid),
                "{title:?}"
            );
            assert_eq!(app.requests.get(), 0);
        }
        let long = "x".repeat(crate::notes::MAX_TITLE_CHARS + 1);
        let app = Fake::new(hangar(), vec![]);
        assert_eq!(
            create(&app, &long, "text"),
            Delivery::UseOwn(NotSent::Invalid)
        );
        // Not running: no command line for a new note, Hangar writes it.
        let app = Fake::new(hangar(), vec![Err(ChannelError::NotRunning)])
            .with_start(CaptureRun::Running);
        assert_eq!(
            create(&app, "Review", "text"),
            Delivery::UseOwn(NotSent::NotRunning)
        );
        assert!(app.starts.borrow().is_empty());
        assert_eq!(
            create(&Fake::new(None, vec![]), "Review", "text"),
            Delivery::UseOwn(NotSent::NotInstalled)
        );
    }

    // ---- Against the test server on a real loopback socket ----

    /// The real channel client against a [`TestServer`] on `port`; no command line.
    struct Loopback {
        port: u16,
        install: Install,
    }

    impl NoteApp for Loopback {
        fn install(&self) -> Option<Install> {
            Some(self.install.clone())
        }

        fn capture(
            &self,
            folder: Option<&Path>,
            source: Option<&str>,
            text: &str,
        ) -> Result<String, ChannelError> {
            channel::capture(&endpoint(self.port), folder, source, text, &PATIENT)
        }

        fn create(&self, title: &str, text: &str) -> Result<String, ChannelError> {
            channel::create(&endpoint(self.port), None, title, text, &PATIENT)
        }

        fn start_capture(&self, _: &LaunchCommand, _: String) -> io::Result<CaptureRun> {
            panic!("no command line against the test server");
        }

        /// No pause, so the retry reaches the test server within its grace.
        fn pause(&self, _: Duration) {}
    }

    fn loopback(server: &TestServer) -> Loopback {
        Loopback {
            port: server.port,
            install: install(Some(NotesRoot::Hangar)),
        }
    }

    fn body_of(bytes: &[u8]) -> serde_json::Value {
        crate::hangar_note_channel::test_server::request_body(bytes)
    }

    #[test]
    fn a_capture_with_source_and_without_folder_is_saved_over_the_channel() {
        let server = TestServer::start_with_hello(
            Behavior::Proven,
            HANGAR_HELLO,
            200,
            r#"{"version":1,"ok":true,"id":"00000000-0000-4000-8000-000000000007"}"#,
        );
        let app = loopback(&server);
        let mut sink = OwnSink::default();
        assert_eq!(
            sink.take(capture(&app, None, "Claude Code", "marker".into())),
            Ok(Routed::Saved {
                id: Some(ID.into())
            })
        );
        assert_eq!(sink.0, 0);
        let received = server.finish();
        assert_eq!(received.len(), 1);
        assert_eq!(
            body_of(&received[0]),
            serde_json::json!({ "version": 1, "source": "Claude Code", "text": "marker" })
        );
    }

    /// Hangar Note 0.2.0 names no notes root: the capture never goes out, Hangar writes it.
    #[test]
    fn a_hello_without_notes_root_leaves_the_capture_to_hangar() {
        let server = TestServer::start_with_hello(
            Behavior::Proven,
            OLD_HELLO,
            200,
            r#"{"version":1,"ok":true,"id":"00000000-0000-4000-8000-000000000007"}"#,
        );
        let app = loopback(&server);
        let mut sink = OwnSink::default();
        assert_eq!(
            sink.take(capture(&app, None, "x", "marker text".into())),
            Ok(Routed::Own)
        );
        assert_eq!(sink.0, 1);
        let received = server.finish();
        assert!(!crate::hangar_note_channel::test_server::contains(
            &received[0],
            "marker text"
        ));
    }

    /// A proven 200 with a broken ID may have written the note: not confirmed, one connection.
    #[test]
    fn a_proven_200_with_a_broken_id_is_maybe_delivered_over_one_connection() {
        let server = TestServer::start(Behavior::Proven, 200, r#"{"version":1,"id":"not-a-uuid"}"#);
        let app = loopback(&server);
        let mut sink = OwnSink::default();
        assert_eq!(
            sink.take(create(&app, "Daily review", "text")),
            Err(RouteError::MaybeDelivered)
        );
        assert_eq!(sink.0, 0);
        assert_eq!(server.finish().len(), 1, "exactly one connection");
    }

    #[test]
    fn read_only_takes_the_own_way_exactly_once() {
        let server = TestServer::start(
            Behavior::Proven,
            409,
            r#"{"version":1,"error":"read-only"}"#,
        );
        let app = loopback(&server);
        let mut sink = OwnSink::default();
        assert_eq!(
            sink.take(capture(&app, None, "x", "t".into())),
            Ok(Routed::Own)
        );
        assert_eq!(sink.0, 1);
        assert_eq!(server.finish().len(), 1, "no second request");
    }

    #[test]
    fn a_hello_that_stays_busy_is_asked_twice_then_left_to_hangar() {
        let server = TestServer::start(Behavior::HelloCloses, 200, r#"{"version":1}"#);
        let app = loopback(&server);
        let mut sink = OwnSink::default();
        assert_eq!(
            sink.take(create(&app, "Review", "marker text")),
            Ok(Routed::Own)
        );
        assert_eq!(sink.0, 1);
        let received = server.finish();
        assert_eq!(received.len(), 2, "one retry");
        for connection in &received {
            assert!(!crate::hangar_note_channel::test_server::contains(
                connection,
                "marker text"
            ));
        }
    }
}
