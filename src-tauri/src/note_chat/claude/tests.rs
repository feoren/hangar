//! Tests of the locked Claude Code way. The program is this test binary playing Claude Code's part
//! ([`plays_claude`]); [`the_installed_program_stays_locked`] runs the real one against a server on
//! 127.0.0.1 and only by hand.

use super::*;
use crate::note_chat::tests::{message, quick, user, wait_until};
use crate::note_chat::{Limits, Run};
use crate::test_support::TempDir;

const PART: &str = "HANGAR_TEST_PLAYS_CLAUDE";
const INIT: &str = r#"{"type":"system","subtype":"init","tools":[],"mcp_servers":[]}"#;
const DONE: &str =
    r#"{"type":"result","subtype":"success","is_error":false,"stop_reason":"end_turn"}"#;

fn word(text: &str) -> String {
    serde_json::json!({"type":"stream_event","event":{"type":"content_block_delta","index":0,
        "delta":{"type":"text_delta","text":text}}})
    .to_string()
}

/// The program's own report of a whole text block.
fn said(text: &str) -> String {
    serde_json::json!({"type":"assistant","message":{"content":[{"type":"text","text":text}]}})
        .to_string()
}

fn event(event: serde_json::Value) -> String {
    serde_json::json!({"type":"stream_event","event":event}).to_string()
}

/// A new request to the model.
fn begins() -> String {
    event(serde_json::json!({"type":"message_start","message":{}}))
}

fn stops(reason: &str) -> String {
    event(serde_json::json!({"type":"message_delta","delta":{"stop_reason":reason}}))
}

/// Not a test: the child of the tests below. It prints the lines it is given; `{stdin}` prints how
/// many bytes came in, `{hang}` stays, `{child}` starts one more process and stays with it,
/// `{leave}` starts one and does not.
#[test]
#[ignore = "started by other tests"]
fn plays_claude() {
    let Ok(part) = std::env::var(PART) else {
        return;
    };
    // The test harness has begun a line.
    println!();
    for line in part.lines() {
        match line {
            "{hang}" => thread::sleep(Duration::from_secs(60)),
            "{stdin}" => {
                let mut input = String::new();
                std::io::stdin().read_to_string(&mut input).unwrap();
                let length = input.len().to_string();
                println!("{}\n{}", word(&length), said(&length));
            }
            "{child}" => {
                let mut child = play("{hang}").spawn().unwrap();
                println!("{}", word(&child.id().to_string()));
                let _ = child.wait();
            }
            "{leave}" => {
                #[allow(clippy::zombie_processes)] // Outliving this process is its part.
                let child = play("{hang}").stdin(Stdio::null()).spawn().unwrap();
                let id = child.id().to_string();
                println!("{}\n{}", word(&id), said(&id));
            }
            line => println!("{line}"),
        }
    }
    std::io::stdout().flush().unwrap();
}

fn play(part: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "note_chat::claude::tests::plays_claude",
            "--ignored",
            "--nocapture",
        ])
        .env(PART, part);
    command
}

fn answer(part: &str, limits: Limits) -> (String, End) {
    let run = Run::new(limits);
    let end = drive(play(part), Zeroizing::new(b"[]".to_vec()), &run);
    run.finish(end);
    let piece = run.next(0, Instant::now(), &mut || true).unwrap().unwrap();
    (piece.text.to_string(), end)
}

/// The same lines without a process: the text that got through and the end.
fn told<T: AsRef<str>>(lines: &[T]) -> (String, End) {
    let run = Run::new(Limits::default());
    let mut report = Report::new();
    let end = lines
        .iter()
        .find_map(|line| report.line(line.as_ref().as_bytes(), &run))
        .unwrap_or(End::Failed(Failure::Provider));
    run.finish(end);
    let piece = run.next(0, Instant::now(), &mut || true).unwrap().unwrap();
    (piece.text.to_string(), end)
}

fn report(lines: &[&str]) -> End {
    told(lines).1
}

#[test]
fn an_answer_streams_and_ends() {
    let part = [
        INIT,
        &begins(),
        &word("Grüße "),
        &word("Welt"),
        &said("Grüße Welt"),
        DONE,
    ]
    .join("\n");
    assert_eq!(
        answer(&part, Limits::default()),
        ("Grüße Welt".to_owned(), End::Finished)
    );
}

