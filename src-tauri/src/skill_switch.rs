//! Switching single skills on and off in the programs that document a switch (ADR 0039):
//!
//! - **Claude Code:** `skillOverrides` in `~/.claude/settings.json` (or `CLAUDE_CONFIG_DIR`), a map from skill name to
//!   `on`, `name-only`, `user-invocable-only` or `off`. Only this one key is touched, and inside
//!   it only the entries of the named skills; every other byte of the file stays as it is
//!   ([`claude_text`] edits the text, it does not write the file again from a parsed copy).
//!   `on` is the default, so switching a skill on removes its entry.
//! - **Codex CLI:** `[[skills.config]]` tables with `name = "<skill>"` and `enabled = false` in
//!   `~/.codex/config.toml`, edited with `toml_edit` so comments and layout stay
//!   ([`codex_text`]).
//!
//! A file that does not parse is never written: the person is told, and nothing changes. Files
//! are written atomically and only when the text really changes; a link is not followed.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::Serialize;
use toml_edit::{value, ArrayOfTables, DocumentMut, Item, Table};

use crate::agent_catalog::SkillSwitch;

/// Largest settings or config file read for a switch; a real one is a few KiB.
const MAX_FILE_BYTES: usize = 4 * 1024 * 1024;
/// The key of Claude Code's settings that holds the overrides.
const OVERRIDES_KEY: &str = "skillOverrides";

#[derive(Debug, thiserror::Error)]
pub enum SwitchError {
    #[error("The skill name is not valid")]
    InvalidName,
    #[error("{0} cannot be read: {1}")]
    Unreadable(PathBuf, String),
    #[error("{0} is not valid {1}; nothing was changed")]
    Invalid(PathBuf, &'static str),
    #[error("{0} holds an unexpected {1}; nothing was changed")]
    Unexpected(PathBuf, &'static str),
    #[error("{0} cannot be written: {1}")]
    Write(PathBuf, String),
    #[error("{0} has no switch for single skills")]
    NoSwitch(String),
    #[error("{0} is set by your organization's managed settings and cannot be changed here")]
    Managed(String),
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error("Only the main window may do this")]
    WrongWindow,
}

impl Serialize for SwitchError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// The state of one skill in one program.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    On,
    Off,
    /// Claude Code's `name-only` or `user-invocable-only`: on, but narrowed. Shown as on; a
    /// switch on again clears the narrowing.
    Limited,
}

/// A skill name safe to write into a settings key and to pass on a command line: ASCII letters,
/// digits, `-`, `_` and `.`, starting with a letter or digit, at most 64.
pub fn valid_skill_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Where the programs keep their files: Claude Code's folder (`CLAUDE_CONFIG_DIR`, else
/// `~/.claude`) and its `.claude.json` beside or in it, Codex CLI's home (`CODEX_HOME`, else
/// `~/.codex`), and the folder of Claude Code's managed settings, the organization's policy that
/// stands above the person's own ([`managed_overrides`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dirs {
    claude: PathBuf,
    claude_json: PathBuf,
    codex: PathBuf,
    managed: Option<PathBuf>,
}

impl Dirs {
    /// The default places below `home`, no managed settings (tests, a machine without any).
    pub fn under(home: &Path) -> Self {
        Self {
            claude: home.join(".claude"),
            claude_json: home.join(".claude.json"),
            codex: home.join(".codex"),
            managed: None,
        }
    }

    /// The places this process's environment names, as a program started by Hangar would see
    /// them, and the system folder of the managed settings.
    pub fn from_env(home: &Path) -> Self {
        let var = |name: &str| {
            std::env::var(name)
                .ok()
                .filter(|value| !value.trim().is_empty())
        };
        Self::resolve(
            home,
            var("CLAUDE_CONFIG_DIR"),
            var("CODEX_HOME"),
            Some(system_managed_dir()),
        )
    }

    /// [`Self::from_env`] with the two variables passed in. A relative value counts from the
    /// home folder.
    pub fn resolve(
        home: &Path,
        claude_config_dir: Option<String>,
        codex_home: Option<String>,
        managed: Option<PathBuf>,
    ) -> Self {
        let mut dirs = Self::under(home);
        if let Some(dir) = claude_config_dir {
            dirs.claude = home.join(dir);
            dirs.claude_json = dirs.claude.join(".claude.json");
        }
        let var = |name: &str| (name == "CODEX_HOME").then(|| codex_home.clone()).flatten();
        if let Some(dir) = crate::codex_shell_env::codex_home(
            &std::collections::BTreeMap::new(),
            &var,
            Some(home),
            home,
        ) {
            dirs.codex = dir;
        }
        dirs.managed = managed;
        dirs
    }

    pub fn claude_dir(&self) -> &Path {
        &self.claude
    }

    pub fn codex_dir(&self) -> &Path {
        &self.codex
    }

    pub fn claude_settings(&self) -> PathBuf {
        self.claude.join("settings.json")
    }

    /// Claude Code's own state file, with the usage counts.
    pub fn claude_json(&self) -> &Path {
        &self.claude_json
    }

    pub fn codex_config(&self) -> PathBuf {
        self.codex.join("config.toml")
    }

