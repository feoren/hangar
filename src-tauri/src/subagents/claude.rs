//! Sub-agents of Claude Code (measured with 2.1.319, docs/wiki/pages/sources/subagent-transcripts.md):
//!
//! ```text
//! <config>/projects/<encoded cwd>/<session uuid>.jsonl            main transcript
//! <config>/projects/<encoded cwd>/<session uuid>/subagents/
//!     agent-<agentId>.jsonl       records of one sub-agent, appended while it runs
//!     agent-<agentId>.meta.json   agentType, description, spawnDepth, finished
//! ```
//!
//! `<config>` is `CLAUDE_CONFIG_DIR` or `~/.claude`. The project folder is found by looking for
//! the session's transcript, not computed: how Claude encodes long paths is unverified.
//!
//! Privacy: for the snapshot only a whitelist leaves this module ([`SubAgent`]). User records
//! (prompts, tool results) and every other record type are never parsed for it; of assistant
//! records only the text blocks, the tool names, the token counts of `usage` and, with excerpts,
//! the short target of the newest tool call ([`claude_log::activity`]) are read. The log of the
//! one focused sub-agent ([`SubAgentSource::poll_log`]) is parsed by [`claude_log`], which
//! applies the same excerpt setting and masking.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::de::{DeserializeOwned, IgnoredAny};
use serde::Deserialize;
use serde_json::Value;

use super::claude_log::{self, LogParser};
pub use super::is_agent_id;
use super::redact::{redact, strip_controls};
use super::tail::{first_line, open_shared, Tail, MAX_LINE, MAX_READ};
use super::{
    AgentStatus, LogBatch, LogEntry, Snapshot, SubAgent, SubAgentSource, Target, MAX_LOG_BATCH,
    MAX_LOG_RESET,
};

/// Variable that moves Claude's config folder; read from the profile's `env` first.
pub const CONFIG_DIR_VAR: &str = "CLAUDE_CONFIG_DIR";
/// No writes for this long and not finished: shown as stale (crashed, cancelled or waiting).
pub const STALE_AFTER: Duration = Duration::from_secs(60);
/// While the transcript is not found yet (it appears with the first prompt), the search is
/// repeated after this delay, doubled after every miss up to [`MAX_LOCATE_DELAY`]: 2, 4, 8, 16,
/// 30, 30, ... seconds.
pub const LOCATE_INTERVAL: Duration = Duration::from_secs(2);
pub const MAX_LOCATE_DELAY: Duration = Duration::from_secs(30);
pub const MAX_EXCERPT_CHARS: usize = 400;
const MAX_DESCRIPTION_CHARS: usize = 200;
const MAX_TYPE_CHARS: usize = 64;
const MAX_TOOL_CHARS: usize = 64;
const MAX_META_BYTES: u64 = 64 * 1024;
/// Bounds the work per poll for a session that spawned very many sub-agents; the newest win.
pub const MAX_AGENTS: usize = 256;
/// Bounds the search through the project folders.
const MAX_PROJECT_DIRS: usize = 10_000;

/// `CLAUDE_CONFIG_DIR` from the profile, else from Hangar's environment (the child inherits it),
/// else `~/.claude`. A relative value is taken relative to the session's folder, as the child
/// would resolve it.
pub fn config_dir(target: &Target) -> PathBuf {
    let value = target
        .env
        .get(CONFIG_DIR_VAR)
        .map(PathBuf::from)
        .or_else(|| std::env::var_os(CONFIG_DIR_VAR).map(PathBuf::from))
        .filter(|path| !path.as_os_str().is_empty());
    match value {
        Some(path) if path.is_absolute() => path,
        Some(path) => target.cwd.join(path),
        None => target.home.join(".claude"),
    }
}

/// Claude's folder name for a working folder: every character that is not an ASCII letter or
/// digit becomes `-` (measured: `E:\a\b` gives `E--a-b`).
pub fn encode_project(cwd: &Path) -> String {
    cwd.to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

fn agent_id_of(file_name: &str) -> Option<(&str, FileKind)> {
    let rest = file_name.strip_prefix("agent-")?;
    let (id, kind) = if let Some(id) = rest.strip_suffix(".meta.json") {
        (id, FileKind::Meta)
    } else {
        (rest.strip_suffix(".jsonl")?, FileKind::Transcript)
    };
    is_agent_id(id).then_some((id, kind))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FileKind {
    Transcript,
    Meta,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Meta {
    agent_type: Option<String>,
    description: Option<String>,
    spawn_depth: Option<u32>,
    finished: Option<bool>,
}

/// Size and modification time; a change means the file must be read again.
pub(crate) type Stamp = (u64, Option<SystemTime>);

/// The [`Stamp`] of the file at `path` (following links), `None` when it cannot be read.
pub(crate) fn stamp_of(path: &Path) -> Option<Stamp> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.len(), meta.modified().ok()))
}

/// Read rounds of the first batch of a focus: enough for a history of `initial` bytes in steps
/// of [`MAX_READ`], plus one for what was appended meanwhile.
fn log_rounds(initial: u64) -> u64 {
    initial / MAX_READ + 1
}

#[derive(Debug, Default)]
struct AgentState {
    tail: Tail,
    meta: Meta,
    meta_stamp: Option<Stamp>,
    /// Stamp of the last successful transcript read; see [`ClaudeSource::update_agent`].
    transcript_stamp: Option<Stamp>,
    started_at: Option<SystemTime>,
    last_activity: Option<SystemTime>,
    tool: Option<String>,
    target: Option<String>,
    note: Option<String>,
    tokens: Option<u64>,
    excerpt: Option<String>,
}

/// The log reads the whole transcript from its start, like Claude Code shows a sub-agent's
/// history; only beyond this size is the start left out (marked by a gap, the task stays).
/// Measured transcripts reach 12 MB, mostly records the log skips without parsing. Every poll
/// after the first reads only what was appended.
pub const LOG_INITIAL_TAIL: u64 = 64 * 1024 * 1024;

/// The log of the focused sub-agent: its own read position, apart from the snapshot's.
struct FocusLog {
    id: String,
    tail: Tail,
    /// Counts the tool calls of the current [`Tail::generation`].
    parser: LogParser,
    /// [`Tail::generation`] of the last batch sent; another one means a reset.
    sent: Option<u32>,
}

pub struct ClaudeSource {
    projects: PathBuf,
    session: String,
    cwd: PathBuf,
    /// `<project>/<session>/subagents`, once the project folder is found.
    subagents: Option<PathBuf>,
    /// The projects folder after resolving links, for the containment check on every poll.
    root: Option<PathBuf>,
    next_locate: Option<Instant>,
    locate_delay: Duration,
    /// Modification time of the projects folder at the last full search (outer `None`: none yet).
    /// A new project folder changes it; until then only the guessed folder is checked.
    scanned: Option<Option<SystemTime>>,
    /// `false`: assistant text is never read, `excerpt` stays `null`.
    excerpts: bool,
    /// `false` ([`Self::counting`]): transcripts are never opened, only listed; the status needs
    /// no more than their times and the meta files.
    details: bool,
    agents: BTreeMap<String, AgentState>,
    focus: Option<FocusLog>,
    /// [`LOG_INITIAL_TAIL`]; smaller in tests.
    log_initial: u64,
}