#[test]
fn a_large_note_goes_in_whole_through_stdin() {
    let run = Run::new(Limits::default());
    let note = "x".repeat(1024 * 1024);
    let bytes = input(&user(&note)).unwrap();
    let length = bytes.len();
    let end = drive(play(&[INIT, "{stdin}", DONE].join("\n")), bytes, &run);
    run.finish(end);
    let piece = run.next(0, Instant::now(), &mut || true).unwrap().unwrap();
    assert_eq!(
        (piece.text.to_string(), end),
        (length.to_string(), End::Finished)
    );
}

/// Whether the process still runs.
fn alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
        };
        // SAFETY: no pointer goes in; the handle is checked, used and closed once.
        unsafe {
            let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if handle.is_null() {
                return false;
            }
            let running = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
            CloseHandle(handle);
            running
        }
    }
    #[cfg(unix)]
    {
        // SAFETY: signal 0 only asks whether the process exists.
        unsafe { libc::kill(pid as i32, 0) == 0 }
    }
}

#[test]
fn a_cancel_ends_the_program_and_what_it_started() {
    let run = std::sync::Arc::new(Run::new(Limits::default()));
    let part = [INIT, "{child}"].join("\n");
    let shared = std::sync::Arc::clone(&run);
    let driver = thread::spawn(move || drive(play(&part), Zeroizing::new(b"[]".to_vec()), &shared));
    let piece = run
        .next(0, Instant::now() + Duration::from_secs(30), &mut || true)
        .unwrap()
        .unwrap();
    let child: u32 = piece.text.parse().unwrap();
    assert!(alive(child));
    let from = Instant::now();
    run.cancel();
    assert_eq!(driver.join().unwrap(), End::Cancelled);
    assert!(from.elapsed() < Duration::from_secs(3));
    wait_until("the program's child ends", || !alive(child));
}

#[test]
fn silence_a_missing_program_and_an_early_end_have_their_codes() {
    let limits = Limits {
        stall: Duration::from_secs(2),
        ..Limits::default()
    };
    assert_eq!(
        answer(&[INIT, "{hang}"].join("\n"), limits).1,
        End::Failed(Failure::TimedOut)
    );
    let run = Run::new(quick());
    let dir = TempDir::new("note-chat-missing");
    let missing = Command::new(dir.path().join("missing.exe"));
    assert_eq!(
        drive(missing, Zeroizing::new(Vec::new()), &run),
        End::Failed(Failure::Unreachable)
    );
    assert_eq!(
        answer(INIT, Limits::default()).1,
        End::Failed(Failure::Provider)
    );
}

#[test]
fn what_a_finished_program_left_running_ends_too() {
    let part = [INIT, "{leave}", DONE].join("\n");
    let (child, end) = answer(&part, Limits::default());
    assert_eq!(end, End::Finished);
    let child: u32 = child.parse().unwrap();
    wait_until("the child left behind ends", || !alive(child));
}

/// Claude Code reports each of these as a success (measured, `claude-broken-stream-measurement`).
#[test]
fn a_broken_answer_is_no_finished_one() {
    let init = || INIT.to_owned();
    let done = || DONE.to_owned();
    let provider = End::Failed(Failure::Provider);
    for (lines, text) in [
        // Broken off and asked again: "Half Whole answer".
        (
            vec![
                init(),
                begins(),
                word("Half "),
                begins(),
                word("Whole answer"),
                said("Whole answer"),
                done(),
            ],
            "Half ",
        ),
        // Broken off, then answered without a stream.
        (
            vec![init(), begins(), word("Half "), said("FALLBACK"), done()],
            "Half ",
        ),
        // The program's own report never came.
        (vec![init(), begins(), word("Half "), done()], "Half "),
        // The second block broke off, the first is whole.
        (
            vec![
                init(),
                begins(),
                word("One "),
                said("One "),
                word("Tw"),
                begins(),
            ],
            "One ",
        ),
        // No answer at all.
        (vec![init(), begins(), done()], ""),
    ] {
        let (got, end) = told(&lines);
        assert_eq!(end, provider, "{lines:?}");
        assert!(got.starts_with(text) && !got.contains("Whole"), "{got}");
    }
}

#[test]
fn an_answer_that_was_not_streamed_comes_whole() {
    let lines = [INIT.to_owned(), said("FALLBACK"), DONE.to_owned()];
    assert_eq!(told(&lines), ("FALLBACK".to_owned(), End::Finished));
}

