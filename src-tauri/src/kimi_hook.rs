//! Hangar's one entry in the person's Kimi Code configuration (ADR 0050). Kimi Code takes hooks
//! only from `config.toml` in its home folder, not per session, so the person switches the entry
//! on and off in Settings; Hangar never writes it otherwise.
//!
//! The entry holds no path and no secret: it runs the program named by [`EXE_ENV`], which only a
//! Hangar team session sets, and does nothing anywhere else, also after Hangar was moved or
//! removed. The rest of the file is kept byte for byte; a file Hangar cannot read or parse is
//! never written.
//!
//! Evidence: docs/wiki/pages/sources/kimi-gate-live-measurement.md.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use portable_pty::CommandBuilder;

use serde::Serialize;
use toml::{Table, Value};

/// The Hangar program the entry runs; set only for a team session of Kimi Code.
pub const EXE_ENV: &str = "HANGAR_GATE_EXE";
/// Kimi Code's override of its home folder.
pub const HOME_ENV: &str = "KIMI_CODE_HOME";

const EVENT: &str = "PreToolUse";
/// Kimi Code's file writing tools.
const MATCHER: &str = "^(Write|Edit)$";
/// The largest `timeout` Kimi's schema accepts; a hook that runs longer lets the edit through, so
/// the helper answers before ([`crate::hook_recipes::KIMI_ANSWER_SECS`]).
const TIMEOUT_SECS: i64 = 600;
/// Run by cmd.exe. The `@` also keeps a POSIX shell that reads a shared file from failing with
/// exit code 2, which Kimi takes as "block".
const WINDOWS_COMMAND: &str =
    r#"@if defined HANGAR_GATE_EXE "%HANGAR_GATE_EXE%" gate-hook kimi pre-tool-use"#;
const UNIX_COMMAND: &str = r#"if [ -n "${HANGAR_GATE_EXE:-}" ]; then exec "$HANGAR_GATE_EXE" gate-hook kimi pre-tool-use; fi"#;

const BEGIN: &str =
    "# >>> Hangar: agent gate for team sessions (switch it off in Hangar's settings)";
const END: &str = "# <<< Hangar";

/// The events Kimi Code 2.10.2 knows. One entry outside its schema makes it drop every hook.
const KIMI_EVENTS: &[&str] = &[
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "PermissionResult",
    "UserPromptSubmit",
    "UserPromptQueued",
    "TurnStarted",
    "Stop",
    "StopFailure",
    "Interrupt",
    "SessionStart",
    "SessionEnd",
    "SessionHeartbeat",
    "SubagentStart",
    "SubagentStop",
    "TaskStarted",
    "PreCompact",
    "PostCompact",
    "Notification",
];

/// Larger files are not Kimi configurations.
const MAX_SIZE: u64 = 4 * 1024 * 1024;

fn own_command() -> &'static str {
    if cfg!(windows) {
        WINDOWS_COMMAND
    } else {
        UNIX_COMMAND
    }
}

/// What the file says about Hangar's entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryState {
    Off,
    /// The entry is there as Hangar writes it.
    On,
    /// An entry with Hangar's command is there, but not as Hangar writes it.
    Changed,
}

/// Why Hangar leaves the file alone and cannot vouch for the gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
pub enum EntryProblem {
    #[error("Kimi Code's configuration cannot be read")]
    Unreadable,
    #[error("Kimi Code's configuration is not valid TOML")]
    NotToml,
    #[error("a hook in Kimi Code's configuration is invalid, so Kimi Code would run no hook")]
    InvalidHooks,
    #[error("Hangar cannot change the hooks as Kimi Code's configuration writes them")]
    Layout,
    #[error("Kimi Code's configuration cannot be written")]
    WriteFailed,
    /// Kimi Code reloads its hooks while it runs (measured), so the entry stays until then.
    #[error("a running team session relies on Hangar's entry")]
    InUse,
}

