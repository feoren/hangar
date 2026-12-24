//! Claude Code without its window, as a model that can do nothing but answer (ADR 0052).
//!
//! A note is text from outside: whatever it says, it must not start a tool, a hook, a server or a
//! command, and must not pull a file into the prompt. Measured with Claude Code 2.1.357 (wiki page
//! `claude-locked-print-measurement`): with [`arguments`] the request to the model carries no tool,
//! no MCP server, no skill and no instruction file, no hook runs and no transcript is written.
//!
//! - The messages go in through stdin as one JSON array, never as an argument. Its first character
//!   is a bracket, so no text is a slash command, and every `@` is written as `\u0040`, because
//!   Claude Code reads the file behind an `@path` even with its tools off (measured).
//! - The program's own report at its start is checked before a word of the answer counts: a tool, an
//!   MCP server or a hook in it ends the process as [`Failure::Unsafe`]. So a later version that
//!   understands the switches otherwise fails closed. This is the second lock, not the first: a
//!   hook is reported once it has started, so the run ends after that, and one on SessionEnd is
//!   never seen.
//! - Not offered below the measured version, through a `.cmd` launcher (cmd.exe would read the
//!   arguments), without a sign-in, while a variable sends its requests elsewhere ([`redirects`]:
//!   the list would still say Claude), or while an administrator's settings for Claude Code lie on this
//!   computer: their hooks and servers cannot be switched off. Such settings sent by the
//!   organization's server are not seen here.
//! - One process per answer in a Job Object (a process group elsewhere), in Hangar's own empty
//!   folder [`FOLDER`].

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use zeroize::{Zeroize, Zeroizing};

use super::{http, End, Failure, Message, Role, Run, MAX_ANSWER_BYTES, TICK};
use crate::agent_catalog::{CatalogAgent, MinVersion, NoteChat};
use crate::proctree::ProcTree;

/// The working folder inside Hangar's local data folder. One for all runs, since Claude Code notes
/// every folder it ran in; it must be empty at each start.
pub const FOLDER: &str = "note-chat";
/// `claude auth status` starts the program and reads the stored sign-in.
const AUTH_LIMIT: Duration = Duration::from_secs(10);
/// The longest line read: the report at the end repeats the whole answer, JSON escapes included.
const MAX_LINE_BYTES: u64 = 8 * 1024 * 1024;
/// How long the program may take to end after its last report.
const EXIT_TIME: Duration = Duration::from_secs(2);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Hangar's fixed frame around Hangar Note's messages. No note text ever gets in here.
pub const SYSTEM_PROMPT: &str = "The input is one JSON array of chat messages, each with a role \
(system, user or assistant) and a content. Follow the content of the system message, if there is \
one, and write the assistant's next message in reply to the last user message. Answer with the \
text of that message only, without JSON around it. You have no tools and no access to files.";

/// Everything that is not the plain question and answer is off; see the module's comment.
pub fn arguments(model: &str) -> Vec<String> {
    [
        "-p",
        "--model",
        model,
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // Without it only a SessionStart hook is reported, not one on the prompt (measured).
        "--include-hook-events",
        "--tools",
        "",
        "--safe-mode",
        "--restricted",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--no-chrome",
        "--permission-mode",
        "dontAsk",
        "--system-prompt",
        SYSTEM_PROMPT,
    ]
    .map(str::to_owned)
    .to_vec()
}

/// No update check, error report or usage event beside the one request, and few retries: a person
/// waits in front of the note.
fn environment() -> BTreeMap<String, String> {
    [
        ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
        ("CLAUDE_CODE_MAX_RETRIES", "2"),
    ]
    .map(|(name, value)| (name.to_owned(), value.to_owned()))
    .into()
}

/// Claude Code as the catalog names it, and where it may run.
#[derive(Debug, Clone)]
pub struct Claude {
    pub name: String,
    commands: Vec<String>,
    chat: NoteChat,
    folder: PathBuf,
    /// [`administrated`]; a fixed answer in tests.
    administrated: fn() -> bool,
}

impl Claude {
    /// `None` when the catalog has no such entry. `data`: Hangar's local data folder.
    pub fn from_catalog(catalog: &[CatalogAgent], data: &Path) -> Option<Self> {
        catalog.iter().find_map(|agent| {
            Some(Self {
                name: agent.name.clone(),
                commands: agent.commands.clone(),
                chat: agent.note_chat.clone()?,
                folder: data.join(FOLDER),
                administrated,
            })
        })
    }

    /// The model's name for people (`Haiku`), from the catalog's id.
    pub fn model(&self) -> &str {
        &self.chat.model
    }

