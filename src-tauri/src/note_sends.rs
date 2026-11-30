//! Texts Hangar Note sends into a session over Hangar's own local channel (`send`, ADR 0035).
//!
//! A send **never** reaches the terminal by itself: it becomes a waiting card below the session's
//! row, which the person pastes with one click (without Enter) or discards, like a message from a
//! partner project (`partner_inbox.rs`). Any program of the same user can read the channel's
//! `endpoint.json`, so a direct paste would bypass Hangar's rule of no input without a click.
//!
//! - At most [`MAX_PER_SESSION`] cards wait per session and [`MAX_WAITING`] in all; beyond, a send
//!   is refused (`queue-full`), never pushed out. More than [`MAX_SENDS_PER_MINUTE`] sends within
//!   [`RATE_WINDOW`] that reached the queue (accepted or `queue-full`) refuse the next as `busy`.
//! - Cards live in memory only: session ids start anew with every run of Hangar, and Hangar Note
//!   learns from a new `instance` and the event log's `reset` that the old ones are gone.
//! - Every paste or discard is an event `send-settled` with the card's id and outcome, and every
//!   change of what `sessions` answers an event `sessions-changed` (no data), read through
//!   `events` as a long poll ([`EventLog`]).
//! - The window tells which session is active and what each is doing ([`SessionView`]); the
//!   channel names those states, never a screen's content.
//!
//! The text is never logged. The service ([`NoteSends`]) wakes waiting long polls on every event
//! and tells the window through `changed` (a signal without payload).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::lock;
use crate::session::SessionId;
use crate::team_share::SessionState;

/// Cards that wait at one session.
pub const MAX_PER_SESSION: usize = 5;
/// Cards that wait in all.
pub const MAX_WAITING: usize = 20;
/// Accepted sends within [`RATE_WINDOW`]; one more is `busy`.
pub const MAX_SENDS_PER_MINUTE: usize = 10;
pub const RATE_WINDOW: Duration = Duration::from_secs(60);
/// Events the log keeps; a cursor older than the oldest kept one gets `reset`.
pub const MAX_EVENTS: usize = 256;

/// One text waiting for the person's click.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSend {
    pub id: u64,
    /// The session whose row shows the card.
    pub session: SessionId,
    /// Where the text came from, by the title rule (`notes::validate_title`), for the card's head.
    pub source: Option<String>,
    /// Cleaned (`partners::clean_message`), pasted exactly so.
    pub text: String,
    /// Unix time in milliseconds when it arrived.
    pub at: i64,
}

/// How a card ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Pasted,
    Discarded,
}

/// One event of `events`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Event {
    /// What `sessions` answers changed; read it again.
    SessionsChanged,
    /// A card was pasted or discarded.
    SendSettled { id: u64, outcome: Outcome },
    /// Some team state of the shared notes changed (ADR 0036): read `team/status` again. It names
    /// no folder, team or vault.
    TeamChanged,
}

/// Signal to the main window that the waiting cards changed; no payload, since any window may
/// listen and the cards hold texts. The main window reads them with `note_sends`.
pub const EVENT: &str = "note-sends-changed";

/// Why the window's action on a card did nothing.
#[derive(Debug, thiserror::Error)]
pub enum NoteSendError {
    /// Pasted, discarded, or its session ended meanwhile.
    #[error("[note_send_gone] The text from Hangar Note no longer waits")]
    Gone,
    #[error("{0}")]
    Store(#[from] crate::main_store::MainStoreError),
}

impl Serialize for NoteSendError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// Why a send waits nowhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// [`MAX_PER_SESSION`] or [`MAX_WAITING`] cards wait already.
    QueueFull,
    /// More than [`MAX_SENDS_PER_MINUTE`] sends within [`RATE_WINDOW`].
    Busy,
}

/// The waiting cards, oldest first.
#[derive(Debug, Default)]
pub struct Queue {
    next_id: u64,
    sends: Vec<NoteSend>,
}

impl Queue {
    pub fn sends(&self) -> &[NoteSend] {
        &self.sends
    }

    pub fn get(&self, id: u64) -> Option<&NoteSend> {
        self.sends.iter().find(|send| send.id == id)
    }

    pub fn waiting_at(&self, session: SessionId) -> usize {
        self.sends
            .iter()
            .filter(|send| send.session == session)
            .count()
    }

