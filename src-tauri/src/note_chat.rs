//! One AI answer for a note of Hangar Note (ADR 0052): the models Hangar can reach, and the runs
//! that stream one answer each. Hangar is only the line: the prompt is Hangar Note's, no answer is
//! read, kept or acted on here, and no model gets a tool. The routes are `/chat/...` of Hangar's
//! local channel (`hangar_channel.rs`).
//!
//! - **What is offered** ([`providers`]): the models of the local servers that answer right now,
//!   and one model per cloud way, the smallest, which Hangar names and the other side cannot
//!   change ([`crate::agent_catalog::NoteChat`], [`providers::OPENROUTER_MODELS`]).
//! - **A run** is one thread with one connection ([`http`]) or one child process ([`claude`]). Its
//!   text waits in a buffer of [`MAX_BUFFER_BYTES`]; a full buffer holds the provider back. The
//!   client reads with a cursor and asks again from the old one if an answer got lost.
//! - **A run ends** with its answer, a cancel, a fixed failure, [`Limits::run`] in all,
//!   [`Limits::stall`] without a sign of life, or [`Limits::idle`] without anybody asking for it.
//!   Every end closes the connection or ends the process tree.
//!
//! Note texts, answers and keys are never logged and never written to disk; a provider's error text
//! never leaves this module, only a [`Failure`]. Buffers of Hangar's own are wiped; what the HTTP
//! client and the pipes copy is not.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::lock;

pub mod claude;
pub mod http;
pub mod providers;

/// Runs producing at the same time; one more is `busy`. A local server answers one request at a
/// time anyway, and a person writes in one note.
pub const MAX_RUNS: usize = 2;
/// Runs remembered in all, with the ended ones that wait for their last poll; one more is `busy`.
/// Each holds a thread and a buffer of [`MAX_BUFFER_BYTES`].
pub const MAX_REMEMBERED: usize = 32;
/// Starts with a cloud model per [`CLOUD_WINDOW`], beside the channel's limit per minute: a loop on
/// the other side costs the person money or quota there.
pub const CLOUD_STARTS: usize = 60;
pub const CLOUD_WINDOW: Duration = Duration::from_secs(60 * 60);
/// The longest wait a refusal names. The other side may ask again then and gets the rest named.
pub const MAX_RETRY_MS: u64 = 60_000;
/// Text of a run waiting to be fetched; beyond it the provider is held back.
pub const MAX_BUFFER_BYTES: usize = 256 * 1024;
/// The longest answer: what one note holds (`notes::MAX_NOTE_BYTES`). Longer ends as `length`.
pub const MAX_ANSWER_BYTES: u64 = 1024 * 1024;
/// Text of one `chat/next` in UTF-8. JSON escapes a control character with six characters, so the
/// answer stays below the 64 KiB Hangar Note reads whatever the text holds.
pub const MAX_PIECE_BYTES: usize = 10 * 1024;
/// Messages of one `chat/start`.
pub const MAX_MESSAGES: usize = 64;
/// How long a poll that found text waits for a little more, so an answer is not one connection
/// per word.
const GATHER: Duration = Duration::from_millis(60);
/// How often a waiting thread looks whether its run was cancelled or its client left.
pub const TICK: Duration = Duration::from_millis(100);
/// How long [`NoteChat::stop`] waits for the running answers to end.
const STOP_TIME: Duration = Duration::from_secs(2);

/// The time limits of a run; shorter in tests.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Nobody asked for the run for this long: it ends and is forgotten, finished or not.
    pub idle: Duration,
    /// The provider sent nothing for this long. A local server may load a large model first.
    pub stall: Duration,
    /// The whole run.
    pub run: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            idle: Duration::from_secs(30),
            stall: Duration::from_secs(5 * 60),
            run: Duration::from_secs(30 * 60),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    System,
    User,
    Assistant,
}

/// One message of the prompt. No `Debug`: it holds a note's text.
#[derive(Clone)]
pub struct Message {
    pub role: Role,
    pub content: Zeroizing<String>,
}