    /// The program, if it may answer notes right now. Starts it twice for a moment (version,
    /// sign-in) and sends nothing to a model.
    pub fn ready(&self) -> Option<PathBuf> {
        if (self.administrated)() || redirected() {
            return None;
        }
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        let program = self.commands.iter().find_map(|command| {
            crate::resolve::resolve_program(command, path.as_deref(), pathext.as_deref())
        })?;
        if crate::batch::is_batch(&program) || !crate::exe_image::is_launchable(&program) {
            return None;
        }
        let folder = empty_folder(&self.folder)?;
        let version = crate::version::probe(
            &program,
            &["--version".to_owned()],
            &environment(),
            crate::version::TIMEOUT,
            &folder,
        )?;
        if MinVersion::parse(&version)? < self.chat.min_version {
            return None;
        }
        let mut status = command(&program, &folder);
        status.args(["auth", "status"]);
        signed_in(&crate::bounded_output::output_of(status, AUTH_LIMIT)?).then_some(program)
    }

    /// Streams the answer into `run`.
    pub fn answer(&self, program: &Path, messages: &[Message], run: &Run) -> End {
        // `ready` may be minutes old.
        if (self.administrated)() {
            return End::Failed(Failure::Unsafe);
        }
        let (Some(folder), Some(input)) = (empty_folder(&self.folder), input(messages)) else {
            return End::Failed(Failure::Unreachable);
        };
        let mut command = command(program, &folder);
        command.args(arguments(&self.chat.model));
        drive(command, input, run)
    }
}

/// The folder, created if needed; `None` when it cannot be used or holds anything at all.
fn empty_folder(folder: &Path) -> Option<PathBuf> {
    std::fs::create_dir_all(folder).ok()?;
    let empty = std::fs::read_dir(folder).ok()?.next().is_none();
    empty.then(|| folder.to_path_buf())
}

/// Variables with which Claude Code sends or writes the conversation to a second place: its
/// telemetry, debug logs and recordings (names from the 2.1.357 program). Variables that move the
/// model itself elsewhere are not removed but close this way ([`redirects`]).
fn copies_the_text(name: &str) -> bool {
    const NAMES: [&str; 13] = [
        "CLAUDE_CODE_ENABLE_TELEMETRY",
        "CLAUDE_CODE_ENHANCED_TELEMETRY_BETA",
        "ENABLE_ENHANCED_TELEMETRY_BETA",
        "ENABLE_BETA_TRACING_DETAILED",
        "BETA_TRACING_ENDPOINT",
        "CLAUDE_CODE_PERFETTO_TRACE",
        "CLAUDE_CODE_SESSION_LOG",
        "CLAUDE_CODE_TEE_SDK_STDOUT",
        "CLAUDE_CODE_TERMINAL_RECORDING",
        "CLAUDE_PTY_RECORD",
        "CLAUDE_DEBUG",
        "DEBUG_SDK",
        "DEBUG",
    ];
    // Windows takes a name in any case.
    let name = name.to_ascii_uppercase();
    NAMES.contains(&name.as_str()) || name.starts_with("OTEL_LOG_")
}

/// Whether Hangar's own environment, which the program inherits, sends its requests elsewhere.
fn redirected() -> bool {
    std::env::vars_os()
        .any(|(name, value)| redirects(&name.to_string_lossy(), &value.to_string_lossy()))
}

/// Whether the variable makes Claude Code ask another address or provider than Anthropic's own.
/// By pattern, so that a new provider's variable closes the way too.
fn redirects(name: &str, value: &str) -> bool {
    const OFFICIAL: &str = "https://api.anthropic.com";
    // Windows takes a name in any case.
    let name = name.to_ascii_uppercase();
    let value = value.trim().trim_end_matches('/');
    if value.is_empty() || value.eq_ignore_ascii_case(OFFICIAL) {
        return false;
    }
    if let Some(what) = name.strip_prefix("CLAUDE_CODE_USE_") {
        let switched_off = value == "0" || value.eq_ignore_ascii_case("false");
        return !switched_off && !matches!(what, "POWERSHELL_TOOL" | "COWORK_PLUGINS");
    }
    let ends = |ends: &[&str]| ends.iter().any(|end| name.ends_with(end));
    (name.starts_with("ANTHROPIC_") && ends(&["_BASE_URL", "_SOCKET", "_API_HOST"]))
        || (name.starts_with("CLAUDE_CODE_") && ends(&["_GATEWAY", "_CODE_API_BASE_URL"]))
}

