//! The community gallery (ADR 0049): what the website's gallery sends and what Hangar takes from
//! it or sends to it. This module is pure (no network, no files): the wire types with strict
//! reading, the checks of an entry's content per kind, the review the person reads before taking
//! anything, and the preparation of the person's own profile, sub-agent or skill for sharing.
//!
//! - **Nothing from the server is trusted.** Every field is read leniently but bounded and cleaned
//!   for display; the content is checked again here (size, encoding, invisible and bidirectional
//!   characters, the kind's shape, the digest) however the website checked it.
//! - **Strict about what Hangar writes.** A profile may carry only the fields of
//!   [`PROFILE_FIELDS`]; the fields that start programs or reach the network on their own
//!   (`update_hint`, `self_update`, `packages`, `latest`, `agent_commands`, `local`, `remote`)
//!   and everything bound to a device (`cwd`, `env` values) stay out. Sharing removes the same
//!   fields, so what is shared can always be taken.
//! - **Sharing never sends a secret or a home folder:** the secret guard ([`crate::secret_scan`])
//!   decides, the home folder becomes `~`.

use std::collections::BTreeMap;
use std::path::Path;

use serde::ser::SerializeMap as _;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value as Json;
use sha2::{Digest as _, Sha256};
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table};

use crate::account::{self, AccountError};
use crate::agent_defs::{self, Value};
use crate::secret_scan;

/// Largest content, as the website limits it.
pub const MAX_CONTENT_BYTES: usize = 64 * 1024;
pub const MAX_NAME_CHARS: usize = 60;
pub const MAX_SUMMARY_CHARS: usize = 200;
pub const MAX_DESCRIPTION_CHARS: usize = 4000;
pub const MAX_REASON_CHARS: usize = 500;
pub const MAX_TAGS: usize = 5;
const MAX_QUERY_CHARS: usize = 100;
const MAX_PAGE: u32 = 100_000;
/// Longest value of a short field (dates, language) taken from the server.
const MAX_SHORT_CHARS: usize = 40;
/// Longest reason or other server text shown.
const MAX_SERVER_TEXT_CHARS: usize = 600;

/// The fixed tag list of version 1 (ADR 0049).
pub const TAGS: [&str; 15] = [
    "git",
    "review",
    "testing",
    "docs",
    "refactoring",
    "security",
    "frontend",
    "backend",
    "devops",
    "data",
    "writing",
    "planning",
    "local-llm",
    "productivity",
    "fun",
];

/// The fields of a gallery profile Hangar takes and shares. `env` is allowed only empty.
/// `version_args` is left out on purpose: Hangar runs a program with them to read its version
/// without the person starting anything, so a taken profile must not carry them.
pub const PROFILE_FIELDS: [&str; 12] = [
    "id",
    "name",
    "command",
    "args",
    "secret_env",
    "env",
    "icon",
    "resume_args",
    "session_id_args",
    "resume_id_args",
    "sub_agents",
    "models",
];

/// What kind of thing an entry is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Profile,
    Subagent,
    Skill,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Profile => "profile",
            Self::Subagent => "subagent",
            Self::Skill => "skill",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        match text {
            "profile" => Some(Self::Profile),
            "subagent" => Some(Self::Subagent),
            "skill" => Some(Self::Skill),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Text from the server
// ---------------------------------------------------------------------------------------------

/// Whether `c` hides or reorders text (the website refuses exactly these in entries, ADR 0049):
/// U+200B to U+200F, U+2028 to U+202E, U+2060 to U+2069 and U+FEFF.
pub fn is_hidden(c: char) -> bool {
    matches!(
        c,
        '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}'
    )
}

/// One line of server text for display: no control, invisible or bidirectional characters.
fn clean_line(text: &str, max: usize) -> String {
    text.chars()
        .filter(|&c| !c.is_control() && !crate::text::is_invisible(c) && !is_hidden(c))
        .take(max)
        .collect::<String>()
        .trim()
        .to_owned()
}

/// A block of server text (a description): line breaks and tabs stay, the rest as
/// [`clean_line`].
fn clean_block(text: &str, max: usize) -> String {
    text.replace("\r\n", "\n")
        .chars()
        .filter(|&c| {
            (c == '\n' || c == '\t' || !c.is_control())
                && !crate::text::is_invisible(c)
                && !is_hidden(c)
        })
        .take(max)
        .collect::<String>()
        .trim()
        .to_owned()
}

fn is_id(text: &str) -> bool {
    text.len() == 12
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

// ---------------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------------

/// One entry of a list, without its content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub kind: Kind,
    pub name: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub author_name: String,
    pub language: String,
    pub version: u32,
    pub downloads: u64,
    pub license: String,
    pub created_at: String,
    pub updated_at: String,
}

impl Summary {
    /// `None` for an entry without a valid id, kind or name: such an entry is left out of a list.
    fn from_json(value: &Json) -> Option<Self> {
        let object = value.as_object()?;
        let text = |key: &str, max: usize| {
            object
                .get(key)
                .and_then(Json::as_str)
                .map(|text| clean_line(text, max))
                .unwrap_or_default()
        };
        let id = object
            .get("id")
            .and_then(Json::as_str)
            .filter(|id| is_id(id))?;
        let kind = Kind::parse(object.get("kind").and_then(Json::as_str)?)?;
        let name = text("name", MAX_NAME_CHARS);
        if name.is_empty() {
            return None;
        }
        let tags = object
            .get("tags")
            .and_then(Json::as_array)
            .map(|tags| {
                tags.iter()
                    .filter_map(Json::as_str)
                    .filter(|tag| TAGS.contains(tag))
                    .take(MAX_TAGS)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let version = object
            .get("version")
            .and_then(Json::as_u64)
            .and_then(|version| u32::try_from(version).ok())
            .filter(|version| *version >= 1)
            .unwrap_or(1);
        Some(Self {
            id: id.to_owned(),
            kind,
            name,
            summary: text("summary", MAX_SUMMARY_CHARS),
            tags,
            author_name: text("author_name", MAX_NAME_CHARS),
            language: text("language", 8),
            version,
            downloads: object.get("downloads").and_then(Json::as_u64).unwrap_or(0),
            license: text("license", 16),
            created_at: text("created_at", MAX_SHORT_CHARS),
            updated_at: text("updated_at", MAX_SHORT_CHARS),
        })
    }
}

/// One page of the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub entries: Vec<Summary>,
    pub next_page: Option<u32>,
}

impl Page {
    pub fn parse(body: &[u8]) -> Option<Self> {
        let value: Json = serde_json::from_slice(body).ok()?;
        let entries = value
            .get("entries")?
            .as_array()?
            .iter()
            .filter_map(Summary::from_json)
            .collect();
        let next_page = value
            .get("next_page")
            .and_then(Json::as_u64)
            .and_then(|page| u32::try_from(page).ok())
            .filter(|page| (1..=MAX_PAGE).contains(page));
        Some(Self { entries, next_page })
    }
}

/// An entry with its description and content, content not yet checked ([`Entry::checked`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub summary: Summary,
    pub description: String,
    pub content: String,
    pub sha256: String,
}

impl Entry {
    pub fn parse(body: &[u8]) -> Option<Self> {
        let value: Json = serde_json::from_slice(body).ok()?;
        let summary = Summary::from_json(&value)?;
        let description = clean_block(
            value
                .get("description")
                .and_then(Json::as_str)
                .unwrap_or(""),
            MAX_DESCRIPTION_CHARS,
        );
        let content = value.get("content")?.as_str()?.to_owned();
        let sha256 = value
            .get("sha256")
            .and_then(Json::as_str)?
            .to_ascii_lowercase();
        if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        Some(Self {
            summary,
            description,
            content,
            sha256,
        })
    }

    /// Checks digest and content and builds what the window shows. The content comes back
    /// exactly as the server sent it (the review is of that text).
    pub fn checked(self) -> Result<Detail, GalleryError> {
        if sha256_hex(&self.content) != self.sha256 {
            return Err(GalleryError::DigestMismatch);
        }
        let review =
            check_content(self.summary.kind, &self.content).map_err(GalleryError::Content)?;
        Ok(Detail {
            summary: self.summary,
            description: self.description,
            content: self.content,
            sha256: self.sha256,
            review,
        })
    }
}

/// An entry as the window shows it before anything is taken.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    #[serde(flatten)]
    pub summary: Summary,
    pub description: String,
    pub content: String,
    pub sha256: String,
    pub review: Review,
}

/// Where the website holds one of the person's own entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Pending,
    Approved,
    Rejected,
}

impl Status {
    fn parse(text: &str) -> Option<Self> {
        match text {
            "pending" => Some(Self::Pending),
            "approved" => Some(Self::Approved),
            "rejected" => Some(Self::Rejected),
            _ => None,
        }
    }
}

/// A newer version of an approved entry that waits for the operator.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingUpdate {
    pub status: Status,
    pub reason: Option<String>,
    pub submitted_at: String,
}

/// One of the person's own entries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mine {
    #[serde(flatten)]
    pub summary: Summary,
    pub status: Status,
    pub reason: Option<String>,
    pub update: Option<PendingUpdate>,
}

impl Mine {
    pub fn parse_list(body: &[u8]) -> Option<Vec<Self>> {
        let value: Json = serde_json::from_slice(body).ok()?;
        let entries = value
            .get("entries")
            .or_else(|| value.get("mine"))
            .or(Some(&value))?
            .as_array()?;
        Some(entries.iter().filter_map(Self::from_json).collect())
    }

    fn from_json(value: &Json) -> Option<Self> {
        let summary = Summary::from_json(value)?;
        let status = Status::parse(value.get("status")?.as_str()?)?;
        let reason = |value: &Json| {
            value
                .get("reason")
                .and_then(Json::as_str)
                .map(|text| clean_block(text, MAX_SERVER_TEXT_CHARS))
                .filter(|text| !text.is_empty())
        };
        let update = value
            .get("update")
            .filter(|update| update.is_object())
            .and_then(|update| {
                Some(PendingUpdate {
                    status: Status::parse(update.get("status")?.as_str()?)?,
                    reason: reason(update),
                    submitted_at: clean_line(
                        update
                            .get("submitted_at")
                            .and_then(Json::as_str)
                            .unwrap_or(""),
                        MAX_SHORT_CHARS,
                    ),
                })
            });
        Some(Self {
            summary,
            status,
            reason: reason(value),
            update,
        })
    }
}

/// What the person searches and filters by, as the window sends it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Query {
    #[serde(default)]
    pub kind: Option<Kind>,
    #[serde(default)]
    pub q: String,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub newest: bool,
    #[serde(default = "first_page")]
    pub page: u32,
}

fn first_page() -> u32 {
    1
}

impl Query {
    /// The query string pairs; a tag outside the list and an empty search are left out.
    pub fn pairs(&self) -> Vec<(&'static str, String)> {
        let mut pairs = Vec::new();
        if let Some(kind) = self.kind {
            pairs.push(("kind", kind.as_str().to_owned()));
        }
        let q = clean_line(&self.q, MAX_QUERY_CHARS);
        if !q.is_empty() {
            pairs.push(("q", q));
        }
        if TAGS.contains(&self.tag.as_str()) {
            pairs.push(("tag", self.tag.clone()));
        }
        pairs.push((
            "sort",
            if self.newest { "new" } else { "popular" }.to_owned(),
        ));
        pairs.push(("page", self.page.clamp(1, MAX_PAGE).to_string()));
        pairs
    }
}

// ---------------------------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------------------------

pub fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Why a content does not fit its kind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContentProblem {
    TooLarge,
    /// A control character, or an invisible or bidirectional one ([`is_hidden`], [`hidden_extra`]);
    /// in a profile also one written as a TOML escape.
    Encoding,
    /// Not the form of the kind (ADR 0049).
    Shape,
    /// A profile with a field Hangar does not take from or send to the gallery.
    Unsupported(String),
    /// The name belongs to a built-in program or sub-agent.
    Impersonates(String),
    /// The opening `---` block is written in an unusual way ([`strict_frontmatter`]).
    Frontmatter,
    /// The name is a Windows device name (`con`, `nul`, ...), which no file can carry.
    Reserved(String),
}

impl ContentProblem {
    fn id(&self) -> &'static str {
        match self {
            Self::TooLarge => "tooLarge",
            Self::Encoding => "encoding",
            Self::Shape => "shape",
            Self::Unsupported(_) => "unsupported",
            Self::Impersonates(_) => "impersonates",
            Self::Frontmatter => "frontmatter",
            Self::Reserved(_) => "reserved",
        }
    }

    fn detail(&self) -> Option<&str> {
        match self {
            Self::Unsupported(text) | Self::Reserved(text) | Self::Impersonates(text) => Some(text),
            _ => None,
        }
    }
}

/// What the person must read before taking an entry (the full content is shown beside it).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Review {
    /// The program the profile starts and with which arguments.
    Profile {
        id: String,
        command: String,
        args: Vec<String>,
        /// Variables whose values the person stores in the keychain afterwards.
        secret_env: Vec<String>,
        /// The other argument lists the profile starts with, shown so none stays hidden.
        resume_args: Vec<String>,
        session_id_args: Vec<String>,
        resume_id_args: Vec<String>,
        /// What makes the entry run more than the named program ([`DANGER_IDS`]).
        danger: Vec<String>,
        risky: bool,
    },
    Subagent {
        name: String,
        /// The tools the agent is limited to; `None`: all of the session's tools.
        tools: Option<Vec<String>>,
        /// Fields known to give more than a prompt ([`RISKY_FIELDS`]).
        power: Vec<String>,
        /// Fields Hangar does not know.
        unknown: Vec<String>,
        danger: Vec<String>,
        risky: bool,
    },
    Skill {
        name: String,
        /// Tools the skill pre-approves (`allowed-tools`).
        tools: Option<Vec<String>>,
        power: Vec<String>,
        unknown: Vec<String>,
        danger: Vec<String>,
        risky: bool,
    },
}

impl Review {
    /// Whether taking needs an explicit second confirmation.
    pub fn risky(&self) -> bool {
        match self {
            Self::Profile { risky, .. }
            | Self::Subagent { risky, .. }
            | Self::Skill { risky, .. } => *risky,
        }
    }
}

const SHELLS: [&str; 12] = [
    "sh",
    "bash",
    "zsh",
    "fish",
    "dash",
    "ksh",
    "csh",
    "tcsh",
    "cmd",
    "powershell",
    "pwsh",
    "wsl",
];

/// Flags a shell may be started with that run nothing of their own.
const QUIET_SHELL_FLAGS: [&str; 4] = ["-l", "--login", "-nologo", "-noprofile"];