/// Whether `messages` is a prompt every provider takes: one to [`MAX_MESSAGES`], none empty, a
/// `system` message only at the start, the last one the `user`'s.
pub fn valid_prompt(messages: &[Message]) -> bool {
    (1..=MAX_MESSAGES).contains(&messages.len())
        && messages.iter().enumerate().all(|(index, message)| {
            !message.content.trim().is_empty() && (index == 0 || message.role != Role::System)
        })
        && messages
            .last()
            .is_some_and(|message| message.role == Role::User)
}

/// Where a model runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    /// A server of the person's own: this computer, or another one
    /// ([`Offer::network`]).
    Local,
    /// The text goes to a provider on the internet.
    Cloud,
}

/// The traffic light of a local model in words ([`crate::model_fit::FitLevel`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Fit {
    Good,
    Slower,
    TooLarge,
    Unknown,
}

/// One model as `chat/models` lists it, with what Hangar needs to reach it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    /// Opaque to the other side and the same after a restart ([`providers::offer_id`]).
    pub id: String,
    pub name: String,
    pub source: &'static str,
    pub place: Place,
    /// A local server on another computer, which may also be one on the internet.
    pub network: bool,
    /// Local models only.
    pub fit: Option<Fit>,
    /// Local models only: in memory right now, as far as the server says.
    pub loaded: Option<bool>,
    /// A prompt that does not fit ends as [`Failure::TooLong`]. `false`: this server may cut it
    /// without a word, as far as is known.
    pub length_checked: bool,
    /// Where a text sent to this model goes, as an opaque name ([`providers::destination_id`]):
    /// it changes with the place and the address.
    pub destination: String,
    pub target: Target,
}

/// How Hangar reaches a model. Never sent to the other side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Local {
        server: crate::start_model::LocalServer,
        model: String,
        /// The address the destination was named for; nothing is sent to another.
        base: String,
    },
    Openrouter {
        model: String,
    },
    Claude,
}

/// What `chat/models` answers. `complete` is `false` while a cloud way is still being checked: the
/// other side may ask again. `truncated`: there are more than [`providers::MAX_OFFERS`].
#[derive(Debug, Clone, Default)]
pub struct Offers {
    pub models: Vec<Offer>,
    pub complete: bool,
    pub truncated: bool,
}

/// Why a run failed: all the other side learns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Failure {
    /// The server or program did not answer or could not start.
    Unreachable,
    /// The key or the sign-in is missing or was refused.
    SignIn,
    /// The provider's account has no credit.
    NoCredit,
    /// The provider's limit is used up for now.
    RateLimited,
    /// The prompt is longer than the model takes. Nothing was cut.
    TooLong,
    /// The provider refused this request or this model.
    Rejected,
    /// The server is too old to refuse a prompt instead of cutting it.
    Outdated,
    /// Nothing came for too long, or the run took too long.
    TimedOut,
    /// The program offered the model tools although Hangar had switched them off.
    Unsafe,
    /// The provider failed or broke off.
    Provider,
}

/// How a run ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    Finished,
    /// The model's or Hangar's limit for the answer's length.
    Length,
    Cancelled,
    Failed(Failure),
}

impl End {
    pub fn reason(self) -> &'static str {
        match self {
            Self::Finished => "finished",
            Self::Length => "length",
            Self::Cancelled => "cancelled",
            Self::Failed(_) => "failed",
        }
    }

    pub fn failure(self) -> Option<Failure> {
        match self {
            Self::Failed(failure) => Some(failure),
            _ => None,
        }
    }
}

struct RunState {
    /// Text from `base` on that the client has not confirmed. Its capacity never grows, so no copy
    /// of an answer stays behind in freed memory.
    text: Zeroizing<String>,
    /// Bytes of the answer before `text`.
    base: u64,
    end: Option<End>,
    cancelled: bool,
    /// Polls waiting right now; while one does the run is not idle.
    polls: usize,
    seen: Instant,
}

/// One answer in the making. The provider's side calls [`Run::push`] and [`Run::stopped`], the
/// channel's side [`NoteChat::next`] and [`NoteChat::cancel`].
pub struct Run {
    state: Mutex<RunState>,
    changed: Condvar,
    started: Instant,
    limits: Limits,
}