/// The program with a session's environment ([`crate::child_env`]) and no window.
fn command(program: &Path, folder: &Path) -> Command {
    let mut command = Command::new(program);
    command.current_dir(folder);
    crate::child_env::apply(&mut command, &environment(), true);
    let names = std::env::vars_os().filter_map(|(name, _)| name.into_string().ok());
    for name in names.filter(|name| copies_the_text(name)) {
        command.env_remove(name);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// `loggedIn` of `claude auth status`; the account data beside it is not looked at.
fn signed_in(output: &[u8]) -> bool {
    serde_json::from_slice::<Value>(output)
        .is_ok_and(|status| status.get("loggedIn").and_then(Value::as_bool) == Some(true))
}

/// Whether an administrator's settings for Claude Code lie on this computer: files in the system
/// folder, or a policy of the operating system.
fn administrated() -> bool {
    let folder = crate::unattended::claude_managed_settings()
        .and_then(|file| file.parent().map(Path::to_path_buf));
    folder.is_some_and(|folder| managed_files(&folder)) || managed_policy()
}

/// Only "not there" counts as missing: what cannot be looked at may hold anything.
fn may_exist(path: &Path) -> bool {
    std::fs::symlink_metadata(path).map_or_else(
        |error| error.kind() != std::io::ErrorKind::NotFound,
        |_| true,
    )
}

fn managed_files(folder: &Path) -> bool {
    [
        "managed-settings.json",
        "managed-settings.d",
        "managed-mcp.json",
        "CLAUDE.md",
        ".claude",
    ]
    .iter()
    .any(|name| may_exist(&folder.join(name)))
}

#[cfg(windows)]
fn managed_policy() -> bool {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ,
    };
    let path: Vec<u16> = "SOFTWARE\\Policies\\ClaudeCode\0".encode_utf16().collect();
    [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER]
        .into_iter()
        .any(|root| {
            let mut key: HKEY = std::ptr::null_mut();
            // SAFETY: `path` ends in a zero and outlives the call; `key` is a valid place for it.
            let status = unsafe { RegOpenKeyExW(root, path.as_ptr(), 0, KEY_READ, &mut key) };
            if status == ERROR_SUCCESS {
                // SAFETY: the handle came from a successful RegOpenKeyExW and is closed once.
                unsafe { RegCloseKey(key) };
            }
            key_may_exist(status)
        })
}

/// [`may_exist`] for a registry key: a refused access says that there is one.
#[cfg(windows)]
fn key_may_exist(status: u32) -> bool {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND};
    !matches!(status, ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND)
}

#[cfg(not(windows))]
fn managed_policy() -> bool {
    cfg!(target_os = "macos") && managed_preferences(Path::new("/Library/Managed Preferences"))
}

/// The policy file for the whole Mac in `folder`, or one in the folder of any user below it.
#[cfg(any(not(windows), test))]
fn managed_preferences(folder: &Path) -> bool {
    const FILE: &str = "com.anthropic.claudecode.plist";
    if may_exist(&folder.join(FILE)) {
        return true;
    }
    match std::fs::read_dir(folder) {
        Ok(users) => users
            .flatten()
            .any(|user| user.path().is_dir() && may_exist(&user.path().join(FILE))),
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

#[derive(Serialize)]
struct MessageOut<'a> {
    role: Role,
    content: &'a str,
}

/// The messages as one line of JSON without a single `@`; see the module's comment.
fn input(messages: &[Message]) -> Option<Zeroizing<Vec<u8>>> {
    let messages: Vec<MessageOut<'_>> = messages
        .iter()
        .map(|message| MessageOut {
            role: message.role,
            content: &message.content,
        })
        .collect();
    let json = crate::hangar_channel::json_wiped(&messages)?;
    const ESCAPED: &[u8] = b"\\u0040";
    let marks = json.iter().filter(|byte| **byte == b'@').count();
    let mut out = Zeroizing::new(Vec::with_capacity(json.len() + marks * (ESCAPED.len() - 1)));
    for byte in json.iter() {
        // JSON holds an `@` only inside a string, where the escape means the same character.
        if *byte == b'@' {
            out.extend_from_slice(ESCAPED);
        } else {
            out.push(*byte);
        }
    }
    Some(out)
}

/// The child with everything it started. Dropped: ended.
struct Running {
    child: Child,
    tree: ProcTree,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.tree.terminate();
        // While the leader is not reaped: its group may hold a process that ignores the first signal.
        #[cfg(unix)]
        self.tree.kill_rest();
        let _ = self.child.kill();
        let _ = self.child.wait();
        self.tree.mark_reaped();
    }
}