    /// Adds a card; refused once [`MAX_PER_SESSION`] wait at `session` or [`MAX_WAITING`] in all.
    pub fn push(
        &mut self,
        session: SessionId,
        source: Option<String>,
        text: String,
        at: i64,
    ) -> Result<u64, Refusal> {
        if self.waiting_at(session) >= MAX_PER_SESSION || self.sends.len() >= MAX_WAITING {
            return Err(Refusal::QueueFull);
        }
        self.next_id = self.next_id.saturating_add(1);
        self.sends.push(NoteSend {
            id: self.next_id,
            session,
            source,
            text,
            at,
        });
        Ok(self.next_id)
    }

    pub fn remove(&mut self, id: u64) -> Option<NoteSend> {
        let at = self.sends.iter().position(|send| send.id == id)?;
        Some(self.sends.remove(at))
    }

    /// Takes out the cards whose session `keep` refuses.
    pub fn drain_unless(&mut self, keep: impl Fn(SessionId) -> bool) -> Vec<NoteSend> {
        let (kept, gone) = std::mem::take(&mut self.sends)
            .into_iter()
            .partition(|send| keep(send.session));
        self.sends = kept;
        gone
    }
}

/// The accepted sends of the last [`RATE_WINDOW`].
#[derive(Debug, Default)]
pub struct RateLimit {
    recent: VecDeque<Instant>,
}

impl RateLimit {
    /// Whether one more send may go at `now`; it counts only when it may, so refused sends never
    /// stretch the wait.
    pub fn admit(&mut self, now: Instant) -> bool {
        while self
            .recent
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= RATE_WINDOW)
        {
            self.recent.pop_front();
        }
        if self.recent.len() >= MAX_SENDS_PER_MINUTE {
            return false;
        }
        self.recent.push_back(now);
        true
    }
}

/// What a cursor gets from the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Since {
    /// The events after the cursor (none yet, possibly) and the cursor after them.
    Events { events: Vec<Event>, cursor: String },
    /// The cursor is of another run, older than what the log keeps, or not one of this log's:
    /// drop it and read `sessions` again.
    Reset,
}

/// The events of this run, numbered. A cursor `<instance>-<n>` has seen every event before
/// number `n`; it names the run, so a cursor of an earlier run of Hangar always gets
/// [`Since::Reset`]. Printable ASCII only, as Hangar Note's cursors are checked.
#[derive(Debug)]
pub struct EventLog {
    instance: String,
    /// The number the next event gets.
    next: u64,
    /// The newest [`MAX_EVENTS`] events with their numbers, oldest first.
    events: VecDeque<(u64, Event)>,
}

impl EventLog {
    pub fn new(instance: String) -> Self {
        Self {
            instance,
            next: 0,
            events: VecDeque::new(),
        }
    }

    pub fn push(&mut self, event: Event) {
        if self.events.len() >= MAX_EVENTS {
            self.events.pop_front();
        }
        self.events.push_back((self.next, event));
        self.next = self.next.saturating_add(1);
    }

    /// The cursor that has seen everything so far.
    pub fn cursor(&self) -> String {
        format!("{}-{}", self.instance, self.next)
    }

    /// The events `cursor` has not seen. `None` (the first poll) starts now, with no events.
    pub fn since(&self, cursor: Option<&str>) -> Since {
        let Some(cursor) = cursor else {
            return Since::Events {
                events: Vec::new(),
                cursor: self.cursor(),
            };
        };
        let seen = cursor
            .strip_prefix(self.instance.as_str())
            .and_then(|rest| rest.strip_prefix('-'))
            .filter(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|digits| digits.parse::<u64>().ok());
        let Some(seen) = seen else {
            return Since::Reset;
        };
        let oldest = self.events.front().map_or(self.next, |(number, _)| *number);
        if seen > self.next || seen < oldest {
            return Since::Reset;
        }
        Since::Events {
            events: self
                .events
                .iter()
                .filter(|(number, _)| *number >= seen)
                .map(|(_, event)| *event)
                .collect(),
            cursor: self.cursor(),
        }
    }
}

/// What the window says about its sessions: what each is doing (its attention logic, as for the
/// team's presence) and which one is in front.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionView {
    pub states: HashMap<SessionId, SessionState>,
    pub active: Option<SessionId>,
}

struct State {
    queue: Queue,
    rate: RateLimit,
    log: EventLog,
    view: SessionView,
    /// The fingerprint of the last `sessions` answer seen ([`NoteSends::observe`]).
    sessions_seen: Option<u64>,
    /// The fingerprint of the team state last seen ([`NoteSends::observe_team`]).
    team_seen: Option<u64>,
    stopped: bool,
}