/// One answer of `chat/next`.
pub struct Piece {
    pub text: Zeroizing<String>,
    pub cursor: u64,
    /// Set once the last text is in this or an earlier piece.
    pub end: Option<End>,
}

impl Run {
    pub fn new(limits: Limits) -> Self {
        let now = Instant::now();
        Self {
            state: Mutex::new(RunState {
                text: Zeroizing::new(String::with_capacity(MAX_BUFFER_BYTES)),
                base: 0,
                end: None,
                cancelled: false,
                polls: 0,
                seen: now,
            }),
            changed: Condvar::new(),
            started: now,
            limits,
        }
    }

    pub fn limits(&self) -> Limits {
        self.limits
    }

    fn stop_of(&self, state: &RunState) -> Option<End> {
        if state.cancelled || self.idle(state) {
            Some(End::Cancelled)
        } else if self.started.elapsed() >= self.limits.run {
            Some(End::Failed(Failure::TimedOut))
        } else {
            None
        }
    }

    fn idle(&self, state: &RunState) -> bool {
        state.polls == 0 && state.seen.elapsed() >= self.limits.idle
    }

    /// Why the provider's side must stop now, if it must.
    pub fn stopped(&self) -> Option<End> {
        self.stop_of(&lock(&self.state))
    }

    /// Adds text of the answer, waiting while the buffer is full. `Err`: the run is over, with the
    /// end to report.
    pub fn push(&self, mut text: &str) -> Result<(), End> {
        let mut state = lock(&self.state);
        while !text.is_empty() {
            if let Some(end) = self.stop_of(&state) {
                return Err(end);
            }
            let total = state.base + state.text.len() as u64;
            let allowed = usize::try_from(MAX_ANSWER_BYTES.saturating_sub(total)).unwrap_or(0);
            let room = MAX_BUFFER_BYTES - state.text.len();
            let take = floor_boundary(text, room.min(allowed));
            if take == 0 {
                // No whole character fits: into the answer never again, into the buffer once the
                // client fetched some.
                if allowed < 4 {
                    return Err(End::Length);
                }
                state = self
                    .changed
                    .wait_timeout(state, TICK)
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .0;
                continue;
            }
            let (now, rest) = text.split_at(take);
            state.text.push_str(now);
            text = rest;
            self.changed.notify_all();
        }
        Ok(())
    }

    fn finish(&self, end: End) {
        let mut state = lock(&self.state);
        if state.end.is_none() {
            state.end = Some(end);
        }
        self.changed.notify_all();
    }

    fn cancel(&self) {
        let mut state = lock(&self.state);
        state.cancelled = true;
        state.seen = Instant::now();
        self.changed.notify_all();
    }

    fn active(&self) -> bool {
        lock(&self.state).end.is_none()
    }

    /// The text from `cursor` on, waiting until `until` for some. `Err(())`: no place this run's
    /// answer can be read from. `Ok(None)`: `alive` said the client left.
    #[allow(clippy::result_unit_err)] // One refusal, named by the caller.
    fn next(
        &self,
        cursor: u64,
        until: Instant,
        alive: &mut dyn FnMut() -> bool,
    ) -> Result<Option<Piece>, ()> {
        let mut state = lock(&self.state);
        let known = cursor
            .checked_sub(state.base)
            .and_then(|skip| usize::try_from(skip).ok())
            .filter(|skip| state.text.is_char_boundary(*skip))
            .ok_or(())?;
        // The client has everything before its cursor.
        state.text.drain(..known);
        state.base = cursor;
        self.changed.notify_all();
        state.polls += 1;
        let mut gathered = false;
        let answer = loop {
            // Another poll of the same run moved on meanwhile.
            if state.base != cursor {
                break Err(());
            }
            let ready = !state.text.is_empty();
            if state.end.is_some()
                || (ready && (gathered || state.text.len() >= MAX_PIECE_BYTES))
                || Instant::now() >= until
            {
                let take = floor_boundary(&state.text, MAX_PIECE_BYTES);
                let mut text = Zeroizing::new(String::with_capacity(take));
                text.push_str(&state.text[..take]);
                break Ok(Some(Piece {
                    cursor: cursor + take as u64,
                    end: state.end.filter(|_| take == state.text.len()),
                    text,
                }));
            }
            let wait = if ready {
                // Every further word wakes this thread, so it sleeps the time out.
                drop(state);
                thread::sleep(GATHER);
                gathered = true;
                Duration::ZERO
            } else {
                drop(state);
                if !alive() {
                    state = lock(&self.state);
                    break Ok(None);
                }
                TICK.min(until.saturating_duration_since(Instant::now()))
            };
            state = lock(&self.state);
            if !wait.is_zero() && state.text.is_empty() && state.end.is_none() {
                state = self
                    .changed
                    .wait_timeout(state, wait)
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .0;
            }
        };
        state.polls -= 1;
        state.seen = Instant::now();
        answer
    }
}