impl Running {
    /// Gives a program that is done a moment to put its own files in order before it is ended.
    fn settle(&mut self) {
        let until = Instant::now() + EXIT_TIME;
        while Instant::now() < until && self.runs() {
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// Without reaping the program: `drop` still signals its group, whose id must stay its own.
    #[cfg(unix)]
    fn runs(&mut self) -> bool {
        !self.tree.leader_ended()
    }

    #[cfg(windows)]
    fn runs(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

/// Runs `command`, hands it `input` and reads its report until it ends or the run must.
fn drive(mut command: Command, input: Zeroizing<Vec<u8>>, run: &Run) -> End {
    const FAILED: End = End::Failed(Failure::Unreachable);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Own process group, so ProcTree (killpg) hits exactly this tree.
        command.process_group(0);
    }
    let Ok(mut child) = command.spawn() else {
        return FAILED;
    };
    let Ok(tree) = ProcTree::attach(child.id()) else {
        // Without it nothing guarantees that the program's own children end with it.
        let _ = child.kill();
        let _ = child.wait();
        return FAILED;
    };
    let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
    let mut running = Running { child, tree };
    let (Some(mut stdin), Some(stdout)) = (stdin, stdout) else {
        return FAILED;
    };
    // Both pipes on threads of their own: the program may write before it has read everything.
    // They end with the process, whose end closes the pipes.
    let writer = thread::Builder::new()
        .name("note-chat-in".to_owned())
        .spawn(move || {
            let _ = stdin.write_all(&input);
        });
    let (sender, lines) = mpsc::sync_channel(16);
    let reader = thread::Builder::new()
        .name("note-chat-out".to_owned())
        .spawn(move || {
            let mut stdout = BufReader::new(stdout);
            loop {
                let mut line = Zeroizing::new(Vec::new());
                let read = stdout
                    .by_ref()
                    .take(MAX_LINE_BYTES)
                    .read_until(b'\n', &mut line);
                if !read.is_ok_and(|count| count > 0) || sender.send(line).is_err() {
                    return;
                }
            }
        });
    if writer.is_err() || reader.is_err() {
        return FAILED;
    }
    let mut report = Report::new();
    let mut heard = Instant::now();
    loop {
        if let Some(end) = run.stopped() {
            return end;
        }
        match lines.recv_timeout(TICK) {
            Ok(line) => {
                if let Some(end) = report.line(&line, run) {
                    if report.done {
                        running.settle();
                    }
                    return end;
                }
                // After the line: a full buffer may have held it for long.
                heard = Instant::now();
            }
            Err(RecvTimeoutError::Timeout) if heard.elapsed() < run.limits().stall => {}
            Err(RecvTimeoutError::Timeout) => return End::Failed(Failure::TimedOut),
            Err(RecvTimeoutError::Disconnected) => return End::Failed(Failure::Provider),
        }
    }
}

/// Reads `--output-format stream-json`.
///
/// The program reports an answer that broke off as a success, with the broken text and its second
/// try in one stream (measured, `claude-broken-stream-measurement`). Its `assistant` line, one per
/// block, is what it kept, so only streamed text that comes back there counts. Its `result` is no
/// measure: after `max_tokens` the program lets the model go on, and names only the last part.
struct Report {
    /// The report at the start named no tool and no MCP server.
    locked: bool,
    /// The final report came: the program ends by itself.
    done: bool,
    /// The kind of the last API error (`authentication_failed`, `rate_limit`, ...).
    error: Option<String>,
    /// Streamed text the program has not reported as its own yet.
    held: Zeroizing<String>,
    /// It has reported some.
    answered: bool,
}

fn text<'a>(value: &'a Value, name: &str) -> &'a str {
    value.get(name).and_then(Value::as_str).unwrap_or_default()
}

fn empty_list(value: &Value, name: &str) -> bool {
    value
        .get(name)
        .and_then(Value::as_array)
        .is_some_and(Vec::is_empty)
}

impl Report {
    fn new() -> Self {
        Self {
            locked: false,
            done: false,
            error: None,
            // Never grows, so no copy of the text stays behind: `Run::push` takes no more either.
            held: Zeroizing::new(String::with_capacity(MAX_ANSWER_BYTES as usize)),
            answered: false,
        }
    }