struct Inner {
    state: Mutex<State>,
    /// Signalled on every event and when the view changed, so waiting long polls look again.
    wake: Condvar,
    changed: Box<dyn Fn() + Send + Sync>,
}

/// The waiting cards and the event log of one run of Hangar; clones share them.
#[derive(Clone)]
pub struct NoteSends {
    inner: Arc<Inner>,
}

impl NoteSends {
    /// `instance`: this run's 16 hex digits; `changed`: tells the window that the cards changed.
    pub fn new(instance: String, changed: impl Fn() + Send + Sync + 'static) -> Self {
        Self {
            inner: Arc::new(Inner {
                state: Mutex::new(State {
                    queue: Queue::default(),
                    rate: RateLimit::default(),
                    log: EventLog::new(instance),
                    view: SessionView::default(),
                    sessions_seen: None,
                    team_seen: None,
                    stopped: false,
                }),
                wake: Condvar::new(),
                changed: Box::new(changed),
            }),
        }
    }

    /// A card for `session` with an already cleaned text and checked source; its id. The rate is
    /// checked first, so a client that keeps trying a full queue is slowed down as well.
    pub fn accept(
        &self,
        session: SessionId,
        source: Option<String>,
        text: String,
        at: i64,
        now: Instant,
    ) -> Result<u64, Refusal> {
        let mut state = lock(&self.inner.state);
        if !state.rate.admit(now) {
            return Err(Refusal::Busy);
        }
        let id = state.queue.push(session, source, text, at)?;
        drop(state);
        (self.inner.changed)();
        Ok(id)
    }

    /// The waiting cards, oldest first.
    pub fn list(&self) -> Vec<NoteSend> {
        lock(&self.inner.state).queue.sends().to_vec()
    }

    /// The text of card `id` to paste into `session`; `None` when the card is gone or waits at
    /// another session. The card keeps waiting until [`Self::settle`].
    pub fn text_for(&self, id: u64, session: SessionId) -> Option<String> {
        lock(&self.inner.state)
            .queue
            .get(id)
            .filter(|send| send.session == session)
            .map(|send| send.text.clone())
    }

    /// Card `id` was pasted or discarded: it goes with its text, and `send-settled` follows.
    pub fn settle(&self, id: u64, outcome: Outcome) -> Option<NoteSend> {
        let mut state = lock(&self.inner.state);
        let send = state.queue.remove(id)?;
        state.log.push(Event::SendSettled { id, outcome });
        drop(state);
        self.inner.wake.notify_all();
        (self.inner.changed)();
        Some(send)
    }

    /// Discards the cards of sessions `running` refuses (ended, closed); each gets
    /// `send-settled` with `discarded`, since nobody can paste it any more.
    pub fn discard_unless(&self, running: impl Fn(SessionId) -> bool) {
        let mut state = lock(&self.inner.state);
        let gone = state.queue.drain_unless(running);
        if gone.is_empty() {
            return;
        }
        for send in &gone {
            state.log.push(Event::SendSettled {
                id: send.id,
                outcome: Outcome::Discarded,
            });
        }
        drop(state);
        self.inner.wake.notify_all();
        (self.inner.changed)();
    }

    /// The window's view of its sessions; waiting long polls look again at once.
    pub fn set_view(&self, view: SessionView) {
        let mut state = lock(&self.inner.state);
        if state.view == view {
            return;
        }
        state.view = view;
        drop(state);
        self.inner.wake.notify_all();
    }

    pub fn view(&self) -> SessionView {
        lock(&self.inner.state).view.clone()
    }

    /// The fingerprint of what `sessions` answers now; a change since the last one seen is an
    /// event `sessions-changed`. The first one seen is only remembered.
    pub fn observe(&self, fingerprint: u64) {
        let mut state = lock(&self.inner.state);
        let before = state.sessions_seen.replace(fingerprint);
        if before.is_some_and(|before| before != fingerprint) {
            state.log.push(Event::SessionsChanged);
            drop(state);
            self.inner.wake.notify_all();
        }
    }

    /// The fingerprint of the team state now; a change since the last one seen is an event
    /// `team-changed`. The first one seen is only remembered.
    pub fn observe_team(&self, fingerprint: u64) {
        let mut state = lock(&self.inner.state);
        let before = state.team_seen.replace(fingerprint);
        if before.is_some_and(|before| before != fingerprint) {
            state.log.push(Event::TeamChanged);
            drop(state);
            self.inner.wake.notify_all();
        }
    }