/// The largest char boundary of `text` at or before `at`.
fn floor_boundary(text: &str, at: usize) -> usize {
    if at >= text.len() {
        return text.len();
    }
    (0..=at)
        .rev()
        .find(|index| text.is_char_boundary(*index))
        .unwrap_or(0)
}

/// The ways to a model; [`providers::Providers`] in the app, a fake in tests.
pub trait Backend: Send + Sync {
    fn offers(&self) -> Offers;
    /// Streams the answer into `run` and returns how it ended. Blocks its own thread; it must
    /// return soon after [`Run::stopped`] names an end, with nothing left running.
    fn answer(&self, target: &Target, messages: Vec<Message>, run: &Run) -> End;
}

/// Offers nothing: an app without a way to any model, and tests of the other routes.
pub struct NoBackend;

impl Backend for NoBackend {
    fn offers(&self) -> Offers {
        Offers {
            models: Vec::new(),
            complete: true,
            truncated: false,
        }
    }

    fn answer(&self, _: &Target, _: Vec<Message>, _: &Run) -> End {
        End::Failed(Failure::Unreachable)
    }
}

/// Why `chat/start` or `chat/next` refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    UnknownModel,
    /// The model goes elsewhere than the start named.
    TargetChanged,
    UnknownRun,
    Busy,
    /// [`CLOUD_STARTS`] are used up: ask again after this many milliseconds.
    Later(u64),
    Cursor,
    Internal,
}

type Runs = Arc<Mutex<HashMap<String, Arc<Run>>>>;

/// The runs of this Hangar.
pub struct NoteChat {
    backend: Arc<dyn Backend>,
    runs: Runs,
    /// The starts with a cloud model within [`CLOUD_WINDOW`].
    cloud: Mutex<VecDeque<Instant>>,
    limits: Limits,
    stopped: AtomicBool,
}

impl NoteChat {
    pub fn new(backend: Arc<dyn Backend>) -> Self {
        Self::with_limits(backend, Limits::default())
    }

    pub fn with_limits(backend: Arc<dyn Backend>, limits: Limits) -> Self {
        Self {
            backend,
            runs: Arc::default(),
            cloud: Mutex::default(),
            limits,
            stopped: AtomicBool::new(false),
        }
    }

    pub fn offers(&self) -> Offers {
        self.backend.offers()
    }