/// The configuration a Kimi Code process with these variables reads; `None` without a home, with
/// an override Kimi would resolve against its working folder, or with a value that is not
/// Unicode (unknown, so Hangar vouches for nothing).
pub fn config_path(var: &dyn Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let text = |name: &str| var(name).map(OsString::into_string);
    let home = match text(HOME_ENV) {
        Some(folder) => PathBuf::from(folder.ok()?),
        None => {
            let user = text(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
            PathBuf::from(user.ok()?).join(".kimi-code")
        }
    };
    home.is_absolute().then(|| home.join("config.toml"))
}

/// The environment a session of a profile with `env` starts from. Not Hangar's own process
/// environment: on Windows the terminal layer puts the registry's values over it.
pub fn base_command(env: &BTreeMap<String, String>) -> CommandBuilder {
    let mut command = CommandBuilder::new("kimi");
    crate::child_env::apply(&mut command, env, false);
    command
}

/// The configuration the process `command` starts reads.
pub fn config_of(command: &CommandBuilder) -> Option<PathBuf> {
    config_path(&|name| command.get_env(name).map(OsStr::to_owned))
}

/// The entry is there, as Hangar writes it, in the file the process `command` starts reads.
pub fn ready_in(command: &CommandBuilder) -> bool {
    config_of(command).is_some_and(|path| read_state(&path) == Ok(EntryState::On))
}

/// [`ready_in`] before a start: the environment a session of a profile with `env` starts from.
pub fn ready(env: &BTreeMap<String, String>) -> bool {
    ready_in(&base_command(env))
}

/// What Settings shows about the entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryView {
    /// The switch belongs in Settings: the program is installed or the file holds an entry.
    pub offered: bool,
    /// `null` when the file cannot be judged (`problem`).
    pub state: Option<EntryState>,
    pub problem: Option<EntryProblem>,
    /// The file the switch changes; empty when there is none to name.
    pub file: String,
}

/// [`EntryView`] of the file a session of a profile with `env` reads.
pub fn view(env: &BTreeMap<String, String>, installed: bool) -> EntryView {
    let path = config_of(&base_command(env));
    let read = path
        .as_deref()
        .map_or(Err(EntryProblem::Unreadable), read_state);
    EntryView {
        offered: installed || matches!(read, Ok(EntryState::On | EntryState::Changed)),
        state: read.ok(),
        problem: read.err(),
        file: path.map_or_else(String::new, |path| path.display().to_string()),
    }
}

fn parse(text: &str) -> Result<Table, EntryProblem> {
    let table = text
        .trim_start_matches('\u{feff}')
        .parse::<Table>()
        .map_err(|_| EntryProblem::NotToml)?;
    if table.values().all(kimi_reads) {
        Ok(table)
    } else {
        Err(EntryProblem::NotToml)
    }
}

/// Values Rust's parser takes and Kimi's refuses with the whole file: integers a JavaScript
/// number cannot hold exactly, and a leap second.
fn kimi_reads(value: &Value) -> bool {
    const MAX_SAFE: u64 = (1 << 53) - 1;
    match value {
        Value::Integer(number) => number.unsigned_abs() <= MAX_SAFE,
        Value::Datetime(moment) => !moment.to_string().contains(":60"),
        Value::Array(values) => values.iter().all(kimi_reads),
        Value::Table(table) => table.values().all(kimi_reads),
        _ => true,
    }
}

/// Every hook entry, each valid by Kimi's schema.
fn hooks(table: &Table) -> Result<&[Value], EntryProblem> {
    let Some(value) = table.get("hooks") else {
        return Ok(&[]);
    };
    let entries = value.as_array().ok_or(EntryProblem::InvalidHooks)?;
    let valid = |entry: &Value| {
        let Some(fields) = entry.as_table() else {
            return false;
        };
        fields.iter().all(|(key, value)| match key.as_str() {
            "event" => value
                .as_str()
                .is_some_and(|event| KIMI_EVENTS.contains(&event)),
            "matcher" => value.is_str(),
            "command" => value.as_str().is_some_and(|command| !command.is_empty()),
            "timeout" => value
                .as_integer()
                .is_some_and(|seconds| (1..=TIMEOUT_SECS).contains(&seconds)),
            _ => false,
        }) && fields.contains_key("event")
            && fields.contains_key("command")
    };
    if entries.iter().all(valid) {
        Ok(entries)
    } else {
        Err(EntryProblem::InvalidHooks)
    }
}

fn command_of(entry: &Value) -> Option<&str> {
    entry.get("command").and_then(Value::as_str)
}