    /// The absolute folder of a global skills folder the catalog names relative to the home
    /// folder: `.claude/...` follows Claude Code's folder, `.codex/...` Codex CLI's home.
    pub fn global_dir(&self, home: &Path, relative: &str) -> PathBuf {
        let (base, rest) = if let Some(rest) = relative.strip_prefix(".claude/") {
            (self.claude.clone(), rest)
        } else if let Some(rest) = relative.strip_prefix(".codex/") {
            (self.codex.clone(), rest)
        } else {
            (home.to_owned(), relative)
        };
        rest.split('/').fold(base, |path, part| path.join(part))
    }

    /// The same, for a managed folder in tests.
    #[must_use]
    pub fn with_managed(mut self, dir: PathBuf) -> Self {
        self.managed = Some(dir);
        self
    }
}

/// Claude Code's system folder of `managed-settings.json` and `managed-settings.d/`
/// (docs/wiki/pages/sources/claude-managed-settings-reading.md). The MDM, registry and
/// server-delivered sources are not files and are not read.
fn system_managed_dir() -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(r"C:\Program Files\ClaudeCode")
    } else if cfg!(target_os = "macos") {
        PathBuf::from("/Library/Application Support/ClaudeCode")
    } else {
        PathBuf::from("/etc/claude-code")
    }
}

/// Most drop-in files read from `managed-settings.d`, and the largest one.
const MAX_MANAGED_FILES: usize = 32;
const MAX_MANAGED_BYTES: usize = 1024 * 1024;

/// The skills the organization's managed settings set in `skillOverrides` (any value): they
/// stand above the person's own settings, so Hangar offers no switch for them.
pub fn managed_overrides(dirs: &Dirs) -> BTreeSet<String> {
    let Some(dir) = &dirs.managed else {
        return BTreeSet::new();
    };
    let mut files = vec![dir.join("managed-settings.json")];
    if let Ok(entries) = std::fs::read_dir(dir.join("managed-settings.d")) {
        let mut drop_ins: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
            .collect();
        drop_ins.sort();
        files.extend(drop_ins.into_iter().take(MAX_MANAGED_FILES));
    }
    let mut names = BTreeSet::new();
    for file in files {
        let Ok(Some(bytes)) = crate::persist::read_limited(&file, MAX_MANAGED_BYTES) else {
            continue;
        };
        if let Ok(serde_json::Value::Object(root)) = serde_json::from_slice(&bytes) {
            if let Some(serde_json::Value::Object(map)) = root.get(OVERRIDES_KEY) {
                names.extend(map.keys().cloned());
            }
        }
    }
    names
}

/// `Ok(None)`: the file does not exist.
fn read_text(path: &Path) -> Result<Option<String>, SwitchError> {
    let unreadable = |reason: String| SwitchError::Unreadable(path.to_owned(), reason);
    match crate::persist::read_limited(path, MAX_FILE_BYTES).map_err(unreadable)? {
        None => Ok(None),
        Some(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| unreadable("not text".to_owned())),
    }
}

// ---------------------------------------------------------------------------------------------
// Reading the current state

/// The state of every skill Claude Code's settings name; a missing, large or broken file, or a
/// `skillOverrides` that is no object, names none.
pub fn claude_states(dirs: &Dirs) -> std::collections::BTreeMap<String, State> {
    let Ok(Some(text)) = read_text(&dirs.claude_settings()) else {
        return std::collections::BTreeMap::new();
    };
    let Ok(serde_json::Value::Object(root)) = serde_json::from_str::<serde_json::Value>(&text)
    else {
        return std::collections::BTreeMap::new();
    };
    let Some(serde_json::Value::Object(map)) = root.get(OVERRIDES_KEY) else {
        return std::collections::BTreeMap::new();
    };
    map.iter()
        .filter_map(|(name, setting)| {
            let state = match setting.as_str()? {
                "off" => State::Off,
                "on" => State::On,
                "name-only" | "user-invocable-only" => State::Limited,
                _ => return None,
            };
            Some((name.clone(), state))
        })
        .collect()
}

/// The names Codex CLI's config switches off. Where several entries name one skill the last
/// one counts, as in Codex.
pub fn codex_disabled(dirs: &Dirs) -> BTreeSet<String> {
    let Ok(Some(text)) = read_text(&dirs.codex_config()) else {
        return BTreeSet::new();
    };
    let Ok(doc) = text.parse::<DocumentMut>() else {
        return BTreeSet::new();
    };
    let mut last = std::collections::BTreeMap::new();
    for table in config_tables(&doc) {
        if let Some(name) = entry_skill(&table) {
            last.insert(name, table.enabled);
        }
    }
    last.into_iter()
        .filter(|(_, enabled)| !enabled)
        .map(|(name, _)| name)
        .collect()
}

/// A `skills.config` entry, as plain name, path and flag, whether it is a table of an array of
/// tables or an inline table of an array.
struct Entry {
    name: Option<String>,
    path: Option<String>,
    enabled: bool,
}

