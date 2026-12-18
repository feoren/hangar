//! What the agent saw: the files, folders, commands and web pages a Claude Code conversation
//! sent to the model provider, read from its transcripts (contract:
//! docs/wiki/pages/decisions/0047-what-the-agent-saw.md).
//!
//! Every tool call of the main transcript and of the sub-agents' transcripts becomes one entry
//! per kind, access and target with a count and the time of the last call. Entries are marked
//! when the path usually holds secrets ([`sensitive_path`]), when it lies outside the working
//! folder, and when the call or its result holds a secret ([`crate::secret_scan`]); a mark names
//! the kind of secret, never the value. Commands and web addresses are masked
//! ([`crate::subagents::redact`]) and cut before they leave this module. File contents and tool
//! results are only scanned, never kept.
//!
//! Transcripts are read incrementally per session ([`SeenService`]): a call reads what was
//! appended since the last one, with a bounded number of rounds, and the report says when it may
//! be incomplete.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::cost_service::transcript_files;
use crate::lock;
use crate::secret_scan::{scan, secret_file_name, SecretKind};
use crate::session::SessionId;
use crate::subagents::claude::{masked, stamp_of, ClaudeSource, Stamp};
use crate::subagents::claude_log::{skipped_cheaply, tool_detail};
use crate::subagents::tail::Tail;
use crate::subagents::Target;
use crate::token_usage::parse_utc;

/// Entries one transcript file keeps; a report holds at most [`MAX_ITEMS`].
const MAX_FILE_ITEMS: usize = 1000;
pub const MAX_ITEMS: usize = 5000;
/// Longest target shown (a command line, an address, a path).
const MAX_TARGET_CHARS: usize = 200;
/// Calls whose result is still awaited, and calls remembered to ignore a repeated record.
const MAX_PENDING: usize = 4096;
const MAX_CALLED: usize = 50_000;
/// Text of one call's input that is scanned for secrets.
const MAX_SCAN_BYTES: usize = 512 * 1024;
/// Read rounds of one transcript file per request (4 MiB each, see [`Tail`]).
const MAX_ROUNDS: u32 = 32;
/// Bytes read per request across all files of a session; the rest follows on the next request.
pub const READ_BUDGET: u64 = 64 * 1024 * 1024;
/// Sessions whose read position is kept; the least recently asked is dropped.
const MAX_TRACKERS: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    File,
    Command,
    Web,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    /// `Read`, `NotebookRead`: the file's content went to the provider.
    Read,
    /// `Grep`: matching lines of a folder or file.
    Search,
    /// `Glob`, `LS`: names in a folder.
    List,
    /// `Edit`, `Write`, `MultiEdit`, `NotebookEdit`: the agent changed the file.
    Edit,
    Run,
    Fetch,
    WebSearch,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Key {
    kind: Kind,
    access: Access,
    target: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Entry {
    count: u32,
    last: Option<i64>,
    secret_file: bool,
    outside: bool,
    secrets: BTreeSet<SecretKind>,
}

impl Entry {
    fn merge(&mut self, other: &Entry) {
        self.count = self.count.saturating_add(other.count);
        self.last = self.last.max(other.last);
        self.secret_file |= other.secret_file;
        self.outside |= other.outside;
        self.secrets.extend(other.secrets.iter().copied());
    }
}

/// The calls of one or more transcript files, merged by [`Key`].
#[derive(Debug, Default)]
pub struct SeenLog {
    items: BTreeMap<Key, Entry>,
    /// Entries were left out at a limit.
    truncated: bool,
}

impl SeenLog {
    fn add(&mut self, key: Key, entry: &Entry, limit: usize) -> bool {
        if let Some(existing) = self.items.get_mut(&key) {
            existing.merge(entry);
            return true;
        }
        if self.items.len() >= limit {
            self.truncated = true;
            return false;
        }
        self.items.insert(key, entry.clone());
        true
    }

    fn merge(&mut self, other: &SeenLog) {
        self.truncated |= other.truncated;
        for (key, entry) in &other.items {
            self.add(key.clone(), entry, MAX_ITEMS);
        }
    }
}

/// A path as components, to tell whether it lies inside the working folder. Lexical only: links
/// are not followed, because the files may be gone and Hangar reads nothing of them here.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Place {
    /// `""`, `"/"`, `"//"` (UNC) or a drive such as `"C:"`.
    root: String,
    parts: Vec<String>,
}