    /// The events after `cursor`, waiting until `until` for one when there is none yet. Every
    /// `tick` (at the latest) `between` runs without the lock held: it looks at the sessions
    /// ([`Self::observe`]) and says whether to go on waiting (`false`: the client left). `None`
    /// when it left. Ends at once, with what there is, once the channel stops.
    ///
    /// Without a cursor the wait starts at the head of the log as it is now, when the poll is
    /// accepted, and then behaves exactly like a wait with that cursor. Asking the log with `None`
    /// on every look instead would always answer "nothing, cursor at the head": an event logged
    /// during the wait would neither end it nor be returned, and the cursor returned would
    /// already lie after it, so the event was lost (ADR 0035, "events").
    pub fn wait(
        &self,
        cursor: Option<&str>,
        until: Instant,
        tick: Duration,
        between: &mut dyn FnMut() -> bool,
    ) -> Option<Since> {
        let start;
        let cursor = match cursor {
            Some(cursor) => cursor,
            None => {
                start = lock(&self.inner.state).log.cursor();
                start.as_str()
            }
        };
        loop {
            if !between() {
                return None;
            }
            let state = lock(&self.inner.state);
            let since = state.log.since(Some(cursor));
            let now = Instant::now();
            let found = !matches!(&since, Since::Events { events, .. } if events.is_empty());
            if found || state.stopped || now >= until {
                return Some(since);
            }
            let left = until.saturating_duration_since(now).min(tick);
            drop(
                self.inner
                    .wake
                    .wait_timeout(state, left)
                    .unwrap_or_else(PoisonError::into_inner),
            );
        }
    }

    /// The channel stops: waiting long polls answer at once.
    pub fn stop(&self) {
        lock(&self.inner.state).stopped = true;
        self.inner.wake.notify_all();
    }

    /// The events after `cursor` without waiting.
    pub fn since(&self, cursor: Option<&str>) -> Since {
        lock(&self.inner.state).log.since(cursor)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const INSTANCE: &str = "0123456789abcdef";

    fn sends() -> (NoteSends, Arc<AtomicUsize>) {
        let changes = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&changes);
        let service = NoteSends::new(INSTANCE.to_owned(), move || {
            counted.fetch_add(1, Ordering::SeqCst);
        });
        (service, changes)
    }

    #[test]
    fn five_cards_wait_per_session_and_twenty_in_all() {
        let mut queue = Queue::default();
        for _ in 0..MAX_PER_SESSION {
            queue.push(1, None, "x".into(), 0).unwrap();
        }
        assert_eq!(queue.push(1, None, "x".into(), 0), Err(Refusal::QueueFull));
        for session in 2..=4 {
            for _ in 0..MAX_PER_SESSION {
                queue.push(session, None, "x".into(), 0).unwrap();
            }
        }
        assert_eq!(queue.sends().len(), MAX_WAITING);
        assert_eq!(queue.push(9, None, "x".into(), 0), Err(Refusal::QueueFull));
        let first = queue.sends()[0].id;
        assert_eq!(queue.remove(first).unwrap().session, 1);
        assert!(queue.remove(first).is_none());
        assert!(queue.push(9, None, "x".into(), 0).is_ok());
    }

    #[test]
    fn ids_never_repeat() {
        let mut queue = Queue::default();
        let one = queue.push(1, None, "a".into(), 0).unwrap();
        queue.remove(one);
        let two = queue.push(1, None, "b".into(), 0).unwrap();
        assert!(two > one);
    }

    #[test]
    fn more_than_ten_sends_a_minute_are_refused_and_refusals_do_not_count() {
        let mut rate = RateLimit::default();
        let start = Instant::now();
        for second in 0..MAX_SENDS_PER_MINUTE {
            assert!(rate.admit(start + Duration::from_secs(second as u64)));
        }
        // Refused ones within the minute do not push the end of the wait out.
        for _ in 0..50 {
            assert!(!rate.admit(start + Duration::from_secs(30)));
        }
        assert!(!rate.admit(start + Duration::from_millis(59_999)));
        // A minute after the first, one more may go.
        assert!(rate.admit(start + RATE_WINDOW));
        assert!(!rate.admit(start + RATE_WINDOW));
    }