/// Either platform's command: a file may have travelled from another machine.
fn is_ours(entry: &Value) -> bool {
    command_of(entry).is_some_and(|c| c == WINDOWS_COMMAND || c == UNIX_COMMAND)
}

fn is_current(entry: &Value) -> bool {
    command_of(entry) == Some(own_command())
        && entry.get("event").and_then(Value::as_str) == Some(EVENT)
        && entry.get("matcher").and_then(Value::as_str) == Some(MATCHER)
        && entry.get("timeout").and_then(Value::as_integer) == Some(TIMEOUT_SECS)
}

pub fn state_of(text: &str) -> Result<EntryState, EntryProblem> {
    let table = parse(text)?;
    let entries = hooks(&table)?;
    // Kimi runs one command once: a changed duplicate in front would win over the current one.
    let mut ours = entries.iter().filter(|entry| is_ours(entry)).peekable();
    Ok(if ours.peek().is_none() {
        EntryState::Off
    } else if ours.all(is_current) {
        EntryState::On
    } else {
        EntryState::Changed
    })
}

/// The table without Hangar's entries, for comparing before and after an edit.
fn without_ours(mut table: Table) -> Table {
    if let Some(Value::Array(entries)) = table.get_mut("hooks") {
        entries.retain(|entry| !is_ours(entry));
        if entries.is_empty() {
            table.remove("hooks");
        }
    }
    table
}

fn block(eol: &str) -> String {
    let command = own_command();
    [
        BEGIN,
        "[[hooks]]",
        &format!("event = \"{EVENT}\""),
        &format!("matcher = '{MATCHER}'"),
        &format!("command = '{command}'"),
        &format!("timeout = {TIMEOUT_SECS}"),
        END,
    ]
    .iter()
    .map(|line| format!("{line}{eol}"))
    .collect()
}

/// `text` with exactly one current entry at its end.
pub fn with_entry(text: &str) -> Result<String, EntryProblem> {
    let mut result = without_entry(text)?;
    let eol = if result.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut entry = block(eol);
    if !result.trim_start_matches('\u{feff}').is_empty() {
        if !result.ends_with('\n') {
            result.push_str(eol);
            // A block without its last line break says the file had none.
            entry.truncate(entry.len() - eol.len());
        }
        result.push_str(eol);
    }
    result.push_str(&entry);
    // Refused where appending is not possible (`hooks = [...]` written inline).
    let added = parse(&result).map_err(|_| EntryProblem::Layout)?;
    let sound =
        hooks(&added)?.iter().any(is_current) && without_ours(added) == without_ours(parse(text)?);
    sound.then_some(result).ok_or(EntryProblem::Layout)
}

/// `text` without Hangar's entries. Also finds an entry whose marker comments are gone: Kimi
/// writes this file itself when its settings change (`writeConfigFile`, 2.10.2 source)
/// [UNVERIFIED: whether that ever drops comments].
pub fn without_entry(text: &str) -> Result<String, EntryProblem> {
    let before = parse(text)?;
    if !hooks(&before)?.iter().any(is_ours) {
        return Ok(text.to_owned());
    }
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let bare = |index: usize| lines[index].trim().trim_start_matches('\u{feff}');
    let mut cut = vec![false; lines.len()];
    let mut had_no_final_break = false;
    for start in 0..lines.len() {
        if !bare(start).starts_with("[[hooks]]") {
            continue;
        }
        let next = (start + 1..lines.len())
            .find(|&index| bare(index).starts_with('['))
            .unwrap_or(lines.len());
        // The entry ends with its last line that is neither blank nor a comment.
        let end = (start..next)
            .rev()
            .find(|&index| !bare(index).is_empty() && !bare(index).starts_with('#'))
            .unwrap_or(start);
        let section: String = lines[start..=end].concat();
        let ours = parse(&section)
            .ok()
            .and_then(|table| table.get("hooks")?.as_array()?.first().map(is_ours));
        if ours != Some(true) {
            continue;
        }
        cut[start..=end].fill(true);
        if start > 0 && bare(start - 1) == BEGIN {
            cut[start - 1] = true;
            // The blank line written in front of the block.
            if start > 1 && bare(start - 2).is_empty() {
                cut[start - 2] = true;
            }
        }
        if end + 1 < lines.len() && bare(end + 1) == END {
            cut[end + 1] = true;
            had_no_final_break = !lines[end + 1].ends_with('\n');
        }
    }
    let mut result: String = lines
        .iter()
        .zip(&cut)
        .filter(|(_, cut)| !**cut)
        .map(|(line, _)| *line)
        .collect();
    if had_no_final_break && result.ends_with('\n') {
        result.pop();
        if result.ends_with('\r') {
            result.pop();
        }
    }
    let after = parse(&result).map_err(|_| EntryProblem::Layout)?;
    let sound = !hooks(&after)?.iter().any(is_ours) && without_ours(after) == without_ours(before);
    sound.then_some(result).ok_or(EntryProblem::Layout)
}