impl Place {
    /// `path` resolved against `base` when it is relative; `.` and `..` are folded.
    fn parse(path: &str, base: Option<&Place>) -> Place {
        let text = path.replace('\\', "/");
        let bytes = text.as_bytes();
        let (root, rest) = if let Some(rest) = text.strip_prefix("//") {
            ("//", rest)
        } else if let Some(rest) = text.strip_prefix('/') {
            ("/", rest)
        } else if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            (&text[..2], &text[2..])
        } else {
            ("", text.as_str())
        };
        let (root, mut parts) = match (root, base) {
            ("", Some(base)) => (base.root.clone(), base.parts.clone()),
            (root, _) => (root.to_owned(), Vec::new()),
        };
        for part in rest.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                part => parts.push(part.to_owned()),
            }
        }
        Place { root, parts }
    }

    fn inside(&self, base: &Place) -> bool {
        let same = |a: &str, b: &str| {
            if cfg!(windows) {
                a.eq_ignore_ascii_case(b)
            } else {
                a == b
            }
        };
        self.root.eq_ignore_ascii_case(&base.root)
            && self.parts.len() >= base.parts.len()
            && base.parts.iter().zip(&self.parts).all(|(a, b)| same(a, b))
    }

    /// Below `base`: the path relative to it with `/`; `.` for `base` itself.
    fn relative(&self, base: &Place) -> String {
        let rest = &self.parts[base.parts.len()..];
        if rest.is_empty() {
            ".".to_owned()
        } else {
            rest.join("/")
        }
    }

    fn absolute(&self) -> String {
        let slash = if self.root.ends_with(':') { "/" } else { "" };
        format!("{}{slash}{}", self.root, self.parts.join("/"))
    }
}

/// Whether a path usually holds secrets: [`secret_file_name`] (`.env*`, `*.pem`, `*.key`,
/// `id_rsa*`, `credentials.json` and the like) plus `.npmrc`, `.pypirc`, `.git-credentials`,
/// `.htpasswd`, `.aws/credentials`, `.docker/config.json`, `.kube/config` and everything inside
/// `.ssh` and `.gnupg` except public keys and `known_hosts`. Case is ignored.
pub fn sensitive_path(path: &str) -> bool {
    if secret_file_name(path) {
        return true;
    }
    let lower = path.replace('\\', "/").to_ascii_lowercase();
    let parts: Vec<&str> = lower.split('/').filter(|part| !part.is_empty()).collect();
    let Some(name) = parts.last().copied() else {
        return false;
    };
    if [".npmrc", ".pypirc", ".git-credentials", ".htpasswd"].contains(&name) {
        return true;
    }
    let pairs = [
        (".aws", "credentials"),
        (".docker", "config.json"),
        (".kube", "config"),
    ];
    if parts
        .windows(2)
        .any(|pair| pairs.contains(&(pair[0], pair[1])))
    {
        return true;
    }
    parts
        .iter()
        .any(|part| *part == ".ssh" || *part == ".gnupg")
        && !name.ends_with(".pub")
        && name != "known_hosts"
}

/// Whether a command line names a sensitive path (`cat .env`, `scp key.pem host:`).
fn command_names_secret_file(command: &str) -> bool {
    command
        .split(|c: char| c.is_whitespace() || "\"'=;|&<>()`".contains(c))
        .filter(|token| !token.is_empty())
        .any(sensitive_path)
}