impl ClaudeSource {
    /// `target.session` must already be a validated UUID ([`crate::cli_session::validate`]).
    pub fn new(target: &Target, excerpts: bool) -> Self {
        Self {
            projects: config_dir(target).join("projects"),
            session: target.session.clone(),
            cwd: target.cwd.clone(),
            subagents: None,
            root: None,
            next_locate: None,
            locate_delay: LOCATE_INTERVAL,
            scanned: None,
            excerpts,
            details: true,
            agents: BTreeMap::new(),
            focus: None,
            log_initial: LOG_INITIAL_TAIL,
        }
    }

    /// A source only for [`SubAgentSource::running`], the count on a session's sidebar row: it
    /// lists the sub-agent folder, reads the small meta files and asks an unfinished transcript
    /// for its time, but never reads one, so counting every session costs a directory listing
    /// per session and poll plus one open per unfinished sub-agent.
    pub fn counting(target: &Target) -> Self {
        Self {
            details: false,
            ..Self::new(target, false)
        }
    }

    fn log_parser(&self) -> LogParser {
        LogParser::new(self.excerpts, Some(&self.cwd))
    }

    /// The project folder that holds this session, searched first under the encoded working
    /// folder, then (with `full`) in every project folder. Only real folders inside `projects`
    /// count; symbolic links and junctions are skipped, so nothing outside the projects folder is
    /// ever read.
    fn locate(&self, full: bool) -> Option<PathBuf> {
        let root = fs::canonicalize(&self.projects).ok()?;
        let holds_session = |dir: &Path| {
            is_real_dir(dir)
                && (is_real_file(&dir.join(format!("{}.jsonl", self.session)))
                    || is_real_dir(&dir.join(&self.session)))
        };
        let inside = |dir: PathBuf| {
            fs::canonicalize(&dir)
                .ok()
                .filter(|real| real.starts_with(&root) && real != &root)
                .map(|_| dir)
        };
        let guess = self.projects.join(encode_project(&self.cwd));
        if holds_session(&guess) {
            return inside(guess);
        }
        if !full {
            return None;
        }
        fs::read_dir(&self.projects)
            .ok()?
            .take(MAX_PROJECT_DIRS)
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
            .map(|entry| entry.path())
            .find(|dir| holds_session(dir))
            .and_then(inside)
    }

    fn subagents_dir(&mut self, now: Instant) -> Option<PathBuf> {
        if self.subagents.is_none() && self.next_locate.is_none_or(|at| now >= at) {
            // A transcript in an already existing, not guessed project folder (a working folder
            // Claude encodes differently) changes no mtime of the projects folder; the full search
            // at the longest delay still finds it.
            let mtime = fs::metadata(&self.projects).and_then(|m| m.modified()).ok();
            let full = self.scanned != Some(mtime) || self.locate_delay >= MAX_LOCATE_DELAY;
            if full {
                self.scanned = Some(mtime);
            }
            self.subagents = self
                .locate(full)
                .map(|project| project.join(&self.session).join("subagents"));
            self.root = fs::canonicalize(&self.projects).ok();
            if self.subagents.is_none() {
                self.next_locate = Some(now + self.locate_delay);
                self.locate_delay = (self.locate_delay * 2).min(MAX_LOCATE_DELAY);
            }
        }
        self.subagents.clone()
    }

    /// The session's main transcript `<project>/<session>.jsonl`, found by the same search and
    /// backoff as the sub-agent folder (`crate::context_usage` reads its token counts). Only a
    /// regular file in a project folder inside the projects folder counts, never a link.
    pub fn main_transcript(&mut self) -> Option<PathBuf> {
        let subagents = self.subagents_dir(Instant::now())?;
        let project = subagents.parent()?.parent()?;
        let path = project.join(format!("{}.jsonl", self.session));
        let root = self.root.as_ref()?;
        let inside = fs::canonicalize(project).is_ok_and(|real| real.starts_with(root));
        (inside && is_real_file(&path)).then_some(path)
    }

    /// The sub-agent folder, if it exists and does not lead out of the projects folder through
    /// a link in `<session>` or `subagents`.
    fn contained(&self, dir: &Path) -> bool {
        let Some(root) = &self.root else {
            return false;
        };
        fs::canonicalize(dir).is_ok_and(|real| real.starts_with(root))
    }

    /// Agent files in the folder: id to (transcript, meta) presence, newest [`MAX_AGENTS`].
    fn scan(dir: &Path) -> BTreeMap<String, (Option<Stamp>, Option<Stamp>)> {
        let mut found: BTreeMap<String, (Option<Stamp>, Option<Stamp>)> = BTreeMap::new();
        // The folder appears with the first sub-agent; it must not be a link to elsewhere.
        if !is_real_dir(dir) {
            return found;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return found;
        };
        // Two files per agent; the bound keeps a folder flooded with other files cheap.
        for entry in entries.take(4 * MAX_AGENTS).filter_map(Result::ok) {
            if !entry.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let name = entry.file_name();
            let Some((id, kind)) = name.to_str().and_then(agent_id_of) else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let stamp = (meta.len(), meta.modified().ok());
            let slot = found.entry(id.to_owned()).or_default();
            match kind {
                FileKind::Transcript => slot.0 = Some(stamp),
                FileKind::Meta => slot.1 = Some(stamp),
            }
        }
        if found.len() > MAX_AGENTS {
            let newest = |(t, m): &(Option<Stamp>, Option<Stamp>)| {
                t.and_then(|s| s.1).max(m.and_then(|s| s.1))
            };
            let mut order: Vec<(Option<SystemTime>, String)> = found
                .iter()
                .map(|(id, v)| (newest(v), id.clone()))
                .collect();
            order.sort_by(|a, b| b.cmp(a));
            let keep: BTreeSet<String> = order
                .into_iter()
                .take(MAX_AGENTS)
                .map(|(_, id)| id)
                .collect();
            found.retain(|id, _| keep.contains(id));
        }
        found
    }

    fn update_agent(
        dir: &Path,
        id: &str,
        state: &mut AgentState,
        files: (Option<Stamp>, Option<Stamp>),
        excerpts: bool,
        details: bool,
    ) {
        let (transcript, meta) = files;
        if let Some((_, listed)) = transcript {
            let path = dir.join(format!("agent-{id}.jsonl"));
            // On NTFS the folder listing keeps the old time of a file held open for writing until
            // someone opens it. The watch's reads below do that on every poll; the count never
            // reads, so it asks the file itself (an open without a read) until the agent finished.
            let modified = if details || state.meta.finished == Some(true) {
                listed
            } else {
                fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .or(listed)
            };
            if state.started_at.is_none() {
                state.started_at = fs::metadata(&path)
                    .and_then(|m| m.created())
                    .ok()
                    .or(modified);
            }
            state.last_activity = modified;
            // A finished sub-agent writes nothing more: its transcript is only opened again when
            // its size or time changes, so a session with hundreds of finished sub-agents costs one
            // directory listing per poll instead of hundreds of opens. Running ones are always read,
            // because on Windows the directory entry of a file that is held open can lag behind.
            let settled = state.meta.finished == Some(true) && state.transcript_stamp == transcript;
            // A read error (file just deleted, locked for a moment) is retried on the next poll.
            if details && !settled {
                if let Ok(lines) = state.tail.read_new(&path) {
                    state.transcript_stamp = transcript;
                    for line in lines {
                        apply_record(state, &line, excerpts);
                    }
                }
            }
        }
        if meta.is_some() && meta != state.meta_stamp {
            if let Some(parsed) = read_meta(&dir.join(format!("agent-{id}.meta.json"))) {
                state.meta = parsed;
                state.meta_stamp = meta;
            }
            if state.started_at.is_none() {
                state.started_at = meta.and_then(|m| m.1);
            }
        }
    }