    /// One line; `Some` when the run is over.
    fn line(&mut self, line: &[u8], run: &Run) -> Option<End> {
        const UNSAFE: Option<End> = Some(End::Failed(Failure::Unsafe));
        const BROKEN: Option<End> = Some(End::Failed(Failure::Provider));
        // Anything that is not an object is no part of the report.
        let value: Value = serde_json::from_slice(line).ok()?;
        match text(&value, "type") {
            "system" => match text(&value, "subtype") {
                "init" => {
                    self.locked = empty_list(&value, "tools") && empty_list(&value, "mcp_servers");
                    if self.locked {
                        None
                    } else {
                        UNSAFE
                    }
                }
                subtype if subtype.starts_with("hook") => UNSAFE,
                // It would answer from a summary of the note instead of the note.
                "status" if text(&value, "status") == "compacting" => {
                    Some(End::Failed(Failure::TooLong))
                }
                _ => None,
            },
            "stream_event" => {
                let event = value.get("event")?;
                match text(event, "type") {
                    // The text before it broke off, and the next one begins anew.
                    "message_start" if !self.held.is_empty() => BROKEN,
                    // The program would ask for another answer and put it behind this one.
                    "message_delta" if text(event.get("delta")?, "stop_reason") == "refusal" => {
                        Some(End::Failed(Failure::Rejected))
                    }
                    "content_block_start"
                        if text(event.get("content_block")?, "type").contains("tool") =>
                    {
                        UNSAFE
                    }
                    "content_block_delta" => {
                        let delta = event.get("delta")?;
                        if text(delta, "type") != "text_delta" {
                            return None;
                        }
                        if !self.locked {
                            return UNSAFE;
                        }
                        let part = text(delta, "text");
                        if let Err(end) = run.push(part) {
                            return Some(end);
                        }
                        self.held.push_str(part);
                        None
                    }
                    _ => None,
                }
            }
            "assistant" => {
                let blocks = value
                    .get("message")
                    .and_then(|message| message.get("content"))
                    .and_then(Value::as_array)
                    .map_or(&[][..], Vec::as_slice);
                if blocks
                    .iter()
                    .any(|block| text(block, "type").contains("tool"))
                {
                    return UNSAFE;
                }
                // The program would ask for another answer and put it behind this one.
                if value
                    .get("message")
                    .is_some_and(|message| text(message, "stop_reason") == "refusal")
                {
                    return Some(End::Failed(Failure::Rejected));
                }
                // Its text is the program's own message then.
                if let Some(error) = value.get("error").and_then(Value::as_str) {
                    self.error = Some(error.to_owned());
                    return None;
                }
                let texts = || {
                    blocks
                        .iter()
                        .filter(|block| text(block, "type") == "text")
                        .map(|block| text(block, "text"))
                };
                if texts().all(str::is_empty) {
                    return None;
                }
                if !self.locked {
                    return UNSAFE;
                }
                if self.held.is_empty() {
                    // It asked again without a stream.
                    if let Some(end) = texts().find_map(|part| run.push(part).err()) {
                        return Some(end);
                    }
                } else if !texts().flat_map(str::bytes).eq(self.held.bytes()) {
                    return BROKEN;
                }
                self.held.zeroize();
                self.answered = true;
                None
            }
            "result" => {
                self.done = true;
                Some(self.result(&value))
            }
            _ => None,
        }
    }

    fn result(&self, value: &Value) -> End {
        if value.get("is_error").and_then(Value::as_bool) == Some(false) {
            if !self.locked {
                return End::Failed(Failure::Unsafe);
            }
            return match text(value, "stop_reason") {
                "refusal" => End::Failed(Failure::Rejected),
                _ if !self.held.is_empty() => End::Failed(Failure::Provider),
                "max_tokens" | "model_context_window_exceeded" => End::Length,
                _ if !self.answered => End::Failed(Failure::Provider),
                _ => End::Finished,
            };
        }
        // The program let the model go on a few times and gave up.
        if self.error.as_deref() == Some("max_output_tokens")
            && self.answered
            && self.held.is_empty()
        {
            return End::Length;
        }
        let too_long = matches!(
            text(value, "terminal_reason"),
            "blocking_limit" | "prompt_too_long"
        ) || text(value, "result").contains("too long");
        let status = value
            .get("api_error_status")
            .and_then(Value::as_u64)
            .and_then(|status| u16::try_from(status).ok());
        End::Failed(match (self.error.as_deref(), status) {
            _ if too_long => Failure::TooLong,
            (Some("authentication_failed"), _) => Failure::SignIn,
            (Some("billing_error"), _) => Failure::NoCredit,
            (Some("rate_limit"), _) => Failure::RateLimited,
            (_, Some(status)) => http::refusal(status, b""),
            _ => Failure::Provider,
        })
    }
}

#[cfg(test)]
mod tests;