#[derive(Deserialize)]
struct Record {
    #[serde(rename = "type")]
    kind: Option<String>,
    #[serde(rename = "isMeta")]
    is_meta: Option<bool>,
    timestamp: Option<String>,
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Message {
    content: Option<Content>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Content {
    Blocks(Vec<Block>),
    /// A plain string (the task's text); nothing in it is read.
    Other(#[allow(dead_code)] IgnoredAny),
}

#[derive(Deserialize)]
struct Block {
    #[serde(rename = "type")]
    kind: Option<String>,
    /// `tool_use`: the call's id.
    id: Option<String>,
    name: Option<String>,
    input: Option<Value>,
    /// `tool_result`: the id of the call it answers.
    tool_use_id: Option<String>,
    content: Option<ResultContent>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ResultContent {
    Text(String),
    Blocks(Vec<ResultBlock>),
    Other(#[allow(dead_code)] IgnoredAny),
}

#[derive(Deserialize)]
struct ResultBlock {
    text: Option<String>,
}

impl ResultContent {
    fn text(self) -> String {
        match self {
            ResultContent::Text(text) => text,
            ResultContent::Blocks(blocks) => blocks
                .into_iter()
                .filter_map(|block| block.text)
                .collect::<Vec<_>>()
                .join("\n"),
            ResultContent::Other(_) => String::new(),
        }
    }
}

/// Appends every string of `value` (to a small depth) to `out`, up to [`MAX_SCAN_BYTES`].
fn collect_strings(value: &Value, depth: u32, out: &mut String) {
    if out.len() >= MAX_SCAN_BYTES {
        return;
    }
    match value {
        Value::String(text) => {
            out.push_str(text);
            out.push('\n');
        }
        Value::Array(items) if depth < 3 => {
            for item in items {
                collect_strings(item, depth + 1, out);
            }
        }
        Value::Object(fields) if depth < 3 => {
            for item in fields.values() {
                collect_strings(item, depth + 1, out);
            }
        }
        _ => {}
    }
}

/// The first of `fields` that holds a non-empty string.
fn text_field<'a>(input: &'a Value, fields: &[&str]) -> Option<&'a str> {
    fields
        .iter()
        .filter_map(|field| input.get(*field)?.as_str())
        .map(str::trim)
        .find(|text| !text.is_empty())
}

/// Turns transcript lines into a [`SeenLog`]; one parser per transcript file.
#[derive(Debug)]
pub struct SeenParser {
    base: Place,
    log: SeenLog,
    /// Calls whose result has not come yet, to scan the result for secrets.
    pending: HashMap<String, Key>,
    called: HashSet<String>,
}

impl SeenParser {
    /// `cwd`: the session's working folder; paths below it are shown relative to it.
    pub fn new(cwd: &Path) -> Self {
        Self::with_base(Place::parse(&cwd.to_string_lossy(), None))
    }

    fn with_base(base: Place) -> Self {
        Self {
            base,
            log: SeenLog::default(),
            pending: HashMap::new(),
            called: HashSet::new(),
        }
    }

    fn reset(&mut self) {
        *self = Self::with_base(self.base.clone());
    }

    /// One transcript line; other record types and unparsable lines change nothing.
    pub fn feed(&mut self, line: &[u8]) {
        if skipped_cheaply(line) {
            return;
        }
        let Ok(record) = serde_json::from_slice::<Record>(line) else {
            return;
        };
        if record.is_meta == Some(true) {
            return;
        }
        let at = record.timestamp.as_deref().and_then(parse_utc);
        let Some(Content::Blocks(blocks)) = record.message.and_then(|m| m.content) else {
            return;
        };
        match record.kind.as_deref() {
            Some("assistant") => {
                for block in blocks {
                    if block.kind.as_deref() == Some("tool_use") {
                        self.call(block, at);
                    }
                }
            }
            Some("user") => {
                for block in blocks {
                    if block.kind.as_deref() == Some("tool_result") {
                        self.result(block);
                    }
                }
            }
            _ => {}
        }
    }

    fn call(&mut self, block: Block, at: Option<i64>) {
        if let Some(id) = &block.id {
            if self.called.contains(id) {
                return;
            }
            if self.called.len() < MAX_CALLED {
                self.called.insert(id.clone());
            }
        }
        let (Some(name), Some(input)) = (block.name.as_deref(), block.input.as_ref()) else {
            return;
        };
        let Some((key, mut entry)) = self.classify(name, input) else {
            return;
        };
        let mut text = String::new();
        collect_strings(input, 0, &mut text);
        entry.secrets.extend(scan(&text));
        entry.last = at;
        if !self.log.add(key.clone(), &entry, MAX_FILE_ITEMS) {
            return;
        }
        if let Some(id) = block.id {
            if self.pending.len() < MAX_PENDING {
                self.pending.insert(id, key);
            }
        }
    }

    fn result(&mut self, block: Block) {
        let Some(key) = block.tool_use_id.and_then(|id| self.pending.remove(&id)) else {
            return;
        };
        let Some(content) = block.content else {
            return;
        };
        let kinds = scan(&content.text());
        if let Some(entry) = self.log.items.get_mut(&key) {
            entry.secrets.extend(kinds);
        }
    }

    /// The key and first flags of a call that sends something to the provider; other tools
    /// (sub-agent calls, MCP tools, task lists) have none.
    fn classify(&self, name: &str, input: &Value) -> Option<(Key, Entry)> {
        const FILE: &[&str] = &["file_path", "notebook_path"];
        match name {
            "Read" | "NotebookRead" => self.file(Access::Read, input, FILE, false),
            "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => {
                self.file(Access::Edit, input, FILE, false)
            }
            "Grep" => self.file(Access::Search, input, &["path"], true),
            "Glob" | "LS" => self.file(Access::List, input, &["path"], true),
            "Bash" | "PowerShell" => {
                let command = text_field(input, &["command"])?;
                let flagged = command_names_secret_file(command);
                self.text(name, input, Kind::Command, Access::Run, flagged)
            }
            "WebFetch" => self.text(name, input, Kind::Web, Access::Fetch, false),
            "WebSearch" => self.text(name, input, Kind::Web, Access::WebSearch, false),
            _ => None,
        }
    }

    fn file(
        &self,
        access: Access,
        input: &Value,
        fields: &[&str],
        optional: bool,
    ) -> Option<(Key, Entry)> {
        let raw = match text_field(input, fields) {
            Some(raw) => raw,
            None if optional => ".",
            None => return None,
        };
        let (target, outside) = if raw.starts_with('~') {
            (raw.to_owned(), true)
        } else {
            let place = Place::parse(raw, Some(&self.base));
            if place.inside(&self.base) {
                (place.relative(&self.base), false)
            } else {
                (place.absolute(), true)
            }
        };
        let flagged = sensitive_path(&target);
        // A folder name can hold a key too, so paths are masked like commands.
        let target = masked(&target, MAX_TARGET_CHARS)?;
        Some((
            Key {
                kind: Kind::File,
                access,
                target,
            },
            Entry {
                count: 1,
                secret_file: flagged,
                outside,
                ..Entry::default()
            },
        ))
    }

    fn text(
        &self,
        name: &str,
        input: &Value,
        kind: Kind,
        access: Access,
        secret_file: bool,
    ) -> Option<(Key, Entry)> {
        let target = tool_detail(name, input, None, MAX_TARGET_CHARS)?;
        Some((
            Key {
                kind,
                access,
                target,
            },
            Entry {
                count: 1,
                secret_file,
                ..Entry::default()
            },
        ))
    }
}

/// One line of the list the window shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenItem {
    pub kind: Kind,
    pub access: Access,
    /// A path (relative to the working folder with `/` when inside it, else absolute), a masked
    /// command line or address.
    pub target: String,
    pub count: u32,
    /// Seconds since the epoch of the last call.
    pub last: Option<i64>,
    /// The path usually holds secrets ([`sensitive_path`]).
    pub secret_file: bool,
    /// The path lies outside the working folder.
    pub outside: bool,
    /// Kinds of secret in the call or its result, never the values.
    pub secrets: Vec<SecretKind>,
}

impl SeenItem {
    fn warns(&self) -> bool {
        self.secret_file || self.outside || !self.secrets.is_empty()
    }
}

/// Distinct targets per group and the number of marked entries.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenSummary {
    pub files: u32,
    pub commands: u32,
    pub pages: u32,
    pub searches: u32,
    pub warnings: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenReport {
    /// The conversation's transcript was found; `false` until the program writes it.
    pub located: bool,
    /// Entries may be missing: a limit was reached or a file is still being read.
    pub partial: bool,
    pub summary: SeenSummary,
    /// Marked entries first, then the newest.
    pub items: Vec<SeenItem>,
}

impl SeenLog {
    fn report(&self, partial: bool) -> SeenReport {
        let mut items: Vec<SeenItem> = self
            .items
            .iter()
            .map(|(key, entry)| SeenItem {
                kind: key.kind,
                access: key.access,
                target: key.target.clone(),
                count: entry.count,
                last: entry.last,
                secret_file: entry.secret_file,
                outside: entry.outside,
                secrets: entry.secrets.iter().copied().collect(),
            })
            .collect();
        items.sort_by(|a, b| {
            b.warns()
                .cmp(&a.warns())
                .then_with(|| b.last.cmp(&a.last))
                .then_with(|| a.target.cmp(&b.target))
        });
        let distinct = |kind: Kind, access: Option<Access>| {
            let targets: BTreeSet<&str> = items
                .iter()
                .filter(|item| item.kind == kind && access.is_none_or(|a| item.access == a))
                .map(|item| item.target.as_str())
                .collect();
            u32::try_from(targets.len()).unwrap_or(u32::MAX)
        };
        let summary = SeenSummary {
            files: distinct(Kind::File, None),
            commands: distinct(Kind::Command, None),
            pages: distinct(Kind::Web, Some(Access::Fetch)),
            searches: distinct(Kind::Web, Some(Access::WebSearch)),
            warnings: u32::try_from(items.iter().filter(|item| item.warns()).count())
                .unwrap_or(u32::MAX),
        };
        SeenReport {
            located: true,
            partial: partial || self.truncated,
            summary,
            items,
        }
    }
}

/// One transcript file: its read position and what was found in it.
struct FileState {
    tail: Tail,
    generation: u32,
    stamp: Option<Stamp>,
    parser: SeenParser,
    /// Read rounds so far; tests tell a repeated read from a continued one by it.
    rounds: u32,
}

impl FileState {
    fn new(base: &Place) -> Self {
        Self {
            // From the start: everything the conversation sent counts.
            tail: Tail::with_initial(u64::MAX),
            generation: 0,
            stamp: None,
            parser: SeenParser::with_base(base.clone()),
            rounds: 0,
        }
    }