    /// Brings [`Self::agents`] up to the folder's state; `false` while the folder is not found.
    fn refresh(&mut self) -> bool {
        let Some(dir) = self.subagents_dir(Instant::now()) else {
            return false;
        };
        let found = if self.contained(&dir) {
            Self::scan(&dir)
        } else {
            BTreeMap::new()
        };
        self.agents.retain(|id, _| found.contains_key(id));
        for (id, files) in found {
            let state = self.agents.entry(id.clone()).or_default();
            Self::update_agent(&dir, &id, state, files, self.excerpts, self.details);
        }
        true
    }
}

impl SubAgentSource for ClaudeSource {
    fn poll(&mut self, now: SystemTime) -> Snapshot {
        if !self.refresh() {
            return Snapshot::default();
        }
        let mut agents: Vec<SubAgent> = self
            .agents
            .iter()
            .map(|(id, state)| view(id, state, now))
            .collect();
        agents.sort_by(|a, b| (a.started_at, &a.id).cmp(&(b.started_at, &b.id)));
        Snapshot {
            located: true,
            agents,
        }
    }

    fn focus(&mut self, agent: Option<String>) {
        let parser = self.log_parser();
        let initial = self.log_initial;
        self.focus = agent.filter(|id| is_agent_id(id)).map(|id| FocusLog {
            id,
            tail: Tail::with_initial(initial),
            parser,
            sent: None,
        });
    }

    /// The first batch of a focus (and of a transcript that started over) holds the history from
    /// the start, read in steps of [`MAX_READ`] within this one call (at most [`log_rounds`]);
    /// later calls read only what was appended. The transcript is opened only when the last scan found it in
    /// the contained sub-agent folder, so a focus never reaches a file the snapshot would not
    /// read.
    fn poll_log(&mut self) -> Option<LogBatch> {
        let fresh = self.log_parser();
        let dir = self.subagents.as_ref()?;
        let focus = self.focus.as_mut()?;
        if !self.agents.contains_key(&focus.id) {
            return None;
        }
        let path = dir.join(format!("agent-{}.jsonl", focus.id));
        let mut body: Vec<LogEntry> = Vec::new();
        let mut generation = focus.sent;
        // A transcript that keeps growing while it is read must not hold this call forever: past
        // the rounds the history needs, the rest follows on the next polls.
        let mut rounds = log_rounds(self.log_initial);
        loop {
            rounds = rounds.saturating_sub(1);
            let lines = match focus.tail.read_new(&path) {
                Ok(lines) => lines,
                // A read error (file just deleted, locked for a moment) is retried on the next
                // poll; what this call read so far is sent.
                Err(_) if generation != focus.sent => break,
                Err(_) => return None,
            };
            if generation != Some(focus.tail.generation()) {
                // A new start: what was collected belongs to the transcript before it.
                generation = Some(focus.tail.generation());
                body.clear();
                focus.parser = fresh.clone();
            }
            body.extend(lines.iter().flat_map(|line| focus.parser.entries(line)));
            let reset = generation != focus.sent;
            if reset && body.len() > 2 * MAX_LOG_RESET {
                body = bounded(body, MAX_LOG_RESET, true);
            }
            if !(reset && focus.tail.behind()) || rounds == 0 {
                break;
            }
        }
        let reset = generation != focus.sent;
        let mut head = Vec::new();
        if reset && focus.tail.skipped_head() {
            // The task stands in the first line, which a very long transcript leaves out.
            if self.excerpts {
                if let Ok(Some(first)) = first_line(&path, MAX_LINE) {
                    head.extend(
                        fresh
                            .clone()
                            .entries(&first)
                            .into_iter()
                            .filter(|entry| matches!(entry, LogEntry::Prompt { .. })),
                    );
                }
            }
            head.push(LogEntry::Gap);
        }
        if !reset && body.is_empty() {
            return None;
        }
        focus.sent = generation;
        head.append(&mut body);
        let max = if reset { MAX_LOG_RESET } else { MAX_LOG_BATCH };
        Some(LogBatch {
            agent_id: focus.id.clone(),
            reset,
            entries: bounded(head, max, reset),
            tool_uses: focus.parser.tool_uses(),
        })
    }

    /// The same status as [`Self::poll`] gives each sub-agent, without building the snapshot.
    fn running(&mut self, now: SystemTime) -> usize {
        if !self.refresh() {
            return 0;
        }
        self.agents
            .values()
            .filter(|state| status_of(state, now) == AgentStatus::Running)
            .count()
    }
}

/// At most `max` entries: the newest ones after a gap, and with `keep_task` a leading task too,
/// so the log always says what the sub-agent was asked to do.
fn bounded(mut entries: Vec<LogEntry>, max: usize, keep_task: bool) -> Vec<LogEntry> {
    if entries.len() <= max || max < 2 {
        return entries;
    }
    let lead = usize::from(keep_task && matches!(entries.first(), Some(LogEntry::Prompt { .. })));
    let mut newest = entries.split_off(entries.len() - (max - lead - 1));
    if newest.first() == Some(&LogEntry::Gap) {
        newest.remove(0);
    }
    entries.truncate(lead);
    entries.push(LogEntry::Gap);
    entries.append(&mut newest);
    entries
}

/// The newest write of the transcript, else of the meta file.
fn last_activity(state: &AgentState) -> Option<SystemTime> {
    state.last_activity.or(state.meta_stamp.and_then(|m| m.1))
}

/// The one definition of a sub-agent's status, for the snapshot and for the count alike.
fn status_of(state: &AgentState, now: SystemTime) -> AgentStatus {
    if state.meta.finished == Some(true) {
        AgentStatus::Finished
    } else if last_activity(state)
        .and_then(|at| now.duration_since(at).ok())
        .is_some_and(|idle| idle > STALE_AFTER)
    {
        AgentStatus::Stale
    } else {
        AgentStatus::Running
    }
}

fn view(id: &str, state: &AgentState, now: SystemTime) -> SubAgent {
    let last_activity = last_activity(state);
    let status = status_of(state, now);
    SubAgent {
        id: id.to_owned(),
        description: state
            .meta
            .description
            .as_deref()
            .and_then(|d| masked(d, MAX_DESCRIPTION_CHARS)),
        agent_type: state
            .meta
            .agent_type
            .as_deref()
            .and_then(|t| clean(t, MAX_TYPE_CHARS)),
        spawn_depth: state.meta.spawn_depth,
        status,
        started_at: state.started_at.map(millis),
        last_activity: last_activity.map(millis),
        tool: state.tool.clone(),
        target: state.target.clone(),
        note: state.note.clone(),
        tokens: state.tokens,
        excerpt: state.excerpt.clone(),
        cost: None,
    }
}