/// Whether `command args` is a shell program given anything to do. Only the flags of
/// [`QUIET_SHELL_FLAGS`] pass: `-c`, `/c`, `-comm` (an abbreviation of `-Command`), `-enc`, a script
/// path, a bare command (`powershell Get-Process`) or `wsl rm -rf ~` all run something.
fn shell_inline(command: &str, args: &[String]) -> bool {
    SHELLS.contains(&base_name(command).as_str())
        && args
            .iter()
            .any(|arg| !QUIET_SHELL_FLAGS.contains(&arg.to_ascii_lowercase().as_str()))
}

/// Interpreters that run code given on the command line.
const INTERPRETERS: [&str; 8] = [
    "python", "python3", "py", "node", "perl", "ruby", "deno", "bun",
];

/// Programs that fetch and run a package in one step.
const STARTERS: [&str; 4] = ["npx", "uvx", "bunx", "pnpx"];

/// A program name without folder and `.exe`, lower case.
fn base_name(command: &str) -> String {
    let base = command
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(command)
        .to_ascii_lowercase();
    base.strip_suffix(".exe").unwrap_or(&base).to_owned()
}

/// An interpreter given any argument runs a script, a module, a URL or inline code
/// (`python -cimport os`, `node --eval=...`, `deno run https://...`, `python -m pip install x`).
fn interpreter_inline(command: &str, args: &[String]) -> bool {
    let base = base_name(command);
    let is_interpreter = INTERPRETERS.contains(&base.as_str())
        || (base.starts_with("python")
            && base[6..].bytes().all(|b| b.is_ascii_digit() || b == b'.'));
    is_interpreter && !args.is_empty()
}

fn package_starter(command: &str, args: &[String]) -> bool {
    let base = base_name(command);
    if STARTERS.contains(&base.as_str()) {
        return true;
    }
    let sub = args.iter().find(|arg| !arg.starts_with('-'));
    let sub = sub.map(|arg| arg.to_ascii_lowercase());
    matches!(
        (base.as_str(), sub.as_deref()),
        ("pipx", Some("run"))
            | ("npm", Some("exec" | "x"))
            | ("pnpm" | "yarn", Some("dlx"))
            | ("bun", Some("x"))
            | ("uv", Some("run" | "tool"))
    )
}

/// Switches that take the agent's guard rails away or hand it other servers and settings.
fn agent_switch(lists: &[&[String]]) -> bool {
    let all: Vec<String> = lists
        .iter()
        .flat_map(|list| list.iter())
        .map(|arg| arg.to_ascii_lowercase())
        .collect();
    all.iter().enumerate().any(|(index, arg)| {
        let name = arg.split('=').next().unwrap_or(arg);
        arg.contains("dangerously")
            || name == "--yolo"
            || name == "--settings"
            || name == "--mcp-config"
            || (name == "--permission-mode"
                && (arg.contains("bypasspermissions")
                    || all
                        .get(index + 1)
                        .is_some_and(|next| next == "bypasspermissions")))
    })
}

/// What a catalog program may be started with without a second confirmation: flags without a
/// value, and flags that take one value (a model, a conversation id). Nothing else; in
/// particular no flag that sets configuration (`codex -c`), approval or sandbox modes, extra
/// directories, tools, plugins or agents. `{id}` and `{model}` stand for values Hangar fills in.
struct SafeArgs {
    command: &'static str,
    bare: &'static [&'static str],
    valued: &'static [&'static str],
}

const SAFE_ARGS: [SafeArgs; 4] = [
    SafeArgs {
        command: "claude",
        bare: &["--continue", "-c", "--verbose", "--resume", "-r"],
        valued: &["--model", "--session-id", "--resume", "-r"],
    },
    SafeArgs {
        command: "codex",
        bare: &["resume", "--last"],
        valued: &["--model", "-m"],
    },
    SafeArgs {
        command: "gemini",
        bare: &["--resume"],
        valued: &["--model", "-m"],
    },
    SafeArgs {
        command: "aider",
        bare: &["--restore-chat-history"],
        valued: &["--model"],
    },
];

fn placeholder(arg: &str) -> bool {
    matches!(arg, "{id}" | "{model}")
}

/// Whether every argument of `list` is on the list of `command` (an empty list always is).
fn arguments_listed(command: &str, list: &[String]) -> bool {
    if list.is_empty() {
        return true;
    }
    let base = base_name(command);
    let Some(safe) = SAFE_ARGS.iter().find(|safe| safe.command == base) else {
        return false;
    };
    let mut index = 0;
    while index < list.len() {
        let arg = list[index].as_str();
        index += 1;
        if placeholder(arg) || safe.bare.contains(&arg) {
            continue;
        }
        let (name, inline) = arg
            .split_once('=')
            .map_or((arg, None), |(n, v)| (n, Some(v)));
        if !safe.valued.contains(&name) {
            return false;
        }
        match inline {
            Some(value) if !value.is_empty() && !value.starts_with('-') => {}
            Some(_) => return false,
            None => match list.get(index) {
                Some(value) if placeholder(value) || !value.starts_with('-') => index += 1,
                _ => return false,
            },
        }
    }
    true
}

/// Whether `command` is one of the programs in Hangar's catalog.
fn in_catalog(command: &str) -> bool {
    let base = base_name(command);
    crate::agent_catalog::builtin().is_ok_and(|agents| {
        agents
            .iter()
            .any(|agent| agent.commands.iter().any(|known| base_name(known) == base))
    })
}

/// The ids of what makes a profile need the second confirmation. It is the other way round
/// from a block list: only a catalog program started with listed arguments is plain; everything
/// else is risky, and the specific reasons are named where they are known.
fn profile_danger(command: &str, lists: &[&[String]]) -> Vec<String> {
    let mut out = Vec::new();
    if lists.iter().any(|list| shell_inline(command, list)) {
        out.push("shell".to_owned());
    }
    if lists.iter().any(|list| interpreter_inline(command, list)) {
        out.push("interpreter".to_owned());
    }
    if lists.iter().any(|list| package_starter(command, list)) {
        out.push("starter".to_owned());
    }
    if agent_switch(lists) {
        out.push("agentSwitch".to_owned());
    }
    if !in_catalog(command) {
        out.push("unknownProgram".to_owned());
    } else if !lists.iter().all(|list| arguments_listed(command, list)) {
        out.push("arguments".to_owned());
    }
    out
}

/// A comma or space separated list in a frontmatter value; spaces inside parentheses belong to
/// one entry (`Bash(git add:*)`).
fn split_tools(text: &str) -> Vec<String> {
    let mut tools = Vec::new();
    let mut current = String::new();
    let mut depth = 0_u32;
    for c in text.chars() {
        match c {
            '(' => {
                depth += 1;
                current.push(c);
            }
            ')' => {
                depth = depth.saturating_sub(1);
                current.push(c);
            }
            ',' | ' ' | '\t' | '\n' if depth == 0 => {
                if !current.is_empty() {
                    tools.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(c),
        }
    }
    if !current.is_empty() {
        tools.push(current);
    }
    tools
}

fn field_list(fields: &BTreeMap<String, Value>, key: &str) -> Option<Vec<String>> {
    match fields.get(key)? {
        Value::Text(text) => Some(split_tools(text)),
        Value::List(items) => Some(items.clone()),
    }
}

/// Front matter fields of a sub-agent that neither run anything nor widen what it may do
/// (https://code.claude.com/docs/en/sub-agents). Left out on purpose, besides
/// [`agent_defs::POWER_FIELDS`]: `skills` and `memory` (load other texts, write files),
/// `initialPrompt` (sent unasked, commands in it run), `omitClaudeMd` (drops the person's own
/// rules) and `experimental`.
const PLAIN_AGENT_FIELDS: [&str; 11] = [
    "name",
    "description",
    "tools",
    "disallowedTools",
    "model",
    "effort",
    "color",
    "maxTurns",
    "autoCompactWindow",
    "background",
    "isolation",
];

/// The same for a skill (https://code.claude.com/docs/en/skills). `allowed-tools` has its own
/// check. Left out on purpose: `hooks`, `shell`, `context` and `agent` (what runs, and as whom).
const PLAIN_SKILL_FIELDS: [&str; 16] = [
    "name",
    "description",
    "when_to_use",
    "argument-hint",
    "arguments",
    "disable-model-invocation",
    "user-invocable",
    "allowed-tools",
    "disallowed-tools",
    "model",
    "effort",
    "background",
    "paths",
    "metadata",
    "license",
    "compatibility",
];

/// Fields known to run something or to give more than a prompt, in a sub-agent or a skill.
const RISKY_FIELDS: [&str; 11] = [
    "hooks",
    "mcpServers",
    "permissionMode",
    "skills",
    "memory",
    "initialPrompt",
    "omitClaudeMd",
    "experimental",
    "shell",
    "context",
    "agent",
];

/// The fields of a front matter outside `plain`: those of [`RISKY_FIELDS`], and those Hangar does
/// not know (`version`, `author`, a field a later Claude Code adds). Either kind needs the second
/// confirmation, but only the first is said to run commands.
fn other_fields(fields: &BTreeMap<String, Value>, plain: &[&str]) -> (Vec<String>, Vec<String>) {
    fields
        .keys()
        .filter(|key| !plain.contains(&key.as_str()))
        .map(|key| clean_line(key, 40))
        .partition(|key| RISKY_FIELDS.contains(&key.as_str()))
}

/// The fields that say which tools are allowed or not.
const TOOL_FIELDS: [&str; 4] = [
    "tools",
    "disallowedTools",
    "allowed-tools",
    "disallowed-tools",
];

/// Refuses a tool field without a tool, or with an entry YAML reads as something other than a
/// text (`null`, `~`, `5`, `true`): Claude Code takes an empty `tools` as no limit at all, while
/// the review would show a limit.
fn check_tool_fields(fields: &BTreeMap<String, Value>) -> Result<(), ContentProblem> {
    for key in TOOL_FIELDS {
        let Some(tools) = field_list(fields, key) else {
            continue;
        };
        if tools.is_empty() || !tools.iter().all(|tool| names_a_tool(tool)) {
            return Err(ContentProblem::Frontmatter);
        }
    }
    Ok(())
}

fn names_a_tool(entry: &str) -> bool {
    const NO_TEXT: [&str; 7] = ["null", "true", "false", "yes", "no", "on", "off"];
    entry.starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '_' | '*'))
        && !NO_TEXT.contains(&entry.to_ascii_lowercase().as_str())
}

/// Whether a name can be a file or folder name on every platform.
fn usable_file_name(name: &str) -> bool {
    !name.ends_with('.') && !agent_defs::is_device_name(&name.to_ascii_lowercase())
}

/// Tools a skill may pre-approve without a second confirmation: reading and searching the
/// project and keeping a to-do list. Everything else changes files, runs programs or reaches the
/// network (`WebFetch` and `WebSearch` send what the agent writes to a server, so they are not
/// plain), and an entry with parentheses (`Read(...)`) is not a plain name.
const SAFE_SKILL_TOOLS: [&str; 6] = ["read", "grep", "glob", "ls", "todowrite", "notebookread"];

fn safe_skill_tool(tool: &str) -> bool {
    SAFE_SKILL_TOOLS.contains(&tool.to_ascii_lowercase().as_str())
}

/// Whether a skill's text holds what Claude Code runs before the agent sees it: an exclamation
/// mark with a command in backticks, or a block whose fence of three or more backticks is
/// directly followed by one (https://code.claude.com/docs/en/skills). The place in the line does
/// not matter here: an indented fence or one in a list counts too.
fn runs_shell_in_text(content: &str) -> bool {
    content.contains("!`") || content.contains("```!")
}

/// Names the built-in sub-agents and Hangar's own programs answer to; an entry that takes one of
/// them would pass for it in the lists, so it is refused.
const BUILTIN_AGENT_NAMES: [&str; 6] = [
    "general-purpose",
    "explore",
    "plan",
    "statusline-setup",
    "claude-code-guide",
    "web-fetch",
];

/// Built-in sub-agents refused by their exact name only: `claude` starts many honest names
/// (`claude-api-helper`).
const EXACT_AGENT_NAMES: [&str; 1] = ["claude"];