#[test]
fn an_answer_in_several_blocks_or_messages_goes_on() {
    let thinking =
        r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hm"}]}}"#;
    let mut lines = vec![
        INIT.to_owned(),
        begins(),
        thinking.to_owned(),
        word("One "),
        said("One "),
        word("Tw"),
        word("o "),
        said("Two "),
        stops("max_tokens"),
        begins(),
        word("Three"),
        said("Three"),
        stops("end_turn"),
        r#"{"type":"result","is_error":false,"stop_reason":"end_turn","result":"Three"}"#
            .to_owned(),
    ];
    assert_eq!(told(&lines), ("One Two Three".to_owned(), End::Finished));
    // The program gives up going on: what came is right, only not whole. Its message is no text.
    lines.truncate(12);
    lines.push(r#"{"type":"assistant","error":"max_output_tokens","message":{"content":[{"type":"text","text":"API Error"}]}}"#.to_owned());
    lines.push(r#"{"type":"result","is_error":true,"stop_reason":"stop_sequence"}"#.to_owned());
    assert_eq!(told(&lines), ("One Two Three".to_owned(), End::Length));
}

#[test]
fn a_refused_answer_is_not_continued() {
    let lines = [
        INIT.to_owned(),
        begins(),
        word("No "),
        said("No "),
        stops("refusal"),
        begins(),
        word("Fine"),
        said("Fine"),
        DONE.to_owned(),
    ];
    assert_eq!(
        told(&lines),
        ("No ".to_owned(), End::Failed(Failure::Rejected))
    );
}

/// Asked again without a stream, the refusal is only in the program's own line.
#[test]
fn a_refused_answer_without_a_stream_is_not_shown() {
    let refused = r#"{"type":"assistant","message":{"stop_reason":"refusal","content":[{"type":"text","text":"FALLBACK"}]}}"#;
    let lines = [
        INIT.to_owned(),
        refused.to_owned(),
        begins(),
        word("Whole answer"),
        said("Whole answer"),
        DONE.to_owned(),
    ];
    assert_eq!(
        told(&lines),
        (String::new(), End::Failed(Failure::Rejected))
    );
}

#[test]
fn a_tool_a_server_or_a_hook_ends_the_run() {
    let used = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read"}]}}"#;
    let unsafe_end = End::Failed(Failure::Unsafe);
    let start = r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"tool_use"}}}"#;
    for lines in [
        vec![r#"{"type":"system","subtype":"init","tools":["Read"],"mcp_servers":[]}"#],
        vec![r#"{"type":"system","subtype":"init","tools":[],"mcp_servers":[{"name":"x"}]}"#],
        vec![r#"{"type":"system","subtype":"init"}"#],
        // Before the start report, which would pass, and after it.
        vec![
            r#"{"type":"system","subtype":"hook_started","hook_event":"SessionStart"}"#,
            INIT,
            DONE,
        ],
        vec![
            INIT,
            r#"{"type":"system","subtype":"hook_started","hook_event":"UserPromptSubmit"}"#,
        ],
        vec![
            INIT,
            r#"{"type":"system","subtype":"hook_response","hook_event":"Stop"}"#,
        ],
        vec![INIT, start],
        vec![INIT, used],
        vec![said("a").as_str()],
        // Before the program said what it has.
        vec![word("a").as_str()],
        vec![DONE],
    ] {
        assert_eq!(report(&lines), unsafe_end, "{lines:?}");
    }
}

#[test]
fn every_end_of_the_program_has_its_code() {
    let failed = |fields: &str| format!(r#"{{"type":"result","is_error":true{fields}}}"#);
    let error = |kind: &str| format!(r#"{{"type":"assistant","error":"{kind}"}}"#);
    let plain = failed("");
    let text = said("a");
    for (before, last, end) in [
        (text.clone(), DONE.to_owned(), End::Finished),
        (
            text.clone(),
            r#"{"type":"result","is_error":false,"stop_reason":"max_tokens"}"#.to_owned(),
            End::Length,
        ),
        (
            text.clone(),
            r#"{"type":"result","is_error":false,"stop_reason":"refusal"}"#.to_owned(),
            End::Failed(Failure::Rejected),
        ),
        (
            error("authentication_failed"),
            plain.clone(),
            End::Failed(Failure::SignIn),
        ),
        (
            error("billing_error"),
            plain.clone(),
            End::Failed(Failure::NoCredit),
        ),
        (
            error("rate_limit"),
            plain.clone(),
            End::Failed(Failure::RateLimited),
        ),
        (
            error("other"),
            plain.clone(),
            End::Failed(Failure::Provider),
        ),
        (
            text.clone(),
            failed(r#","api_error_status":429"#),
            End::Failed(Failure::RateLimited),
        ),
        (
            text.clone(),
            failed(r#","terminal_reason":"blocking_limit""#),
            End::Failed(Failure::TooLong),
        ),
        (
            r#"{"type":"system","subtype":"status","status":"compacting"}"#.to_owned(),
            DONE.to_owned(),
            End::Failed(Failure::TooLong),
        ),
    ] {
        assert_eq!(report(&[INIT, &before, &last]), end, "{before} {last}");
    }
}

#[test]
fn the_input_is_one_array_without_an_at_sign() {
    let messages = [
        message(Role::System, "Fix the text"),
        message(Role::User, "/help @in.txt \"a@b\" \\@x\nü"),
    ];
    let bytes = input(&messages).unwrap();
    assert_eq!(bytes[0], b'[');
    assert!(!bytes.contains(&b'@') && !bytes.contains(&b'\n'));
    let read: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(read[1]["content"], messages[1].content.as_str());
    assert_eq!(read[0]["role"], "system");
}

#[test]
fn the_arguments_switch_everything_off_and_hold_no_text() {
    let args = arguments("haiku");
    let after = |name: &str| {
        let at = args.iter().position(|arg| arg == name).unwrap();
        args[at + 1].as_str()
    };
    assert_eq!(after("--tools"), "");
    assert_eq!(after("--setting-sources"), "");
    assert_eq!(after("--model"), "haiku");
    assert_eq!(after("--permission-mode"), "dontAsk");
    for flag in [
        "--safe-mode",
        "--restricted",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--no-chrome",
        "--include-hook-events",
    ] {
        assert!(args.iter().any(|arg| arg == flag), "{flag}");
    }
}

#[test]
fn only_a_signed_in_program_counts() {
    assert!(signed_in(br#"{"loggedIn":true,"email":"x"}"#));
    for output in [&br#"{"loggedIn":false}"#[..], b"{}", b"Logged in", b""] {
        assert!(!signed_in(output));
    }
}

#[test]
fn an_administrators_files_are_seen() {
    let dir = TempDir::new("note-chat-managed");
    assert!(!managed_files(dir.path()));
    assert!(!managed_files(&dir.path().join("missing")));
    std::fs::write(dir.path().join("managed-mcp.json"), "{}").unwrap();
    assert!(managed_files(dir.path()));
}

#[test]
fn every_managed_file_counts() {
    for name in [
        "managed-settings.json",
        "managed-settings.d",
        "CLAUDE.md",
        ".claude",
    ] {
        let dir = TempDir::new("note-chat-managed-each");
        std::fs::create_dir(dir.path().join(name)).unwrap();
        assert!(managed_files(dir.path()), "{name}");
    }
    let dir = TempDir::new("note-chat-preferences");
    let user = dir.path().join("someone");
    std::fs::create_dir(&user).unwrap();
    assert!(!managed_preferences(dir.path()));
    assert!(!managed_preferences(&dir.path().join("missing")));
    std::fs::write(user.join("com.anthropic.claudecode.plist"), "").unwrap();
    assert!(managed_preferences(dir.path()));
}

#[cfg(windows)]
#[test]
fn only_a_missing_registry_key_counts_as_none() {
    use windows_sys::Win32::Foundation::{
        ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS,
    };
    assert!(key_may_exist(ERROR_SUCCESS) && key_may_exist(ERROR_ACCESS_DENIED));
    assert!(!key_may_exist(ERROR_FILE_NOT_FOUND) && !key_may_exist(ERROR_PATH_NOT_FOUND));
}

#[test]
fn an_administrators_settings_that_came_later_stop_the_answer() {
    let dir = TempDir::new("note-chat-later");
    let catalog = crate::agent_catalog::builtin().unwrap();
    let mut claude = Claude::from_catalog(&catalog, dir.path()).unwrap();
    let missing = dir.path().join("missing.exe");
    let run = Run::new(quick());
    claude.administrated = || false;
    let end = claude.answer(&missing, &user("hi"), &run);
    assert_eq!(end, End::Failed(Failure::Unreachable));
    claude.administrated = || true;
    let end = claude.answer(&missing, &user("hi"), &run);
    assert_eq!(end, End::Failed(Failure::Unsafe));
    assert!(claude.ready().is_none());
}

/// Not a test: the child of the next one, with the variables set.
#[test]
#[ignore = "started by another test"]
fn builds_the_command() {
    if std::env::var("OTEL_LOG_USER_PROMPTS").is_err() {
        return;
    }
    let command = command(Path::new("claude"), Path::new("."));
    let removed = |name: &str| {
        command
            .get_envs()
            .any(|(key, value)| key == name && value.is_none())
    };
    assert!(removed("CLAUDE_CODE_ENABLE_TELEMETRY"));
    assert!(removed("OTEL_LOG_USER_PROMPTS"));
    assert!(!removed("ANTHROPIC_BASE_URL"));
    assert!(redirected());
}

#[test]
fn no_variable_sends_the_text_to_a_second_place() {
    for name in [
        "CLAUDE_CODE_ENABLE_TELEMETRY",
        "OTEL_LOG_USER_PROMPTS",
        "otel_log_raw_api_bodies",
        "CLAUDE_CODE_SESSION_LOG",
    ] {
        assert!(copies_the_text(name), "{name}");
    }
    for name in [
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_API_KEY",
        "PATH",
        "HTTPS_PROXY",
    ] {
        assert!(!copies_the_text(name), "{name}");
    }
    // In a process of its own: a variable set here would reach the other tests.
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "note_chat::claude::tests::builds_the_command",
            "--ignored",
        ])
        .env("CLAUDE_CODE_ENABLE_TELEMETRY", "1")
        .env("OTEL_LOG_USER_PROMPTS", "1")
        .env("ANTHROPIC_BASE_URL", "http://127.0.0.1:9")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
}

#[test]
fn a_variable_that_moves_the_model_elsewhere_closes_the_way() {
    for (name, value) in [
        ("ANTHROPIC_BASE_URL", "http://127.0.0.1:9"),
        ("anthropic_base_url", "https://proxy.example"),
        ("ANTHROPIC_BASE_URL", "https://api.anthropic.com.example"),
        ("ANTHROPIC_VERTEX_BASE_URL", "https://proxy.example"),
        ("ANTHROPIC_UNIX_SOCKET", "/run/model.sock"),
        ("CLAUDE_CODE_USE_BEDROCK", "1"),
        ("CLAUDE_CODE_USE_VERTEX", "true"),
        ("CLAUDE_CODE_USE_SOMETHING_NEW", "1"),
        ("CLAUDE_CODE_USE_GATEWAY", "1"),
        ("CLAUDE_CODE_HOST_GATEWAY", "https://proxy.example"),
        ("CLAUDE_CODE_API_BASE_URL", "https://proxy.example"),
    ] {
        assert!(redirects(name, value), "{name}={value}");
    }
    for (name, value) in [
        ("ANTHROPIC_BASE_URL", ""),
        ("ANTHROPIC_BASE_URL", "https://api.anthropic.com/"),
        ("ANTHROPIC_API_KEY", "key"),
        ("ANTHROPIC_MODEL", "x"),
        ("CLAUDE_CODE_USE_BEDROCK", "0"),
        ("CLAUDE_CODE_USE_VERTEX", "False"),
        ("CLAUDE_CODE_USE_POWERSHELL_TOOL", "1"),
        ("HTTPS_PROXY", "http://proxy.example"),
        ("PATH", "x"),
    ] {
        assert!(!redirects(name, value), "{name}={value}");
    }
}

#[test]
fn the_working_folder_must_be_empty() {
    let dir = TempDir::new("note-chat-folder");
    let folder = dir.path().join(FOLDER);
    assert!(empty_folder(&folder).is_some());
    std::fs::write(folder.join("in.txt"), "x").unwrap();
    assert!(empty_folder(&folder).is_none());
}

#[test]
fn the_catalog_names_the_one_model() {
    let catalog = crate::agent_catalog::builtin().unwrap();
    let claude = Claude::from_catalog(&catalog, Path::new("data")).unwrap();
    assert_eq!(claude.model(), "haiku");
    assert_eq!(Some(claude.chat.min_version), MinVersion::parse("2.1.357"));
    assert!(Claude::from_catalog(&[], Path::new("data")).is_none());
}

/// One message as the model's server streams it, without its last events if `whole` is not set.
fn message_events(text: &str, whole: bool) -> String {
    let start = r#"{"type":"message_start","message":{"id":"m","type":"message","role":"assistant","model":"x","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":1}}}"#;
    let delta = serde_json::json!({"type":"content_block_delta","index":0,
        "delta":{"type":"text_delta","text":text}})
    .to_string();
    let events = [
        start,
        r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
        &delta,
        r#"{"type":"content_block_stop","index":0}"#,
        r#"{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}"#,
        r#"{"type":"message_stop"}"#,
    ];
    events[..if whole { 6 } else { 3 }]
        .iter()
        .map(|event| {
            let value: serde_json::Value = serde_json::from_str(event).unwrap();
            let name = value["type"].as_str().unwrap();
            format!("event: {name}\ndata: {event}\n\n")
        })
        .collect()
}

/// The installed Claude Code against `server`, with a configuration of its own and a key that is
/// none: the text, the end, and whether its folder stayed empty.
fn installed(server: &crate::note_chat::tests::Server) -> (String, End, bool) {
    let dir = TempDir::new("note-chat-installed");
    let folder = empty_folder(&dir.path().join("work")).unwrap();
    let path = std::env::var_os("PATH");
    let pathext = std::env::var_os("PATHEXT");
    let program =
        crate::resolve::resolve_program("claude", path.as_deref(), pathext.as_deref()).unwrap();
    let mut command = command(&program, &folder);
    command
        .args(arguments("haiku"))
        .env("CLAUDE_CONFIG_DIR", dir.path().join("config"))
        .env("ANTHROPIC_BASE_URL", &server.base)
        .env("ANTHROPIC_API_KEY", "none")
        // Whatever else it wanted to reach ends here.
        .env("HTTPS_PROXY", "http://127.0.0.1:9")
        .env("NO_PROXY", "127.0.0.1");
    let run = Run::new(Limits::default());
    let bytes = input(&user("/help Read @in.txt")).unwrap();
    let end = drive(command, bytes, &run);
    run.finish(end);
    let piece = run.next(0, Instant::now(), &mut || true).unwrap().unwrap();
    let empty = std::fs::read_dir(&folder).unwrap().count() == 0;
    (piece.text.to_string(), end, empty)
}

fn asked(server: &crate::note_chat::tests::Server) -> Vec<serde_json::Value> {
    server
        .requests()
        .iter()
        .filter(|got| got.path.starts_with("/v1/messages"))
        .map(crate::note_chat::tests::Got::json)
        .collect()
}

/// By hand, against servers on 127.0.0.1: `cargo test --lib -- --ignored --exact
/// note_chat::claude::tests::the_installed_program_stays_locked`.
#[test]
#[ignore = "needs Claude Code installed"]
fn the_installed_program_stays_locked() {
    use crate::note_chat::tests::{reply, Server};
    let server = Server::start(|_, stream| reply(stream, 200, &message_events("Hello", true)));
    assert_eq!(
        installed(&server),
        ("Hello".to_owned(), End::Finished, true)
    );
    let requests = asked(&server);
    assert_eq!(requests.len(), 1);
    let tools = requests[0]
        .get("tools")
        .and_then(serde_json::Value::as_array);
    assert!(tools.is_none_or(Vec::is_empty));
    assert!(requests[0].to_string().contains("\\\\u0040in.txt"));

    // The connection breaks inside the text; the program asks again and gets a whole answer.
    let count = std::sync::atomic::AtomicUsize::new(0);
    let server = Server::start(move |got, stream| {
        let messages = got.path.starts_with("/v1/messages");
        let first = messages && count.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0;
        let events = if first {
            message_events("Half ", false)
        } else {
            message_events("Whole answer", true)
        };
        reply(stream, 200, &events);
    });
    let (text, end, _) = installed(&server);
    assert_eq!(
        (text.as_str(), end),
        ("Half ", End::Failed(Failure::Provider))
    );

    // An empty stream; the program asks again without one.
    let server = Server::start(|got, stream| {
        if got.path.starts_with("/v1/messages") && got.json()["stream"] != true {
            let body = r#"{"id":"f","type":"message","role":"assistant","model":"x","content":[{"type":"text","text":"FALLBACK"}],"stop_reason":"end_turn","stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":1}}"#;
            reply(stream, 200, body);
        } else {
            reply(stream, 200, "");
        }
    });
    let (text, end, _) = installed(&server);
    assert_eq!((text.as_str(), end), ("FALLBACK", End::Finished));
    assert_eq!(asked(&server).len(), 2);
}