    /// Reads what was appended; `false` when the file was not read to its end.
    fn poll(&mut self, path: &Path, budget: &mut u64) -> bool {
        let stamp = stamp_of(path);
        if stamp.is_some() && stamp == self.stamp {
            return true;
        }
        for _ in 0..MAX_ROUNDS {
            if *budget == 0 {
                return false;
            }
            // A read error (file replaced, locked for a moment) is retried on the next call.
            let Ok(lines) = self.tail.read_new(path) else {
                return false;
            };
            if self.tail.generation() != self.generation {
                // The file shrank and is read again from its start.
                self.generation = self.tail.generation();
                self.parser.reset();
            }
            for line in &lines {
                self.parser.feed(line);
                *budget = budget.saturating_sub(line.len() as u64 + 1);
            }
            self.rounds += 1;
            if !self.tail.behind() {
                self.stamp = stamp;
                return true;
            }
        }
        false
    }
}

/// One session's transcripts.
struct Tracker {
    conversation: String,
    locator: ClaudeSource,
    base: Place,
    files: BTreeMap<PathBuf, FileState>,
}

impl Tracker {
    fn new(target: &Target) -> Self {
        Self {
            conversation: target.session.clone(),
            locator: ClaudeSource::new(target, false),
            base: Place::parse(&target.cwd.to_string_lossy(), None),
            files: BTreeMap::new(),
        }
    }