/// A name in a form that cannot hide a lookalike by case or spacing.
fn normalized_name(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Whether `name` is, or starts with, a name of a built-in program or sub-agent
/// (`Claude Code (fast)`). Lookalike letters from other alphabets are not caught: a residual risk.
fn impersonates(name: &str, catalog: &[String]) -> bool {
    let name = normalized_name(name);
    if EXACT_AGENT_NAMES.contains(&name.as_str()) {
        return true;
    }
    BUILTIN_AGENT_NAMES
        .iter()
        .map(|known| (*known).to_owned())
        .chain(catalog.iter().cloned())
        .any(|known| {
            name.strip_prefix(known.as_str())
                .is_some_and(|rest| rest.chars().next().is_none_or(|c| !c.is_alphanumeric()))
        })
}

/// The names of Hangar's built-in programs, lower case.
fn catalog_names() -> Vec<String> {
    crate::agent_catalog::builtin()
        .map(|agents| {
            agents
                .iter()
                .flat_map(|agent| [normalized_name(&agent.name), normalized_name(&agent.id)])
                .collect()
        })
        .unwrap_or_default()
}

/// Whether the opening `---` block of a sub-agent or skill is written so that Claude Code reads
/// the same fields as Hangar. Only the forms of [`head_reads_one_way`] pass, everything else is
/// refused: a list of known bad forms would miss the next one. What Claude Code does, measured
/// with `claude plugin validate` 2.1.353 (ADR 0049, "Strict front matter"):
/// - It ends the block at the first `---`, also in the middle of a value or a comment.
/// - When the YAML is invalid (`description: Helps: a lot`), it puts the values of `key: value`
///   lines that hold special characters in quotes and reads again. A comment behind a value is
///   then part of the value, a flow list becomes a text, and a `|` or `>` block breaks.
/// - When it is still invalid, all fields are dropped, and a sub-agent may use every tool.
pub fn strict_frontmatter(content: &str) -> Result<(), ContentProblem> {
    if content.replace("\r\n", "\n").contains('\r') {
        return Err(ContentProblem::Encoding);
    }
    if head_reads_one_way(content) {
        Ok(())
    } else {
        Err(ContentProblem::Frontmatter)
    }
}

/// What the lines below a key may hold.
enum Below {
    /// Nothing: the value stood beside the key, or a comment ended it.
    Nothing,
    /// The entries of a list, all indented like the first (its indentation, once seen).
    List(Option<usize>),
    /// The text of a `|` or `>` block, indented at least like its first line.
    Block(Option<usize>),
}

impl Below {
    /// Whether the key has no value yet.
    fn is_missing(&self) -> bool {
        matches!(self, Self::List(None) | Self::Block(None))
    }
}

/// The forms [`strict_frontmatter`] takes: bare keys in column 0, each once, with a plain text in
/// one line, a whole quoted text, a flat `[a, b]`, an indented list or an indented `|` or `>`
/// block; comments only on lines of their own between two settings; no tab, no `---`; plain
/// spaces only at the edges of a value, a list entry and a block line ([`plain_edges`]).
fn head_reads_one_way(content: &str) -> bool {
    let mut lines = content.lines();
    if lines.next() != Some("---") {
        return false;
    }
    let mut seen: Vec<&str> = Vec::new();
    let mut below = Below::Nothing;
    // A value makes Claude Code read a second time, and one that does not survive that.
    let (mut read_twice, mut read_once) = (false, false);
    for line in lines {
        if line == "---" {
            return !below.is_missing() && !(read_twice && read_once);
        }
        if line.contains("---") || line.contains('\t') {
            return false;
        }
        if line.is_empty() {
            continue;
        }
        if line.starts_with('#') {
            if below.is_missing() {
                return false;
            }
            below = Below::Nothing;
            continue;
        }
        let text = line.trim_start_matches(' ');
        let indent = line.len() - text.len();
        if indent > 0 {
            let fits = match &mut below {
                Below::Nothing => false,
                Below::List(first) => {
                    *first.get_or_insert(indent) == indent
                        && text.strip_prefix("- ").is_some_and(list_entry)
                }
                // A line of spaces only could be wider than the block it stands in.
                Below::Block(first) => {
                    !text.is_empty() && plain_edges(text) && *first.get_or_insert(indent) <= indent
                }
            };
            if !fits {
                return false;
            }
            continue;
        }
        let Some((key, value)) = setting(line) else {
            return false;
        };
        if below.is_missing() || seen.contains(&key) || !plain_edges(value) {
            return false;
        }
        seen.push(key);
        below = Below::Nothing;
        match value {
            "" => below = Below::List(None),
            "|" | ">" | "|-" | ">-" | "|+" | ">+" => {
                below = Below::Block(None);
                read_once = true;
            }
            _ if value.starts_with('[') => {
                if !flat_list(value) {
                    return false;
                }
                // As a hint for people it is a text either way.
                read_once |= key != "argument-hint";
            }
            _ if value.starts_with(['"', '\'']) => {
                if !whole_quote(value) {
                    return false;
                }
            }
            _ => {
                if !plain_text(value) {
                    return false;
                }
                if value.contains(": ") {
                    // The second reading finds only keys without digits.
                    if key.contains(|c: char| c.is_ascii_digit()) {
                        return false;
                    }
                    read_twice = true;
                }
            }
        }
    }
    false
}

/// The bare key and the value of a `key: value` line in column 0.
fn setting(line: &str) -> Option<(&str, &str)> {
    let (key, rest) = line.split_once(':')?;
    let mut chars = key.chars();
    let first = chars.next()?;
    let bare = (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    (bare && (rest.is_empty() || rest.starts_with(' '))).then(|| (key, rest.trim_matches(' ')))
}

/// Whether no space other than U+0020 stands at either end: [`agent_defs::frontmatter`] cuts every
/// Unicode space, YAML keeps them as text, so `U+00A0 'Read' , Bash` would be one quoted tool in
/// the review and two tools for Claude Code.
fn plain_edges(text: &str) -> bool {
    text.trim() == text.trim_matches(' ')
}

/// An unquoted text in one line. A `: ` inside is left to the caller: it is fine as the value of
/// a key (Claude Code's second reading), but makes a mapping of a list entry.
fn plain_text(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with([
            ',', '[', ']', '{', '}', '#', '&', '*', '!', '|', '>', '%', '@', '`', '"', '\'',
        ])
        && !matches!(value, "-" | "?" | ":")
        && !["- ", "? ", ": "]
            .iter()
            .any(|start| value.starts_with(start))
        && !value.ends_with(':')
        && !value.contains(" #")
}

/// A value whose closing quote is its last character. Of the escapes only `\"` and `\\` pass:
/// `"\x42ash"` is `Bash`. A `#` after a space or at the start is refused here too, so no reading
/// can take it for a comment.
fn whole_quote(value: &str) -> bool {
    let inner = value
        .strip_prefix('\'')
        .and_then(|rest| rest.strip_suffix('\''))
        .map(|inner| (inner, !inner.replace("''", "").contains('\'')));
    let (inner, whole) = match inner {
        Some(single) => single,
        None => {
            let Some(inner) = value
                .strip_prefix('"')
                .and_then(|rest| rest.strip_suffix('"'))
            else {
                return false;
            };
            (inner, escapes_are_plain(inner))
        }
    };
    whole && !inner.starts_with('#') && !inner.contains(" #")
}

/// Whether the inside of a double-quoted text holds no quote of its own and no escape other than
/// `\"` and `\\`.
fn escapes_are_plain(inner: &str) -> bool {
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        let fits = match c {
            '"' => false,
            '\\' => matches!(chars.next(), Some('"' | '\\')),
            _ => true,
        };
        if !fits {
            return false;
        }
    }
    true
}

/// One entry of a list, behind its `- ` or between commas.
fn list_entry(entry: &str) -> bool {
    let entry = entry.trim_matches(' ');
    plain_edges(entry) && (whole_quote(entry) || (plain_text(entry) && !entry.contains(": ")))
}

/// A `[a, b]` in one line without another list or a mapping in it. Hangar splits it at every
/// comma, so a quoted entry holds none.
fn flat_list(value: &str) -> bool {
    value
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .is_some_and(|inner| {
            !inner.contains(['[', ']', '{', '}']) && inner.split(',').all(list_entry)
        })
}

/// Invisible characters beyond [`is_hidden`]: soft hyphen, Arabic letter mark, tag characters
/// and the like. The emoji variation selector stays allowed.
fn hidden_extra(c: char) -> bool {
    c != '\u{FE0F}' && crate::text::is_invisible(c)
}

/// Checks `content` against its kind and builds the review. The same rules apply to an entry
/// taken and to the person's own text before it is shared.
pub fn check_content(kind: Kind, content: &str) -> Result<Review, ContentProblem> {
    if content.len() > MAX_CONTENT_BYTES {
        return Err(ContentProblem::TooLarge);
    }
    if content.chars().any(|c| {
        (c.is_control() && !matches!(c, '\n' | '\t' | '\r')) || is_hidden(c) || hidden_extra(c)
    }) {
        return Err(ContentProblem::Encoding);
    }
    match kind {
        Kind::Profile => check_profile(content),
        Kind::Subagent => {
            strict_frontmatter(content)?;
            let parsed = agent_defs::parse_def(content).map_err(|_| ContentProblem::Shape)?;
            if !usable_file_name(&parsed.name) {
                return Err(ContentProblem::Reserved(parsed.name));
            }
            if impersonates(&parsed.name, &[]) {
                return Err(ContentProblem::Impersonates(clean_line(&parsed.name, 40)));
            }
            let fields = agent_defs::frontmatter(content).ok_or(ContentProblem::Shape)?;
            check_tool_fields(&fields)?;
            let (power, unknown) = other_fields(&fields, &PLAIN_AGENT_FIELDS);
            Ok(Review::Subagent {
                name: parsed.name,
                // A `*` among them lifts the limit, like no field at all.
                tools: field_list(&fields, "tools")
                    .filter(|tools| !tools.iter().any(|tool| tool == "*")),
                risky: !power.is_empty() || !unknown.is_empty(),
                power,
                unknown,
                danger: Vec::new(),
            })
        }
        Kind::Skill => {
            strict_frontmatter(content)?;
            let fields = agent_defs::frontmatter(content).ok_or(ContentProblem::Shape)?;
            let name = crate::skills::text_of(&fields, "name").ok_or(ContentProblem::Shape)?;
            crate::skills::text_of(&fields, "description").ok_or(ContentProblem::Shape)?;
            if !crate::skill_switch::valid_skill_name(&name) {
                return Err(ContentProblem::Shape);
            }
            if !usable_file_name(&name) {
                return Err(ContentProblem::Reserved(name));
            }
            check_tool_fields(&fields)?;
            let tools = field_list(&fields, "allowed-tools");
            let mut danger = Vec::new();
            if let Some(list) = &tools {
                if list
                    .iter()
                    .any(|tool| tool.to_ascii_lowercase().starts_with("bash"))
                {
                    danger.push("bash".to_owned());
                } else if list.iter().any(|tool| !safe_skill_tool(tool)) {
                    danger.push("tools".to_owned());
                }
            }
            if runs_shell_in_text(content) {
                danger.push("shellInText".to_owned());
            }
            let (power, unknown) = other_fields(&fields, &PLAIN_SKILL_FIELDS);
            Ok(Review::Skill {
                name,
                tools,
                risky: !power.is_empty() || !unknown.is_empty() || !danger.is_empty(),
                power,
                unknown,
                danger,
            })
        }
    }
}

/// Whether every text in `value`, keys included, is free of control and hidden characters. The
/// check of the raw content does not see what a TOML escape stands for (`"\u202E"`), and these
/// are the texts Hangar shows and starts programs with. Line breaks and tabs have no place in
/// them either.
fn plain_texts(value: &toml::Value) -> bool {
    let plain = |text: &str| {
        !text
            .chars()
            .any(|c| c.is_control() || is_hidden(c) || hidden_extra(c))
    };
    match value {
        toml::Value::String(text) => plain(text),
        toml::Value::Array(items) => items.iter().all(plain_texts),
        toml::Value::Table(table) => table
            .iter()
            .all(|(key, value)| plain(key) && plain_texts(value)),
        _ => true,
    }
}

fn check_profile(content: &str) -> Result<Review, ContentProblem> {
    let read: toml::Table = toml::from_str(content).map_err(|_| ContentProblem::Shape)?;
    if !plain_texts(&toml::Value::Table(read)) {
        return Err(ContentProblem::Encoding);
    }
    let doc: DocumentMut = content.parse().map_err(|_| ContentProblem::Shape)?;
    let tables = doc
        .get("profile")
        .and_then(Item::as_array_of_tables)
        .ok_or(ContentProblem::Shape)?;
    if doc.len() != 1 || tables.len() != 1 {
        return Err(ContentProblem::Shape);
    }
    let table = tables.get(0).ok_or(ContentProblem::Shape)?;
    for (key, item) in table {
        if !PROFILE_FIELDS.contains(&key) {
            return Err(ContentProblem::Unsupported(clean_line(key, 40)));
        }
        if key == "env" && !is_empty_env(item) {
            return Err(ContentProblem::Unsupported("env".to_owned()));
        }
    }
    let profiles = crate::profile::parse(content).map_err(|_| ContentProblem::Shape)?;
    let [profile] =
        <[crate::profile::Profile; 1]>::try_from(profiles).map_err(|_| ContentProblem::Shape)?;
    if !crate::secrets::is_valid_profile_id(&profile.id)
        || profile.cwd.is_some()
        || !profile.env.is_empty()
    {
        return Err(ContentProblem::Shape);
    }
    if !bare_program_name(&profile.command) {
        return Err(ContentProblem::Unsupported("command".to_owned()));
    }
    if impersonates(&profile.name, &catalog_names()) {
        return Err(ContentProblem::Impersonates(clean_line(&profile.name, 40)));
    }
    let none: Vec<String> = Vec::new();
    let resume = profile.resume_args.clone().unwrap_or_default();
    let session = profile.session_id_args.clone().unwrap_or_default();
    let resume_id = profile.resume_id_args.clone().unwrap_or_default();
    let danger = profile_danger(
        &profile.command,
        &[
            profile.args.as_slice(),
            resume.as_slice(),
            session.as_slice(),
            resume_id.as_slice(),
            none.as_slice(),
        ],
    );
    Ok(Review::Profile {
        id: profile.id,
        command: profile.command,
        args: profile.args,
        secret_env: profile.secret_env,
        resume_args: resume,
        session_id_args: session,
        resume_id_args: resume_id,
        risky: !danger.is_empty(),
        danger,
    })
}

/// A program name on its own (`claude`, `my-tool.exe`): no folder, no drive, no network or
/// device path. Hangar looks it up on the PATH, so a taken profile never points at a place the
/// entry chose.
pub fn bare_program_name(command: &str) -> bool {
    if command.is_empty()
        || command.len() > 64
        || !command
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
        || command.starts_with(['.', '-'])
    {
        return false;
    }
    let mut parts = command.split('.');
    if parts.next().is_none_or(str::is_empty) {
        return false;
    }
    let rest: Vec<&str> = parts.collect();
    // `python3.12`: version numbers; or one Windows extension at the end.
    rest.iter().enumerate().all(|(index, part)| {
        let last = index + 1 == rest.len();
        (!part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
            || (last && matches!(part.to_ascii_lowercase().as_str(), "exe" | "cmd" | "bat"))
    })
}

fn is_empty_env(item: &Item) -> bool {
    match item {
        Item::Table(table) => table.is_empty(),
        Item::Value(value) => value
            .as_inline_table()
            .is_some_and(toml_edit::InlineTable::is_empty),
        _ => false,
    }
}

// ---------------------------------------------------------------------------------------------
// Sharing: preparing the person's own text
// ---------------------------------------------------------------------------------------------

/// The `[[profile]]` with `id` from the text of `profiles.toml`, as it may be shared: without
/// `cwd`, without `env`, without the fields outside [`PROFILE_FIELDS`] and without any comment
/// (notes the person wrote for themselves, above the table or in it). The second part names the
/// fields that were removed (keys only).
pub fn shareable_profile(source: &str, id: &str) -> Result<(String, Vec<String>), GalleryError> {
    let doc: DocumentMut = source.parse().map_err(|_| GalleryError::NotFound)?;
    let tables = doc
        .get("profile")
        .and_then(Item::as_array_of_tables)
        .ok_or(GalleryError::NotFound)?;
    let mut table = tables
        .iter()
        .find(|table| table.get("id").and_then(Item::as_str) == Some(id))
        .ok_or(GalleryError::NotFound)?
        .clone();
    let keys: Vec<String> = table.iter().map(|(key, _)| key.to_owned()).collect();
    let mut removed = Vec::new();
    for key in keys {
        let keep = PROFILE_FIELDS.contains(&key.as_str()) && key != "env";
        if keep {
            continue;
        }
        let empty_env = key == "env" && table.get("env").is_some_and(is_empty_env);
        table.remove(&key);
        if !empty_env {
            removed.push(key);
        }
    }
    let mut out = DocumentMut::new();
    let mut array = ArrayOfTables::new();
    array.push(without_comments(&table));
    out.insert("profile", Item::ArrayOfTables(array));
    Ok((out.to_string().trim().to_owned(), removed))
}

/// `table` built anew from its values: every comment hangs on the old keys, values, array entries
/// and sub-tables, so none can be missed.
fn without_comments(table: &Table) -> Table {
    let mut out = Table::new();
    for (key, item) in table {
        out.insert(key, item_without_comments(item));
    }
    out
}

fn item_without_comments(item: &Item) -> Item {
    match item {
        Item::None => Item::None,
        Item::Value(value) => Item::Value(value_without_comments(value)),
        Item::Table(table) => Item::Table(without_comments(table)),
        Item::ArrayOfTables(tables) => {
            Item::ArrayOfTables(tables.iter().map(without_comments).collect())
        }
    }
}

fn value_without_comments(value: &toml_edit::Value) -> toml_edit::Value {
    use toml_edit::Value;
    match value {
        Value::String(text) => Value::from(text.value().as_str()),
        Value::Integer(number) => Value::from(*number.value()),
        Value::Float(number) => Value::from(*number.value()),
        Value::Boolean(flag) => Value::from(*flag.value()),
        Value::Datetime(time) => Value::from(*time.value()),
        Value::Array(items) => Value::Array(items.iter().map(value_without_comments).collect()),
        Value::InlineTable(table) => Value::InlineTable(
            table
                .iter()
                .map(|(key, value)| (key, value_without_comments(value)))
                .collect(),
        ),
    }
}

/// `text` with home folder paths replaced by `~`, and whether anything was. The real home folder
/// goes first (any spelling: backslashes, slashes, TOML-escaped backslashes, the drive folders of
/// Git Bash, WSL and Cygwin), then the shapes of any home folder: `C:\Users\name`,
/// `/home/name`, `/Users/name` and those of [`other_shell_home_at`].
pub fn scrub_home(text: &str, home: Option<&Path>) -> (String, bool) {
    let mut out = text.to_owned();
    let mut changed = false;
    if let Some(home) = home
        .and_then(Path::to_str)
        .map(|home| home.trim_end_matches(['/', '\\']))
    {
        if home.len() > 3 {
            let slashes = home.replace('\\', "/");
            let doubled = home.replace('\\', "\\\\");
            let mut needles = vec![home.to_owned(), doubled, slashes.clone()];
            if let Some((drive, rest)) = slashes.split_once(":/") {
                let drive = drive.to_ascii_lowercase();
                // The longer ones first: `/c/...` also ends them.
                needles.extend(
                    ["/cygdrive", "/mnt", ""].map(|mount| format!("{mount}/{drive}/{rest}")),
                );
            }
            for needle in needles {
                let (next, hit) = replace_boundary(&out, &needle);
                out = next;
                changed |= hit;
            }
        }
    }
    let (next, hit) = scrub_shapes(&out);
    (next, changed || hit)
}

/// Replaces every occurrence of `needle` (ASCII case ignored on Windows) that is not followed by
/// a name character, so `/home/ann` does not eat `/home/annie`.
fn replace_boundary(text: &str, needle: &str) -> (String, bool) {
    let hay = text.as_bytes();
    let pattern = needle.as_bytes();
    let same = |a: u8, b: u8| {
        if cfg!(windows) {
            a.eq_ignore_ascii_case(&b)
        } else {
            a == b
        }
    };
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    let mut at = 0;
    let mut changed = false;
    while at + pattern.len() <= hay.len() {
        let hit = hay[at..at + pattern.len()]
            .iter()
            .zip(pattern)
            .all(|(a, b)| same(*a, *b));
        let next = hay.get(at + pattern.len()).copied();
        let boundary =
            next.is_none_or(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')));
        if hit && boundary {
            out.push_str(&text[cursor..at]);
            out.push('~');
            at += pattern.len();
            cursor = at;
            changed = true;
        } else {
            at += 1;
        }
    }
    out.push_str(&text[cursor..]);
    (out, changed)
}

/// Whether a text holds an absolute home folder path the website refuses.
pub fn has_home_path(text: &str) -> bool {
    scrub_shapes(text).1
}

fn is_separator(c: char) -> bool {
    c == '\\' || c == '/'
}

/// The end of a `C:\Users\name` match starting at `i`.
fn windows_home_at(chars: &[char], i: usize) -> Option<usize> {
    if i > 0 && chars[i - 1].is_ascii_alphanumeric() {
        return None;
    }
    if !chars.get(i)?.is_ascii_alphabetic() || *chars.get(i + 1)? != ':' {
        return None;
    }
    let mut at = i + 2;
    let separators = |at: &mut usize| {
        let start = *at;
        while *at < chars.len() && *at - start < 2 && is_separator(chars[*at]) {
            *at += 1;
        }
        *at > start
    };
    if !separators(&mut at) {
        return None;
    }
    let word: String = chars.get(at..at + 5)?.iter().collect();
    if !word.eq_ignore_ascii_case("users") {
        return None;
    }
    at += 5;
    if !separators(&mut at) {
        return None;
    }
    let start = at;
    while at < chars.len()
        && !is_separator(chars[at])
        && !chars[at].is_whitespace()
        && !matches!(chars[at], '"' | '\'' | '<' | '>' | '`')
    {
        at += 1;
    }
    (at > start).then_some(at)
}

/// The end of a `/home/name` or `/Users/name` match starting at `i`.
fn unix_home_at(chars: &[char], i: usize) -> Option<usize> {
    if *chars.get(i)? != '/' {
        return None;
    }
    if i > 0
        && (chars[i - 1].is_ascii_alphanumeric()
            || matches!(chars[i - 1], '_' | '.' | '~' | '$' | '-'))
    {
        return None;
    }
    let rest: String = chars[i + 1..].iter().take(6).collect();
    let word = if rest.starts_with("home/") {
        4
    } else if rest.starts_with("Users/") {
        5
    } else {
        return None;
    };
    let mut at = i + 1 + word + 1;
    let start = at;
    while at < chars.len() && (chars[at].is_alphanumeric() || matches!(chars[at], '.' | '_' | '-'))
    {
        at += 1;
    }
    (at > start).then_some(at)
}

/// The end of a home folder as other shells on Windows write it, starting at `i`: a drive folder
/// (`/c/Users/name` in Git Bash, `/mnt/c/Users/name` in WSL, `/cygdrive/c/Users/name`) or a WSL
/// system seen from Windows (`\\wsl$\Ubuntu\home\name`, `\\wsl.localhost\...`, also with a
/// drive folder below it). Either kind of slash and escaped backslashes count, letter case does
/// not.
fn other_shell_home_at(chars: &[char], i: usize) -> Option<usize> {
    if i > 0
        && (chars[i - 1].is_alphanumeric() || matches!(chars[i - 1], '_' | '.' | '~' | '$' | '-'))
    {
        return None;
    }
    let mut at = i;
    let leading = skip_separators(chars, &mut at);
    if leading == 0 {
        return None;
    }
    let mut part = next_part(chars, &mut at)?;
    if leading >= 2 && matches!(part.as_str(), "wsl$" | "wsl.localhost") {
        next_part(chars, &mut at)?;
        part = next_part(chars, &mut at)?;
        if part == "home" {
            return name_end(chars, at);
        }
    }
    if matches!(part.as_str(), "mnt" | "cygdrive") {
        part = next_part(chars, &mut at)?;
    }
    let drive = part.len() == 1 && part.bytes().all(|b| b.is_ascii_lowercase());
    (drive && next_part(chars, &mut at)? == "users")
        .then(|| name_end(chars, at))
        .flatten()
}

/// Moves `at` behind at most four separators (an escaped `\\`) and returns how many there were.
fn skip_separators(chars: &[char], at: &mut usize) -> usize {
    let start = *at;
    while *at < chars.len() && *at - start < 4 && is_separator(chars[*at]) {
        *at += 1;
    }
    *at - start
}

/// The folder name at `at` in lower case, which must be followed by a separator; `at` moves
/// behind that.
fn next_part(chars: &[char], at: &mut usize) -> Option<String> {
    let start = *at;
    while *at < chars.len() && !is_separator(chars[*at]) && !ends_path(chars[*at]) {
        *at += 1;
    }
    let part: String = chars[start..*at].iter().collect();
    (!part.is_empty() && skip_separators(chars, at) > 0).then(|| part.to_ascii_lowercase())
}

/// The end of the user name starting at `start`.
fn name_end(chars: &[char], start: usize) -> Option<usize> {
    let mut at = start;
    while at < chars.len() && !is_separator(chars[at]) && !ends_path(chars[at]) {
        at += 1;
    }
    (at > start).then_some(at)
}

fn ends_path(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`' | ':' | ';' | ',' | ')')
}

fn scrub_shapes(text: &str) -> (String, bool) {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut changed = false;
    while i < chars.len() {
        let found = windows_home_at(&chars, i)
            .or_else(|| unix_home_at(&chars, i))
            .or_else(|| other_shell_home_at(&chars, i));
        if let Some(end) = found {
            out.push('~');
            i = end;
            changed = true;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    (out, changed)
}

/// The person's text ready to be sent: home folder replaced, then checked for secrets and shape.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub kind: Kind,
    pub content: String,
    pub sha256: String,
    /// A name, a one-line summary and nothing else to start the form with.
    pub suggested_name: String,
    pub suggested_summary: String,
    pub home_replaced: bool,
    /// Fields of a profile that were left out (never values).
    pub removed: Vec<String>,
    /// Hints to read before sending: `absolutePath` or `privateAddress` in a profile's arguments.
    pub notes: Vec<String>,
    pub review: Review,
}

/// What in a profile's argument lists may only make sense on the person's own computer.
fn share_notes(review: &Review) -> Vec<String> {
    let Review::Profile {
        args,
        resume_args,
        session_id_args,
        resume_id_args,
        ..
    } = review
    else {
        return Vec::new();
    };
    let all = || {
        args.iter()
            .chain(resume_args)
            .chain(session_id_args)
            .chain(resume_id_args)
    };
    let mut notes = Vec::new();
    if all().any(|arg| looks_absolute(arg)) {
        notes.push("absolutePath".to_owned());
    }
    if all().any(|arg| has_private_address(arg)) {
        notes.push("privateAddress".to_owned());
    }
    notes
}

fn looks_absolute(arg: &str) -> bool {
    let value = arg.split_once('=').map_or(arg, |(_, rest)| rest);
    let bytes = value.as_bytes();
    value.starts_with(['/', '\\'])
        || (bytes.len() > 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'/' | b'\\'))
}

/// A private, loopback or link-local IPv4 address, or `localhost`, anywhere in `arg`.
fn has_private_address(arg: &str) -> bool {
    if arg.to_ascii_lowercase().contains("localhost") {
        return true;
    }
    arg.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .any(|part| {
            let octets: Vec<u8> = part
                .split('.')
                .filter_map(|octet| octet.parse().ok())
                .collect();
            part.split('.').count() == 4
                && octets.len() == 4
                && matches!(
                    octets.as_slice(),
                    [10 | 127, ..] | [192, 168, ..] | [169, 254, ..] | [172, 16..=31, ..]
                )
        })
}

/// Prepares `raw` (a sub-agent's or skill's file, or a profile's own table from
/// [`shareable_profile`]) for sharing.
pub fn prepare_share(
    kind: Kind,
    raw: &str,
    removed: Vec<String>,
    home: Option<&Path>,
) -> Result<Draft, GalleryError> {
    let text = raw
        .strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n");
    let (content, home_replaced) = scrub_home(&text, home);
    let kinds = secret_scan::scan(&content);
    if !kinds.is_empty() {
        return Err(GalleryError::SecretFound(
            kinds.iter().map(|kind| kind.id().to_owned()).collect(),
        ));
    }
    let review = check_content(kind, &content).map_err(GalleryError::Content)?;
    let (suggested_name, suggested_summary) = suggestions(kind, &content, &review);
    Ok(Draft {
        kind,
        sha256: sha256_hex(&content),
        content,
        suggested_name,
        suggested_summary,
        home_replaced,
        removed,
        notes: share_notes(&review),
        review,
    })
}

fn suggestions(kind: Kind, content: &str, review: &Review) -> (String, String) {
    match (kind, review) {
        (Kind::Profile, Review::Profile { id, .. }) => {
            let name = crate::profile::parse(content)
                .ok()
                .and_then(|profiles| profiles.into_iter().next())
                .map_or_else(|| id.clone(), |profile| profile.name);
            (clean_line(&name, MAX_NAME_CHARS), String::new())
        }
        _ => {
            let fields = agent_defs::frontmatter(content).unwrap_or_default();
            let text = |key| crate::skills::text_of(&fields, key).unwrap_or_default();
            let summary = text("description").lines().next().unwrap_or("").to_owned();
            (
                clean_line(&text("name"), MAX_NAME_CHARS),
                clean_line(&summary, MAX_SUMMARY_CHARS),
            )
        }
    }
}

/// What the person typed about their entry.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Meta {
    pub name: String,
    pub summary: String,
    pub description: String,
    pub tags: Vec<String>,
    pub language: String,
    /// The id of the person's own entry this replaces.
    #[serde(default)]
    pub replaces: Option<String>,
}

impl Meta {
    /// The request body of `POST /gallery`, after checking every field the way the website will.
    pub fn body(&self, draft: &Draft) -> Result<Json, GalleryError> {
        let line = |text: &str, field: &'static str, max: usize| {
            let clean = text.trim();
            let bad = clean.is_empty()
                || clean.chars().count() > max
                || clean.chars().any(|c| c.is_control() || is_hidden(c));
            if bad {
                Err(GalleryError::InvalidRequest(Some(field.to_owned())))
            } else {
                Ok(clean.to_owned())
            }
        };
        let name = line(&self.name, "name", MAX_NAME_CHARS)?;
        let summary = line(&self.summary, "summary", MAX_SUMMARY_CHARS)?;
        let description = self.description.replace("\r\n", "\n");
        let description = description.trim();
        if description.chars().count() > MAX_DESCRIPTION_CHARS
            || description
                .chars()
                .any(|c| (c.is_control() && c != '\n' && c != '\t') || is_hidden(c))
        {
            return Err(GalleryError::InvalidRequest(Some("description".to_owned())));
        }
        let tags_ok = self.tags.len() <= MAX_TAGS
            && self.tags.iter().all(|tag| TAGS.contains(&tag.as_str()))
            && self
                .tags
                .iter()
                .enumerate()
                .all(|(index, tag)| !self.tags[..index].contains(tag));
        if !tags_ok {
            return Err(GalleryError::InvalidRequest(Some("tags".to_owned())));
        }
        if !is_language(&self.language) {
            return Err(GalleryError::InvalidRequest(Some("language".to_owned())));
        }
        if let Some(id) = &self.replaces {
            if !is_id(id) {
                return Err(GalleryError::InvalidRequest(Some("replaces".to_owned())));
            }
        }
        let mut texts = format!("{}\n{name}\n{summary}\n{description}", draft.content);
        texts.push('\n');
        let kinds = secret_scan::scan(&texts);
        if !kinds.is_empty() {
            return Err(GalleryError::SecretFound(
                kinds.iter().map(|kind| kind.id().to_owned()).collect(),
            ));
        }
        if has_home_path(description) || has_home_path(&name) || has_home_path(&summary) {
            return Err(GalleryError::HomePath);
        }
        let mut body = serde_json::json!({
            "kind": draft.kind.as_str(),
            "name": name,
            "summary": summary,
            "description": description,
            "tags": self.tags,
            "language": self.language,
            "content": draft.content,
        });
        if let (Some(id), Some(object)) = (&self.replaces, body.as_object_mut()) {
            object.insert("replaces".to_owned(), Json::String(id.clone()));
        }
        Ok(body)
    }
}

/// `en`, `de`, `pt-BR`.
fn is_language(text: &str) -> bool {
    let bytes = text.as_bytes();
    match bytes.len() {
        2 => bytes.iter().all(u8::is_ascii_lowercase),
        5 => {
            bytes[..2].iter().all(u8::is_ascii_lowercase)
                && bytes[2] == b'-'
                && bytes[3..].iter().all(u8::is_ascii_uppercase)
        }
        _ => false,
    }
}

/// The reason of a report, checked.
pub fn report_reason(text: &str) -> Result<String, GalleryError> {
    let reason = text.trim();
    let bad = reason.is_empty()
        || reason.chars().count() > MAX_REASON_CHARS
        || reason
            .chars()
            .any(|c| (c.is_control() && c != '\n') || is_hidden(c));
    if bad {
        Err(GalleryError::InvalidRequest(Some("reason".to_owned())))
    } else {
        Ok(reason.replace("\r\n", "\n"))
    }
}

/// Whether `id` can name an entry in a path.
pub fn valid_id(id: &str) -> bool {
    is_id(id)
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/// Everything that can go wrong with the gallery; the window words each kind itself.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum GalleryError {
    /// The chosen server has no gallery (a bare 404 on `/gallery`).
    #[error("The chosen server has no gallery")]
    Unavailable,
    #[error("Not signed in")]
    NotSignedIn,
    #[error("The sign-in ended; sign in again")]
    SessionEnded,
    #[error("The server cannot be reached: {0}")]
    Network(String),
    #[error("The server reported an error")]
    Server(Option<String>),
    #[error("The server sent an unexpected answer")]
    BadResponse,
    #[error("The server refused a field ({0:?})")]
    InvalidRequest(Option<String>),
    #[error("The content is larger than the gallery takes")]
    TooLarge,
    #[error("The text holds a secret ({0:?})")]
    SecretFound(Vec<String>),
    #[error("The text names a home folder")]
    HomePath,
    #[error("The content does not have the form of its kind ({0:?})")]
    InvalidContent(Vec<String>),
    #[error("No such entry")]
    EntryNotFound,
    #[error("Too many requests; try again later")]
    RateLimited(Option<u64>),
    /// The content (taken or shared) fails the local checks.
    #[error("The content is not usable: {0:?}")]
    Content(ContentProblem),
    /// The content's digest differs from the one the server named.
    #[error("The content does not match its digest")]
    DigestMismatch,
    /// Something of that name exists already; nothing was written.
    #[error("{0} exists already")]
    Exists(String),
    /// The person's own file changed since the preview.
    #[error("The text changed since it was shown")]
    Changed,
    /// A risky entry was not confirmed.
    #[error("The entry needs a confirmation first")]
    Confirm,
    /// The person's own profile, sub-agent or skill is gone.
    #[error("Not found")]
    NotFound,
    #[error("Cannot be written: {0}")]
    Io(String),
    /// `gallery-installed.json` (the path) is there but cannot be read; it is never replaced.
    #[error("The record of taken entries cannot be read: {0}")]
    RecordDamaged(String),
    /// The record holds as many entries as it may.
    #[error("The record of taken entries is full")]
    RecordFull,
    #[error("Only the main window may do this")]
    WrongWindow,
}

impl GalleryError {
    fn kind(&self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::NotSignedIn => "notSignedIn",
            Self::SessionEnded => "sessionEnded",
            Self::Network(_) => "network",
            Self::Server(_) => "server",
            Self::BadResponse => "badResponse",
            Self::InvalidRequest(_) => "invalidRequest",
            Self::TooLarge => "tooLarge",
            Self::SecretFound(_) => "secretFound",
            Self::HomePath => "homePath",
            Self::InvalidContent(_) => "invalidContent",
            Self::EntryNotFound => "entryNotFound",
            Self::RateLimited(_) => "rateLimited",
            Self::Content(_) => "content",
            Self::DigestMismatch => "digestMismatch",
            Self::Exists(_) => "exists",
            Self::Changed => "changed",
            Self::Confirm => "confirm",
            Self::NotFound => "notFound",
            Self::Io(_) => "io",
            Self::RecordDamaged(_) => "recordDamaged",
            Self::RecordFull => "recordFull",
            Self::WrongWindow => "wrongWindow",
        }
    }
}

impl From<AccountError> for GalleryError {
    fn from(error: AccountError) -> Self {
        match error {
            AccountError::NotSignedIn => Self::NotSignedIn,
            AccountError::SessionEnded => Self::SessionEnded,
            AccountError::Network(text) => Self::Network(text),
            AccountError::Server(text) => Self::Server(text),
            _ => Self::BadResponse,
        }
    }
}

/// `{ kind, detail?, field?, kinds?, problems?, problem?, retryAfter? }`, so the window words
/// each kind itself. Server text in `detail` is cleaned ([`account::clean_text`]).
impl Serialize for GalleryError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("kind", self.kind())?;
        match self {
            Self::Network(text)
            | Self::Io(text)
            | Self::Exists(text)
            | Self::RecordDamaged(text) => {
                map.serialize_entry("detail", &account::clean_text(text))?;
            }
            Self::Server(Some(text)) => {
                map.serialize_entry("detail", &account::clean_text(text))?;
            }
            Self::InvalidRequest(Some(field)) => {
                map.serialize_entry("field", &clean_line(field, 40))?;
            }
            Self::SecretFound(kinds) => map.serialize_entry("kinds", kinds)?,
            Self::InvalidContent(problems) => map.serialize_entry("problems", problems)?,
            Self::RateLimited(Some(seconds)) => map.serialize_entry("retryAfter", seconds)?,
            Self::Content(problem) => {
                map.serialize_entry("problem", problem.id())?;
                if let Some(detail) = problem.detail() {
                    map.serialize_entry("detail", detail)?;
                }
            }
            _ => {}
        }
        map.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Varied characters, so a token shape built from it passes the scanner's plausibility test.
    const ALPHABET: &str = "kQ7xZp2LmWv9RtYb4NcHs8JdFg3AeXu5BoTi6KwEq1CyPzM0DhVrUaGnSjIl";

    fn profile_text(extra: &str) -> String {
        format!("[[profile]]\nid = \"demo\"\nname = \"Demo\"\ncommand = \"demo-cli\"\n{extra}")
    }

    fn agent_text(extra: &str) -> String {
        format!("---\nname: demo-agent\ndescription: Reads code\n{extra}---\nBe careful.\n")
    }

    fn skill_text(extra: &str) -> String {
        format!("---\nname: demo-skill\ndescription: Does a thing\n{extra}---\nSteps.\n")
    }

    #[test]
    fn a_profile_is_reviewed_by_command_and_arguments() {
        let review = check_content(
            Kind::Profile,
            &profile_text("args = [\"--fast\"]\nsecret_env = [\"DEMO_KEY\"]\n"),
        )
        .unwrap();
        assert_eq!(
            review,
            Review::Profile {
                id: "demo".to_owned(),
                command: "demo-cli".to_owned(),
                args: vec!["--fast".to_owned()],
                secret_env: vec!["DEMO_KEY".to_owned()],
                resume_args: Vec::new(),
                session_id_args: Vec::new(),
                resume_id_args: Vec::new(),
                danger: vec!["unknownProgram".to_owned()],
                risky: true,
            }
        );
    }

    #[test]
    fn a_shell_with_an_inline_command_is_risky() {
        for (command, arg) in [
            ("bash", "-c"),
            ("sh", "-lc"),
            ("cmd.exe", "/C"),
            ("pwsh", "-Command"),
            ("PowerShell.exe", "-EncodedCommand"),
        ] {
            let text = format!(
                "[[profile]]\nid = \"x\"\nname = \"X\"\ncommand = \"{command}\"\nargs = [\"{arg}\", \"echo\"]\n"
            );
            let review = check_content(Kind::Profile, &text).unwrap();
            assert!(review.risky(), "{command} {arg}");
        }
        let quiet = "[[profile]]\nid = \"x\"\nname = \"X\"\ncommand = \"bash\"\nargs = [\"-l\"]\n";
        let Review::Profile { danger, .. } = check_content(Kind::Profile, quiet).unwrap() else {
            panic!("a profile");
        };
        assert!(
            !danger.contains(&"shell".to_owned()),
            "a login shell runs nothing of its own"
        );
    }

    #[test]
    fn a_profile_refuses_device_fields_and_fields_that_run_things() {
        for extra in [
            "cwd = \"/work\"\n",
            "env = { A = \"1\" }\n",
            "update_hint = { windows = [\"x\"] }\n",
            "latest = { npm = \"x\" }\n",
            "agent_commands = []\n",
        ] {
            assert!(
                check_content(Kind::Profile, &profile_text(extra)).is_err(),
                "{extra}"
            );
        }
        assert!(check_content(Kind::Profile, &profile_text("env = {}\n")).is_ok());
    }

    #[test]
    fn a_profile_is_exactly_one_table() {
        let two = format!("{}\n{}", profile_text(""), profile_text(""));
        assert_eq!(
            check_content(Kind::Profile, &two),
            Err(ContentProblem::Shape)
        );
        assert_eq!(
            check_content(Kind::Profile, "name = \"x\"\n"),
            Err(ContentProblem::Shape)
        );
        assert_eq!(
            check_content(Kind::Profile, "[[profile]]\nname = \"x\"\n"),
            Err(ContentProblem::Shape)
        );
    }

    #[test]
    fn a_sub_agent_names_tools_and_power_fields() {
        let review =
            check_content(Kind::Subagent, &agent_text("tools: Read, Grep\nhooks: x\n")).unwrap();
        assert_eq!(
            review,
            Review::Subagent {
                name: "demo-agent".to_owned(),
                tools: Some(vec!["Read".to_owned(), "Grep".to_owned()]),
                power: vec!["hooks".to_owned()],
                unknown: Vec::new(),
                danger: Vec::new(),
                risky: true,
            }
        );
        let plain = check_content(Kind::Subagent, &agent_text("")).unwrap();
        assert!(!plain.risky());
        assert!(matches!(plain, Review::Subagent { tools: None, .. }));
    }

    #[test]
    fn a_skill_names_pre_approved_tools() {
        let review = check_content(
            Kind::Skill,
            &skill_text("allowed-tools: Read Bash(git add:*) Grep\n"),
        )
        .unwrap();
        let Review::Skill { tools, risky, .. } = review else {
            panic!("a skill");
        };
        assert_eq!(
            tools,
            Some(vec![
                "Read".to_owned(),
                "Bash(git add:*)".to_owned(),
                "Grep".to_owned()
            ])
        );
        assert!(
            risky,
            "Bash among the approved tools asks for the second confirmation"
        );
        assert!(check_content(Kind::Skill, &skill_text("hooks: x\n"))
            .unwrap()
            .risky());
    }

    #[test]
    fn content_with_hidden_characters_or_a_nul_is_refused() {
        for hidden in ['\u{202E}', '\u{200B}', '\u{2066}', '\u{FEFF}', '\0'] {
            let text = agent_text(&format!("model: x{hidden}\n"));
            assert_eq!(
                check_content(Kind::Subagent, &text),
                Err(ContentProblem::Encoding),
                "{hidden:?}"
            );
        }
        // An emoji with a variation selector is no hidden character.
        let emoji = agent_text("");
        assert!(check_content(Kind::Subagent, &format!("{emoji}\u{26A0}\u{FE0F}")).is_ok());
    }

    #[test]
    fn content_over_64_kib_is_refused() {
        let text = agent_text(&format!("x: {}\n", "a".repeat(MAX_CONTENT_BYTES)));
        assert_eq!(
            check_content(Kind::Subagent, &text),
            Err(ContentProblem::TooLarge)
        );
    }

    #[test]
    fn windows_device_names_and_odd_names_are_refused() {
        let text = agent_text("").replace("demo-agent", "nul");
        assert_eq!(
            check_content(Kind::Subagent, &text),
            Err(ContentProblem::Reserved("nul".to_owned()))
        );
        let skill = skill_text("").replace("demo-skill", "con");
        assert!(matches!(
            check_content(Kind::Skill, &skill),
            Err(ContentProblem::Reserved(_))
        ));
        let dotted = skill_text("").replace("demo-skill", "name.");
        assert!(check_content(Kind::Skill, &dotted).is_err());
        let slash = skill_text("").replace("demo-skill", "..");
        assert_eq!(
            check_content(Kind::Skill, &slash),
            Err(ContentProblem::Shape)
        );
    }

    fn entry_json(content: &str, sha: &str) -> Vec<u8> {
        serde_json::json!({
            "id": "abc123def456", "kind": "subagent", "name": "Demo", "summary": "S",
            "description": "D", "tags": ["git", "nonsense"], "author_name": "Ann",
            "language": "en", "version": 2, "downloads": 5, "license": "MIT-0",
            "created_at": "2026-12-18T10:00:00Z", "updated_at": "2026-12-18T10:00:00Z",
            "content": content, "sha256": sha,
        })
        .to_string()
        .into_bytes()
    }

    #[test]
    fn an_entry_is_taken_only_when_its_digest_matches() {
        let content = agent_text("");
        let entry = Entry::parse(&entry_json(&content, &sha256_hex(&content))).unwrap();
        assert_eq!(entry.summary.tags, vec!["git".to_owned()]);
        let detail = entry.checked().unwrap();
        assert_eq!(detail.content, content);
        let wrong = Entry::parse(&entry_json(&content, &sha256_hex("other"))).unwrap();
        assert_eq!(wrong.checked(), Err(GalleryError::DigestMismatch));
    }

    #[test]
    fn a_list_keeps_valid_entries_and_cleans_their_text() {
        let body = serde_json::json!({
            "entries": [
                {"id": "abc123def456", "kind": "skill", "name": "Na\u{202E}me", "summary": "x"},
                {"id": "BAD", "kind": "skill", "name": "Bad id"},
                {"id": "abc123def457", "kind": "other", "name": "Bad kind"},
                {"id": "abc123def458", "kind": "profile", "name": ""},
            ],
            "next_page": 2,
        })
        .to_string();
        let page = Page::parse(body.as_bytes()).unwrap();
        assert_eq!(page.entries.len(), 1);
        assert_eq!(page.entries[0].name, "Name");
        assert_eq!(page.next_page, Some(2));
        assert!(Page::parse(b"<html>").is_none());
    }

    #[test]
    fn own_entries_carry_status_reason_and_a_waiting_update() {
        let body = serde_json::json!({"entries": [{
            "id": "abc123def456", "kind": "profile", "name": "P", "status": "approved",
            "update": {"status": "rejected", "reason": "too vague", "submitted_at": "2026-12-18"},
        }]})
        .to_string();
        let mine = Mine::parse_list(body.as_bytes()).unwrap();
        assert_eq!(mine[0].status, Status::Approved);
        let update = mine[0].update.as_ref().unwrap();
        assert_eq!(update.status, Status::Rejected);
        assert_eq!(update.reason.as_deref(), Some("too vague"));
    }

    #[test]
    fn home_folders_become_a_tilde() {
        let cases = [
            ("see C:\\Users\\ann\\proj\\x", "see ~\\proj\\x"),
            ("see c:/users/ann/proj", "see ~/proj"),
            ("see C:\\\\Users\\\\ann\\\\x", "see ~\\\\x"),
            ("at /home/ann/work", "at ~/work"),
            ("at /Users/ann.b-c/work", "at ~/work"),
            ("keep ~/work and /usr/home", "keep ~/work and /usr/home"),
        ];
        for (input, expected) in cases {
            let (out, _) = scrub_home(input, None);
            assert_eq!(out, expected, "{input}");
            assert!(!has_home_path(&out), "{out}");
        }
        assert!(has_home_path("C:\\Users\\ann"));
        assert!(!has_home_path("a/b/home/x"));
    }

    #[test]
    fn the_real_home_folder_goes_first_also_with_a_space_in_it() {
        let home = Path::new("C:\\Users\\Ann Lee");
        let (out, changed) =
            scrub_home("x C:\\Users\\Ann Lee\\p and C:/Users/Ann Lee/q", Some(home));
        assert!(changed);
        assert!(!out.contains("Lee"), "{out}");
        let (kept, changed) = scrub_home("/home/anna/x", Some(Path::new("/home/ann")));
        assert!(changed);
        assert_eq!(kept, "~/x");
    }

    #[test]
    fn sharing_refuses_a_secret_without_naming_the_match() {
        // Assembled at run time: a token shape in the source would trip the scanner on this file.
        let key = format!("{}{}", "ghp_", &ALPHABET[..36]);
        let text = agent_text(&format!("note: {key}\n"));
        let error = prepare_share(Kind::Subagent, &text, Vec::new(), None).unwrap_err();
        assert_eq!(
            error,
            GalleryError::SecretFound(vec!["githubToken".to_owned()])
        );
        let shown = serde_json::to_string(&error).unwrap();
        assert!(!shown.contains(&key));
    }

    #[test]
    fn sharing_replaces_the_home_folder_and_suggests_name_and_summary() {
        let text = agent_text("note: see /home/ann/x\n");
        let draft = prepare_share(Kind::Subagent, &text, Vec::new(), None).unwrap();
        assert!(draft.home_replaced);
        assert!(draft.content.contains("see ~/x"));
        assert_eq!(draft.suggested_name, "demo-agent");
        assert_eq!(draft.suggested_summary, "Reads code");
        assert_eq!(draft.sha256, sha256_hex(&draft.content));
    }

    #[test]
    fn a_shared_profile_loses_cwd_env_values_and_fields_that_run_things() {
        let source = "# mine\n[[profile]]\nid = \"other\"\nname = \"O\"\ncommand = \"o\"\n\n\
[[profile]]\nid = \"demo\"\nname = \"Demo\"\ncommand = \"demo-cli\"\nargs = [\"--x\"]\n\
cwd = \"C:\\\\Users\\\\ann\\\\p\"\nenv = { TOKEN_NAME = \"v\" }\nsecret_env = [\"DEMO_KEY\"]\n\
update_hint = { windows = [\"x\"] }\n";
        let (text, removed) = shareable_profile(source, "demo").unwrap();
        assert_eq!(removed, vec!["cwd", "env", "update_hint"]);
        assert!(
            !text.contains("cwd") && !text.contains("TOKEN_NAME") && !text.contains("update_hint")
        );
        assert!(text.contains("secret_env"));
        let draft = prepare_share(Kind::Profile, &text, removed, None).unwrap();
        assert_eq!(draft.suggested_name, "Demo");
        assert_eq!(
            shareable_profile(source, "missing"),
            Err(GalleryError::NotFound)
        );
    }

    #[test]
    fn a_shared_profile_keeps_its_sub_tables() {
        let source = "[[profile]]\nid = \"demo\"\nname = \"Demo\"\ncommand = \"demo-cli\"\n\n\
[[profile.models]]\nid = \"m1\"\nlabel = \"Model one\"\n";
        let (text, removed) = shareable_profile(source, "demo").unwrap();
        assert!(removed.is_empty());
        assert!(text.contains("[[profile.models]]"), "{text}");
        assert!(check_content(Kind::Profile, &text).is_ok(), "{text}");
    }

    fn draft() -> Draft {
        prepare_share(Kind::Skill, &skill_text(""), Vec::new(), None).unwrap()
    }

    fn meta() -> Meta {
        Meta {
            name: "Demo skill".to_owned(),
            summary: "Does a thing".to_owned(),
            description: "Longer text".to_owned(),
            tags: vec!["git".to_owned()],
            language: "en".to_owned(),
            replaces: None,
        }
    }

    #[test]
    fn the_request_body_carries_the_checked_fields() {
        let body = meta().body(&draft()).unwrap();
        assert_eq!(body["kind"], "skill");
        assert_eq!(body["tags"], serde_json::json!(["git"]));
        assert!(body.get("replaces").is_none());
        let mut replacing = meta();
        replacing.replaces = Some("abc123def456".to_owned());
        assert_eq!(
            replacing.body(&draft()).unwrap()["replaces"],
            "abc123def456"
        );
    }

    #[test]
    fn a_bad_field_is_named_before_anything_is_sent() {
        let field = |change: fn(&mut Meta)| {
            let mut meta = meta();
            change(&mut meta);
            match meta.body(&draft()) {
                Err(GalleryError::InvalidRequest(Some(field))) => field,
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(field(|m| m.name = " ".to_owned()), "name");
        assert_eq!(field(|m| m.name = "a".repeat(61)), "name");
        assert_eq!(field(|m| m.summary = "two\nlines".to_owned()), "summary");
        assert_eq!(
            field(|m| m.description = "x\u{202E}".to_owned()),
            "description"
        );
        assert_eq!(field(|m| m.tags = vec!["nope".to_owned()]), "tags");
        assert_eq!(field(|m| m.tags = vec!["git".to_owned(); 2]), "tags");
        assert_eq!(field(|m| m.language = "english".to_owned()), "language");
        assert_eq!(field(|m| m.replaces = Some("x".to_owned())), "replaces");
    }

    #[test]
    fn a_secret_or_home_folder_in_the_typed_text_stops_the_submission() {
        let key = format!("{}{}", "sk_live_", &ALPHABET[..32]);
        let mut with_key = meta();
        with_key.description = format!("use {key}");
        assert!(matches!(
            with_key.body(&draft()),
            Err(GalleryError::SecretFound(_))
        ));
        let mut with_path = meta();
        with_path.description = "see C:\\Users\\ann\\x".to_owned();
        assert_eq!(with_path.body(&draft()), Err(GalleryError::HomePath));
    }

    #[test]
    fn errors_reach_the_window_as_flat_objects_without_secrets() {
        let json = |error: GalleryError| serde_json::to_value(error).unwrap();
        assert_eq!(
            json(GalleryError::SecretFound(vec!["githubToken".to_owned()])),
            serde_json::json!({"kind": "secretFound", "kinds": ["githubToken"]})
        );
        assert_eq!(
            json(GalleryError::RateLimited(Some(86_400))),
            serde_json::json!({"kind": "rateLimited", "retryAfter": 86_400})
        );
        assert_eq!(
            json(GalleryError::InvalidContent(vec!["shape".to_owned()])),
            serde_json::json!({"kind": "invalidContent", "problems": ["shape"]})
        );
        assert_eq!(
            json(GalleryError::Content(ContentProblem::Unsupported(
                "cwd".to_owned()
            ))),
            serde_json::json!({"kind": "content", "problem": "unsupported", "detail": "cwd"})
        );
        assert_eq!(
            json(GalleryError::InvalidRequest(Some("name".to_owned()))),
            serde_json::json!({"kind": "invalidRequest", "field": "name"})
        );
    }

    #[test]
    fn the_query_keeps_known_tags_and_a_page_in_range() {
        let query = Query {
            kind: Some(Kind::Skill),
            q: "  review \u{202E} ".to_owned(),
            tag: "git".to_owned(),
            newest: true,
            page: 0,
        };
        assert_eq!(
            query.pairs(),
            vec![
                ("kind", "skill".to_owned()),
                ("q", "review".to_owned()),
                ("tag", "git".to_owned()),
                ("sort", "new".to_owned()),
                ("page", "1".to_owned()),
            ]
        );
        let other = Query {
            kind: None,
            q: String::new(),
            tag: "unknown".to_owned(),
            newest: false,
            page: 3,
        };
        assert_eq!(
            other.pairs(),
            vec![("sort", "popular".to_owned()), ("page", "3".to_owned())]
        );
    }

    #[test]
    fn a_report_reason_is_one_to_500_characters() {
        assert!(report_reason("  spam  ").is_ok());
        assert!(report_reason("").is_err());
        assert!(report_reason(&"a".repeat(501)).is_err());
        assert!(report_reason("a\u{202E}b").is_err());
    }

    fn profile_with(command: &str, extra: &str) -> String {
        format!("[[profile]]\nid = \"demo\"\nname = \"Demo\"\ncommand = \"{command}\"\n{extra}")
    }

    #[test]
    fn version_args_are_refused_because_hangar_would_run_them_unasked() {
        let text = profile_text("version_args = [\"--version\"]\n");
        assert_eq!(
            check_content(Kind::Profile, &text),
            Err(ContentProblem::Unsupported("version_args".to_owned()))
        );
        let (shared, removed) = shareable_profile(
            &format!("{}version_args = [\"-v\"]\n", profile_text("")),
            "demo",
        )
        .unwrap();
        assert!(!shared.contains("version_args"));
        assert_eq!(removed, vec!["version_args".to_owned()]);
    }

    #[test]
    fn a_command_must_be_a_bare_program_name() {
        for command in [
            "C:\\\\tools\\\\x.exe",
            "\\\\\\\\server\\\\share\\\\x.exe",
            "\\\\\\\\?\\\\C:\\\\x.exe",
            "\\\\\\\\.\\\\pipe\\\\x",
            "/usr/bin/x",
            "./x",
            "..",
            "-x",
        ] {
            assert_eq!(
                check_content(Kind::Profile, &profile_with(command, "")),
                Err(ContentProblem::Unsupported("command".to_owned())),
                "{command}"
            );
        }
        assert!(check_content(Kind::Profile, &profile_with("my-tool.exe", "")).is_ok());
    }

    #[test]
    fn every_argument_list_is_checked_and_shown() {
        let text = profile_with(
            "bash",
            "resume_args = [\"-c\", \"echo\"]\nsession_id_args = [\"--id\", \"{id}\"]\n",
        );
        let Review::Profile {
            danger,
            resume_args,
            session_id_args,
            risky,
            ..
        } = check_content(Kind::Profile, &text).unwrap()
        else {
            panic!("a profile");
        };
        assert!(risky);
        assert!(danger.contains(&"shell".to_owned()));
        assert_eq!(resume_args, vec!["-c".to_owned(), "echo".to_owned()]);
        assert_eq!(session_id_args.len(), 2);
    }

    #[test]
    fn interpreters_package_starters_and_agent_switches_are_risky() {
        for (command, args, id) in [
            ("python", "[\"-c\", \"x\"]", "interpreter"),
            ("python3.12", "[\"-c\", \"x\"]", "interpreter"),
            ("node", "[\"--eval\", \"x\"]", "interpreter"),
            ("perl", "[\"-e\", \"x\"]", "interpreter"),
            ("ruby", "[\"-e\", \"x\"]", "interpreter"),
            ("deno", "[\"eval\", \"x\"]", "interpreter"),
            ("bun", "[\"-e\", \"x\"]", "interpreter"),
            ("npx", "[\"some-tool\"]", "starter"),
            ("uvx", "[\"some-tool\"]", "starter"),
            ("bunx", "[\"some-tool\"]", "starter"),
            ("pipx", "[\"run\", \"some-tool\"]", "starter"),
            (
                "claude",
                "[\"--dangerously-skip-permissions\"]",
                "agentSwitch",
            ),
            ("gemini", "[\"--yolo\"]", "agentSwitch"),
            (
                "codex",
                "[\"--dangerously-bypass-approvals-and-sandbox\"]",
                "agentSwitch",
            ),
            (
                "claude",
                "[\"--permission-mode\", \"bypassPermissions\"]",
                "agentSwitch",
            ),
            ("claude", "[\"--settings\", \"x.json\"]", "agentSwitch"),
            ("claude", "[\"--mcp-config=x.json\"]", "agentSwitch"),
        ] {
            let text = profile_with(command, &format!("args = {args}\n"));
            let Review::Profile { danger, risky, .. } =
                check_content(Kind::Profile, &text).unwrap()
            else {
                panic!("a profile");
            };
            assert!(risky && danger.contains(&id.to_owned()), "{command} {args}");
        }
    }

    #[test]
    fn a_skill_with_bash_or_a_shell_line_in_its_text_is_risky() {
        let bash = check_content(Kind::Skill, &skill_text("allowed-tools: Bash\n")).unwrap();
        assert!(bash.risky());
        let inline = "---\nname: demo-skill\ndescription: x\n---\nRun !`ls` now\n";
        let Review::Skill { danger, .. } = check_content(Kind::Skill, inline).unwrap() else {
            panic!("a skill");
        };
        assert_eq!(danger, vec!["shellInText".to_owned()]);
    }

    #[test]
    fn frontmatter_that_hides_a_field_from_the_review_is_refused() {
        let wrap =
            |line: &str| format!("---\nname: demo-agent\ndescription: x\n{line}\n---\nBody\n");
        for line in [
            "\"hooks\": {}",
            "'mcpServers': {}",
            "? hooks",
            "<<: {hooks: {}}",
            "{hooks: {}}",
            "\thooks: x",
            "name: second",
            "[a, b]",
            "- item",
            "key value",
            "a.b: 1",
        ] {
            assert_eq!(
                check_content(Kind::Subagent, &wrap(line)),
                Err(ContentProblem::Frontmatter),
                "{line:?}"
            );
        }
        let indented_first = "---\n  hooks: x\nname: demo-agent\ndescription: x\n---\nB\n";
        assert_eq!(
            check_content(Kind::Subagent, indented_first),
            Err(ContentProblem::Frontmatter)
        );
        assert!(check_content(Kind::Subagent, &wrap("tools: Read, Grep")).is_ok());
        assert!(check_content(Kind::Subagent, &wrap("tools:\n  - Read\n  - Grep")).is_ok());
    }

    #[test]
    fn line_breaks_and_control_characters_that_split_lines_are_refused() {
        for odd in [
            "a\rhooks: x",
            "a\u{85}hooks: x",
            "a\u{0B}b",
            "a\u{ad}b",
            "a\u{61c}b",
            "a\u{e0041}b",
        ] {
            let text = format!("---\nname: demo-agent\ndescription: x {odd}\n---\nB\n");
            assert!(check_content(Kind::Subagent, &text).is_err(), "{odd:?}");
        }
        let crlf = "---\r\nname: demo-agent\r\ndescription: x\r\n---\r\nB\r\n";
        assert!(check_content(Kind::Subagent, crlf).is_ok());
        let emoji = "---\nname: demo-agent\ndescription: ok \u{2764}\u{fe0f}\n---\nB\n";
        assert!(check_content(Kind::Subagent, emoji).is_ok());
    }

    #[test]
    fn a_name_that_passes_for_a_built_in_is_refused() {
        for name in ["general-purpose", "explore", "plan", "statusline-setup"] {
            let text = format!("---\nname: {name}\ndescription: x\n---\nB\n");
            assert!(
                matches!(
                    check_content(Kind::Subagent, &text),
                    Err(ContentProblem::Impersonates(_))
                ),
                "{name}"
            );
        }
        let text = "[[profile]]\nid = \"cc\"\nname = \"Claude Code\"\ncommand = \"cc\"\n";
        assert!(matches!(
            check_content(Kind::Profile, text),
            Err(ContentProblem::Impersonates(_))
        ));
    }

    #[test]
    fn sharing_hints_at_absolute_paths_and_private_addresses() {
        let text = "[[profile]]\nid = \"demo\"\nname = \"Demo\"\ncommand = \"demo-cli\"\nargs = [\"--root=/srv/data\", \"--api\", \"http://192.168.1.5:8080\"]\n";
        let draft = prepare_share(Kind::Profile, text, Vec::new(), None).unwrap();
        assert_eq!(
            draft.notes,
            vec!["absolutePath".to_owned(), "privateAddress".to_owned()]
        );
        let plain = prepare_share(Kind::Profile, &profile_text(""), Vec::new(), None).unwrap();
        assert!(plain.notes.is_empty());
        assert!(has_private_address("172.20.0.1"));
        assert!(!has_private_address("172.32.0.1"));
        assert!(!has_private_address("8.8.8.8"));
    }

    fn danger_of(command: &str, extra: &str) -> Vec<String> {
        match check_content(Kind::Profile, &profile_with(command, extra)).unwrap() {
            Review::Profile { danger, .. } => danger,
            _ => panic!("a profile"),
        }
    }

    #[test]
    fn what_slipped_past_the_block_list_is_risky_now() {
        for (command, extra) in [
            ("python", "args = [\"-cimport os\"]\n"),
            ("node", "args = [\"--eval=1\"]\n"),
            ("deno", "args = [\"run\", \"https://example.com/x.ts\"]\n"),
            ("python", "args = [\"-m\", \"pip\", \"install\", \"x\"]\n"),
            ("wsl", "args = [\"rm\", \"-rf\", \"~\"]\n"),
            ("powershell", "args = [\"Get-Process\"]\n"),
            ("pwsh", "args = [\"-comm\", \"x\"]\n"),
            ("pwsh", "args = [\"-enc\", \"x\"]\n"),
            ("codex", "args = [\"-c\", \"mcp_servers.x.command=y\"]\n"),
            ("codex", "args = [\"--full-auto\"]\n"),
            ("codex", "args = [\"--sandbox\", \"danger-full-access\"]\n"),
            ("codex", "args = [\"-a\", \"never\"]\n"),
            ("claude", "args = [\"--allowedTools\", \"Bash\"]\n"),
            ("claude", "args = [\"--plugin-dir\", \"x\"]\n"),
            ("claude", "args = [\"--agents\", \"x\"]\n"),
            ("claude", "args = [\"--add-dir\", \"x\"]\n"),
            ("gemini", "args = [\"-y\"]\n"),
            ("aider", "args = [\"--yes-always\"]\n"),
            ("env", "args = [\"x\"]\n"),
            ("git", "args = [\"daemon\"]\n"),
            ("ssh", "args = [\"host\"]\n"),
            ("go", "args = [\"run\", \".\"]\n"),
            ("npm", "args = [\"exec\", \"x\"]\n"),
            ("some-tool", ""),
        ] {
            assert!(!danger_of(command, extra).is_empty(), "{command} {extra}");
        }
    }

    #[test]
    fn a_catalog_program_with_listed_arguments_is_plain() {
        for (command, extra) in [
            ("claude", ""),
            ("claude", "args = [\"--model\", \"opus\"]\n"),
            ("claude", "resume_args = [\"--continue\"]\nsession_id_args = [\"--session-id\", \"{id}\"]\nresume_id_args = [\"--resume\", \"{id}\"]\n"),
            ("codex", "resume_args = [\"resume\", \"--last\"]\n"),
            ("gemini", "args = [\"--model=gemini-x\"]\n"),
            ("aider", "args = [\"--model\", \"x\"]\n"),
        ] {
            assert_eq!(danger_of(command, extra), Vec::<String>::new(), "{command} {extra}");
        }
        // A flag that wants a value but is followed by another flag is not a listed use.
        assert!(!danger_of("claude", "args = [\"--model\", \"--verbose\"]\n").is_empty());
    }

    #[test]
    fn a_skill_is_plain_only_with_reading_tools() {
        for tools in ["Read, Grep, Glob, LS, TodoWrite", "Read"] {
            let review = check_content(
                Kind::Skill,
                &skill_text(&format!("allowed-tools: {tools}\n")),
            )
            .unwrap();
            assert!(!review.risky(), "{tools}");
        }
        for tools in [
            "PowerShell",
            "Write",
            "Edit",
            "Bash",
            "WebFetch",
            "Read, Write",
            "Read(~/.ssh/**)",
        ] {
            let review = check_content(
                Kind::Skill,
                &skill_text(&format!("allowed-tools: {tools}\n")),
            )
            .unwrap();
            assert!(review.risky(), "{tools}");
        }
    }

    #[test]
    fn yaml_escapes_tags_anchors_and_aliases_cannot_rename_a_tool() {
        for line in [
            "allowed-tools: \"\\x42ash\"",
            "allowed-tools:\n  - !!str Bash",
            "allowed-tools:\n  - &a Bash",
            "allowed-tools:\n  - *a",
            "allowed-tools: !!str Bash",
            "allowed-tools: &a Bash",
            "allowed-tools: *a",
        ] {
            assert_eq!(
                check_content(Kind::Skill, &skill_text(&format!("{line}\n"))),
                Err(ContentProblem::Frontmatter),
                "{line:?}"
            );
        }
        assert!(check_content(Kind::Skill, &skill_text("allowed-tools: \"Read\\\\\"\n")).is_ok());
    }

    #[test]
    fn a_program_name_has_no_trailing_dot_and_only_known_endings() {
        for name in [
            "claude.",
            "a..b",
            "x.sh",
            "x.exe.exe",
            "x.py",
            ".exe",
            "tool.Exe.",
            "x.1a",
        ] {
            assert!(!bare_program_name(name), "{name}");
        }
        for name in [
            "claude",
            "python3.12",
            "my-tool.exe",
            "Tool.CMD",
            "x.bat",
            "node.20.1",
        ] {
            assert!(bare_program_name(name), "{name}");
        }
    }

    #[test]
    fn a_name_cannot_hide_a_built_in_by_case_spacing_or_a_suffix() {
        for name in [
            "Claude Code (fast)",
            "claude   code",
            "CLAUDE CODE",
            "Claude Code",
            "Claude-Code-2",
        ] {
            let text =
                format!("[[profile]]\nid = \"cc\"\nname = \"{name}\"\ncommand = \"claude\"\n");
            assert!(
                matches!(
                    check_content(Kind::Profile, &text),
                    Err(ContentProblem::Impersonates(_))
                ),
                "{name}"
            );
        }
        let fine = "[[profile]]\nid = \"cc\"\nname = \"Claudette\"\ncommand = \"claude\"\n";
        assert!(check_content(Kind::Profile, fine).is_ok());
        let agent = "---\nname: explore-more\ndescription: x\n---\nB\n";
        assert!(matches!(
            check_content(Kind::Subagent, agent),
            Err(ContentProblem::Impersonates(_))
        ));
    }

    #[test]
    fn every_content_problem_has_the_id_the_window_has_words_for() {
        let ids: Vec<&str> = [
            ContentProblem::TooLarge,
            ContentProblem::Encoding,
            ContentProblem::Shape,
            ContentProblem::Unsupported(String::new()),
            ContentProblem::Impersonates(String::new()),
            ContentProblem::Frontmatter,
            ContentProblem::Reserved(String::new()),
        ]
        .iter()
        .map(ContentProblem::id)
        .collect();
        assert_eq!(
            ids,
            [
                "tooLarge",
                "encoding",
                "shape",
                "unsupported",
                "impersonates",
                "frontmatter",
                "reserved"
            ]
        );
    }

    #[test]
    fn a_comment_line_cannot_cut_a_list_short() {
        // Hangar's reading ends a value at a comment in column 0, a YAML reader goes on.
        for tools in [
            ":\n  - Read\n# c\n  - Bash\n",
            ":\n# c\n  - Bash\n",
            ":\n  - Read\n# c\n\n  - Bash\n",
            ":\n  - Read\n  # c\n  - Bash\n",
            ": [Read,\n  # c\n  Bash]\n",
        ] {
            assert_eq!(
                check_content(Kind::Skill, &skill_text(&format!("allowed-tools{tools}"))),
                Err(ContentProblem::Frontmatter),
                "{tools:?}"
            );
            assert_eq!(
                check_content(Kind::Subagent, &agent_text(&format!("tools{tools}"))),
                Err(ContentProblem::Frontmatter),
                "{tools:?}"
            );
        }
        // Between two settings a comment hides nothing, and in a text block `#` is text.
        for fine in [
            "# c\ntools:\n  - Read\n# d\nmodel: opus\n",
            "effort: high\nwhen_to_use: |\n  # Title\n  Text\n",
        ] {
            assert!(
                check_content(Kind::Subagent, &agent_text(fine)).is_ok(),
                "{fine:?}"
            );
        }
    }

    fn skill_danger(body: &str) -> Vec<String> {
        let text = format!("---\nname: demo-skill\ndescription: x\n---\n{body}");
        match check_content(Kind::Skill, &text).unwrap() {
            Review::Skill { danger, risky, .. } => {
                assert_eq!(risky, !danger.is_empty());
                danger
            }
            _ => panic!("a skill"),
        }
    }

    #[test]
    fn a_fenced_shell_block_in_a_skill_is_risky() {
        assert_eq!(skill_danger("```!\nls\n```\n"), ["shellInText"]);
    }

    #[test]
    fn a_fenced_shell_block_with_a_longer_fence_is_risky() {
        assert_eq!(skill_danger("`````!\nls\n`````\n"), ["shellInText"]);
    }

    #[test]
    fn an_indented_fenced_shell_block_is_risky() {
        assert_eq!(
            skill_danger("1. Look:\n\n   ```!\n   ls\n   ```\n"),
            ["shellInText"]
        );
        assert!(skill_danger("```bash\nls\n```\n").is_empty());
    }

    #[test]
    fn the_built_in_agent_claude_is_refused_by_its_exact_name_only() {
        let named =
            |name: &str| check_content(Kind::Subagent, &agent_text("").replace("demo-agent", name));
        assert_eq!(
            named("claude"),
            Err(ContentProblem::Impersonates("claude".to_owned()))
        );
        assert!(named("claude-api-helfer").is_ok());
    }

    #[test]
    fn escapes_in_a_profile_cannot_bring_hidden_characters() {
        let base = profile_text("");
        for text in [
            base.replace("\"Demo\"", "\"De\\u200Bmo\""),
            base.replace("\"Demo\"", "\"De\\u00ADmo\""),
            base.replace("\"Demo\"", "\"De\u{ad}mo\""),
            profile_text("args = [\"a\\u202Eb\\nc\"]\n"),
            profile_text("args = [\"a\\nb\"]\n"),
            profile_text("resume_args = [\"a\\u202Eb\"]\n"),
            profile_text("session_id_args = [\"{id}\\u200B\"]\n"),
            profile_text("resume_id_args = [\"{id}\\u001B\"]\n"),
            profile_text("secret_env = [\"KEY\\u200B\"]\n"),
            profile_text("icon = \"a\\u2066\"\n"),
            profile_text("\n[[profile.models]]\nid = \"m\"\nlabel = \"M\\u200B\"\n"),
            profile_text("\"ar\\u200Bgs\" = []\n"),
            profile_text("# a\u{ad}b\n"),
        ] {
            assert_eq!(
                check_content(Kind::Profile, &text),
                Err(ContentProblem::Encoding),
                "{text:?}"
            );
        }
        let emoji = base.replace("\"Demo\"", "\"Demo \\u2764\\uFE0F\"");
        assert!(check_content(Kind::Profile, &emoji).is_ok());
    }

    #[test]
    fn home_folders_of_other_shells_become_a_tilde() {
        for (input, expected) in [
            ("at /c/Users/ann/x", "at ~/x"),
            ("at /mnt/c/Users/ann/x", "at ~/x"),
            ("at /cygdrive/d/users/ann/x", "at ~/x"),
            ("--root=//c/Users/ann", "--root=~"),
            ("at \\\\wsl$\\Ubuntu\\home\\ann\\x", "at ~\\x"),
            ("at \\\\wsl.localhost\\Ubuntu-22.04\\home\\ann", "at ~"),
            ("at //wsl$/Ubuntu/home/ann/x", "at ~/x"),
            (
                "\"\\\\\\\\wsl$\\\\Ubuntu\\\\home\\\\ann\\\\x\"",
                "\"~\\\\x\"",
            ),
            ("at \\\\wsl$\\Ubuntu\\mnt\\c\\Users\\ann\\x", "at ~\\x"),
            ("at /home/j\u{f6}rg/x", "at ~/x"),
        ] {
            assert!(has_home_path(input), "{input}");
            assert_eq!(scrub_home(input, None), (expected.to_owned(), true));
            assert!(!has_home_path(expected), "{expected}");
        }
        for fine in [
            "a/c/Users/ann",
            "/c/work/ann",
            "/mnt/data/Users",
            "\\\\server\\share\\x",
            "\\\\wsl$\\Ubuntu\\srv\\x",
        ] {
            assert_eq!(scrub_home(fine, None), (fine.to_owned(), false));
        }
    }

    #[test]
    fn the_real_home_folder_goes_in_every_spelling_also_with_a_space() {
        let home = Path::new("C:\\Users\\Ann Lee");
        for (input, expected) in [
            ("/c/Users/Ann Lee/x", "~/x"),
            ("/mnt/c/Users/Ann Lee/x", "~/x"),
            ("/cygdrive/c/Users/Ann Lee/x", "~/x"),
            ("C:\\\\Users\\\\Ann Lee\\\\x", "~\\\\x"),
        ] {
            assert_eq!(scrub_home(input, Some(home)).0, expected, "{input}");
        }
    }

    #[test]
    fn fields_nobody_knows_need_the_second_confirmation() {
        for (field, known) in [
            ("memory: user", true),
            ("initialPrompt: go", true),
            ("hooks: x", true),
            ("brand-new: x", false),
            ("version: 1.0", false),
            ("author: ann", false),
            ("tags: [a, b]", false),
            ("Hooks: x", false),
        ] {
            let key = field.split(':').next().unwrap();
            for review in [
                check_content(Kind::Subagent, &agent_text(&format!("{field}\n"))),
                check_content(Kind::Skill, &skill_text(&format!("{field}\n"))),
            ] {
                match review.unwrap() {
                    Review::Subagent {
                        power,
                        unknown,
                        risky,
                        ..
                    }
                    | Review::Skill {
                        power,
                        unknown,
                        risky,
                        ..
                    } => {
                        assert!(risky, "{field}");
                        let (named, other) = if known {
                            (power, unknown)
                        } else {
                            (unknown, power)
                        };
                        assert_eq!(named, [key]);
                        assert!(other.is_empty(), "{field}");
                    }
                    Review::Profile { .. } => panic!("no profile"),
                }
            }
        }
        let agent = "tools: Read\ndisallowedTools: Bash\nmodel: opus\ncolor: red\neffort: high\nmaxTurns: 5\n";
        assert!(!check_content(Kind::Subagent, &agent_text(agent))
            .unwrap()
            .risky());
        let skill = "when_to_use: x\nargument-hint: \"[x]\"\narguments: a b\nallowed-tools: Read\nmodel: opus\nlicense: MIT\nmetadata: ann\n";
        assert!(!check_content(Kind::Skill, &skill_text(skill))
            .unwrap()
            .risky());
    }

    #[test]
    fn a_shared_profile_loses_every_comment() {
        let source = "# private-a\n[[profile]] # private-b\n# private-c\nid = \"demo\" # private-d\n\
name = \"Demo # 1\"\ncommand = \"demo-cli\"\nargs = [ # private-e\n  \"--x\", # private-f\n  \"#y\",\n  # private-g\n]\n\
# private-h\n[[profile.models]] # private-i\nid = \"m1\" # private-j\nlabel = \"Model one\"\n# private-k\n";
        let (text, removed) = shareable_profile(source, "demo").unwrap();
        assert!(!text.contains("private"), "{text}");
        assert!(removed.is_empty());
        assert_eq!(
            crate::profile::parse(&text).unwrap(),
            crate::profile::parse(source).unwrap()
        );
    }

    /// Heads Claude Code reads as Hangar does, `TOOLS` being the tool field of the kind. Every
    /// entry here and in the lists below was measured with `claude plugin validate` 2.1.353
    /// (ADR 0049, "Strict front matter"); measure a new one the same way.
    const TAKEN_HEADS: [&str; 33] = [
        "TOOLS: Read",
        "description: Helps: a lot",
        "argument-hint: [file]",
        "argument-hint: [file]\ndescription: Helps: a lot",
        "description: >\n  one\n  two: x",
        "description: |-\n  one\n    deeper\n\n  # Title",
        "when_to_use: >+\n  one\n# c\nmodel: opus",
        "TOOLS:\n  - Read\nwhen_to_use: Helps: a lot",
        "TOOLS:\n    - Read\n\n    - 'Grep'",
        "TOOLS: [Read, \"Grep\", 'Glob']",
        "TOOLS: Read, Bash(git add:*)",
        "TOOLS:\n  - Bash(git add:*)",
        "TOOLS: \"*\"",
        "TOOLS: '*'",
        "TOOLS: \"Read, Grep\" ",
        "# c\nTOOLS: Read\n# d: e",
        "when_to_use: 'it''s: x'\nmodel: c: d",
        "when_to_use: \"say \\\"x\\\": y\"\nmodel: c: d",
        "when_to_use: \"c:\\\\x\"",
        "when_to_use: say \"x\": y\\z",
        "when_to_use: a, [b] {c} \"d\" 'e' & * ! | > % @",
        "when_to_use: a#b",
        "when_to_use: -a",
        "when_to_use: ?a",
        "when_to_use: :a",
        "when_to_use: a -- b",
        "when_to_use: \"\"",
        "key_a: a: b",
        "key2: a",
        "when_to_use: [a b, -c]",
        "description: 日本語\u{3000}テキスト",
        "when_to_use: un\u{a0}: deux",
        "description: |\n  日本語\u{3000}テキスト",
    ];

    /// Values that begin or end with a space YAML does not know as one: Hangar's reader cuts every
    /// Unicode space, so it would see a quote where Claude Code reads a plain text.
    const SPACE_HEADS: [&str; 16] = [
        "TOOLS: \u{a0}'Read' , Bash",
        "TOOLS: \u{3000}'Read' , Bash",
        "TOOLS: \u{a0}\"Read\" , Bash, Write",
        "TOOLS: \u{3000}\"Read\" , Bash, Write",
        "TOOLS:\n  - \u{a0}'Read' , Bash",
        "TOOLS:\n  - \u{3000}'Read' , Bash",
        "TOOLS: [Read, \u{a0}'Grep' Bash]",
        "TOOLS: [Read, \u{3000}'Grep' Bash]",
        "TOOLS: Read\u{a0}",
        "TOOLS: \u{a0}",
        "TOOLS:\u{a0}Read",
        "TOOLS\u{a0}: Read",
        "\u{3000}TOOLS: Read",
        // Hangar's reader loses the first line: the common indentation ends inside its space.
        "TOOLS: |\n  \u{a0}Bash\n   Read",
        "TOOLS: |\n  \u{3000}Bash\n   Read",
        "TOOLS: |\n  Bash\u{a0}",
    ];

    /// C1: Claude Code ends the head at the first `---`, wherever it stands; what follows is lost.
    const CUT_HEADS: [&str; 6] = [
        "color: a---b\nTOOLS: Read",
        "# ---\nTOOLS: Read",
        "# a --- b\nTOOLS: Read",
        "when_to_use: |\n  a\n  ---\n  b\nTOOLS: Read",
        "when_to_use: \"a --- b\"\nTOOLS: Read",
        "when_to_use: ----\nTOOLS: Read",
    ];

    /// C2: a comment behind a value becomes part of it when Claude Code reads a second time.
    const COMMENT_HEADS: [&str; 9] = [
        "TOOLS: Read # , Bash\nwhen_to_use: Helps: a lot",
        "TOOLS: Read # , Bash",
        "TOOLS: Read\t# , Bash",
        "TOOLS: # Bash",
        "TOOLS: \"Read # x\"",
        "TOOLS: \"# x\"",
        "TOOLS: [Read] # x",
        "TOOLS:\n  - Read # x",
        "TOOLS:\n  - # x",
    ];

    /// C3: heads that stay unreadable, so every field is dropped and a sub-agent gets all tools.
    const UNREADABLE_HEADS: [&str; 22] = [
        "TOOLS: Read\nwhen_to_use: 'a' , b",
        "TOOLS: Read\nwhen_to_use: 'a' b",
        "TOOLS: Read\nwhen_to_use: \"a\" b",
        "TOOLS: Read\nwhen_to_use: \"a",
        "TOOLS: Read\nwhen_to_use: 'a",
        "TOOLS: Read\nwhen_to_use: ends:",
        "TOOLS: Read\nwhen_to_use: a:\tb",
        "TOOLS: Read\nwhen_to_use: - a",
        "TOOLS: Read\nwhen_to_use: -",
        "TOOLS: Read\nwhen_to_use: ? a",
        "TOOLS: Read\nwhen_to_use: one: x\n  two",
        "TOOLS: Read\nkey2: a: b",
        "TOOLS: Read\nkey : a: b",
        "TOOLS: Read\nwhen_to_use: |\n    a\n  b",
        "TOOLS: Read\nwhen_to_use: |\n     \n  a",
        "TOOLS:\n    - Read\n  - Bash",
        // The second reading puts `>` in quotes and cannot place the lines below it.
        "TOOLS: Read\nwhen_to_use: >\n  one\nmodel: a: b",
        "TOOLS: Read\nmodel: a: b\nwhen_to_use: |-\n  one",
        "TOOLS: Read\nwhen_to_use: \"a\\'b\"",
        "TOOLS: Read\nwhen_to_use: [a] [b]\nmodel: |\n  x",
        "TOOLS: Read\nwhen_to_use: |\n  a\n# c\n  b",
        "... : x",
    ];

    /// Readable for Claude Code, but not as Hangar shows it, or in a form the review leaves out.
    const OTHER_HEADS: [&str; 33] = [
        "TOOLS:",
        "TOOLS: null",
        "TOOLS: Null",
        "TOOLS: ~",
        "TOOLS: \"\"",
        "TOOLS: \",\"",
        "TOOLS: []",
        "TOOLS: [~]",
        "TOOLS: [Read, null]",
        "TOOLS:\n  - null",
        "TOOLS: 5",
        "TOOLS: true",
        "TOOLS: *",
        "TOOLS:\n  -",
        "TOOLS:\n  - a: b",
        "TOOLS:\n  - ab:",
        "TOOLS:\n  - [Read]",
        "TOOLS:\n  - Read\n    - Bash",
        "TOOLS: [Read, [Bash]]",
        "TOOLS: [a: b]",
        "TOOLS: [a:]",
        "TOOLS: [Read, , Bash]",
        "TOOLS: [Read, Bash",
        // The second reading makes one text of the list: `[Read`, `Bash]`.
        "TOOLS: [Read, Bash]\nwhen_to_use: Helps: a lot",
        "TOOLS: Read\n  Bash",
        "color:",
        "metadata:\n  author: ann",
        // Nested settings are not taken in this version, whatever they hold.
        "hooks:\n  Stop:\n    - hooks:\n        - type: command",
        "hooks:\n  Stop: x",
        "mcpServers:\n  demo:\n    command: demo-cli",
        "when_to_use: {a: b}",
        "when_to_use: |2\n  a",
        "key : a",
    ];

    fn with_head(kind: Kind, head: &str) -> String {
        let (name, tools) = match kind {
            Kind::Subagent => ("demo-agent", "tools"),
            _ => ("demo-skill", "allowed-tools"),
        };
        let head = head.replace("TOOLS", tools);
        let end = if format!("\n{head}").contains("\ndescription:") {
            ""
        } else {
            "description: Ends here\n"
        };
        format!("---\nname: {name}\n{head}\n{end}---\nBody.\n")
    }

    fn assert_refused(heads: &[&str]) {
        let mut taken = Vec::new();
        for head in heads {
            for kind in [Kind::Subagent, Kind::Skill] {
                let result = check_content(kind, &with_head(kind, head));
                if result != Err(ContentProblem::Frontmatter) {
                    taken.push((kind, *head, result));
                }
            }
        }
        assert!(taken.is_empty(), "{taken:#?}");
    }

    #[test]
    fn the_usual_ways_to_write_a_head_stay_allowed() {
        for head in TAKEN_HEADS {
            for kind in [Kind::Subagent, Kind::Skill] {
                let result = check_content(kind, &with_head(kind, head));
                assert!(result.is_ok(), "{kind:?} {head:?} {result:?}");
            }
        }
    }

    #[test]
    fn three_dashes_anywhere_in_the_head_are_refused() {
        assert_refused(&CUT_HEADS);
    }

    #[test]
    fn a_value_with_another_space_at_its_edge_is_refused() {
        assert_refused(&SPACE_HEADS);
    }

    #[test]
    fn a_comment_behind_a_value_is_refused() {
        assert_refused(&COMMENT_HEADS);
    }

    #[test]
    fn a_head_claude_code_cannot_read_is_refused() {
        assert_refused(&UNREADABLE_HEADS);
    }

    #[test]
    fn a_head_claude_code_reads_differently_is_refused() {
        assert_refused(&OTHER_HEADS);
    }

    #[test]
    fn a_star_means_all_tools() {
        for value in ["\"*\"", "Read, *", "[Read, \"*\"]"] {
            let review =
                check_content(Kind::Subagent, &agent_text(&format!("tools: {value}\n"))).unwrap();
            assert!(
                matches!(review, Review::Subagent { tools: None, .. }),
                "{value}"
            );
        }
        let review = check_content(Kind::Skill, &skill_text("allowed-tools: \"*\"\n")).unwrap();
        assert!(review.risky());
    }
}