    #[test]
    fn the_first_poll_starts_now_and_later_ones_get_what_they_missed() {
        let mut log = EventLog::new(INSTANCE.to_owned());
        log.push(Event::SessionsChanged);
        let Since::Events { events, cursor } = log.since(None) else {
            panic!("reset");
        };
        assert!(events.is_empty());
        assert_eq!(cursor, format!("{INSTANCE}-1"));
        log.push(Event::SendSettled {
            id: 4,
            outcome: Outcome::Pasted,
        });
        log.push(Event::SessionsChanged);
        assert_eq!(
            log.since(Some(&cursor)),
            Since::Events {
                events: vec![
                    Event::SendSettled {
                        id: 4,
                        outcome: Outcome::Pasted
                    },
                    Event::SessionsChanged
                ],
                cursor: format!("{INSTANCE}-3"),
            }
        );
        assert_eq!(
            log.since(Some(&format!("{INSTANCE}-3"))),
            Since::Events {
                events: Vec::new(),
                cursor: format!("{INSTANCE}-3")
            }
        );
    }

    #[test]
    fn a_cursor_of_another_run_or_one_too_old_is_reset() {
        let mut log = EventLog::new(INSTANCE.to_owned());
        log.push(Event::SessionsChanged);
        for cursor in [
            "fedcba9876543210-0",
            INSTANCE,
            &format!("{INSTANCE}-"),
            &format!("{INSTANCE}-+1"),
            &format!("{INSTANCE}-2"),
            &format!("{INSTANCE}-99999999999999999999999"),
            "",
        ] {
            assert_eq!(log.since(Some(cursor)), Since::Reset, "{cursor}");
        }
        for _ in 0..MAX_EVENTS + 5 {
            log.push(Event::SessionsChanged);
        }
        // Events before the oldest kept one are lost: reset rather than a silent gap.
        assert_eq!(log.since(Some(&format!("{INSTANCE}-1"))), Since::Reset);
        assert!(matches!(
            log.since(Some(&format!("{INSTANCE}-10"))),
            Since::Events { .. }
        ));
    }

    #[test]
    fn events_serialize_as_the_contract_names_them() {
        assert_eq!(
            serde_json::to_value(Event::SessionsChanged).unwrap(),
            serde_json::json!({ "kind": "sessions-changed" })
        );
        assert_eq!(
            serde_json::to_value(Event::SendSettled {
                id: 7,
                outcome: Outcome::Discarded
            })
            .unwrap(),
            serde_json::json!({ "kind": "send-settled", "id": 7, "outcome": "discarded" })
        );
    }

    #[test]
    fn settling_a_card_tells_the_log_and_the_window() {
        let (service, changes) = sends();
        let now = Instant::now();
        let id = service
            .accept(3, Some("Daily".into()), "text".into(), 1, now)
            .unwrap();
        assert_eq!(changes.load(Ordering::SeqCst), 1);
        assert_eq!(service.text_for(id, 3).as_deref(), Some("text"));
        // Only at its own session.
        assert_eq!(service.text_for(id, 4), None);
        let start = service.since(None);
        let Since::Events { cursor, .. } = start else {
            panic!("reset");
        };
        assert_eq!(service.settle(id, Outcome::Pasted).unwrap().text, "text");
        assert!(service.settle(id, Outcome::Pasted).is_none());
        assert_eq!(changes.load(Ordering::SeqCst), 2);
        assert_eq!(
            service.since(Some(&cursor)),
            Since::Events {
                events: vec![Event::SendSettled {
                    id,
                    outcome: Outcome::Pasted
                }],
                cursor: format!("{INSTANCE}-1")
            }
        );
    }

    #[test]
    fn cards_of_ended_sessions_are_discarded_and_said_so() {
        let (service, _) = sends();
        let now = Instant::now();
        let kept = service.accept(1, None, "a".into(), 0, now).unwrap();
        let gone = service.accept(2, None, "b".into(), 0, now).unwrap();
        service.discard_unless(|session| session == 1);
        assert_eq!(
            service
                .list()
                .iter()
                .map(|send| send.id)
                .collect::<Vec<_>>(),
            [kept]
        );
        let Since::Events { events, .. } = service.since(Some(&format!("{INSTANCE}-0"))) else {
            panic!("reset");
        };
        assert_eq!(
            events,
            [Event::SendSettled {
                id: gone,
                outcome: Outcome::Discarded
            }]
        );
    }