/// The file's text; `None` when there is none. A link that leads nowhere is not "none": it is
/// never replaced.
fn read(path: &Path) -> Result<Option<String>, EntryProblem> {
    match std::fs::metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            match std::fs::symlink_metadata(path) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
                _ => Err(EntryProblem::Unreadable),
            }
        }
        Ok(meta) if meta.is_file() && meta.len() <= MAX_SIZE => std::fs::read_to_string(path)
            .map(Some)
            .map_err(|_| EntryProblem::Unreadable),
        _ => Err(EntryProblem::Unreadable),
    }
}

pub fn read_state(path: &Path) -> Result<EntryState, EntryProblem> {
    read(path)?.map_or(Ok(EntryState::Off), |text| state_of(&text))
}

/// One switch at a time.
static SWITCH: Mutex<()> = Mutex::new(());
/// How often a switch starts over because the file changed under it.
const SWITCH_TRIES: usize = 3;

/// Writes or removes the entry. Atomic, and only when the text changes; a linked file is written
/// where it points to, and the file keeps its permissions.
pub fn switch(path: &Path, on: bool) -> Result<EntryState, EntryProblem> {
    switch_with(path, on, &mut || {})
}

/// `before_write` runs between reading the file and replacing it.
fn switch_with(
    path: &Path,
    on: bool,
    before_write: &mut dyn FnMut(),
) -> Result<EntryState, EntryProblem> {
    let _one = SWITCH.lock().unwrap_or_else(PoisonError::into_inner);
    for _ in 0..SWITCH_TRIES {
        let text = read(path)?;
        let next = match (&text, on) {
            (None, false) => return Ok(EntryState::Off),
            (None, true) => with_entry("")?,
            (Some(text), true) => with_entry(text)?,
            (Some(text), false) => without_entry(text)?,
        };
        if text.as_deref() == Some(next.as_str()) {
            return state_of(&next);
        }
        before_write();
        let written = match &text {
            None => match crate::persist::write_atomic_new(path, next.as_bytes()) {
                Ok(()) => true,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => false,
                Err(_) => return Err(EntryProblem::WriteFailed),
            },
            Some(_) => {
                let target = std::fs::canonicalize(path).map_err(|_| EntryProblem::WriteFailed)?;
                // What another program wrote meanwhile is never overwritten.
                crate::persist::rewrite_if(&target, next.as_bytes(), || {
                    read(path).is_ok_and(|now| now == text)
                })
                .map_err(|_| EntryProblem::WriteFailed)?
            }
        };
        if written {
            return state_of(&next);
        }
    }
    Err(EntryProblem::WriteFailed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    const USER: &str = "# my settings\ndefault_model = \"k2\"  # keep\n\n[[hooks]]\nevent = \"Stop\"\ncommand = \"say done\"\n\n[providers.x]\nbase_url = \"http://127.0.0.1\"\n";

    #[test]
    fn adding_keeps_the_rest_and_removing_restores_it_byte_for_byte() {
        for text in [USER.to_owned(), USER.replace('\n', "\r\n"), String::new()] {
            let added = with_entry(&text).unwrap();
            assert!(added.starts_with(&text), "{added:?}");
            assert_eq!(state_of(&added), Ok(EntryState::On));
            assert_eq!(with_entry(&added).unwrap(), added, "twice is once");
            assert_eq!(without_entry(&added).unwrap(), text);
        }
        let crlf = with_entry(&USER.replace('\n', "\r\n")).unwrap();
        assert_eq!(crlf.matches('\n').count(), crlf.matches("\r\n").count());
    }

    #[test]
    fn the_entry_is_found_and_removed_without_its_marker_comments() {
        let bare: String = with_entry(USER)
            .unwrap()
            .lines()
            .filter(|line| *line != BEGIN && *line != END)
            .map(|line| format!("{line}\n"))
            .collect();
        assert_eq!(state_of(&bare), Ok(EntryState::On));
        let removed = without_entry(&bare).unwrap();
        assert_eq!(state_of(&removed), Ok(EntryState::Off));
        assert!(removed.starts_with(USER), "{removed:?}");
    }

    #[test]
    fn what_the_person_writes_after_the_entry_stays() {
        let mut text = with_entry(USER).unwrap();
        text.push_str("\n# theirs\n[[hooks]]\nevent = \"Stop\"\ncommand = \"other\"\n");
        let removed = without_entry(&text).unwrap();
        assert!(removed.ends_with("\n# theirs\n[[hooks]]\nevent = \"Stop\"\ncommand = \"other\"\n"));
        assert_eq!(state_of(&removed), Ok(EntryState::Off));
    }

    #[test]
    fn a_changed_entry_is_not_the_gate_and_is_renewed() {
        let changed = with_entry("").unwrap().replace(MATCHER, "^Write$");
        assert_eq!(state_of(&changed), Ok(EntryState::Changed));
        let renewed = with_entry(&changed).unwrap();
        assert_eq!(state_of(&renewed), Ok(EntryState::On));
        assert_eq!(renewed.matches("[[hooks]]").count(), 1);
    }

    #[test]
    fn a_file_kimi_would_ignore_or_hangar_cannot_edit_is_refused() {
        for (text, problem) in [
            ("[broken\n", EntryProblem::NotToml),
            (
                "[[hooks]]\nevent = \"Nope\"\ncommand = \"x\"\n",
                EntryProblem::InvalidHooks,
            ),
            (
                "[[hooks]]\nevent = \"Stop\"\ncommand = \"x\"\ntimeout = 601\n",
                EntryProblem::InvalidHooks,
            ),
            (
                "[[hooks]]\nevent = \"Stop\"\ncommand = \"x\"\nenabled = true\n",
                EntryProblem::InvalidHooks,
            ),
            ("hooks = []\n", EntryProblem::Layout),
        ] {
            assert_eq!(with_entry(text), Err(problem), "{text:?}");
        }
    }

    #[test]
    fn a_file_without_a_final_line_break_comes_back_without_one() {
        for text in ["a = 1", "a = 1\r\nb = 2", "# only a comment"] {
            let added = with_entry(text).unwrap();
            assert_eq!(state_of(&added), Ok(EntryState::On), "{added:?}");
            assert_eq!(with_entry(&added).unwrap(), added);
            assert_eq!(without_entry(&added).unwrap(), text);
        }
    }

    #[test]
    fn a_changed_duplicate_of_the_entry_is_not_the_gate() {
        let current = with_entry("").unwrap();
        let quick = current.replace("timeout = 600", "timeout = 1");
        let both = format!("{quick}\n{current}");
        assert_eq!(state_of(&both), Ok(EntryState::Changed));
        assert_eq!(with_entry(&both).unwrap().matches("[[hooks]]").count(), 1);
    }

    #[test]
    fn values_kimi_refuses_are_a_problem() {
        for text in [
            "a = 9007199254740992\n",
            "[t]\nb = [ -9007199254740992 ]\n",
            "c = 1990-12-31T23:59:60Z\n",
        ] {
            assert_eq!(state_of(text), Err(EntryProblem::NotToml), "{text:?}");
        }
        assert_eq!(
            state_of("a = 9007199254740991\nc = 23:59:59\n"),
            Ok(EntryState::Off)
        );
    }

    #[test]
    fn a_switch_starts_over_when_the_file_changed_under_it() {
        let dir = TempDir::new("kimi-race");
        let path = dir.path().join("config.toml");
        std::fs::write(&path, "a = 1\n").unwrap();
        let mut runs = 0;
        let state = switch_with(&path, true, &mut || {
            runs += 1;
            if runs == 1 {
                std::fs::write(&path, "a = 2\n").unwrap();
            }
        });
        assert_eq!(state, Ok(EntryState::On));
        assert_eq!(runs, 2);
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .starts_with("a = 2\n"));
        // A file that never holds still is left alone.
        let mut n = 0;
        let state = switch_with(&path, false, &mut || {
            n += 1;
            std::fs::write(&path, format!("a = {n}\n{}", block("\n"))).unwrap();
        });
        assert_eq!(state, Err(EntryProblem::WriteFailed));
    }

    #[test]
    fn a_link_that_leads_nowhere_is_never_replaced() {
        let dir = TempDir::new("kimi-dangling");
        let path = dir.path().join("config.toml");
        let target = dir.path().join("gone");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &path).unwrap();
        // A junction needs no privilege on Windows, a symbolic link would.
        #[cfg(windows)]
        {
            std::fs::create_dir(&target).unwrap();
            let status = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&path)
                .arg(&target)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "mklink /J failed");
            std::fs::remove_dir(&target).unwrap();
        }
        assert_eq!(read_state(&path), Err(EntryProblem::Unreadable));
        assert_eq!(switch(&path, true), Err(EntryProblem::Unreadable));
        assert!(std::fs::symlink_metadata(&path).is_ok());
        assert!(!target.exists());
    }

    #[cfg(windows)]
    #[test]
    fn switching_keeps_the_files_own_permissions() {
        let dir = TempDir::new("kimi-acl");
        let path = dir.path().join("config.toml");
        std::fs::write(&path, "a = 1\n").unwrap();
        let icacls = |args: &[&str]| {
            let output = std::process::Command::new("icacls")
                .arg(&path)
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success());
            String::from_utf8_lossy(&output.stdout).into_owned()
        };
        // The built-in Guests group, by its well-known id.
        icacls(&["/grant", "*S-1-5-32-546:(R)"]);
        let explicit =
            |listing: String| listing.lines().filter(|line| line.contains(":(R)")).count();
        assert_eq!(explicit(icacls(&[])), 1);
        switch(&path, true).unwrap();
        switch(&path, false).unwrap();
        assert_eq!(explicit(icacls(&[])), 1);
    }

    #[test]
    fn the_command_holds_no_path_and_asks_for_the_variable_first() {
        for command in [WINDOWS_COMMAND, UNIX_COMMAND] {
            assert!(command.contains(EXE_ENV));
            assert!(command.contains("gate-hook kimi pre-tool-use"));
        }
        // A POSIX shell must not read the Windows command as a syntax error (exit code 2).
        assert!(WINDOWS_COMMAND.starts_with('@'));
    }

    #[test]
    fn the_home_variable_moves_the_file_and_an_unclear_one_is_refused() {
        let dir = TempDir::new("kimi-home");
        let home = dir.path().as_os_str().to_owned();
        let var = |name: &str| (name == HOME_ENV).then(|| home.clone());
        assert_eq!(config_path(&var), Some(dir.path().join("config.toml")));
        for bad in ["", "relative"] {
            let var = |name: &str| (name == HOME_ENV).then(|| OsString::from(bad));
            assert_eq!(config_path(&var), None, "{bad:?}");
        }
        // Not Unicode: unknown, never the default in its place.
        #[cfg(windows)]
        let bad = <OsString as std::os::windows::ffi::OsStringExt>::from_wide(&[0xd800]);
        #[cfg(unix)]
        let bad = <OsString as std::os::unix::ffi::OsStringExt>::from_vec(vec![b'/', 0xff]);
        let var = |name: &str| match name {
            HOME_ENV => Some(bad.clone()),
            _ => Some(home.clone()),
        };
        assert_eq!(config_path(&var), None);
    }

    #[test]
    fn switching_writes_the_file_and_never_a_broken_one() {
        let dir = TempDir::new("kimi-switch");
        let path = dir.path().join("home").join("config.toml");
        assert_eq!(switch(&path, false), Ok(EntryState::Off));
        assert!(!path.exists());
        assert_eq!(switch(&path, true), Ok(EntryState::On));
        assert_eq!(read_state(&path), Ok(EntryState::On));
        assert_eq!(switch(&path, false), Ok(EntryState::Off));

        std::fs::write(&path, "[broken\n").unwrap();
        for on in [true, false] {
            assert_eq!(switch(&path, on), Err(EntryProblem::NotToml));
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[broken\n");
        std::fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(switch(&path, true), Err(EntryProblem::Unreadable));
        assert_eq!(std::fs::read(&path).unwrap(), [0xff, 0xfe, 0x00]);
    }
}