/// Only `type` is read first; everything but assistant records stops there.
#[derive(Deserialize)]
struct Head {
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Deserialize)]
struct AssistantRecord<I> {
    message: Option<AssistantMessage<I>>,
}

#[derive(Deserialize)]
struct AssistantMessage<I> {
    content: Option<Content<I>>,
    usage: Option<Usage>,
}

/// Token counts of one model response (measured with 2.1.322, the same in main and sub-agent
/// transcripts).
#[derive(Debug, Deserialize)]
pub struct Usage {
    input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    output_tokens: Option<u64>,
}

impl Usage {
    /// The context size after the response, the number Claude Code shows for a sub-agent.
    pub fn total(&self) -> u64 {
        [
            self.input_tokens,
            self.cache_creation_input_tokens,
            self.cache_read_input_tokens,
            self.output_tokens,
        ]
        .into_iter()
        .flatten()
        .fold(0, u64::saturating_add)
    }

    /// The tokens the model wrote, thinking included.
    pub fn output(&self) -> u64 {
        self.output_tokens.unwrap_or(0)
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Content<I> {
    Text(String),
    Blocks(Vec<Block<I>>),
}

/// `I` is [`IgnoredAny`] without excerpts, so a tool call's input is then never kept.
#[derive(Deserialize)]
struct Block<I> {
    #[serde(rename = "type")]
    kind: Option<String>,
    text: Option<String>,
    name: Option<String>,
    input: Option<I>,
}

/// A tool call's input as far as it may be read.
trait Input: DeserializeOwned {
    fn value(&self) -> Option<&Value>;
}

impl Input for IgnoredAny {
    fn value(&self) -> Option<&Value> {
        None
    }
}

impl Input for Value {
    fn value(&self) -> Option<&Value> {
        Some(self)
    }
}

/// Unparsable lines (a CLI mid-write, a future format) are skipped.
fn apply_record(state: &mut AgentState, line: &[u8], excerpts: bool) {
    let Ok(head) = serde_json::from_slice::<Head>(line) else {
        return;
    };
    if head.kind.as_deref() != Some("assistant") {
        return;
    }
    if excerpts {
        apply_assistant::<Value>(state, line, true);
    } else {
        apply_assistant::<IgnoredAny>(state, line, false);
    }
}

fn apply_assistant<I: Input>(state: &mut AgentState, line: &[u8], excerpts: bool) {
    let Ok(record) = serde_json::from_slice::<AssistantRecord<I>>(line) else {
        return;
    };
    let Some(message) = record.message else {
        return;
    };
    if let Some(usage) = &message.usage {
        state.tokens = Some(usage.total());
    }
    let Some(content) = message.content else {
        return;
    };
    match content {
        Content::Text(text) if excerpts => set_excerpt(state, &text),
        Content::Text(_) => {}
        Content::Blocks(blocks) => {
            for block in blocks {
                match block.kind.as_deref() {
                    Some("text") if excerpts => {
                        if let Some(text) = block.text {
                            set_excerpt(state, &text);
                        }
                    }
                    Some("tool_use") => {
                        if let Some(name) =
                            block.name.as_deref().and_then(|n| clean(n, MAX_TOOL_CHARS))
                        {
                            let (target, note) = block
                                .input
                                .as_ref()
                                .and_then(Input::value)
                                .map(|input| claude_log::activity(&name, input))
                                .unwrap_or_default();
                            state.target = target;
                            state.note = note;
                            state.tool = Some(name);
                        }
                    }
                    _ => {}
                }
            }
        }
    }
}

fn set_excerpt(state: &mut AgentState, text: &str) {
    if let Some(excerpt) = masked(text, MAX_EXCERPT_CHARS) {
        state.excerpt = Some(excerpt);
    }
}

/// Text from a transcript as it may leave the source: terminal sequences and invisible
/// characters go first (a color code inside `API_KEY=...` would hide the name from the mask),
/// then secrets are masked on the whole text, and only then is it cut, so a cut cannot hide a
/// key's start.
pub fn masked(text: &str, max: usize) -> Option<String> {
    clean(&redact(&strip_controls(text)), max)
}

/// Trimmed, without terminal sequences and control characters except newline and tab, and
/// without invisible format characters ([`strip_controls`]), at most `max` characters (the last
/// one an ellipsis when cut). `None` when nothing is left.
pub fn clean(text: &str, max: usize) -> Option<String> {
    let stripped = strip_controls(text);
    let mut out = String::new();
    let mut count = 0;
    let mut chars = stripped.trim().chars().peekable();
    while let Some(c) = chars.next() {
        if count + 1 == max && chars.peek().is_some() {
            out.push('\u{2026}');
            break;
        }
        out.push(c);
        count += 1;
    }
    (!out.is_empty()).then_some(out)
}

fn read_meta(path: &Path) -> Option<Meta> {
    let file = open_shared(path).ok()?;
    let mut bytes = Vec::new();
    file.take(MAX_META_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_META_BYTES {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

pub(crate) fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_dir())
}

pub(crate) fn is_real_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_file())
}

fn millis(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use std::io::Write as _;

    use super::*;
    use crate::test_support::TempDir;

    const SESSION: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const AGENT: &str = "a0123456789abcdef";

    struct Fixture {
        dir: TempDir,
        cwd: PathBuf,
    }

    impl Fixture {
        fn new(name: &str) -> Self {
            let dir = TempDir::new(&format!("subagents-{name}"));
            let cwd = dir.path().join("work space");
            fs::create_dir_all(&cwd).unwrap();
            Self { dir, cwd }
        }

        fn config(&self) -> PathBuf {
            self.dir.path().join("config")
        }

        fn target(&self) -> Target {
            Target {
                kind: super::super::SubAgentKind::Claude,
                session: SESSION.into(),
                cwd: self.cwd.clone(),
                env: [(
                    CONFIG_DIR_VAR.to_owned(),
                    self.config().display().to_string(),
                )]
                .into(),
                home: self.dir.path().join("home"),
            }
        }

        /// Project folder under a name that is NOT the encoded cwd, so the search is exercised.
        fn project(&self, name: &str) -> PathBuf {
            let project = self.config().join("projects").join(name);
            fs::create_dir_all(&project).unwrap();
            project
        }

        fn subagents(&self, project: &Path) -> PathBuf {
            let dir = project.join(SESSION).join("subagents");
            fs::create_dir_all(&dir).unwrap();
            dir
        }
    }

    fn append(path: &Path, data: &str) {
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        file.write_all(data.as_bytes()).unwrap();
    }

    fn assistant(blocks: &str) -> String {
        format!(
            "{{\"type\":\"assistant\",\"isSidechain\":true,\"agentId\":\"{AGENT}\",\"message\":{{\"role\":\"assistant\",\"content\":[{blocks}]}}}}\n"
        )
    }

    #[test]
    fn whitelist_only_from_synthetic_transcript() {
        let fx = Fixture::new("whitelist");
        fs::write(fx.project("other").join(format!("{SESSION}.jsonl")), "").unwrap();
        let sub = fx.subagents(&fx.config().join("projects").join("other"));
        let transcript = sub.join(format!("agent-{AGENT}.jsonl"));
        append(
            &transcript,
            "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"PROMPT-MARKER\"}}\n",
        );
        append(&transcript, &assistant(
            "{\"type\":\"text\",\"text\":\"Looking at the files\"},{\"type\":\"tool_use\",\"name\":\"Grep\",\"input\":{\"pattern\":\"INPUT-MARKER\"}}",
        ));
        append(&transcript, "{\"type\":\"user\",\"message\":{\"content\":[{\"type\":\"tool_result\",\"content\":\"RESULT-MARKER\"}]}}\n");
        append(
            &transcript,
            "{\"type\":\"attachment\",\"text\":\"ATTACHMENT-MARKER\"}\n",
        );
        append(
            &transcript,
            "{\"type\":\"api-request\",\"body\":\"API-MARKER\"}\n",
        );
        append(
            &transcript,
            "not json at all\n{\"type\":\"assistant\",\"message\":{\"content\":\"broken\n",
        );
        fs::write(
            sub.join(format!("agent-{AGENT}.meta.json")),
            "{\"agentType\":\"Explore\",\"isBuiltIn\":true,\"description\":\"Find the parser\",\"toolUseId\":\"t\",\"spawnDepth\":1,\"requestShape\":\"SHAPE-MARKER\"}",
        )
        .unwrap();
        // Files that are not agent files are ignored.
        fs::write(sub.join("notes.jsonl"), "").unwrap();

        let mut source = ClaudeSource::new(&fx.target(), true);
        let snapshot = source.poll(SystemTime::now());
        assert!(snapshot.located);
        assert_eq!(snapshot.agents.len(), 1, "{snapshot:?}");
        let agent = &snapshot.agents[0];
        assert_eq!(agent.id, AGENT);
        assert_eq!(agent.description.as_deref(), Some("Find the parser"));
        assert_eq!(agent.agent_type.as_deref(), Some("Explore"));
        assert_eq!(agent.spawn_depth, Some(1));
        assert_eq!(agent.status, AgentStatus::Running);
        assert_eq!(agent.tool.as_deref(), Some("Grep"));
        assert_eq!(agent.excerpt.as_deref(), Some("Looking at the files"));
        assert!(agent.started_at.is_some() && agent.last_activity.is_some());
        // With excerpts, the newest call's key argument is the activity's target.
        assert_eq!(agent.target.as_deref(), Some("INPUT-MARKER"));
        let json = serde_json::to_string(&snapshot).unwrap();
        for marker in ["PROMPT", "RESULT", "ATTACHMENT", "API", "SHAPE", "broken"] {
            assert!(!json.contains(marker), "{marker} leaked: {json}");
        }
        // Without excerpts not even that.
        let mut quiet = ClaudeSource::new(&fx.target(), false);
        let json = serde_json::to_string(&quiet.poll(SystemTime::now())).unwrap();
        for marker in ["PROMPT", "INPUT", "RESULT", "ATTACHMENT", "API", "SHAPE"] {
            assert!(!json.contains(marker), "{marker} leaked: {json}");
        }
    }

    fn prompt(text: &str) -> String {
        format!("{{\"type\":\"user\",\"message\":{{\"role\":\"user\",\"content\":\"{text}\"}}}}\n")
    }

    fn texts(batch: &LogBatch) -> Vec<String> {
        batch
            .entries
            .iter()
            .map(|entry| match entry {
                LogEntry::Prompt { text } => format!("prompt {text}"),
                LogEntry::Text { text } => format!("text {text}"),
                LogEntry::Tool { name, detail } => format!("tool {name} {detail:?}"),
                LogEntry::Result { lines, .. } => format!("result {lines:?}"),
                LogEntry::Gap => "gap".into(),
            })
            .collect()
    }

    #[test]
    fn focused_log_streams_only_what_was_appended() {
        let fx = Fixture::new("log");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &prompt("Find the parser"));
        append(
            &path,
            &assistant(
                "{\"type\":\"tool_use\",\"name\":\"Grep\",\"input\":{\"pattern\":\"fn parse\"}}",
            ),
        );
        append(&sub.join("agent-a2.jsonl"), &prompt("Other"));
        let mut source = ClaudeSource::new(&fx.target(), true);
        // No focus, no log.
        source.poll(SystemTime::now());
        assert_eq!(source.poll_log(), None);
        // An agent that does not exist yet: nothing until it appears.
        source.focus(Some("a9".into()));
        source.poll(SystemTime::now());
        assert_eq!(source.poll_log(), None);
        // Ids that could leave the folder are dropped.
        source.focus(Some("../a1".into()));
        assert!(source.focus.is_none());

        source.focus(Some("a1".into()));
        source.poll(SystemTime::now());
        let first = source.poll_log().unwrap();
        assert_eq!(first.agent_id, "a1");
        assert!(first.reset);
        assert_eq!(
            texts(&first),
            ["prompt Find the parser", "tool Grep Some(\"fn parse\")"]
        );
        source.poll(SystemTime::now());
        assert_eq!(source.poll_log(), None);
        append(
            &path,
            &assistant("{\"type\":\"text\",\"text\":\"Found it\"}"),
        );
        source.poll(SystemTime::now());
        let next = source.poll_log().unwrap();
        assert!(!next.reset);
        assert_eq!(texts(&next), ["text Found it"]);
        // A new focus starts over with a reset, even on the same agent.
        source.focus(Some("a1".into()));
        source.poll(SystemTime::now());
        let again = source.poll_log().unwrap();
        assert!(again.reset);
        assert_eq!(again.entries.len(), 3);
        source.focus(None);
        assert_eq!(source.poll_log(), None);
    }