fn config_tables(doc: &DocumentMut) -> Vec<Entry> {
    let Some(config) = doc.get("skills").and_then(|skills| skills.get("config")) else {
        return Vec::new();
    };
    match config {
        Item::ArrayOfTables(tables) => tables
            .iter()
            .map(|table| {
                let enabled = table.get("enabled").and_then(Item::as_bool).unwrap_or(true);
                Entry {
                    name: table.get("name").and_then(Item::as_str).map(str::to_owned),
                    path: table.get("path").and_then(Item::as_str).map(str::to_owned),
                    enabled,
                }
            })
            .collect(),
        Item::Value(toml_edit::Value::Array(array)) => array
            .iter()
            .filter_map(toml_edit::Value::as_inline_table)
            .map(|table| Entry {
                name: table
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned),
                path: table
                    .get("path")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned),
                enabled: table
                    .get("enabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true),
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// The skill an entry names: its `name`, else the folder (or `SKILL.md` file's folder) of its
/// `path`.
fn entry_skill(entry: &Entry) -> Option<String> {
    if let Some(name) = &entry.name {
        return Some(name.clone());
    }
    let path = entry.path.as_deref()?.replace('\\', "/");
    let mut parts = path.rsplit('/').filter(|part| !part.is_empty());
    let last = parts.next()?;
    let folder = if last.eq_ignore_ascii_case("SKILL.md") {
        parts.next()?
    } else {
        last
    };
    Some(folder.to_owned())
}

// ---------------------------------------------------------------------------------------------
// Claude Code: skillOverrides in settings.json

/// One member of a JSON object in the text: its decoded key and the byte spans of the whole
/// member and of its value.
struct Member {
    key: String,
    start: usize,
    end: usize,
    value_start: usize,
    value_end: usize,
}

/// The members of the object whose `{` is at `open`, read from text `serde_json` already
/// accepted as a whole. `None` when `open` holds no `{`; the second value is the index of its
/// closing `}`.
fn members(text: &str, open: usize) -> Option<(Vec<Member>, usize)> {
    let bytes = text.as_bytes();
    if bytes.get(open) != Some(&b'{') {
        return None;
    }
    let skip_space = |mut at: usize| {
        while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
            at += 1;
        }
        at
    };
    let string_end = |at: usize| {
        // `at` is on the opening quote.
        let mut end = at + 1;
        while end < bytes.len() {
            match bytes[end] {
                b'\\' => end += 2,
                b'"' => return Some(end + 1),
                _ => end += 1,
            }
        }
        None
    };
    let value_end = |at: usize| -> Option<usize> {
        match bytes.get(at)? {
            b'"' => string_end(at),
            b'{' | b'[' => {
                let mut depth = 0usize;
                let mut end = at;
                while end < bytes.len() {
                    match bytes[end] {
                        b'"' => {
                            end = string_end(end)?;
                            continue;
                        }
                        b'{' | b'[' => depth += 1,
                        b'}' | b']' => {
                            depth -= 1;
                            if depth == 0 {
                                return Some(end + 1);
                            }
                        }
                        _ => {}
                    }
                    end += 1;
                }
                None
            }
            _ => {
                let mut end = at;
                while end < bytes.len() && !matches!(bytes[end], b',' | b'}' | b']') {
                    end += 1;
                }
                // A literal ends before the whitespace that follows it.
                while end > at && bytes[end - 1].is_ascii_whitespace() {
                    end -= 1;
                }
                Some(end)
            }
        }
    };
    let mut out = Vec::new();
    let mut at = skip_space(open + 1);
    loop {
        match bytes.get(at)? {
            b'}' => return Some((out, at)),
            b'"' => {
                let key_end = string_end(at)?;
                let key: String = serde_json::from_str(&text[at..key_end]).ok()?;
                let colon = skip_space(key_end);
                if bytes.get(colon) != Some(&b':') {
                    return None;
                }
                let value_start = skip_space(colon + 1);
                let end = value_end(value_start)?;
                out.push(Member {
                    key,
                    start: at,
                    end,
                    value_start,
                    value_end: end,
                });
                at = skip_space(end);
                if bytes.get(at) == Some(&b',') {
                    at = skip_space(at + 1);
                }
            }
            _ => return None,
        }
    }
}

/// The whitespace at the start of the line that holds `at`.
fn line_indent(text: &str, at: usize) -> &str {
    let line_start = text[..at].rfind('\n').map_or(0, |index| index + 1);
    let rest = &text[line_start..];
    let width = rest.len() - rest.trim_start_matches([' ', '\t']).len();
    &rest[..width]
}

/// The text of `{ ... }` members, each on its own line, indented one level deeper than `outer`.
fn render_members(entries: &[(&str, &str)], outer: &str, unit: &str, newline: &str) -> String {
    let inner = format!("{outer}{unit}");
    let lines: Vec<String> = entries
        .iter()
        .map(|(key, setting)| {
            let key = serde_json::to_string(key).unwrap_or_default();
            format!("{inner}{key}: \"{setting}\"")
        })
        .collect();
    format!(
        "{{{newline}{}{newline}{outer}}}",
        lines.join(&format!(",{newline}"))
    )
}

/// `text` (the content of `settings.json`, `None` when the file is missing) with the skill's
/// override set: `off` writes `"name": "off"`, `on` removes the entry. Returns `Ok(None)` when
/// nothing changes. Everything but the touched entry keeps its bytes.
pub fn claude_text(
    path: &Path,
    text: Option<&str>,
    skill: &str,
    on: bool,
) -> Result<Option<String>, SwitchError> {
    if !valid_skill_name(skill) {
        return Err(SwitchError::InvalidName);
    }
    let Some(text) = text else {
        // No settings file: switching on is already true; off creates the file.
        if on {
            return Ok(None);
        }
        return Ok(Some(format!(
            "{{\n  \"{OVERRIDES_KEY}\": {{\n    \"{skill}\": \"off\"\n  }}\n}}\n"
        )));
    };
    let invalid = || SwitchError::Invalid(path.to_owned(), "JSON");
    let unexpected = |what| SwitchError::Unexpected(path.to_owned(), what);
    let parsed: serde_json::Value = serde_json::from_str(text).map_err(|_| invalid())?;
    let serde_json::Value::Object(root_values) = parsed else {
        return Err(unexpected("top level (no object)"));
    };
    let current = match root_values.get(OVERRIDES_KEY) {
        None => None,
        Some(serde_json::Value::Object(map)) => Some(map),
        Some(_) => return Err(unexpected("skillOverrides (no object)")),
    };
    let setting = current.and_then(|map| map.get(skill));
    if on && setting.is_none() {
        return Ok(None);
    }
    if !on && setting.and_then(serde_json::Value::as_str) == Some("off") {
        return Ok(None);
    }

    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let start = text.find('{').ok_or_else(invalid)?;
    let (root, root_close) = members(text, start).ok_or_else(invalid)?;
    let unit = root
        .first()
        .map(|member| line_indent(text, member.start))
        .filter(|indent| !indent.is_empty())
        .unwrap_or("  ");
    let root_indent = line_indent(text, start);

    // A key twice: Claude Code (like serde_json) takes the last one, the editor below the first,
    // so a write could land where it has no effect. Refused instead.
    if root
        .iter()
        .filter(|member| member.key == OVERRIDES_KEY)
        .count()
        > 1
    {
        return Err(unexpected("skillOverrides (twice)"));
    }
    let Some(overrides) = root.iter().find(|member| member.key == OVERRIDES_KEY) else {
        // No overrides yet: a new member at the end of the file's object.
        let member = format!(
            "{unit}\"{OVERRIDES_KEY}\": {}",
            render_members(&[(skill, "off")], unit, unit, newline)
        );
        let mut out = text[..root_close].trim_end().to_owned();
        out.push_str(if root.is_empty() { "" } else { "," });
        out.push_str(newline);
        out.push_str(&member);
        out.push_str(newline);
        out.push_str(root_indent);
        out.push_str(&text[root_close..]);
        return Ok(Some(out));
    };

    let (entries, close) = members(text, overrides.value_start).ok_or_else(invalid)?;
    let member_indent = entries
        .first()
        .map(|entry| line_indent(text, entry.start))
        .filter(|indent| !indent.is_empty())
        .map_or_else(
            || format!("{}{unit}", line_indent(text, overrides.start)),
            str::to_owned,
        );
    if entries.iter().filter(|entry| entry.key == skill).count() > 1 {
        return Err(unexpected("skillOverrides entry (twice)"));
    }
    let existing = entries.iter().find(|entry| entry.key == skill);
    let mut out = String::with_capacity(text.len() + 64);
    match (existing, on) {
        (Some(entry), false) => {
            out.push_str(&text[..entry.value_start]);
            out.push_str("\"off\"");
            out.push_str(&text[entry.value_end..]);
        }
        (None, false) => {
            let key = serde_json::to_string(skill).map_err(|_| invalid())?;
            out.push_str(text[..close].trim_end());
            if !entries.is_empty() {
                out.push(',');
            }
            out.push_str(newline);
            out.push_str(&format!("{member_indent}{key}: \"off\""));
            out.push_str(newline);
            out.push_str(line_indent(text, overrides.start));
            out.push_str(&text[close..]);
        }
        (Some(entry), true) => {
            let index = entries
                .iter()
                .position(|candidate| std::ptr::eq(candidate, entry))
                .unwrap_or(0);
            if entries.len() == 1 {
                // The last entry goes: `{}` stays, the file keeps the key.
                out.push_str(&text[..overrides.value_start]);
                out.push_str("{}");
                out.push_str(&text[overrides.value_end..]);
            } else if index + 1 < entries.len() {
                // From this member up to the next one, so the comma and the line go with it.
                out.push_str(&text[..entry.start]);
                out.push_str(&text[entries[index + 1].start..]);
            } else {
                // The last of several: from the end of the one before it.
                out.push_str(&text[..entries[index - 1].end]);
                out.push_str(&text[entry.end..]);
            }
        }
        (None, true) => return Ok(None),
    }
    Ok(Some(out))
}

/// Switches `skills` on or off in Claude Code's settings, one write for all of them.
pub fn set_claude(dirs: &Dirs, skills: &[String], on: bool) -> Result<(), SwitchError> {
    let managed = managed_overrides(dirs);
    if let Some(skill) = skills.iter().find(|skill| managed.contains(*skill)) {
        return Err(SwitchError::Managed(skill.clone()));
    }
    let path = dirs.claude_settings();
    let mut text = read_text(&path)?;
    let mut changed = false;
    for skill in skills {
        if let Some(next) = claude_text(&path, text.as_deref(), skill, on)? {
            text = Some(next);
            changed = true;
        }
    }
    match (changed, text) {
        (true, Some(text)) => write(&path, &text),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------------------------------------
// Codex CLI: [[skills.config]] in config.toml

fn matches_skill(table: &Table, skill: &str) -> bool {
    let entry = Entry {
        name: table.get("name").and_then(Item::as_str).map(str::to_owned),
        path: table.get("path").and_then(Item::as_str).map(str::to_owned),
        enabled: true,
    };
    entry_skill(&entry).as_deref() == Some(skill)
}

/// `text` with the skill switched on or off in `[[skills.config]]`; `Ok(None)` when nothing
/// changes. Off sets `enabled = false` on the skill's entry or adds `{ name, enabled = false }`;
/// on removes an entry that only says that, else sets `enabled = true`.
pub fn codex_text(
    path: &Path,
    text: Option<&str>,
    skill: &str,
    on: bool,
) -> Result<Option<String>, SwitchError> {
    if !valid_skill_name(skill) {
        return Err(SwitchError::InvalidName);
    }
    let invalid = || SwitchError::Invalid(path.to_owned(), "TOML");
    let unexpected = |what| SwitchError::Unexpected(path.to_owned(), what);
    let mut doc: DocumentMut = text.unwrap_or("").parse().map_err(|_| invalid())?;
    let current = doc.get("skills").and_then(|skills| skills.get("config"));
    match current {
        None | Some(Item::ArrayOfTables(_)) => {}
        Some(_) => return Err(unexpected("skills.config (no array of tables)")),
    }
    let before = doc.to_string();
    if on {
        let Some(Item::ArrayOfTables(tables)) = doc
            .get_mut("skills")
            .and_then(|skills| skills.get_mut("config"))
        else {
            return Ok(None);
        };
        let mut index = 0;
        while index < tables.len() {
            let hit = tables
                .get(index)
                .is_some_and(|table| matches_skill(table, skill));
            let only_name = tables.get(index).is_some_and(|table| {
                table
                    .iter()
                    .all(|(key, _)| matches!(key, "name" | "enabled"))
            });
            if hit && only_name {
                tables.remove(index);
            } else {
                if hit {
                    if let Some(table) = tables.get_mut(index) {
                        if table.get("enabled").is_some() {
                            table.insert("enabled", value(true));
                        }
                    }
                }
                index += 1;
            }
        }
        if tables.is_empty() {
            if let Some(skills) = doc.get_mut("skills").and_then(Item::as_table_mut) {
                skills.remove("config");
                if skills.is_empty() {
                    doc.remove("skills");
                }
            }
        }
    } else {
        if !doc.contains_key("skills") {
            let mut skills = Table::new();
            skills.set_implicit(true);
            doc.insert("skills", Item::Table(skills));
        }
        let skills = doc
            .get_mut("skills")
            .and_then(Item::as_table_mut)
            .ok_or_else(|| unexpected("skills (no table)"))?;
        if !skills.contains_key("config") {
            skills.insert("config", Item::ArrayOfTables(ArrayOfTables::new()));
        }
        let Some(Item::ArrayOfTables(tables)) = skills.get_mut("config") else {
            return Err(unexpected("skills.config (no array of tables)"));
        };
        // Where several entries name a skill the last one counts in Codex. An entry that names
        // it by `path` is left as the person wrote it; a `name` entry of ours then follows it
        // at the end, so it wins whatever the `path` entry says.
        let mut found = false;
        for table in tables.iter_mut() {
            if table.get("name").and_then(Item::as_str) == Some(skill) {
                found = true;
                table.insert("enabled", value(false));
            } else if matches_skill(table, skill) {
                // A `path` entry after our `name` entry would win again.
                found = false;
            }
        }
        if !found {
            let mut table = Table::new();
            table.insert("name", value(skill));
            table.insert("enabled", value(false));
            tables.push(table);
        }
    }
    let after = doc.to_string();
    Ok((after != before).then_some(after))
}

/// Switches `skills` on or off in Codex CLI's config, one write for all of them. A config that
/// does not exist is created only to switch a skill off, and only when `~/.codex` exists.
pub fn set_codex(dirs: &Dirs, skills: &[String], on: bool) -> Result<(), SwitchError> {
    let path = dirs.codex_config();
    let mut text = read_text(&path)?;
    if text.is_none() && (on || !path.parent().is_some_and(Path::is_dir)) {
        return Ok(());
    }
    let mut changed = false;
    for skill in skills {
        if let Some(next) = codex_text(&path, text.as_deref(), skill, on)? {
            text = Some(next);
            changed = true;
        }
    }
    match (changed, text) {
        (true, Some(text)) => write(&path, &text),
        _ => Ok(()),
    }
}

fn write(path: &Path, text: &str) -> Result<(), SwitchError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| SwitchError::Write(path.to_owned(), error.to_string()))?;
    }
    crate::persist::write_atomic(path, text.as_bytes())
        .map_err(|error| SwitchError::Write(path.to_owned(), error.to_string()))
}

/// Serializes Hangar's own switches: each one reads the file, edits the text and writes it back,
/// so two clicks in quick succession (two skills, or a group switch beside a single one) would
/// otherwise both start from the same text and the later write would drop the earlier change.
static SWITCHING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Applies the program's switch to `skills`.
pub fn set(
    dirs: &Dirs,
    switch: SkillSwitch,
    skills: &[String],
    on: bool,
) -> Result<(), SwitchError> {
    if skills.iter().any(|skill| !valid_skill_name(skill)) {
        return Err(SwitchError::InvalidName);
    }
    // A panic of an earlier switch leaves no half-written file (writes are atomic), so a
    // poisoned lock is still safe to take.
    let _guard = SWITCHING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    match switch {
        SkillSwitch::ClaudeOverrides => set_claude(dirs, skills, on),
        SkillSwitch::CodexConfig => set_codex(dirs, skills, on),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn p() -> PathBuf {
        PathBuf::from("settings.json")
    }

    const SETTINGS: &str = "{\n  \"env\": {\n    \"A\": \"1\"\n  },\n  \"skillOverrides\": {\n    \"alpha\": \"off\",\n    \"beta\": \"name-only\"\n  },\n  \"theme\": \"dark\"\n}\n";

    #[test]
    fn off_adds_an_entry_and_keeps_every_other_byte() {
        let next = claude_text(&p(), Some(SETTINGS), "gamma", false)
            .unwrap()
            .unwrap();
        assert_eq!(
            next,
            SETTINGS.replace(
                "\"beta\": \"name-only\"\n",
                "\"beta\": \"name-only\",\n    \"gamma\": \"off\"\n"
            )
        );
        serde_json::from_str::<serde_json::Value>(&next).unwrap();
    }

    #[test]
    fn off_replaces_a_narrowed_entry_and_on_removes_entries() {
        let next = claude_text(&p(), Some(SETTINGS), "beta", false)
            .unwrap()
            .unwrap();
        assert_eq!(next, SETTINGS.replace("name-only", "off"));
        // The last of several, the first of several.
        let last = claude_text(&p(), Some(SETTINGS), "beta", true)
            .unwrap()
            .unwrap();
        assert_eq!(last, SETTINGS.replace(",\n    \"beta\": \"name-only\"", ""));
        let first = claude_text(&p(), Some(SETTINGS), "alpha", true)
            .unwrap()
            .unwrap();
        assert_eq!(first, SETTINGS.replace("    \"alpha\": \"off\",\n", ""));
        for text in [&last, &first] {
            serde_json::from_str::<serde_json::Value>(text).unwrap();
        }
    }

    #[test]
    fn the_last_entry_leaves_an_empty_object_and_nothing_to_do_changes_nothing() {
        let one = "{\n  \"skillOverrides\": {\n    \"alpha\": \"off\"\n  }\n}\n";
        let empty = claude_text(&p(), Some(one), "alpha", true)
            .unwrap()
            .unwrap();
        assert_eq!(empty, "{\n  \"skillOverrides\": {}\n}\n");
        assert_eq!(claude_text(&p(), Some(one), "alpha", false).unwrap(), None);
        assert_eq!(claude_text(&p(), Some(one), "zeta", true).unwrap(), None);
        assert_eq!(claude_text(&p(), None, "zeta", true).unwrap(), None);
        // Into the empty object again.
        let again = claude_text(&p(), Some(&empty), "alpha", false)
            .unwrap()
            .unwrap();
        assert_eq!(again, one);
    }

    #[test]
    fn a_file_without_the_key_gets_it_with_the_files_own_indent_and_line_ends() {
        let plain = "{\n    \"theme\": \"dark\"\n}\n";
        let next = claude_text(&p(), Some(plain), "alpha", false)
            .unwrap()
            .unwrap();
        assert_eq!(
            next,
            "{\n    \"theme\": \"dark\",\n    \"skillOverrides\": {\n        \"alpha\": \"off\"\n    }\n}\n"
        );
        let crlf = plain.replace('\n', "\r\n");
        let next = claude_text(&p(), Some(&crlf), "alpha", false)
            .unwrap()
            .unwrap();
        assert!(next.contains("\r\n") && !next.replace("\r\n", "").contains('\n'));
        serde_json::from_str::<serde_json::Value>(&next).unwrap();
        let empty = claude_text(&p(), Some("{}"), "alpha", false)
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&empty).unwrap(),
            serde_json::json!({"skillOverrides": {"alpha": "off"}})
        );
        let created = claude_text(&p(), None, "alpha", false).unwrap().unwrap();
        serde_json::from_str::<serde_json::Value>(&created).unwrap();
    }

    #[test]
    fn strings_with_braces_and_escapes_do_not_confuse_the_editor() {
        let text = "{\"note\": \"a } { \\\" ,\", \"skillOverrides\": {\"a-b\": \"off\"}, \"n\": [1, {\"x\": \"}\"}]}";
        let next = claude_text(&p(), Some(text), "c.d", false)
            .unwrap()
            .unwrap();
        let value: serde_json::Value = serde_json::from_str(&next).unwrap();
        assert_eq!(value["note"], "a } { \" ,");
        assert_eq!(value["skillOverrides"]["c.d"], "off");
        assert_eq!(value["skillOverrides"]["a-b"], "off");
        assert_eq!(value["n"][1]["x"], "}");
    }

    #[test]
    fn broken_or_unexpected_files_are_refused() {
        for bad in [
            "{\"a\": ",
            "not json",
            "[]",
            "{\"skillOverrides\": []}",
            // A key twice: the last one counts, so an edit of the first would change nothing.
            "{\"skillOverrides\": {}, \"skillOverrides\": {\"beta\": \"off\"}}",
            "{\"skillOverrides\": {\"alpha\": \"on\", \"alpha\": \"name-only\"}}",
        ] {
            assert!(
                claude_text(&p(), Some(bad), "alpha", false).is_err(),
                "{bad}"
            );
        }
        assert!(matches!(
            claude_text(&p(), Some("{}"), "a b", false),
            Err(SwitchError::InvalidName)
        ));
        assert!(matches!(
            claude_text(&p(), Some("{}"), "../x", false),
            Err(SwitchError::InvalidName)
        ));
    }

    #[test]
    fn a_broken_settings_file_stays_byte_for_byte_when_a_switch_is_refused() {
        let home = TempDir::new("skill-switch-broken");
        let path = Dirs::under(home.path()).claude_settings();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"{\"theme\": \"dark\",,}").unwrap();
        assert!(set_claude(&Dirs::under(home.path()), &["alpha".to_owned()], false).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"theme\": \"dark\",,}");
    }

    #[test]
    fn claude_states_and_the_real_write_round_trip() {
        let home = TempDir::new("skill-switch-claude");
        let path = Dirs::under(home.path()).claude_settings();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, SETTINGS).unwrap();
        let states = claude_states(&Dirs::under(home.path()));
        assert_eq!(states.get("alpha"), Some(&State::Off));
        assert_eq!(states.get("beta"), Some(&State::Limited));
        set_claude(
            &Dirs::under(home.path()),
            &["gamma".to_owned(), "alpha".to_owned()],
            false,
        )
        .unwrap();
        set_claude(&Dirs::under(home.path()), &["beta".to_owned()], true).unwrap();
        let states = claude_states(&Dirs::under(home.path()));
        assert_eq!(states.get("alpha"), Some(&State::Off));
        assert_eq!(states.get("gamma"), Some(&State::Off));
        assert_eq!(states.get("beta"), None);
        let after = std::fs::read_to_string(&path).unwrap();
        assert!(after.contains("\"env\": {\n    \"A\": \"1\"\n  }") && after.ends_with("}\n"));
        assert!(after.contains("\"theme\": \"dark\""));
    }

    const CONFIG: &str = "# my config\nmodel = \"x\"\n\n[profiles.p]\nmodel = \"y\"\n";

    #[test]
    fn codex_off_adds_an_entry_and_keeps_comments_and_layout() {
        let path = PathBuf::from("config.toml");
        let next = codex_text(&path, Some(CONFIG), "alpha", false)
            .unwrap()
            .unwrap();
        assert!(next.starts_with(CONFIG));
        let doc: toml::Table = next.parse().unwrap();
        let config = doc["skills"]["config"].as_array().unwrap();
        assert_eq!(config.len(), 1);
        assert_eq!(config[0]["name"].as_str(), Some("alpha"));
        assert_eq!(config[0]["enabled"].as_bool(), Some(false));
        // Again: nothing changes.
        assert_eq!(
            codex_text(&path, Some(&next), "alpha", false).unwrap(),
            None
        );
        // A second skill, then the first one on again.
        let two = codex_text(&path, Some(&next), "beta", false)
            .unwrap()
            .unwrap();
        let back = codex_text(&path, Some(&two), "alpha", true)
            .unwrap()
            .unwrap();
        let doc: toml::Table = back.parse().unwrap();
        let config = doc["skills"]["config"].as_array().unwrap();
        assert_eq!(config.len(), 1);
        assert_eq!(config[0]["name"].as_str(), Some("beta"));
        // The last one on removes the whole section.
        let none = codex_text(&path, Some(&back), "beta", true)
            .unwrap()
            .unwrap();
        assert!(!none.contains("skills"));
        assert!(none.starts_with("# my config"));
    }

    #[test]
    fn codex_entries_with_other_keys_are_kept_and_path_entries_are_found() {
        let path = PathBuf::from("config.toml");
        let text = "[[skills.config]]\npath = \"C:\\\\x\\\\alpha\\\\SKILL.md\"\nenabled = false\nnote = 1\n";
        let home = TempDir::new("skill-switch-codex");
        let file = Dirs::under(home.path()).codex_config();
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, text).unwrap();
        assert!(codex_disabled(&Dirs::under(home.path())).contains("alpha"));
        let on = codex_text(&path, Some(text), "alpha", true)
            .unwrap()
            .unwrap();
        assert!(on.contains("note = 1") && on.contains("enabled = true"));
        assert!(codex_text(&path, Some("skills = 3"), "alpha", false).is_err());
        assert!(codex_text(&path, Some("[[skills.config\n"), "alpha", false).is_err());
    }

    #[test]
    fn codex_is_not_created_without_its_folder() {
        let home = TempDir::new("skill-switch-nocodex");
        set_codex(&Dirs::under(home.path()), &["alpha".to_owned()], false).unwrap();
        assert!(!Dirs::under(home.path()).codex_config().exists());
        std::fs::create_dir_all(home.path().join(".codex")).unwrap();
        set_codex(&Dirs::under(home.path()), &["alpha".to_owned()], false).unwrap();
        assert!(codex_disabled(&Dirs::under(home.path())).contains("alpha"));
        set_codex(&Dirs::under(home.path()), &["alpha".to_owned()], true).unwrap();
        assert!(codex_disabled(&Dirs::under(home.path())).is_empty());
    }

    #[test]
    fn switches_at_the_same_time_lose_no_change() {
        let home = TempDir::new("skill-switch-parallel");
        let path = Dirs::under(home.path()).claude_settings();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{\n  \"theme\": \"dark\"\n}\n").unwrap();
        let names: Vec<String> = (0..16).map(|n| format!("skill-{n}")).collect();
        let dirs = Dirs::under(home.path());
        std::thread::scope(|scope| {
            for name in &names {
                let dirs = &dirs;
                scope.spawn(move || {
                    set(
                        dirs,
                        SkillSwitch::ClaudeOverrides,
                        std::slice::from_ref(name),
                        false,
                    )
                    .unwrap();
                });
            }
        });
        let states = claude_states(&Dirs::under(home.path()));
        for name in &names {
            assert_eq!(states.get(name), Some(&State::Off), "{name}");
        }
    }

    #[test]
    fn codex_off_after_a_path_entry_adds_a_name_entry_at_the_end() {
        let path = PathBuf::from("config.toml");
        let text = "[[skills.config]]\npath = \"/x/alpha/SKILL.md\"\nenabled = true\n";
        let next = codex_text(&path, Some(text), "alpha", false)
            .unwrap()
            .unwrap();
        let doc: toml::Table = next.parse().unwrap();
        let config = doc["skills"]["config"].as_array().unwrap();
        assert_eq!(config.len(), 2);
        // The person's entry stays as written; ours comes last and so wins.
        assert_eq!(config[0]["enabled"].as_bool(), Some(true));
        assert_eq!(config[1]["name"].as_str(), Some("alpha"));
        assert_eq!(config[1]["enabled"].as_bool(), Some(false));
        // Again: nothing changes.
        assert_eq!(
            codex_text(&path, Some(&next), "alpha", false).unwrap(),
            None
        );
        // On removes ours and lets the path entry stand.
        let on = codex_text(&path, Some(&next), "alpha", true)
            .unwrap()
            .unwrap();
        let doc: toml::Table = on.parse().unwrap();
        assert_eq!(doc["skills"]["config"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn the_last_codex_entry_decides_whether_a_skill_is_off() {
        let home = TempDir::new("skill-switch-codex-last");
        let dirs = Dirs::under(home.path());
        std::fs::create_dir_all(dirs.codex_dir()).unwrap();
        std::fs::write(
            dirs.codex_config(),
            "[[skills.config]]\nname = \"a\"\nenabled = false\n\n[[skills.config]]\npath = \"/x/a\"\nenabled = true\n\n[[skills.config]]\nname = \"b\"\nenabled = false\n",
        )
        .unwrap();
        let off = codex_disabled(&dirs);
        assert!(!off.contains("a") && off.contains("b"));
    }

    #[test]
    fn managed_settings_stand_above_and_refuse_a_switch() {
        let home = TempDir::new("skill-switch-managed");
        let managed = TempDir::new("skill-switch-managed-dir");
        let dirs = Dirs::under(home.path()).with_managed(managed.path().to_owned());
        assert!(managed_overrides(&dirs).is_empty());
        std::fs::write(
            managed.path().join("managed-settings.json"),
            "{\"skillOverrides\": {\"policy-skill\": \"off\"}}",
        )
        .unwrap();
        std::fs::create_dir_all(managed.path().join("managed-settings.d")).unwrap();
        std::fs::write(
            managed
                .path()
                .join("managed-settings.d")
                .join("10-team.json"),
            "{\"skillOverrides\": {\"team-skill\": \"name-only\"}}",
        )
        .unwrap();
        std::fs::write(
            managed.path().join("managed-settings.d").join("bad.json"),
            "{broken",
        )
        .unwrap();
        let names = managed_overrides(&dirs);
        assert_eq!(
            names.iter().map(String::as_str).collect::<Vec<_>>(),
            ["policy-skill", "team-skill"]
        );
        assert!(matches!(
            set_claude(&dirs, &["policy-skill".to_owned()], false),
            Err(SwitchError::Managed(_))
        ));
        assert!(!dirs.claude_settings().exists());
        set_claude(&dirs, &["mine".to_owned()], false).unwrap();
        assert_eq!(claude_states(&dirs).get("mine"), Some(&State::Off));
    }

    #[test]
    fn the_environment_moves_the_folders() {
        let home = TempDir::new("skill-switch-env");
        let base = home.path();
        let plain = Dirs::resolve(base, None, None, None);
        assert_eq!(plain, Dirs::under(base));
        let abs = base.join("elsewhere");
        let moved = Dirs::resolve(
            base,
            Some(abs.to_string_lossy().into_owned()),
            Some(base.join("codex-home").to_string_lossy().into_owned()),
            None,
        );
        assert_eq!(moved.claude_settings(), abs.join("settings.json"));
        assert_eq!(moved.claude_json(), abs.join(".claude.json"));
        assert_eq!(
            moved.codex_config(),
            base.join("codex-home").join("config.toml")
        );
        // A relative value counts from the home folder.
        let relative = Dirs::resolve(
            base,
            Some("rel-claude".into()),
            Some("rel-codex".into()),
            None,
        );
        assert_eq!(relative.claude_dir(), base.join("rel-claude"));
        assert_eq!(relative.codex_dir(), base.join("rel-codex"));
        // The catalog's `.claude/` and `.codex/` follow them; other folders stay below home.
        assert_eq!(moved.global_dir(base, ".claude/skills"), abs.join("skills"));
        assert_eq!(
            moved.global_dir(base, ".codex/skills"),
            base.join("codex-home").join("skills")
        );
        assert_eq!(
            moved.global_dir(base, ".agents/skills"),
            base.join(".agents").join("skills")
        );
        // A switch writes where the variable points.
        set_claude(&moved, &["alpha".to_owned()], false).unwrap();
        assert!(abs.join("settings.json").exists());
        assert!(!base.join(".claude").exists());
    }

    #[test]
    fn skill_names_are_plain() {
        for good in ["a", "pdf-tools", "a_b.c", "9x"] {
            assert!(valid_skill_name(good), "{good}");
        }
        for bad in ["", "-a", ".a", "a b", "a/b", "a:b", "a\"b", &"x".repeat(65)] {
            assert!(!valid_skill_name(bad), "{bad}");
        }
    }
}