    fn read(&mut self, mut budget: u64) -> SeenReport {
        let Some(main) = self.locator.main_transcript() else {
            return SeenReport::default();
        };
        let paths = transcript_files(&main, &self.conversation);
        self.files.retain(|path, _| paths.contains(path));
        let mut complete = true;
        let mut all = SeenLog::default();
        for path in &paths {
            let state = self
                .files
                .entry(path.clone())
                .or_insert_with(|| FileState::new(&self.base));
            complete &= state.poll(path, &mut budget);
            all.merge(&state.parser.log);
        }
        all.report(!complete)
    }
}

/// A session's tracker: asked one request at a time, so a second request waits for the first
/// and then reads only what is new.
type Slot = Arc<Mutex<Tracker>>;

struct Held {
    conversation: String,
    slot: Slot,
    used: Instant,
}

/// The read positions of the sessions asked about, so each request reads only what is new.
#[derive(Clone, Default)]
pub struct SeenService {
    trackers: Arc<Mutex<HashMap<SessionId, Held>>>,
}

impl SeenService {
    /// What the session's conversation sent so far. Blocking: reads files.
    pub fn report(&self, id: SessionId, target: &Target) -> SeenReport {
        self.report_within(id, target, READ_BUDGET)
    }

    fn report_within(&self, id: SessionId, target: &Target, budget: u64) -> SeenReport {
        let slot = self.slot(id, target);
        // The map is not locked while the files are read.
        let mut tracker = lock(&slot);
        tracker.read(budget)
    }

    fn slot(&self, id: SessionId, target: &Target) -> Slot {
        let mut trackers = lock(&self.trackers);
        if let Some(entry) = trackers.get_mut(&id) {
            if entry.conversation == target.session {
                entry.used = Instant::now();
                return Arc::clone(&entry.slot);
            }
        }
        trackers.remove(&id);
        while trackers.len() >= MAX_TRACKERS {
            let Some(oldest) = trackers
                .iter()
                .min_by_key(|(_, entry)| entry.used)
                .map(|(id, _)| *id)
            else {
                break;
            };
            trackers.remove(&oldest);
        }
        let slot = Arc::new(Mutex::new(Tracker::new(target)));
        trackers.insert(
            id,
            Held {
                conversation: target.session.clone(),
                slot: Arc::clone(&slot),
                used: Instant::now(),
            },
        );
        slot
    }

    /// Forgets a session's read position (the session was closed). A request that is reading
    /// finishes on its own tracker, which no later request finds.
    pub fn forget(&self, id: SessionId) {
        lock(&self.trackers).remove(&id);
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::Write as _;

    use super::*;
    use crate::subagents::claude::CONFIG_DIR_VAR;
    use crate::subagents::SubAgentKind;
    use crate::test_support::TempDir;

    const SESSION: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const AGENT: &str = "a1b2c3d4e5f6a7b8c";

    /// Harmless marker with the shape of a GitHub token; not a real one.
    fn fake_token() -> String {
        // Put together at run time, so secret scanners do not take the source for a leak.
        ["ghp", "_", "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jL5"].concat()
    }

    fn base() -> Place {
        Place::parse("/work/space", None)
    }

    fn call(id: &str, name: &str, input: &str) -> String {
        format!(
            "{{\"type\":\"assistant\",\"timestamp\":\"2026-03-30T08:00:00Z\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"id\":\"{id}\",\"name\":\"{name}\",\"input\":{input}}}]}}}}"
        )
    }

    fn result(id: &str, text: &str) -> String {
        format!(
            "{{\"type\":\"user\",\"timestamp\":\"2026-03-30T08:00:01Z\",\"message\":{{\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"{id}\",\"content\":{}}}]}}}}",
            serde_json::to_string(text).unwrap()
        )
    }

    fn parse(lines: &[String]) -> SeenReport {
        let mut parser = SeenParser::with_base(base());
        for line in lines {
            parser.feed(line.as_bytes());
        }
        parser.log.report(false)
    }

    fn find<'a>(report: &'a SeenReport, target: &str) -> &'a SeenItem {
        report
            .items
            .iter()
            .find(|item| item.target == target)
            .unwrap_or_else(|| panic!("no entry for {target}: {:?}", report.items))
    }