    #[test]
    fn a_changed_session_list_is_one_event_and_the_first_look_is_none() {
        let (service, _) = sends();
        service.observe(1);
        service.observe(1);
        assert_eq!(
            service.since(Some(&format!("{INSTANCE}-0"))),
            Since::Events {
                events: Vec::new(),
                cursor: format!("{INSTANCE}-0")
            }
        );
        service.observe(2);
        service.observe(2);
        let Since::Events { events, .. } = service.since(Some(&format!("{INSTANCE}-0"))) else {
            panic!("reset");
        };
        assert_eq!(events, [Event::SessionsChanged]);
    }

    #[test]
    fn a_wait_ends_with_the_first_event_or_at_its_time() {
        let (service, _) = sends();
        let Since::Events { cursor, .. } = service.since(None) else {
            panic!("reset");
        };
        // Nothing happens: the wait ends at its time with no events.
        let started = Instant::now();
        let quiet = service.wait(
            Some(&cursor),
            started + Duration::from_millis(150),
            Duration::from_millis(20),
            &mut || true,
        );
        assert!(started.elapsed() >= Duration::from_millis(150));
        assert!(matches!(quiet, Some(Since::Events { events, .. }) if events.is_empty()));
        // An event from another thread ends it early.
        let settler = service.clone();
        let id = service.accept(1, None, "a".into(), 0, started).unwrap();
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            settler.settle(id, Outcome::Discarded);
        });
        let started = Instant::now();
        let woken = service.wait(
            Some(&cursor),
            started + Duration::from_secs(10),
            Duration::from_secs(5),
            &mut || true,
        );
        thread.join().unwrap();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(matches!(woken, Some(Since::Events { events, .. }) if events.len() == 1));
        // A client that left ends it without an answer.
        assert_eq!(
            service.wait(
                Some(&cursor),
                Instant::now() + Duration::from_secs(10),
                Duration::from_millis(10),
                &mut || false
            ),
            None
        );
        // A stopped channel answers at once.
        let Since::Events { cursor, .. } = service.since(None) else {
            panic!("reset");
        };
        service.stop();
        let started = Instant::now();
        assert!(service
            .wait(
                Some(&cursor),
                started + Duration::from_secs(10),
                Duration::from_secs(5),
                &mut || true
            )
            .is_some());
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    /// What a wait delivered plus what its cursor still gets at once: an event logged during the
    /// wait is in one of the two, never lost between them.
    fn delivered_and_after(service: &NoteSends, cursor: Option<&str>, change: &dyn Fn()) -> usize {
        let mut looks = 0;
        let started = Instant::now();
        let answer = service.wait(
            cursor,
            started + Duration::from_millis(300),
            Duration::from_millis(10),
            &mut || {
                looks += 1;
                // The change comes on the third look, well after the wait was accepted.
                if looks == 3 {
                    change();
                }
                true
            },
        );
        let Some(Since::Events { events, cursor }) = answer else {
            panic!("no events: {answer:?}");
        };
        let Since::Events { events: after, .. } = service.since(Some(&cursor)) else {
            panic!("reset");
        };
        assert!(after.is_empty() || events.is_empty(), "delivered twice");
        events.len() + after.len()
    }

    /// A cursorless wait starts at the head of the log when it is accepted and behaves like a
    /// wait with that cursor: a change during it is delivered, never skipped by its cursor.
    #[test]
    fn a_change_during_a_wait_is_never_skipped() {
        for team in [false, true] {
            let (service, _) = sends();
            let observe = |fingerprint| {
                if team {
                    service.observe_team(fingerprint);
                } else {
                    service.observe(fingerprint);
                }
            };
            observe(1);
            let mut fingerprint = 1;
            let mut change = || {
                fingerprint += 1;
                let next = fingerprint;
                move || observe(next)
            };
            let first = change();
            assert_eq!(
                delivered_and_after(&service, None, &first),
                1,
                "team {team}"
            );
            let Since::Events { cursor, .. } = service.since(None) else {
                panic!("reset");
            };
            let second = change();
            assert_eq!(
                delivered_and_after(&service, Some(&cursor), &second),
                1,
                "team {team}"
            );
        }
    }

    #[test]
    fn the_view_wakes_waiting_polls_only_when_it_changed() {
        let (service, _) = sends();
        let view = SessionView {
            states: HashMap::from([(1, SessionState::Working)]),
            active: Some(1),
        };
        service.set_view(view.clone());
        assert_eq!(service.view(), view);
        service.set_view(view.clone());
        assert_eq!(service.view(), view);
    }
}