    #[test]
    fn focused_log_without_excerpts_shows_tool_names_only() {
        let fx = Fixture::new("log-quiet");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &prompt("PROMPT-MARKER"));
        append(&path, &assistant(
            "{\"type\":\"text\",\"text\":\"TEXT-MARKER\"},{\"type\":\"tool_use\",\"name\":\"Read\",\"input\":{\"file_path\":\"INPUT-MARKER\"}}",
        ));
        let mut source = ClaudeSource::new(&fx.target(), false);
        source.focus(Some("a1".into()));
        source.poll(SystemTime::now());
        let batch = source.poll_log().unwrap();
        assert_eq!(texts(&batch), ["tool Read None"]);
    }

    #[test]
    fn long_transcripts_keep_the_task_and_mark_the_gap() {
        let fx = Fixture::new("log-long");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &prompt("The task"));
        let filler = assistant(&format!(
            "{{\"type\":\"text\",\"text\":\"{}\"}}",
            "f".repeat(1000)
        ));
        // A small bound stands in for LOG_INITIAL_TAIL, which would need a 64 MB file.
        let bound = 256 * 1024;
        let mut content = String::new();
        while (content.len() as u64) < bound + 4096 {
            content.push_str(&filler);
        }
        append(&path, &content);
        append(&path, &assistant("{\"type\":\"text\",\"text\":\"last\"}"));
        let mut source = ClaudeSource::new(&fx.target(), true);
        source.log_initial = bound;
        source.focus(Some("a1".into()));
        source.poll(SystemTime::now());
        let batch = source.poll_log().unwrap();
        let shown = texts(&batch);
        assert_eq!(shown[0], "prompt The task");
        assert_eq!(shown[1], "gap");
        assert_eq!(shown.last().map(String::as_str), Some("text last"));
        assert!(batch.entries.len() <= MAX_LOG_BATCH);
    }

    #[test]
    fn a_burst_keeps_its_newest_lines() {
        let fx = Fixture::new("log-burst");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &prompt("start"));
        let mut source = ClaudeSource::new(&fx.target(), true);
        source.focus(Some("a1".into()));
        source.poll(SystemTime::now());
        assert!(source.poll_log().unwrap().reset);
        let mut burst = String::new();
        for index in 0..MAX_LOG_BATCH + 50 {
            burst.push_str(&assistant(&format!(
                "{{\"type\":\"text\",\"text\":\"n{index}\"}}"
            )));
        }
        append(&path, &burst);
        source.poll(SystemTime::now());
        let batch = source.poll_log().unwrap();
        assert!(!batch.reset);
        assert_eq!(batch.entries.len(), MAX_LOG_BATCH);
        assert_eq!(batch.entries[0], LogEntry::Gap);
        assert_eq!(
            batch.entries.last(),
            Some(&LogEntry::text(format!("n{}", MAX_LOG_BATCH + 49)))
        );
    }

    #[test]
    fn focus_reads_the_whole_history_in_one_batch() {
        let fx = Fixture::new("log-history");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &prompt("The task"));
        // Large records the log skips: more than one read step, more than the old 1 MB tail.
        let blob = format!(
            "{{\"type\":\"api-request-blob\",\"hash\":\"h\",\"message\":\"{}\"}}\n",
            "b".repeat(64 * 1024)
        );
        let tool_call = assistant(
            "{\"type\":\"tool_use\",\"name\":\"Read\",\"input\":{\"file_path\":\"a.rs\"}}",
        );
        let mut content = String::new();
        for _ in 0..100 {
            content.push_str(&blob);
            content.push_str(&tool_call);
        }
        append(&path, &content);
        assert!(fs::metadata(&path).unwrap().len() > MAX_READ);
        let mut source = ClaudeSource::new(&fx.target(), true);
        source.focus(Some("a1".into()));
        source.poll(SystemTime::now());
        let batch = source.poll_log().unwrap();
        assert!(batch.reset);
        let shown = texts(&batch);
        assert_eq!(shown[0], "prompt The task");
        assert_eq!(shown.len(), 101, "no gap, every call: {:?}", &shown[..3]);
        assert_eq!(batch.tool_uses, 100);
        // Later batches carry the running count.
        append(&path, &tool_call);
        source.poll(SystemTime::now());
        let next = source.poll_log().unwrap();
        assert!(!next.reset);
        assert_eq!(next.entries.len(), 1);
        assert_eq!(next.tool_uses, 101);
    }

    #[test]
    fn the_first_batch_reads_a_bounded_number_of_rounds() {
        // The whole history fits into the rounds, and the loop ends even if a writer keeps it
        // behind.
        for initial in [
            0,
            1,
            MAX_READ - 1,
            MAX_READ,
            LOG_INITIAL_TAIL,
            3 * MAX_READ + 1,
        ] {
            let rounds = log_rounds(initial);
            assert!(rounds * MAX_READ >= initial, "{initial}");
        }
        assert_eq!(log_rounds(0), 1);
    }

    #[test]
    fn a_long_history_keeps_the_task_and_its_newest_lines() {
        let fx = Fixture::new("log-many");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &prompt("The task"));
        let mut content = String::new();
        for index in 0..MAX_LOG_RESET * 3 {
            content.push_str(&assistant(&format!(
                "{{\"type\":\"text\",\"text\":\"n{index}\"}}"
            )));
        }
        append(&path, &content);
        let mut source = ClaudeSource::new(&fx.target(), true);
        source.focus(Some("a1".into()));
        source.poll(SystemTime::now());
        let batch = source.poll_log().unwrap();
        assert_eq!(batch.entries.len(), MAX_LOG_RESET);
        assert_eq!(batch.entries[0], LogEntry::prompt("The task".into()));
        assert_eq!(batch.entries[1], LogEntry::Gap);
        assert_eq!(
            batch.entries.last(),
            Some(&LogEntry::text(format!("n{}", MAX_LOG_RESET * 3 - 1)))
        );
    }

    #[test]
    fn snapshot_carries_tokens_and_the_newest_activity() {
        let fx = Fixture::new("activity");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        let usage = "\"usage\":{\"input_tokens\":3,\"cache_creation_input_tokens\":1000,\"cache_read_input_tokens\":95000,\"output_tokens\":297,\"output_tokens_details\":{\"thinking_tokens\":5}}";
        append(&path, &format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"name\":\"Edit\",\"input\":{{\"file_path\":\"E:\\\\a b\\\\src\\\\git.rs\"}}}}],{usage}}}}}\n"
        ));
        let mut source = ClaudeSource::new(&fx.target(), true);
        let agent = source.poll(SystemTime::now()).agents.remove(0);
        assert_eq!(agent.tokens, Some(96_300));
        assert_eq!(agent.tool.as_deref(), Some("Edit"));
        assert_eq!(agent.target.as_deref(), Some("git.rs"));
        assert_eq!(agent.note, None);
        append(&path, &assistant(
            "{\"type\":\"tool_use\",\"name\":\"Bash\",\"input\":{\"command\":\"py -3 x.py\",\"description\":\"Run x.py on transcripts\"}}",
        ));
        let agent = source.poll(SystemTime::now()).agents.remove(0);
        // A record without usage keeps the last count.
        assert_eq!(agent.tokens, Some(96_300));
        assert_eq!(agent.target.as_deref(), Some("py -3 x.py"));
        assert_eq!(agent.note.as_deref(), Some("Run x.py on transcripts"));
        // Without excerpts no input is read: counts and the tool name only.
        let mut quiet = ClaudeSource::new(&fx.target(), false);
        let agent = quiet.poll(SystemTime::now()).agents.remove(0);
        assert_eq!(agent.tokens, Some(96_300));
        assert_eq!(agent.tool.as_deref(), Some("Bash"));
        assert_eq!((agent.target, agent.note), (None, None));
    }

    #[test]
    fn bounded_keeps_the_task_and_drops_double_gaps() {
        let text = |n: usize| LogEntry::text(format!("n{n}"));
        let mut entries = vec![LogEntry::prompt("t".into())];
        entries.extend((0..10).map(text));
        let kept = bounded(entries.clone(), 5, true);
        assert_eq!(
            kept,
            [
                LogEntry::prompt("t".into()),
                LogEntry::Gap,
                text(7),
                text(8),
                text(9)
            ]
        );
        assert_eq!(bounded(entries.clone(), 5, false)[0], LogEntry::Gap);
        assert_eq!(bounded(entries.clone(), 20, true), entries);
        let gapped = vec![text(0), text(1), LogEntry::Gap, text(2)];
        assert_eq!(bounded(gapped, 3, false), [LogEntry::Gap, text(2)]);
    }

    #[test]
    fn finished_and_stale_status() {
        let fx = Fixture::new("status");
        let project = fx.project(&encode_project(&fx.cwd));
        let sub = fx.subagents(&project);
        append(
            &sub.join("agent-a1.jsonl"),
            &assistant("{\"type\":\"text\",\"text\":\"one\"}"),
        );
        append(
            &sub.join("agent-a2.jsonl"),
            &assistant("{\"type\":\"text\",\"text\":\"two\"}"),
        );
        fs::write(sub.join("agent-a2.meta.json"), "{\"finished\":true}").unwrap();
        let mut source = ClaudeSource::new(&fx.target(), true);
        let now = SystemTime::now();
        let status = |s: &Snapshot, id: &str| s.agents.iter().find(|a| a.id == id).unwrap().status;
        let snapshot = source.poll(now);
        assert_eq!(status(&snapshot, "a1"), AgentStatus::Running);
        assert_eq!(status(&snapshot, "a2"), AgentStatus::Finished);
        let later = source.poll(now + STALE_AFTER + Duration::from_secs(2));
        assert_eq!(status(&later, "a1"), AgentStatus::Stale);
        assert_eq!(status(&later, "a2"), AgentStatus::Finished);
        // A deleted transcript and meta drop the agent.
        fs::remove_file(sub.join("agent-a1.jsonl")).unwrap();
        let after = source.poll(now);
        assert_eq!(after.agents.len(), 1);
    }

    #[test]
    fn the_count_sees_writes_to_a_transcript_held_open() {
        let fx = Fixture::new("count-held-open");
        let project = fx.project(&encode_project(&fx.cwd));
        let sub = fx.subagents(&project);
        let path = sub.join("agent-a1.jsonl");
        append(&path, &assistant("{\"type\":\"text\",\"text\":\"one\"}"));
        let now = SystemTime::now();
        let old = now - STALE_AFTER - Duration::from_secs(60);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(old)
            .unwrap();
        // The sub-agent writes on through a handle it keeps open: on NTFS the folder listing keeps
        // the old time until the file is opened by someone (measured on Windows 11).
        let mut writer = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writer
            .write_all(assistant("{\"type\":\"text\",\"text\":\"two\"}").as_bytes())
            .unwrap();
        let mut counter = ClaudeSource::counting(&fx.target());
        assert_eq!(counter.running(SystemTime::now()), 1);
        drop(writer);
    }

    #[test]
    fn the_count_matches_the_snapshot_and_reads_no_transcript() {
        let fx = Fixture::new("count");
        let mut counter = ClaudeSource::counting(&fx.target());
        // Not located yet: nothing runs.
        assert_eq!(counter.running(SystemTime::now()), 0);
        let project = fx.project(&encode_project(&fx.cwd));
        let sub = fx.subagents(&project);
        for id in ["a1", "a2", "a3"] {
            append(
                &sub.join(format!("agent-{id}.jsonl")),
                &assistant("{\"type\":\"text\",\"text\":\"TEXT-MARKER\"}"),
            );
        }
        fs::write(sub.join("agent-a3.meta.json"), "{\"finished\":true}").unwrap();
        counter.next_locate = None;
        let mut source = ClaudeSource::new(&fx.target(), true);
        let now = SystemTime::now();
        let running = |s: &Snapshot| {
            s.agents
                .iter()
                .filter(|a| a.status == AgentStatus::Running)
                .count()
        };
        assert_eq!(counter.running(now), 2);
        assert_eq!(running(&source.poll(now)), 2);
        // The trait's own count, from the snapshot, says the same.
        let mut generic: Box<dyn SubAgentSource> = Box::new(ClaudeSource::new(&fx.target(), false));
        assert_eq!(generic.running(now), 2);
        // Stale ones are not running, in both.
        let later = now + STALE_AFTER + Duration::from_secs(2);
        assert_eq!(counter.running(later), 0);
        assert_eq!(running(&source.poll(later)), 0);
        // A finish counts at once; a removed sub-agent is no longer counted.
        fs::write(sub.join("agent-a1.meta.json"), "{\"finished\":true}").unwrap();
        fs::remove_file(sub.join("agent-a2.jsonl")).unwrap();
        assert_eq!(counter.running(now), 0);
        // The counter never opened a transcript: nothing of one was read.
        assert!(counter.agents.values().all(|state| state.tokens.is_none()
            && state.excerpt.is_none()
            && state.transcript_stamp.is_none()));
    }

    #[test]
    fn finished_transcripts_are_read_again_only_when_they_change() {
        let fx = Fixture::new("settled");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &assistant("{\"type\":\"text\",\"text\":\"one\"}"));
        fs::write(sub.join("agent-a1.meta.json"), "{\"finished\":true}").unwrap();
        let mut source = ClaudeSource::new(&fx.target(), true);
        assert_eq!(
            source.poll(SystemTime::now()).agents[0].excerpt.as_deref(),
            Some("one")
        );
        // The stamp of the read is kept; an unchanged stamp skips the next open. The skip itself
        // has no observable effect besides fewer system calls, so the test guards the risky part:
        // a late write to a finished transcript is still picked up.
        let size = fs::metadata(&path).unwrap().len();
        assert_eq!(
            source.agents["a1"].transcript_stamp.map(|(len, _)| len),
            Some(size)
        );
        // A late write changes the stamp and is picked up.
        append(&path, &assistant("{\"type\":\"text\",\"text\":\"two\"}"));
        assert_eq!(
            source.poll(SystemTime::now()).agents[0].excerpt.as_deref(),
            Some("two")
        );
    }

    #[test]
    fn not_located_until_the_transcript_appears() {
        let fx = Fixture::new("locate");
        let mut source = ClaudeSource::new(&fx.target(), true);
        assert_eq!(source.poll(SystemTime::now()), Snapshot::default());
        // The encoded folder is found at once on the next search.
        let project = fx.project(&encode_project(&fx.cwd));
        fs::write(project.join(format!("{SESSION}.jsonl")), "").unwrap();
        source.next_locate = None;
        let snapshot = source.poll(SystemTime::now());
        assert!(snapshot.located);
        assert!(snapshot.agents.is_empty());
    }

    #[test]
    fn excerpt_is_short_clean_and_latest() {
        let fx = Fixture::new("excerpt");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &assistant("{\"type\":\"text\",\"text\":\"first\"}"));
        let long = "z".repeat(5000);
        append(&path, &assistant(&format!(
            "{{\"type\":\"thinking\",\"thinking\":\"hidden\"}},{{\"type\":\"text\",\"text\":\"  \\u001b[31m{long}\"}}"
        )));
        let mut source = ClaudeSource::new(&fx.target(), true);
        let excerpt = source.poll(SystemTime::now()).agents[0]
            .excerpt
            .clone()
            .unwrap();
        assert_eq!(excerpt.chars().count(), MAX_EXCERPT_CHARS);
        // The whole color sequence goes, not only its ESC.
        assert!(excerpt.starts_with("zzz"), "{excerpt}");
        assert!(excerpt.ends_with('\u{2026}'));
        // String content (older format) counts as text too.
        append(
            &path,
            "{\"type\":\"assistant\",\"message\":{\"content\":\"plain\"}}\n",
        );
        assert_eq!(
            source.poll(SystemTime::now()).agents[0].excerpt.as_deref(),
            Some("plain")
        );
    }

    #[test]
    fn excerpt_is_redacted_and_can_be_switched_off() {
        let fx = Fixture::new("redact");
        let sub = fx.subagents(&fx.project("p"));
        let path = sub.join("agent-a1.jsonl");
        append(&path, &assistant(
            "{\"type\":\"text\",\"text\":\"Found API_KEY=FAKEVALUE0123456789 in .env and \\u202eevil\\u200b\"}",
        ));
        fs::write(
            sub.join("agent-a1.meta.json"),
            "{\"description\":\"Check token=FAKEVALUE0123456789\"}",
        )
        .unwrap();
        let mut source = ClaudeSource::new(&fx.target(), true);
        let agent = source.poll(SystemTime::now()).agents.remove(0);
        assert_eq!(
            agent.excerpt.as_deref(),
            Some("Found API_KEY=[redacted] in .env and evil")
        );
        assert_eq!(agent.description.as_deref(), Some("Check token=[redacted]"));
        let mut quiet = ClaudeSource::new(&fx.target(), false);
        let agent = quiet.poll(SystemTime::now()).agents.remove(0);
        assert_eq!(agent.excerpt, None);
        assert!(agent.description.is_some());
    }

    #[test]
    fn locate_backs_off_and_searches_all_folders_only_on_change() {
        let fx = Fixture::new("backoff");
        let mut source = ClaudeSource::new(&fx.target(), true);
        let mut delays = Vec::new();
        for _ in 0..6 {
            source.next_locate = None;
            assert!(!source.poll(SystemTime::now()).located);
            delays.push(source.next_locate.unwrap() - Instant::now());
        }
        let seconds: Vec<u64> = delays
            .iter()
            .map(|d| (d.as_millis() as u64 + 500) / 1000)
            .collect();
        assert_eq!(seconds, [2, 4, 8, 16, 30, 30]);

        // A project folder under another name while the projects mtime is unchanged: only the
        // guess is checked, until the longest delay forces a full search.
        let mut source = ClaudeSource::new(&fx.target(), true);
        fs::write(fx.project("other").join(format!("{SESSION}.jsonl")), "").unwrap();
        let mtime = fs::metadata(fx.config().join("projects"))
            .and_then(|m| m.modified())
            .ok();
        source.scanned = Some(mtime);
        assert!(!source.poll(SystemTime::now()).located);
        source.next_locate = None;
        source.locate_delay = MAX_LOCATE_DELAY;
        assert!(source.poll(SystemTime::now()).located);
        // A changed mtime searches all folders at once.
        let mut source = ClaudeSource::new(&fx.target(), true);
        source.scanned = Some(None);
        assert!(source.poll(SystemTime::now()).located);
    }

    #[test]
    fn ids_and_file_names_are_strict() {
        assert!(is_agent_id(AGENT));
        for bad in ["", "..", "a/b", "a\\b", "a.b", "a b", &"x".repeat(65)] {
            assert!(!is_agent_id(bad), "{bad:?}");
        }
        assert_eq!(
            agent_id_of("agent-a1.jsonl"),
            Some(("a1", FileKind::Transcript))
        );
        assert_eq!(
            agent_id_of("agent-a1.meta.json"),
            Some(("a1", FileKind::Meta))
        );
        for bad in [
            "agent-.jsonl",
            "agent-a.b.jsonl",
            "x-a1.jsonl",
            "agent-a1.json",
            "agent-a1.jsonl.bak",
        ] {
            assert_eq!(agent_id_of(bad), None, "{bad}");
        }
        assert_eq!(
            encode_project(Path::new(r"E:\Work\Local\hangar")),
            "E--Work-Local-hangar"
        );
        assert_eq!(encode_project(Path::new("/home/a b/x.y")), "-home-a-b-x-y");
    }

    #[test]
    fn config_dir_follows_profile_then_default() {
        let fx = Fixture::new("config");
        let mut target = fx.target();
        assert_eq!(config_dir(&target), fx.config());
        target.env.insert(CONFIG_DIR_VAR.into(), "rel".into());
        assert_eq!(config_dir(&target), fx.cwd.join("rel"));
        target.env.clear();
        if std::env::var_os(CONFIG_DIR_VAR).is_none() {
            assert_eq!(config_dir(&target), target.home.join(".claude"));
        }
    }

    /// A symbolic link (Unix) or junction (Windows, no admin rights needed) to `target`.
    fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            let status = std::process::Command::new("cmd")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .unwrap()
                .status;
            assert!(status.success());
        }
    }

    /// A symbolic link to a file; `false` where the platform refuses it (Windows without
    /// developer mode or admin rights), so the caller skips that case.
    fn link_file(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        return std::os::unix::fs::symlink(target, link).is_ok();
        #[cfg(windows)]
        return std::os::windows::fs::symlink_file(target, link).is_ok();
    }

    #[test]
    fn the_main_transcript_is_never_read_through_a_link() {
        let fx = Fixture::new("main-links");
        let outside = fx.dir.path().join("outside");
        fs::create_dir_all(outside.join(SESSION).join("subagents")).unwrap();
        let outside_transcript = outside.join(format!("{SESSION}.jsonl"));
        fs::write(&outside_transcript, "").unwrap();
        let projects = fx.config().join("projects");
        fs::create_dir_all(&projects).unwrap();
        // The project folder links out, under the guessed name and under another one.
        link_dir(&outside, &projects.join(encode_project(&fx.cwd)));
        link_dir(&outside, &projects.join("other"));
        assert_eq!(
            ClaudeSource::new(&fx.target(), false).main_transcript(),
            None
        );
        // A real project folder whose transcript is a link to a file outside: the session folder
        // is found, the transcript is not.
        let project = fx.project("real");
        fx.subagents(&project);
        let transcript = project.join(format!("{SESSION}.jsonl"));
        if link_file(&outside_transcript, &transcript) {
            assert_eq!(
                ClaudeSource::new(&fx.target(), false).main_transcript(),
                None
            );
            fs::remove_file(&transcript).unwrap();
        }
        // The same place as a regular file is read.
        fs::write(&transcript, "").unwrap();
        assert_eq!(
            ClaudeSource::new(&fx.target(), false).main_transcript(),
            Some(transcript)
        );
    }

    #[test]
    fn links_out_of_the_projects_folder_are_not_followed() {
        let fx = Fixture::new("links");
        let outside = fx.dir.path().join("outside");
        let outside_agents = outside.join(SESSION).join("subagents");
        fs::create_dir_all(&outside_agents).unwrap();
        append(
            &outside_agents.join("agent-a1.jsonl"),
            &assistant("{\"type\":\"text\",\"text\":\"OUTSIDE-MARKER\"}"),
        );
        fs::write(outside.join(format!("{SESSION}.jsonl")), "").unwrap();
        let projects = fx.config().join("projects");
        fs::create_dir_all(&projects).unwrap();
        // The project folder itself is a link, under the guessed name and under another one.
        link_dir(&outside, &projects.join(encode_project(&fx.cwd)));
        link_dir(&outside, &projects.join("other"));
        let mut source = ClaudeSource::new(&fx.target(), true);
        assert!(!source.poll(SystemTime::now()).located);
        // A real project folder whose session folder links elsewhere: found, nothing read.
        let project = fx.project("real");
        fs::write(project.join(format!("{SESSION}.jsonl")), "").unwrap();
        link_dir(&outside.join(SESSION), &project.join(SESSION));
        source.next_locate = None;
        source.scanned = None;
        let snapshot = source.poll(SystemTime::now());
        assert!(snapshot.located);
        assert!(snapshot.agents.is_empty(), "{snapshot:?}");
    }
}