    /// Starts an answer on a thread of its own and returns the run's id.
    pub fn start(
        &self,
        model: &str,
        destination: &str,
        messages: Vec<Message>,
    ) -> Result<String, Refusal> {
        let offers = self.backend.offers();
        let unknown = if offers.complete {
            Refusal::UnknownModel
        } else {
            // It may be the one whose check still runs.
            Refusal::Busy
        };
        let offer = offers
            .models
            .into_iter()
            .find(|offer| offer.id == model)
            .ok_or(unknown)?;
        if offer.destination != destination {
            return Err(Refusal::TargetChanged);
        }
        let id = new_run_id().ok_or(Refusal::Internal)?;
        let run = Arc::new(Run::new(self.limits));
        {
            // Counted and added under one lock, so two starts never share the last place; `stop`
            // sets its flag before it takes the lock, so it sees every run or the run its flag.
            let mut runs = lock(&self.runs);
            let active = runs.values().filter(|run| run.active()).count();
            if self.stopped.load(Ordering::SeqCst)
                || active >= MAX_RUNS
                || runs.len() >= MAX_REMEMBERED
            {
                return Err(Refusal::Busy);
            }
            if offer.place == Place::Cloud {
                count_cloud_start(&mut lock(&self.cloud), Instant::now())?;
            }
            runs.insert(id.clone(), Arc::clone(&run));
        }
        let place = Seat {
            id: id.clone(),
            run,
            runs: Arc::clone(&self.runs),
        };
        let backend = Arc::clone(&self.backend);
        thread::Builder::new()
            .name("note-chat".to_owned())
            .spawn(move || {
                let end = backend.answer(&offer.target, messages, &place.run);
                place.run.finish(end);
                place.linger();
            })
            // A failed spawn drops the closure and with it the run's place.
            .map_err(|_| Refusal::Busy)?;
        Ok(id)
    }

    fn run(&self, id: &str) -> Result<Arc<Run>, Refusal> {
        lock(&self.runs).get(id).cloned().ok_or(Refusal::UnknownRun)
    }

    /// See [`Run::next`]; `None` when the client left.
    pub fn next(
        &self,
        id: &str,
        cursor: u64,
        until: Instant,
        alive: &mut dyn FnMut() -> bool,
    ) -> Result<Option<Piece>, Refusal> {
        self.run(id)?
            .next(cursor, until, alive)
            .map_err(|()| Refusal::Cursor)
    }

    /// Ends the run; one that is over already stays as it ended.
    pub fn cancel(&self, id: &str) -> Result<(), Refusal> {
        self.run(id)?.cancel();
        Ok(())
    }

    /// Hangar quits: no new run, every running one is cancelled, and their connections and
    /// processes get [`STOP_TIME`] to go.
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        let runs: Vec<Arc<Run>> = lock(&self.runs).values().cloned().collect();
        for run in &runs {
            run.cancel();
        }
        let until = Instant::now() + STOP_TIME;
        while runs.iter().any(|run| run.active()) && Instant::now() < until {
            thread::sleep(Duration::from_millis(10));
        }
    }
}

/// A run's place in the list. Gone with its thread, also after a panic, so no run stays "active"
/// for good.
struct Seat {
    id: String,
    run: Arc<Run>,
    runs: Runs,
}

impl Seat {
    /// Keeps the finished run until nobody asked for it for [`Limits::idle`].
    fn linger(&self) {
        let mut state = lock(&self.run.state);
        while !self.run.idle(&state) {
            state = self
                .run
                .changed
                .wait_timeout(state, TICK.min(self.run.limits.idle))
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
    }
}

impl Drop for Seat {
    fn drop(&mut self) {
        self.run.finish(End::Failed(Failure::Provider));
        lock(&self.runs).remove(&self.id);
    }
}

/// Counts one more start with a cloud model at `now`, or says when to ask again. A refused one does
/// not count.
fn count_cloud_start(recent: &mut VecDeque<Instant>, now: Instant) -> Result<(), Refusal> {
    let age = |at: &Instant| now.saturating_duration_since(*at);
    while recent.front().is_some_and(|at| age(at) >= CLOUD_WINDOW) {
        recent.pop_front();
    }
    if recent.len() >= CLOUD_STARTS {
        let left = CLOUD_WINDOW.saturating_sub(recent.front().map_or(Duration::ZERO, age));
        let ms = u64::try_from(left.as_millis()).unwrap_or(MAX_RETRY_MS);
        return Err(Refusal::Later(ms.clamp(1, MAX_RETRY_MS)));
    }
    recent.push_back(now);
    Ok(())
}

/// 16 random bytes as 32 lowercase hex digits: nobody guesses another client's run.
fn new_run_id() -> Option<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).ok()?;
    Some(crate::hangar_note_channel::hex(&bytes))
}

#[cfg(test)]
pub(crate) mod tests;