    #[test]
    fn tool_calls_become_entries_with_counts_and_times() {
        let report = parse(&[
            call("t1", "Read", "{\"file_path\":\"/work/space/src/a.rs\"}"),
            call("t2", "Read", "{\"file_path\":\"/work/space/src/a.rs\"}"),
            call(
                "t3",
                "Grep",
                "{\"pattern\":\"x\",\"path\":\"/work/space/src\"}",
            ),
            call("t4", "Glob", "{\"pattern\":\"*.rs\"}"),
            call("t5", "Bash", "{\"command\":\"cargo test\\nsecond line\"}"),
            call("t6", "WebFetch", "{\"url\":\"https://example.org/doc\"}"),
            call("t7", "WebSearch", "{\"query\":\"rust tail\"}"),
            call("t8", "Edit", "{\"file_path\":\"src/b.rs\"}"),
            call("t9", "TodoWrite", "{\"todos\":[]}"),
        ]);
        let read = find(&report, "src/a.rs");
        assert_eq!(
            (read.kind, read.access, read.count),
            (Kind::File, Access::Read, 2)
        );
        assert_eq!(read.last, parse_utc("2026-03-30T08:00:00Z"));
        assert_eq!(find(&report, "src").access, Access::Search);
        assert_eq!(find(&report, ".").access, Access::List);
        assert_eq!(find(&report, "src/b.rs").access, Access::Edit);
        assert_eq!(find(&report, "cargo test \u{2026}").kind, Kind::Command);
        assert_eq!(
            find(&report, "https://example.org/doc").access,
            Access::Fetch
        );
        assert_eq!(find(&report, "rust tail").access, Access::WebSearch);
        assert_eq!(report.items.len(), 7);
        assert_eq!(
            report.summary,
            SeenSummary {
                files: 4,
                commands: 1,
                pages: 1,
                searches: 1,
                warnings: 0
            }
        );
        assert!(report.located && !report.partial);
    }

    #[test]
    fn a_repeated_record_of_one_call_counts_once() {
        let line = call("t1", "Read", "{\"file_path\":\"a.txt\"}");
        let report = parse(&[line.clone(), line]);
        assert_eq!(find(&report, "a.txt").count, 1);
    }

    #[test]
    fn paths_outside_the_working_folder_are_marked() {
        let report = parse(&[
            call("t1", "Read", "{\"file_path\":\"/etc/hosts\"}"),
            call(
                "t2",
                "Read",
                "{\"file_path\":\"/work/space/../other/x.txt\"}",
            ),
            call("t3", "Read", "{\"file_path\":\"~/notes.txt\"}"),
            call("t4", "Read", "{\"file_path\":\"/work/spacey/x.txt\"}"),
            call(
                "t5",
                "Read",
                "{\"file_path\":\"/work/space/sub/../ok.txt\"}",
            ),
        ]);
        assert!(find(&report, "/etc/hosts").outside);
        assert!(find(&report, "/work/other/x.txt").outside);
        assert!(find(&report, "~/notes.txt").outside);
        assert!(find(&report, "/work/spacey/x.txt").outside);
        assert!(!find(&report, "ok.txt").outside);
        assert_eq!(report.summary.warnings, 4);
    }

    #[test]
    fn windows_paths_work_in_both_separators() {
        let mut parser = SeenParser::with_base(Place::parse("C:\\Users\\me\\proj", None));
        parser.feed(
            call(
                "t1",
                "Read",
                "{\"file_path\":\"C:\\\\Users\\\\me\\\\proj\\\\a\\\\b.txt\"}",
            )
            .as_bytes(),
        );
        parser.feed(call("t2", "Read", "{\"file_path\":\"C:/Users/me/other.txt\"}").as_bytes());
        let report = parser.log.report(false);
        assert!(!find(&report, "a/b.txt").outside);
        assert!(find(&report, "C:/Users/me/other.txt").outside);
    }

    #[test]
    fn sensitive_paths_are_recognized() {
        for path in [
            ".env",
            "app/.env.local",
            "certs/server.pem",
            "a/b/tls.key",
            "/home/x/.ssh/id_rsa",
            "/home/x/.ssh/config",
            "C:\\Users\\x\\.aws\\credentials",
            "project/.npmrc",
            "gcp/credentials.json",
            "/home/x/.kube/config",
            "/home/x/.docker/config.json",
        ] {
            assert!(sensitive_path(path), "{path}");
        }
        for path in [
            ".env.example",
            "src/main.rs",
            "/home/x/.ssh/id_rsa.pub",
            "/home/x/.ssh/known_hosts",
            "docs/credentials.md",
            "",
        ] {
            assert!(!sensitive_path(path), "{path}");
        }
    }

    #[test]
    fn secret_files_and_commands_that_name_them_are_marked() {
        let report = parse(&[
            call("t1", "Read", "{\"file_path\":\"/work/space/.env\"}"),
            call(
                "t2",
                "Bash",
                "{\"command\":\"cat \\\"config/.env.production\\\" | head\"}",
            ),
            call("t3", "Bash", "{\"command\":\"git add .env.example\"}"),
        ]);
        assert!(find(&report, ".env").secret_file);
        assert!(find(&report, "cat \"config/.env.production\" | head").secret_file);
        assert!(!find(&report, "git add .env.example").secret_file);
        assert_eq!(report.summary.warnings, 2);
        // Marked entries come first.
        assert!(report.items[0].secret_file && report.items[1].secret_file);
    }

    #[test]
    fn secrets_in_results_and_inputs_name_their_kind_never_the_value() {
        let token = fake_token();
        let report = parse(&[
            call("t1", "Read", "{\"file_path\":\"notes.txt\"}"),
            result("t1", &format!("token = {token}")),
            call("t2", "Read", "{\"file_path\":\"clean.txt\"}"),
            result("t2", "nothing special"),
            call(
                "t3",
                "Write",
                &format!("{{\"file_path\":\"out.txt\",\"content\":\"{token}\"}}"),
            ),
        ]);
        assert_eq!(
            find(&report, "notes.txt").secrets,
            vec![SecretKind::GithubToken]
        );
        assert!(find(&report, "clean.txt").secrets.is_empty());
        assert_eq!(
            find(&report, "out.txt").secrets,
            vec![SecretKind::GithubToken]
        );
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains(&token));
        assert!(json.contains("githubToken"));
    }

    #[test]
    fn commands_and_addresses_are_masked_before_they_leave() {
        let token = fake_token();
        let report = parse(&[
            call("t1", "Bash", &format!("{{\"command\":\"curl -H 'Authorization: Bearer {token}' https://example.org\"}}")),
            call("t2", "WebFetch", &format!("{{\"url\":\"https://user:hunter2pass@example.org/{token}\"}}")),
        ]);
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains(&token));
        assert!(!json.contains("hunter2pass"));
        // The scan ran on the original text, so the kind is still named.
        assert!(report
            .items
            .iter()
            .all(|item| item.secrets == vec![SecretKind::GithubToken]));
    }

    #[test]
    fn other_records_broken_lines_and_unknown_tools_change_nothing() {
        let report = parse(&[
            "{\"type\":\"summary\",\"summary\":\"x\"}".to_owned(),
            "not json".to_owned(),
            "{\"type\":\"assistant\",\"message\":{\"content\":\"plain text\"}}".to_owned(),
            "{\"type\":\"assistant\",\"isMeta\":true,\"message\":{\"content\":[]}}".to_owned(),
            call("t1", "mcp__tool__x", "{\"path\":\"a\"}"),
            call("t2", "Read", "{}"),
            result("unknown", "text"),
        ]);
        assert!(report.items.is_empty());
        assert_eq!(report.summary, SeenSummary::default());
    }

    #[test]
    fn the_limit_marks_the_report_as_partial() {
        let mut parser = SeenParser::with_base(base());
        for n in 0..=MAX_FILE_ITEMS {
            parser.feed(
                call(
                    &format!("t{n}"),
                    "Read",
                    &format!("{{\"file_path\":\"f{n}.txt\"}}"),
                )
                .as_bytes(),
            );
        }
        let report = parser.log.report(false);
        assert_eq!(report.items.len(), MAX_FILE_ITEMS);
        assert!(report.partial);
    }

    fn target(dir: &TempDir) -> Target {
        Target {
            kind: SubAgentKind::Claude,
            session: SESSION.into(),
            cwd: dir.path().join("work space"),
            env: [(
                CONFIG_DIR_VAR.to_owned(),
                dir.path().join("config").display().to_string(),
            )]
            .into(),
            home: dir.path().join("home"),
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

    #[test]
    fn the_service_reads_main_and_sub_agent_transcripts_and_only_what_is_new() {
        let dir = TempDir::new("seen-service");
        let project = dir.path().join("config").join("projects").join("p");
        let agents = project.join(SESSION).join("subagents");
        fs::create_dir_all(&agents).unwrap();
        let main = project.join(format!("{SESSION}.jsonl"));
        let cwd = dir
            .path()
            .join("work space")
            .display()
            .to_string()
            .replace('\\', "\\\\");
        append(
            &main,
            &format!(
                "{}\n",
                call(
                    "t1",
                    "Read",
                    &format!("{{\"file_path\":\"{cwd}\\\\a.txt\"}}")
                )
            ),
        );
        append(
            &agents.join(format!("agent-{AGENT}.jsonl")),
            &format!("{}\n", call("s1", "Bash", "{\"command\":\"ls\"}")),
        );
        // Not a sub-agent transcript: never read.
        append(
            &agents.join("notes.jsonl"),
            &format!("{}\n", call("n1", "Bash", "{\"command\":\"nope\"}")),
        );

        let service = SeenService::default();
        let target = target(&dir);
        let first = service.report(5, &target);
        assert!(first.located && !first.partial);
        assert_eq!(find(&first, "a.txt").count, 1);
        assert_eq!(find(&first, "ls").kind, Kind::Command);
        assert_eq!(first.items.len(), 2);

        append(
            &main,
            &format!(
                "{}\n",
                call(
                    "t2",
                    "Read",
                    &format!("{{\"file_path\":\"{cwd}\\\\a.txt\"}}")
                )
            ),
        );
        let second = service.report(5, &target);
        assert_eq!(find(&second, "a.txt").count, 2);
        assert_eq!(service.report(5, &target), second);

        service.forget(5);
        assert_eq!(service.report(5, &target), second);
    }

    fn rounds(service: &SeenService, id: SessionId) -> u32 {
        let slot = Arc::clone(&lock(&service.trackers).get(&id).unwrap().slot);
        let tracker = lock(&slot);
        tracker.files.values().map(|file| file.rounds).sum()
    }

    #[test]
    fn simultaneous_requests_share_one_read() {
        let dir = TempDir::new("seen-threads");
        let project = dir.path().join("config").join("projects").join("p");
        fs::create_dir_all(&project).unwrap();
        append(
            &project.join(format!("{SESSION}.jsonl")),
            &format!("{}\n", call("t1", "Read", "{\"file_path\":\"a.txt\"}")),
        );
        let service = SeenService::default();
        let target = target(&dir);
        let reports: Vec<SeenReport> = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..2)
                .map(|_| scope.spawn(|| service.report(9, &target)))
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        assert_eq!(reports[0], reports[1]);
        assert_eq!(find(&reports[0], "a.txt").count, 1);
        assert_eq!(lock(&service.trackers).len(), 1);
        assert_eq!(rounds(&service, 9), 1);
        // A third request finds nothing new and reads nothing.
        assert_eq!(service.report(9, &target), reports[0]);
        assert_eq!(rounds(&service, 9), 1);
    }

    #[test]
    fn a_byte_budget_ends_a_request_partial_and_the_next_continues() {
        let dir = TempDir::new("seen-budget");
        let project = dir.path().join("config").join("projects").join("p");
        let agents = project.join(SESSION).join("subagents");
        fs::create_dir_all(&agents).unwrap();
        append(
            &project.join(format!("{SESSION}.jsonl")),
            &format!("{}\n", call("t1", "Read", "{\"file_path\":\"a.txt\"}")),
        );
        append(
            &agents.join(format!("agent-{AGENT}.jsonl")),
            &format!("{}\n", call("s1", "Bash", "{\"command\":\"ls\"}")),
        );
        let service = SeenService::default();
        let target = target(&dir);
        let first = service.report_within(4, &target, 1);
        assert!(first.partial);
        assert_eq!(first.items.len(), 1);
        let second = service.report_within(4, &target, READ_BUDGET);
        assert!(!second.partial);
        assert_eq!(second.items.len(), 2);
    }

    #[test]
    fn a_forgotten_session_starts_over_afterwards() {
        let dir = TempDir::new("seen-forget");
        let project = dir.path().join("config").join("projects").join("p");
        fs::create_dir_all(&project).unwrap();
        append(
            &project.join(format!("{SESSION}.jsonl")),
            &format!("{}\n", call("t1", "Read", "{\"file_path\":\"a.txt\"}")),
        );
        let service = SeenService::default();
        let target = target(&dir);
        service.report(2, &target);
        service.forget(2);
        assert!(lock(&service.trackers).is_empty());
        service.report(2, &target);
        assert_eq!(rounds(&service, 2), 1);
    }

    #[test]
    fn a_folder_name_with_a_key_is_masked_in_the_path() {
        let token = fake_token();
        let report = parse(&[call(
            "t1",
            "Read",
            &format!("{{\"file_path\":\"/work/space/{token}/x.txt\"}}"),
        )]);
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains(&token));
        assert_eq!(report.items.len(), 1);
    }

    #[test]
    fn a_session_without_a_transcript_is_not_located() {
        let dir = TempDir::new("seen-missing");
        let report = SeenService::default().report(1, &target(&dir));
        assert!(!report.located);
        assert!(report.items.is_empty());
    }
}
