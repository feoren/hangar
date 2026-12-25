//! Integration tests with a real PTY (ConPTY on Windows, Unix PTY elsewhere):
//! echo, exit code, size, kill, restart, start from the agent catalog.

use std::collections::BTreeMap;
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;
use std::time::{Duration, Instant};

use hangar_lib::agent_catalog::{self, CatalogAgent};
use hangar_lib::agent_models::{DefProgram, ModelChoice};
use hangar_lib::install_source::{Packages, Reason, SelfUpdate};
use hangar_lib::instructions::StartPrompt;
use hangar_lib::manager::{
    GateLaunch, GatePlan, LaunchGate, ManagerError, SessionEvent, SessionManager, StartRequest,
    TermSize, VersionSource,
};
use hangar_lib::profile::Profile;
use hangar_lib::secrets::{self, SecretError, SecretStore};
use hangar_lib::session::{GateStatus, SessionInfo, SessionKind, SessionMode, Status};
use hangar_lib::start_model::{LocalLaunch, LocalSpecs, ModelOption, ModelSource, StartModel};
use hangar_lib::updates::{CommandError, PlatformHint};
use zeroize::Zeroizing;

mod common;

const TIMEOUT: Duration = Duration::from_secs(20);
const SIZE: TermSize = TermSize { cols: 97, rows: 31 };

fn profile(id: &str, command: &str, args: &[&str]) -> Profile {
    Profile {
        id: id.into(),
        name: id.into(),
        command: command.into(),
        args: args.iter().map(|a| (*a).to_owned()).collect(),
        cwd: None,
        env: Default::default(),
        secret_env: Vec::new(),
        icon: None,
        version_args: None,
        resume_args: None,
        session_id_args: None,
        resume_id_args: None,
        sub_agents: None,
        latest: None,
        update_hint: None,
        packages: None,
        self_update: None,
        agent_commands: Vec::new(),
        models: None,
        model_args: None,
        effort_args: None,
        local: None,
        remote: None,
    }
}

#[cfg(windows)]
fn profiles() -> Vec<Profile> {
    vec![
        profile("echo", "cmd", &["/d", "/c", "echo hangar-echo-ok & exit 3"]),
        profile(
            "size",
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "Start-Sleep -Milliseconds 1500; $s = $Host.UI.RawUI.WindowSize; \"SIZE=$($s.Width)x$($s.Height)\"",
            ],
        ),
        profile("sleep", "ping", &["-n", "60", "127.0.0.1"]),
        profile("cat", "cmd", &["/d", "/q", "/k"]),
        profile(
            "env",
            "cmd",
            &[
                "/d",
                "/c",
                "echo PATH_OK=%PATH:~0,3% & if defined CLAUDE_CODE_SESSION_ID (echo ENV=leak) else (echo ENV=clean)",
            ],
        ),
    ]
}

#[cfg(unix)]
fn profiles() -> Vec<Profile> {
    vec![
        profile("echo", "sh", &["-c", "echo hangar-echo-ok; exit 3"]),
        profile(
            "size",
            "sh",
            &["-c", "sleep 1.5; echo SIZE=$(tput cols)x$(tput lines)"],
        ),
        profile("sleep", "sleep", &["60"]),
        profile("cat", "cat", &[]),
        profile(
            "env",
            "sh",
            &[
                "-c",
                "[ -z \"$CLAUDE_CODE_SESSION_ID\" ] && echo ENV=clean || echo ENV=leak; echo PATH_OK=${PATH%%:*}",
            ],
        ),
    ]
}

fn manager() -> SessionManager {
    SessionManager::new(profiles(), Vec::new(), common::home())
}

/// Plays the terminal: at startup ConPTY asks for the cursor position with `ESC[6n` and passes
/// no output on until it gets an answer. In the app, xterm.js answers on its own.
fn next_event(
    manager: &SessionManager,
    id: u64,
    rx: &Receiver<SessionEvent>,
    deadline: Instant,
) -> Option<SessionEvent> {
    let event = rx
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .ok()?;
    if let SessionEvent::Output { data, .. } = &event {
        for _ in data.matches("\x1b[6n") {
            // After the exit, writing may fail.
            let _ = manager.write(id, "\x1b[1;1R");
        }
    }
    Some(event)
}

/// Marks a fallback in the collected output so tests can check the order.
fn fallback_marker(code: Option<u32>) -> String {
    format!("[[resume-fallback {code:?}]]")
}

/// Collects output until the exit event arrives.
fn collect_until_exit(
    manager: &SessionManager,
    id: u64,
    rx: &Receiver<SessionEvent>,
) -> (String, Option<u32>) {
    let deadline = Instant::now() + TIMEOUT;
    let mut output = String::new();
    loop {
        match next_event(manager, id, rx, deadline) {
            Some(SessionEvent::Output { data, .. }) => output.push_str(&data),
            Some(SessionEvent::ResumeFallback { code, .. }) => {
                output.push_str(&fallback_marker(code));
            }
            Some(SessionEvent::Conversation { .. }) => {}
            Some(SessionEvent::Exit { code }) => return (output, code),
            None => {
                panic!("no exit event within {TIMEOUT:?}; output so far: {output:?}")
            }
        }
    }
}

fn wait_for_output(
    manager: &SessionManager,
    id: u64,
    rx: &Receiver<SessionEvent>,
    needle: &str,
) -> String {
    let deadline = Instant::now() + TIMEOUT;
    let mut output = String::new();
    while !output.contains(needle) {
        match next_event(manager, id, rx, deadline) {
            Some(SessionEvent::Output { data, .. }) => output.push_str(&data),
            Some(SessionEvent::ResumeFallback { code, .. }) => {
                output.push_str(&fallback_marker(code));
            }
            Some(SessionEvent::Conversation { .. }) => {}
            Some(SessionEvent::Exit { code }) => {
                panic!("exited early ({code:?}): {output:?}")
            }
            None => panic!("'{needle}' never arrived; output so far: {output:?}"),
        }
    }
    output
}

fn wait_for_status(manager: &SessionManager, id: u64, status: Status) {
    let deadline = Instant::now() + TIMEOUT;
    while Instant::now() < deadline {
        if manager
            .list()
            .iter()
            .any(|s| s.id == id && s.status == status)
        {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("session {id} never reaches status {status:?}");
}

/// A Store app starts in ConPTY through its execution alias (an empty reparse-point file), the
/// way PATH resolution hands it over. Skipped where pwsh is no alias.
#[cfg(windows)]
#[test]
fn execution_alias_starts_in_a_pty() {
    let path = std::env::var_os("PATH");
    let pathext = std::env::var_os("PATHEXT");
    let Some(pwsh) =
        hangar_lib::resolve::resolve_program("pwsh", path.as_deref(), pathext.as_deref())
    else {
        return;
    };
    if hangar_lib::exec_alias::read(&pwsh).is_none() {
        return;
    }
    let command = pwsh.to_string_lossy().into_owned();
    let alias = profile(
        "alias",
        &command,
        &[
            "-NoProfile",
            "-Command",
            "Write-Output ('alias-' + 'ok'); exit 4",
        ],
    );
    let manager = SessionManager::new(vec![alias], Vec::new(), common::home());
    let (tx, rx) = channel();
    let info = manager
        .create("alias", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("alias-ok"), "Output: {output:?}");
    assert_eq!(code, Some(4));
}

#[test]
fn echo_and_exit_code() {
    let manager = manager();
    let (tx, rx) = channel();
    let info = manager
        .create("echo", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("hangar-echo-ok"), "Output: {output:?}");
    assert_eq!(code, Some(3));
    wait_for_status(&manager, info.id, Status::Exited);
    let listed = manager.list();
    assert_eq!(listed[0].exit_code, Some(3));
}

#[test]
fn initial_size_and_resize_reach_the_process() {
    let manager = manager();
    let (tx, rx) = channel();
    let info = manager
        .create("size", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    std::thread::sleep(Duration::from_millis(300));
    manager
        .resize(
            info.id,
            TermSize {
                cols: 111,
                rows: 33,
            },
        )
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("SIZE=111x33"), "Output: {output:?}");
}

#[test]
fn input_reaches_the_process() {
    let manager = manager();
    let (tx, rx) = channel();
    let info = manager
        .create("cat", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    // cmd /k prints the input as a command; cat mirrors it through the PTY echo.
    let line = if cfg!(windows) {
        "echo hangar-input-ok\r"
    } else {
        "hangar-input-ok\n"
    };
    manager.write(info.id, line).unwrap();
    wait_for_output(&manager, info.id, &rx, "hangar-input-ok");
    manager.close(info.id).unwrap();
}

/// One write carries at most `MAX_WRITE` bytes; a program that does not read its input fills the
/// bounded queue, and further writes are answered with `Busy` instead of piling up in memory.
#[test]
fn input_is_bounded() {
    let manager = manager();
    let (tx, _rx) = channel();
    let info = manager
        .create("sleep", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let too_large = "x".repeat(hangar_lib::manager::MAX_WRITE + 1);
    assert!(matches!(
        manager.write(info.id, &too_large),
        Err(ManagerError::InputTooLarge { .. })
    ));
    // The sleeping program never reads: the PTY's buffer fills, then the queue.
    let chunk = "y".repeat(hangar_lib::manager::MAX_WRITE);
    let busy =
        (0..64).any(|_| matches!(manager.write(info.id, &chunk), Err(ManagerError::Busy(_))));
    assert!(busy, "the input queue never filled up");
    manager.close(info.id).unwrap();
}

/// Sizes beyond what any window shows are clamped before they reach the PTY.
#[test]
fn huge_sizes_are_clamped() {
    let manager = manager();
    let (tx, _rx) = channel();
    let huge = TermSize {
        cols: u16::MAX,
        rows: u16::MAX,
    };
    let info = manager
        .create("sleep", None, huge, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    manager.resize(info.id, huge).unwrap();
    manager.close(info.id).unwrap();
}

/// The resources of a session cover its process tree: memory of the running program, and CPU
/// time that never shrinks between two readings.
#[test]
fn tree_usage_of_a_running_session() {
    let manager = manager();
    let (tx, rx) = channel();
    let info = manager
        .create("cat", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let line = if cfg!(windows) {
        "echo hangar-usage-ok\r"
    } else {
        "hangar-usage-ok\n"
    };
    manager.write(info.id, line).unwrap();
    wait_for_output(&manager, info.id, &rx, "hangar-usage-ok");
    let first = manager.tree_usages();
    // Every platform reads it: Windows and Linux from the system's process tables, macOS through
    // libproc.
    let (id, usage) = first.first().cloned().expect("one reading");
    assert_eq!(id, info.id);
    assert!(usage.memory > 100 * 1024, "memory {}", usage.memory);
    // The ids feed the per-process GPU counters (gpu.rs).
    assert!(!usage.processes.is_empty(), "the tree's processes");
    let (_, later) = manager.tree_usages().swap_remove(0);
    assert!(later.cpu >= usage.cpu);
    manager.close(info.id).unwrap();
    assert!(manager.tree_usages().is_empty());
}

/// The CPU limit all sessions share can be set and lifted around a running session, which keeps
/// answering; a platform without one refuses it.
#[test]
fn a_cpu_limit_applies_to_a_running_session() {
    let manager = manager();
    assert_eq!(manager.cpu_limit_supported(), cfg!(windows));
    assert_eq!(manager.set_cpu_limit(Some(50)).is_ok(), cfg!(windows));
    let (tx, rx) = channel();
    let info = manager
        .create("cat", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let line = if cfg!(windows) {
        "echo hangar-limit-ok\r"
    } else {
        "hangar-limit-ok\n"
    };
    manager.write(info.id, line).unwrap();
    wait_for_output(&manager, info.id, &rx, "hangar-limit-ok");
    assert_eq!(manager.tree_usages().len(), 1);
    manager.set_cpu_limit(None).unwrap();
    manager.close(info.id).unwrap();
    assert!(manager.tree_usages().is_empty());
}

#[test]
fn kill_and_restart() {
    let manager = manager();
    let (tx, rx) = channel();
    let info = manager
        .create("sleep", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(info.status, Status::Running);
    assert!(matches!(
        manager.restart(info.id, SIZE, |_| {}),
        Err(ManagerError::StillRunning(_))
    ));

    let started = Instant::now();
    manager.kill(info.id).unwrap();
    collect_until_exit(&manager, info.id, &rx);
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "kill took too long"
    );
    wait_for_status(&manager, info.id, Status::Exited);
    assert!(matches!(
        manager.write(info.id, "x"),
        Err(ManagerError::NotRunning(_))
    ));

    let (tx2, rx2) = channel();
    let restarted = manager
        .restart(info.id, SIZE, move |e| tx2.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(restarted.id, info.id);
    assert_eq!(restarted.status, Status::Running);
    manager.close(info.id).unwrap();
    collect_until_exit(&manager, info.id, &rx2);
    assert!(manager.list().is_empty());
}

#[test]
fn errors_are_reported_clearly() {
    let mut list = profiles();
    list.push(profile("missing", "hangar-does-not-exist", &[]));
    let manager = SessionManager::new(list, Vec::new(), common::home());
    assert!(matches!(
        manager.create("missing", None, SIZE, |_| {}),
        Err(ManagerError::CommandNotFound(_))
    ));
    assert!(matches!(
        manager.create("unknown", None, SIZE, |_| {}),
        Err(ManagerError::UnknownProfile(_))
    ));
    let bad_cwd = common::tmp_root().join("folder-does-not-exist");
    assert!(matches!(
        manager.create("echo", Some(bad_cwd), SIZE, |_| {}),
        Err(ManagerError::BadCwd(_))
    ));
    // `src` exists relative to the test's working folder; relative is refused all the same.
    assert!(std::path::Path::new("src").is_dir());
    assert!(matches!(
        manager.create("echo", Some("src".into()), SIZE, |_| {}),
        Err(ManagerError::BadCwd(_))
    ));
    let mut relative = profile("relative", "hangar-does-not-exist", &[]);
    relative.cwd = Some("src".into());
    let manager = SessionManager::new(vec![relative], Vec::new(), common::home());
    assert!(matches!(
        manager.create("relative", None, SIZE, |_| {}),
        Err(ManagerError::BadCwd(_))
    ));
    assert!(manager.list().is_empty());
}

#[test]
fn markers_of_a_calling_agent_session_are_not_inherited() {
    // If someone starts Hangar from an agent session, its identifier (token included) must not
    // travel into every session; the child would otherwise take itself for a sub-session.
    std::env::set_var("CLAUDE_CODE_SESSION_ID", "hangar-test-marker");
    let manager = manager();
    let (tx, rx) = channel();
    let info = manager
        .create("env", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("ENV=clean"), "Output: {output:?}");
    // The rest of the environment is kept.
    assert!(output.contains("PATH_OK="), "Output: {output:?}");
    assert!(!output.contains("PATH_OK=\r"), "PATH missing: {output:?}");
}

fn catalog_agent(id: &str, commands: &[&str], args: &[&str]) -> CatalogAgent {
    let toml = format!(
        "[[agent]]
id = {id:?}
name = {id:?}
commands = {commands:?}
args = {args:?}
"
    );
    agent_catalog::parse(&toml).unwrap().remove(0)
}

#[test]
fn catalog_agent_starts_with_first_found_command_and_restarts() {
    // Like a real catalog entry: the first name is missing, the second is found and started.
    let (command, args): (&str, &[&str]) = if cfg!(windows) {
        ("cmd", &["/d", "/c", "echo hangar-catalog-ok & exit 4"])
    } else {
        ("sh", &["-c", "echo hangar-catalog-ok; exit 4"])
    };
    let catalog = vec![
        catalog_agent("catalog", &["hangar-does-not-exist", command], args),
        catalog_agent("missing", &["hangar-does-not-exist-either"], &[]),
        // A user profile with the same id wins; this entry must never start.
        catalog_agent("echo", &["hangar-does-not-exist"], &[]),
    ];
    let manager = SessionManager::new(profiles(), catalog, common::home());

    let listed = manager.profiles();
    let entry = listed.iter().find(|p| p.id == "catalog").unwrap();
    assert!(entry.installed);
    assert_eq!(entry.command, command);
    assert!(!listed.iter().find(|p| p.id == "missing").unwrap().installed);
    assert_eq!(listed.iter().filter(|p| p.id == "echo").count(), 1);

    let (tx, rx) = channel();
    let info = manager
        .create("catalog", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("hangar-catalog-ok"), "Output: {output:?}");
    assert_eq!(code, Some(4));
    wait_for_status(&manager, info.id, Status::Exited);

    let (tx2, rx2) = channel();
    manager
        .restart(info.id, SIZE, move |e| tx2.send(e).unwrap_or(()))
        .unwrap();
    let (output, code) = collect_until_exit(&manager, info.id, &rx2);
    assert!(output.contains("hangar-catalog-ok"), "Output: {output:?}");
    assert_eq!(code, Some(4));

    match manager.create("missing", None, SIZE, |_| {}) {
        Err(ManagerError::CommandNotFound(name)) => {
            assert_eq!(name, "hangar-does-not-exist-either")
        }
        other => panic!("expected CommandNotFound, got {other:?}"),
    }
    // The overridden catalog entry does not start; the user profile runs instead.
    let (tx3, rx3) = channel();
    let info = manager
        .create("echo", None, SIZE, move |e| tx3.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx3);
    assert!(output.contains("hangar-echo-ok"), "Output: {output:?}");
}

#[test]
fn the_default_sub_agent_model_reaches_each_new_process() {
    let (command, args): (&str, &[&str]) = if cfg!(windows) {
        (
            "cmd",
            &["/d", "/c", "echo MODEL=[%CLAUDE_CODE_SUBAGENT_MODEL%]"],
        )
    } else {
        (
            "sh",
            &["-c", "echo \"MODEL=[$CLAUDE_CODE_SUBAGENT_MODEL]\""],
        )
    };
    let toml = format!(
        "[[agent]]\nid = \"subclaude\"\nname = \"Sub\"\ncommands = [{command:?}]\nargs = {args:?}\nagent_program = \"claude\"\n"
    );
    let catalog = agent_catalog::parse(&toml).unwrap();
    std::env::remove_var("CLAUDE_CODE_SUBAGENT_MODEL");
    let manager = SessionManager::new(Vec::new(), catalog, common::home());
    let choice = |model: &str| ModelChoice {
        model: Some(model.to_owned()),
        effort: None,
    };
    manager.set_sub_agent_models(BTreeMap::from([(DefProgram::Claude, choice("sonnet"))]));
    let (tx, rx) = channel();
    let info = manager
        .create("subclaude", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("MODEL=[sonnet]"), "Output: {output:?}");
    wait_for_status(&manager, info.id, Status::Exited);

    // A change applies to the next process of the session, a restart.
    manager.set_sub_agent_models(BTreeMap::from([(DefProgram::Claude, choice("haiku"))]));
    let (tx2, rx2) = channel();
    manager
        .restart(info.id, SIZE, move |e| tx2.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx2);
    assert!(output.contains("MODEL=[haiku]"), "Output: {output:?}");
    assert_eq!(manager.installed_programs(), [DefProgram::Claude]);
}

// --- Update sessions (create_update) ---

fn hint(command: &str) -> PlatformHint {
    PlatformHint {
        windows: Some(command.into()),
        unix: Some(command.into()),
    }
}

#[test]
fn update_session_runs_update_hint_and_restart_repeats_it() {
    let echo = if cfg!(windows) {
        "cmd /d /c echo hangar-update-ok"
    } else {
        "echo hangar-update-ok"
    };
    // The program itself would run for 60 s; only the update command may be started.
    let mut agent = profiles().into_iter().find(|p| p.id == "sleep").unwrap();
    agent.id = "prog".into();
    agent.name = "Prog".into();
    agent.update_hint = Some(hint(echo));
    let mut pipeline = profile("pipe", "hangar-does-not-exist", &[]);
    pipeline.update_hint = Some(hint("irm https://example.invalid/x.ps1 | iex"));
    let without = profile("without", "hangar-does-not-exist", &[]);
    let mut relative = profile("relative", "hangar-does-not-exist", &[]);
    relative.update_hint = Some(hint("./tools/x upgrade"));
    let manager = SessionManager::new(
        vec![agent, pipeline, without, relative],
        Vec::new(),
        common::home(),
    );

    let (tx, rx) = channel();
    let info = manager
        .create_update("prog", SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(info.kind, SessionKind::Update);
    assert_eq!(info.title, "Update: Prog");
    assert_eq!(info.profile_id, "prog");
    // Without a fixed folder in the profile, the update runs in the user's home folder (here: tests/.tmp/home).
    assert_eq!(info.cwd, common::home());
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("hangar-update-ok"), "Output: {output:?}");
    assert_eq!(code, Some(0));
    wait_for_status(&manager, info.id, Status::Exited);
    assert_eq!(manager.kind(info.id), Some(SessionKind::Update));

    let (tx2, rx2) = channel();
    let restarted = manager
        .restart(info.id, SIZE, move |e| tx2.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(restarted.kind, SessionKind::Update);
    let (output, code) = collect_until_exit(&manager, info.id, &rx2);
    assert!(output.contains("hangar-update-ok"), "Output: {output:?}");
    assert_eq!(code, Some(0));

    for (id, reason) in [
        ("pipe", CommandError::ShellSyntax('|')),
        ("without", CommandError::Missing),
        (
            "relative",
            CommandError::RelativeProgram("./tools/x".into()),
        ),
    ] {
        match manager.create_update(id, SIZE, |_| {}) {
            Err(ManagerError::NoUpdateCommand { reason: got, .. }) => assert_eq!(got, reason),
            other => panic!("{id}: expected NoUpdateCommand, got {other:?}"),
        }
    }
    assert!(matches!(
        manager.create_update("unknown", SIZE, |_| {}),
        Err(ManagerError::UnknownProfile(_))
    ));
    // Normal sessions stay agent sessions.
    let normal = manager.create("prog", None, SIZE, |_| {}).unwrap();
    assert_eq!(normal.kind, SessionKind::Agent);
    manager.close(normal.id).unwrap();
    assert_eq!(manager.list().len(), 1);
}

/// A missing program installs through a visible session of kind update: the catalog's command
/// runs in the home folder, and a restart repeats it. Commands with two steps stay copy-only.
#[test]
fn install_session_runs_the_catalog_command_and_restart_repeats_it() {
    let echo = "cmd /d /c echo hangar-install-ok";
    let unix = "echo hangar-install-ok";
    let toml = format!(
        "[[agent]]
id = \"fresh\"
name = \"Fresh\"
commands = [\"hangar-does-not-exist\"]
install_windows = {echo:?}
install_unix = {unix:?}

[[agent]]
id = \"copyonly\"
name = \"Copy only\"
commands = [\"hangar-does-not-exist-either\"]
install_windows = \"python -m pip install x && x\"
install_unix = \"python -m pip install x && x\"
"
    );
    let catalog = agent_catalog::parse(&toml).unwrap();
    // "here" must resolve on the host, so it counts as installed on every platform.
    let (here_command, here_args): (&str, &[&str]) = if cfg!(windows) {
        ("cmd", &["/d", "/c", "echo here"])
    } else {
        ("echo", &["here"])
    };
    let manager = SessionManager::new(
        vec![profile("here", here_command, here_args)],
        catalog,
        common::home(),
    );
    let listed = manager.profiles();
    assert!(listed.iter().find(|p| p.id == "fresh").unwrap().installable);
    assert!(
        !listed
            .iter()
            .find(|p| p.id == "copyonly")
            .unwrap()
            .installable
    );
    assert!(!listed.iter().find(|p| p.id == "here").unwrap().installable);

    let (tx, rx) = channel();
    let info = manager
        .create_install("fresh", SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(info.kind, SessionKind::Update);
    assert_eq!(info.title, "Install: Fresh");
    assert_eq!(info.cwd, common::home());
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("hangar-install-ok"), "Output: {output:?}");
    assert_eq!(code, Some(0));
    wait_for_status(&manager, info.id, Status::Exited);

    let (tx2, rx2) = channel();
    manager
        .restart(info.id, SIZE, move |e| tx2.send(e).unwrap_or(()))
        .unwrap();
    let (output, code) = collect_until_exit(&manager, info.id, &rx2);
    assert!(output.contains("hangar-install-ok"), "Output: {output:?}");
    assert_eq!(code, Some(0));

    assert!(matches!(
        manager.create_install("copyonly", SIZE, |_| {}),
        Err(ManagerError::NoInstallCommand(name)) if name == "Copy only"
    ));
    assert!(matches!(
        manager.create_install("here", SIZE, |_| {}),
        Err(ManagerError::AlreadyInstalled(_))
    ));
    assert!(matches!(
        manager.create_install("unknown", SIZE, |_| {}),
        Err(ManagerError::UnknownProfile(_))
    ));
}

/// Without `update_hint` the plan decides: an installation-aware self-updater runs as the resolved
/// absolute program with its arguments; a program whose installer is unknown gets no run plan.
#[test]
fn planned_update_runs_self_updater_of_resolved_program() {
    let (command, args): (&str, &[&str]) = if cfg!(windows) {
        ("cmd", &["/d", "/c", "echo", "hangar-self-update"])
    } else {
        ("echo", &["hangar-self-update"])
    };
    let mut prog = profile("selfup", command, &["--never-started"]);
    prog.self_update = Some(SelfUpdate {
        args: args.iter().map(|a| (*a).to_owned()).collect(),
        aware: true,
        only: None,
    });
    let mut unknown = profile("unknown", command, &[]);
    unknown.packages = Some(Packages {
        npm: Some("some-cli".into()),
        ..Packages::default()
    });
    let manager = SessionManager::new(vec![prog, unknown], Vec::new(), common::home());

    let (_, plan) = manager.update_plan("selfup").unwrap();
    let command_text = plan.command().unwrap();
    assert!(
        std::path::Path::new(command_text.trim_matches('"').split(".exe").next().unwrap())
            .is_absolute()
            || command_text.starts_with('/'),
        "{command_text}"
    );
    // A plan the user did not see is refused; the one shown starts.
    assert!(matches!(
        manager.create_update_checked("selfup", Some("0000000000000000"), SIZE, |_| {}),
        Err(ManagerError::PlanChanged(_))
    ));
    let (tx, rx) = channel();
    let info = manager
        .create_update_checked("selfup", Some(&plan.fingerprint()), SIZE, move |e| {
            tx.send(e).unwrap_or(())
        })
        .unwrap();
    assert_eq!(info.kind, SessionKind::Update);
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("hangar-self-update"), "Output: {output:?}");
    assert_eq!(code, Some(0));
    // The exact argv comes first, dimmed, before anything the program writes.
    let shown = format!("\x1b[2m{command_text}\x1b[0m\r\n");
    assert!(output.starts_with(&shown), "Output: {output:?}");

    match manager.create_update("unknown", SIZE, |_| {}) {
        Err(ManagerError::NoUpdateCommand { reason, .. }) => {
            assert_eq!(reason, CommandError::NoPlan(Reason::UnknownInstaller));
        }
        other => panic!("expected NoUpdateCommand, got {other:?}"),
    }
}

#[test]
fn second_update_of_same_program_is_rejected() {
    let long = if cfg!(windows) {
        "ping -n 60 127.0.0.1"
    } else {
        "sleep 60"
    };
    let mut prog = profiles().into_iter().find(|p| p.id == "sleep").unwrap();
    prog.id = "slow".into();
    prog.name = "Slow".into();
    prog.update_hint = Some(hint(long));
    let manager = SessionManager::new(vec![prog], Vec::new(), common::home());

    let (tx, rx) = channel();
    let first = manager
        .create_update("slow", SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert!(matches!(
        manager.create_update("slow", SIZE, |_| {}),
        Err(ManagerError::UpdateRunning(name)) if name == "Slow"
    ));
    // The periodic version query leaves a program alone while it is being updated.
    assert!(manager.updating_profiles().contains("slow"));
    // The agent itself may start alongside; only duplicate updates are blocked.
    let agent = manager.create("slow", None, SIZE, |_| {}).unwrap();
    manager.close(agent.id).unwrap();

    // Once the first update has ended, a new one is possible; restarting the old one is then blocked.
    manager.kill(first.id).unwrap();
    collect_until_exit(&manager, first.id, &rx);
    wait_for_status(&manager, first.id, Status::Exited);
    assert!(manager.updating_profiles().is_empty());
    let second = manager.create_update("slow", SIZE, |_| {}).unwrap();
    assert!(matches!(
        manager.restart(first.id, SIZE, |_| {}),
        Err(ManagerError::UpdateRunning(_))
    ));
    // Rejected means the old session stays exited, unchanged.
    wait_for_status(&manager, first.id, Status::Exited);

    manager.close(second.id).unwrap();
    let (tx2, rx2) = channel();
    manager
        .restart(first.id, SIZE, move |e| tx2.send(e).unwrap_or(()))
        .unwrap();
    manager.close(first.id).unwrap();
    collect_until_exit(&manager, first.id, &rx2);
    assert!(manager.list().is_empty());
}

/// Otherwise cmd.exe on Windows (and with it `npm.cmd`) looks for programs in the working folder
/// first. An update session always sets `NoDefaultCurrentDirectoryInExePath`, a session with a shell
/// (here `cmd.exe`) does not; it serves as the counter check that the folder's `probe` would be
/// found at all. `.cmd` launcher scripts: `cmd_launcher_does_not_search_node_in_working_folder`.
#[cfg(windows)]
#[test]
fn update_session_does_not_search_programs_in_working_folder() {
    // Some environments (Claude Code, for one) set the variable themselves; then the counter
    // check would prove nothing. No other test depends on it.
    std::env::remove_var("NoDefaultCurrentDirectoryInExePath");
    let tmp = common::TempDir::new("cwd-probe");
    let dir = tmp.path().to_path_buf();
    std::fs::write(dir.join("probe.cmd"), "@echo HANGAR-FOLDER-PROBE\r\n").unwrap();
    let mut prog = profile("probe", "cmd", &["/d", "/c", "probe"]);
    prog.update_hint = Some(hint("cmd /d /c probe"));
    // A profile with a fixed folder: its update still runs in the home folder, where npm and
    // pip find no project configuration of a foreign repository.
    let mut fixed = profile("fixed", "cmd", &["/d", "/c", "exit 0"]);
    fixed.cwd = Some(common::home());
    fixed.update_hint = Some(hint("cmd /d /c exit 0"));
    // The home folder holds the probe: an update starts there and must still not find it.
    let manager = SessionManager::new(vec![prog, fixed], Vec::new(), dir.clone());

    let (tx, rx) = channel();
    let update = manager
        .create_update("fixed", SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(update.cwd, dir, "update sessions run in the home folder");
    collect_until_exit(&manager, update.id, &rx);

    let (tx, rx) = channel();
    let agent = manager
        .create("probe", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, agent.id, &rx);
    assert!(
        output.contains("HANGAR-FOLDER-PROBE"),
        "counter check: {output:?}"
    );

    let (tx, rx) = channel();
    let update = manager
        .create_update("probe", SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(update.cwd, dir);
    let (output, code) = collect_until_exit(&manager, update.id, &rx);
    assert!(
        !output.contains("HANGAR-FOLDER-PROBE"),
        "Output: {output:?}"
    );
    assert_ne!(code, Some(0));
}

// --- Resume (resume_args) and fallback to the normal start ---

#[cfg(windows)]
fn shell_profile(id: &str, normal: &str, resume: Option<&str>) -> Profile {
    let mut p = profile(id, "cmd", &["/d", "/c", normal]);
    p.resume_args = resume.map(|script| vec!["/d".into(), "/c".into(), script.into()]);
    p
}

#[cfg(unix)]
fn shell_profile(id: &str, normal: &str, resume: Option<&str>) -> Profile {
    let mut p = profile(id, "sh", &["-c", normal]);
    p.resume_args = resume.map(|script| vec!["-c".into(), script.into()]);
    p
}

/// On Windows `&` separates commands, on Unix `;`.
fn script(parts: &[&str]) -> String {
    parts.join(if cfg!(windows) { " & " } else { "; " })
}

fn resume_manager() -> SessionManager {
    let normal_fail = script(&["echo hangar-normal-start", "exit 3"]);
    let normal_ok = script(&["echo hangar-normal-start", "exit 0"]);
    let slow_wait = if cfg!(windows) {
        "ping -n 7 127.0.0.1 >nul"
    } else {
        "sleep 6"
    };
    let long_wait = if cfg!(windows) {
        "ping -n 60 127.0.0.1 >nul"
    } else {
        "sleep 60"
    };
    let profiles = vec![
        shell_profile(
            "r-fail",
            &normal_fail,
            Some(&script(&["echo hangar-resume-attempt", "exit 2"])),
        ),
        shell_profile(
            "r-ok",
            &normal_ok,
            Some(&script(&["echo hangar-resume-ok", "exit 0"])),
        ),
        shell_profile(
            "r-slow",
            &normal_ok,
            Some(&script(&[slow_wait, "echo hangar-resume-slow", "exit 5"])),
        ),
        shell_profile("r-sleep", &normal_ok, Some(long_wait)),
        shell_profile("r-none", &normal_ok, None),
    ];
    // "r-fail" can be a team session, so the gate test of the fallback can start one.
    SessionManager::new(profiles, vec![hooked_program("r-fail")], common::home())
}

fn start(
    manager: &SessionManager,
    profile_id: &str,
    resume: bool,
) -> (SessionInfo, Receiver<SessionEvent>) {
    let (tx, rx) = channel();
    let info = manager
        .create_with(profile_id, None, SIZE, resume, move |e| {
            tx.send(e).unwrap_or(())
        })
        .unwrap();
    (info, rx)
}

/// A team session (ADR 0008): only those get the agent gate.
fn start_team(
    manager: &SessionManager,
    profile_id: &str,
    resume: bool,
) -> (SessionInfo, Receiver<SessionEvent>) {
    let (tx, rx) = channel();
    let info = manager
        .create_resuming(
            profile_id,
            None,
            SIZE,
            resume,
            None,
            SessionMode::Team,
            move |e| tx.send(e).unwrap_or(()),
        )
        .unwrap();
    assert_eq!(info.mode, SessionMode::Team);
    (info, rx)
}

fn resumed_flag(manager: &SessionManager, id: u64) -> bool {
    manager.list().iter().find(|s| s.id == id).unwrap().resumed
}

#[test]
fn resume_fails_fast_then_exactly_one_normal_start() {
    let manager = resume_manager();
    let gate = Arc::new(RecordingGate::default());
    manager.set_launch_gate(gate.clone());
    let (info, rx) = start_team(&manager, "r-fail", true);
    // No `info.resumed` here: when the attempt fails before it is attached (a loaded machine),
    // the info is already its fallback's. The output order below shows the resume came first;
    // `resume_succeeds_without_fallback` checks the flag of an attached resume.
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    let position = |needle: &str| {
        output
            .find(needle)
            .unwrap_or_else(|| panic!("'{needle}' missing: {output:?}"))
    };
    let attempt = position("hangar-resume-attempt");
    let fallback = position(&fallback_marker(Some(2)));
    let normal = position("hangar-normal-start");
    assert!(
        attempt < fallback && fallback < normal,
        "Output: {output:?}"
    );
    // The normal start fails quickly too (exit 3), but there is no second fallback.
    assert_eq!(output.matches("[[resume-fallback").count(), 1);
    assert_eq!(code, Some(3));
    wait_for_status(&manager, info.id, Status::Exited);
    let listed = manager.list();
    assert_eq!(listed[0].exit_code, Some(3));
    assert!(!listed[0].resumed);
    // The gate hears of both processes: the failed resume ends before the fallback starts, so
    // the fallback gets a fresh registration, and the fallback's own end follows.
    let count = |list: &std::sync::Mutex<Vec<u64>>| {
        list.lock()
            .unwrap()
            .iter()
            .filter(|id| **id == info.id)
            .count()
    };
    assert_eq!(count(&gate.prepared), 2);
    assert_eq!(count(&gate.ended), 2);
    // The fallback stays a team session.
    assert_eq!(listed[0].mode, SessionMode::Team);
}

#[test]
fn resume_succeeds_without_fallback() {
    let manager = resume_manager();
    let (info, rx) = start(&manager, "r-ok", true);
    assert!(info.resumed);
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("hangar-resume-ok"), "Output: {output:?}");
    assert!(!output.contains("[[resume-fallback"), "Output: {output:?}");
    assert!(
        !output.contains("hangar-normal-start"),
        "Output: {output:?}"
    );
    assert_eq!(code, Some(0));
    wait_for_status(&manager, info.id, Status::Exited);
    assert!(resumed_flag(&manager, info.id));
}

#[test]
fn without_resume_args_or_resume_starts_normally() {
    let manager = resume_manager();
    for (profile_id, resume) in [("r-none", true), ("r-fail", false)] {
        let (info, rx) = start(&manager, profile_id, resume);
        assert!(!info.resumed, "{profile_id}");
        let (output, _) = collect_until_exit(&manager, info.id, &rx);
        assert!(output.contains("hangar-normal-start"), "Output: {output:?}");
        assert!(!output.contains("hangar-resume"), "Output: {output:?}");
        assert!(!output.contains("[[resume-fallback"), "Output: {output:?}");
    }
    // Existing calls without resume behave as before.
    let (tx, rx) = channel();
    let info = manager
        .create("r-fail", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (_, code) = collect_until_exit(&manager, info.id, &rx);
    assert_eq!(code, Some(3));
}

#[test]
fn late_failure_after_the_window_is_no_fallback() {
    let manager = resume_manager();
    let (info, rx) = start(&manager, "r-slow", true);
    let (output, code) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("hangar-resume-slow"), "Output: {output:?}");
    assert!(!output.contains("[[resume-fallback"), "Output: {output:?}");
    assert_eq!(code, Some(5));
}

#[test]
fn resume_killed_by_user_is_no_fallback() {
    let manager = resume_manager();
    let (info, rx) = start(&manager, "r-sleep", true);
    std::thread::sleep(Duration::from_millis(300));
    manager.kill(info.id).unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(!output.contains("[[resume-fallback"), "Output: {output:?}");
    assert!(
        !output.contains("hangar-normal-start"),
        "Output: {output:?}"
    );
    wait_for_status(&manager, info.id, Status::Exited);
}

// --- .cmd/.bat launcher scripts (npm shims such as codex.cmd) ---

/// Empty folder tree under `tests/.tmp` that disappears when dropped.
#[cfg(windows)]
struct Scratch(common::TempDir);

#[cfg(windows)]
impl Scratch {
    fn new(name: &str) -> Self {
        Self(common::TempDir::new(name))
    }

    fn path(&self) -> &std::path::Path {
        self.0.path()
    }

    fn file(&self, relative: &str, content: &str) -> std::path::PathBuf {
        let path = self.path().join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, content).unwrap();
        path
    }
}

#[cfg(windows)]
fn run_to_exit(manager: &SessionManager, profile_id: &str) -> (String, Option<u32>) {
    let (tx, rx) = channel();
    let info = manager
        .create(profile_id, None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    collect_until_exit(manager, info.id, &rx)
}

/// Like an npm shim without node.exe next to it, the launcher script calls `node` through the
/// program search of cmd.exe. A foreign project as working folder must not be able to plant
/// its own `node.cmd`. A shell session in the same folder still looks there (counter check).
#[cfg(windows)]
#[test]
fn cmd_launcher_does_not_search_node_in_working_folder() {
    // See update_session_does_not_search_programs_in_working_folder.
    std::env::remove_var("NoDefaultCurrentDirectoryInExePath");
    let scratch = Scratch::new("cmd-node");
    let launcher = scratch.file(
        r"bin\agent.cmd",
        "@echo off\r\nnode --hangar-probe 2>nul\r\necho HANGAR-LAUNCHER-END\r\n",
    );
    scratch.file(
        r"work\node.cmd",
        "@echo HANGAR-FOREIGN-NODE\r\n@type nul > node-ran.txt\r\n",
    );
    let work = scratch.path().join("work");
    let mut agent = profile("agent", launcher.to_str().unwrap(), &[]);
    agent.cwd = Some(work.clone());
    let mut shell = profile("shell", "cmd", &["/d", "/c", "node --hangar-probe"]);
    shell.cwd = Some(work.clone());
    // An empty value in the profile turns the protection off on purpose (any casing).
    let mut opt_out = agent.clone();
    opt_out.id = "unprotected".into();
    opt_out
        .env
        .insert("nodefaultcurrentdirectoryinexepath".into(), String::new());
    let manager = SessionManager::new(vec![agent, shell, opt_out], Vec::new(), common::home());

    let (output, _) = run_to_exit(&manager, "agent");
    // If one .cmd calls another without CALL, it does not return; without the protection the
    // final line is therefore missing as well.
    assert!(
        !output.contains("HANGAR-FOREIGN-NODE"),
        "foreign node.cmd ran: {output:?}"
    );
    assert!(output.contains("HANGAR-LAUNCHER-END"), "Output: {output:?}");
    assert!(!work.join("node-ran.txt").exists());

    for id in ["shell", "unprotected"] {
        let (output, _) = run_to_exit(&manager, id);
        assert!(
            output.contains("HANGAR-FOREIGN-NODE"),
            "counter check {id}: {output:?}"
        );
    }
}

/// Every catalog agent, not only `.cmd` launchers, starts without the program lookup in its
/// working folder: the programs an agent runs from there (`cmd /c marker`) cannot pick up a
/// `marker.bat` a foreign project planted. A user profile (a shell) still finds it (counter
/// check).
#[cfg(windows)]
#[test]
fn catalog_agent_does_not_search_programs_in_working_folder() {
    // See update_session_does_not_search_programs_in_working_folder.
    std::env::remove_var("NoDefaultCurrentDirectoryInExePath");
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join(".tmp")
        .join(format!("pty-cwd-lookup-{}", std::process::id()));
    let work = root.join("x");
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&work).unwrap();
    let work = std::fs::canonicalize(&work).unwrap();
    let work = std::path::PathBuf::from(work.to_string_lossy().trim_start_matches(r"\\?\"));
    std::fs::write(
        work.join("marker.bat"),
        "@type nul > hangar-marker-ran.txt\r\n",
    )
    .unwrap();
    let ran = work.join("hangar-marker-ran.txt");
    let manager = SessionManager::new(
        vec![profile("shell", "cmd", &["/d", "/c", "marker"])],
        vec![catalog_agent(
            "agentlike",
            &["cmd"],
            &["/d", "/c", "marker"],
        )],
        common::home(),
    );
    let run = |id: &str| {
        let (tx, rx) = channel();
        let info = manager
            .create(id, Some(work.clone()), SIZE, move |e| {
                tx.send(e).unwrap_or(())
            })
            .unwrap();
        collect_until_exit(&manager, info.id, &rx)
    };

    let (output, _) = run("agentlike");
    assert!(!ran.exists(), "planted marker.bat ran: {output:?}");

    let (output, _) = run("shell");
    assert!(ran.exists(), "counter check: {output:?}");
    std::fs::remove_dir_all(&root).unwrap();
}

/// A user profile that starts an agent (`command = "claude"`, as the profile file suggests) is
/// protected like the catalog entry: what counts is the program, not where the profile came from.
/// The stand-in agent is a copy of cmd.exe under another name, so it runs `marker` through the
/// same program search; cmd.exe itself, as a shell profile, still finds the planted file.
#[cfg(windows)]
#[test]
fn user_profile_of_an_agent_does_not_search_programs_in_working_folder() {
    // See update_session_does_not_search_programs_in_working_folder.
    std::env::remove_var("NoDefaultCurrentDirectoryInExePath");
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join(".tmp")
        .join(format!("pty-user-agent-{}", std::process::id()));
    let work = root.join("x");
    let bin = root.join("bin");
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&work).unwrap();
    std::fs::create_dir_all(&bin).unwrap();
    let root = std::fs::canonicalize(&root).unwrap();
    let root = std::path::PathBuf::from(root.to_string_lossy().trim_start_matches(r"\\?\"));
    let work = root.join("x");
    let system = std::env::var_os("SystemRoot").expect("SystemRoot is set on Windows");
    let agent_exe = root.join("bin").join("agentlike.exe");
    std::fs::copy(
        std::path::Path::new(&system)
            .join("System32")
            .join("cmd.exe"),
        &agent_exe,
    )
    .unwrap();
    std::fs::write(
        work.join("marker.bat"),
        "@type nul > hangar-marker-ran.txt\r\n",
    )
    .unwrap();
    let ran = work.join("hangar-marker-ran.txt");
    let manager = SessionManager::new(
        vec![
            profile(
                "agent",
                agent_exe.to_str().unwrap(),
                &["/d", "/c", "marker"],
            ),
            profile("shell", "cmd", &["/d", "/c", "marker"]),
        ],
        Vec::new(),
        common::home(),
    );
    let run = |id: &str| {
        let (tx, rx) = channel();
        let info = manager
            .create(id, Some(work.clone()), SIZE, move |e| {
                tx.send(e).unwrap_or(())
            })
            .unwrap();
        collect_until_exit(&manager, info.id, &rx)
    };

    let (output, _) = run("agent");
    assert!(!ran.exists(), "planted marker.bat ran: {output:?}");

    let (output, _) = run("shell");
    assert!(ran.exists(), "counter check: {output:?}");
    std::fs::remove_dir_all(&root).unwrap();
}

/// Closing a session ends its whole tree on Unix, also a program that ignores SIGHUP: after the
/// grace period the rest gets SIGKILL.
#[cfg(unix)]
#[test]
fn close_kills_a_tree_that_ignores_sighup() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join(".tmp")
        .join(format!("pty-sighup-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let pid_file = root.join("pid");
    let script = format!(
        "trap '' HUP; sleep 1000 & echo $! > '{}'; echo HANGAR-READY; wait",
        pid_file.display()
    );
    let manager = SessionManager::new(
        vec![profile("stubborn", "sh", &["-c", script.as_str()])],
        Vec::new(),
        common::home(),
    );
    let (tx, rx) = channel();
    let info = manager
        .create("stubborn", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    wait_for_output(&manager, info.id, &rx, "HANGAR-READY");
    let pid = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .to_owned();
    manager.close(info.id).unwrap();
    // Gone, or a zombie waiting for init: `ps` prints nothing, or a state starting with Z.
    let alive = || {
        let out = std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", &pid])
            .output()
            .unwrap();
        let state = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        !state.is_empty() && !state.starts_with('Z')
    };
    let deadline = Instant::now() + hangar_lib::proctree::KILL_GRACE + Duration::from_secs(8);
    while alive() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(!alive(), "sleep {pid} survived the close");
    std::fs::remove_dir_all(&root).unwrap();
}

/// portable-pty quotes by MSVC rules, but cmd.exe interprets `&`, `|`, `%` … itself
/// (BatBadBut). Dangerous characters are rejected before a process starts; spaces,
/// parentheses in quoted parts and a working folder containing `&` keep working.
#[cfg(windows)]
#[test]
fn cmd_launcher_rejects_cmd_special_characters() {
    let scratch = Scratch::new("cmd-args");
    let echo = "@echo off\r\necho HANGAR-ARGS=[%*]\r\n";
    let launcher = scratch.file(r"bin\echoargs.cmd", echo);
    let amp_launcher = scratch.file(r"bin&x\echoargs.cmd", echo);
    let amp_cwd = scratch.path().join("wo&rk");
    std::fs::create_dir_all(&amp_cwd).unwrap();
    let launcher = launcher.to_str().unwrap();

    let mut ok = profile("ok", launcher, &["fix (this) now", "--model=x", ""]);
    ok.cwd = Some(amp_cwd.clone());
    let manager = SessionManager::new(
        vec![
            ok,
            profile("amp", launcher, &["x&echo.HANGAR-INJECTED"]),
            profile("quote", launcher, &["a \"b\" c"]),
            profile("percent", launcher, &["%PATH%"]),
            profile("paren", launcher, &["a)"]),
            profile("path", amp_launcher.to_str().unwrap(), &[]),
        ],
        Vec::new(),
        common::home(),
    );

    let (output, code) = run_to_exit(&manager, "ok");
    assert!(
        output.contains(r#"HANGAR-ARGS=["fix (this) now" --model=x ""]"#),
        "Output: {output:?}"
    );
    assert_eq!(code, Some(0));

    for (id, needle) in [
        ("amp", "'&'"),
        ("quote", "'\"'"),
        ("percent", "'%'"),
        ("paren", "')'"),
        ("path", "'&'"),
    ] {
        match manager.create(id, None, SIZE, |_| {}) {
            Err(error @ ManagerError::UnsafeBatch { .. }) => {
                let text = error.to_string();
                assert!(text.contains(needle), "{id}: {text}");
            }
            other => panic!("{id}: expected UnsafeBatch, got {other:?}"),
        }
    }
    assert_eq!(manager.list().len(), 1, "rejected means no session");
}

#[test]
fn reloaded_profiles_leave_running_sessions_untouched() {
    let manager = manager();
    let (tx, rx) = channel();
    let info = manager
        .create("cat", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let ids =
        |m: &SessionManager| -> Vec<String> { m.profiles().into_iter().map(|p| p.id).collect() };
    assert!(ids(&manager).contains(&"cat".to_owned()));

    // The new file no longer knows "cat", but has "new" with the command of "echo".
    let mut renamed = profiles().remove(0);
    renamed.id = "new".into();
    manager.set_profiles(vec![renamed]);
    assert_eq!(ids(&manager), ["new"]);
    assert!(matches!(
        manager.create("cat", None, SIZE, |_| {}),
        Err(ManagerError::UnknownProfile(_))
    ));

    // The running session keeps working with its old profile.
    let line = if cfg!(windows) {
        "echo hangar-reload-ok\r"
    } else {
        "hangar-reload-ok\n"
    };
    manager.write(info.id, line).unwrap();
    wait_for_output(&manager, info.id, &rx, "hangar-reload-ok");
    assert_eq!(manager.list()[0].profile_id, "cat");
    manager.close(info.id).unwrap();

    let (tx2, rx2) = channel();
    let started = manager
        .create("new", None, SIZE, move |e| tx2.send(e).unwrap_or(()))
        .unwrap();
    let (output, code) = collect_until_exit(&manager, started.id, &rx2);
    assert!(output.contains("hangar-echo-ok"), "Output: {output:?}");
    assert_eq!(code, Some(3));
}

// --- Secret variables from the keychain, WSL-style working folder argument ---

const SECRET_VALUE: &str = "hangar-secret-marker-7f3a";

/// In-memory secrets; the app's store is the OS keychain, which a test must not touch.
#[derive(Default)]
struct MemoryStore(std::sync::Mutex<std::collections::HashMap<String, String>>);

impl MemoryStore {
    fn values(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<String, String>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl SecretStore for MemoryStore {
    fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
        Ok(self.values().get(account).cloned().map(Zeroizing::new))
    }

    fn exists(&self, account: &str) -> Result<bool, SecretError> {
        Ok(self.values().contains_key(account))
    }

    fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
        self.values().insert(account.to_owned(), value.to_owned());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), SecretError> {
        self.values().remove(account);
        Ok(())
    }
}

#[cfg(windows)]
fn secret_profile(id: &str) -> Profile {
    let mut p = profile(
        id,
        "cmd",
        &["/d", "/c", "echo SECRET=[%HANGAR_TEST_SECRET%]"],
    );
    p.secret_env = vec!["HANGAR_TEST_SECRET".into()];
    p
}

#[cfg(unix)]
fn secret_profile(id: &str) -> Profile {
    let mut p = profile(
        id,
        "sh",
        &["-c", "echo \"SECRET=[${HANGAR_TEST_SECRET-unset}]\""],
    );
    p.secret_env = vec!["HANGAR_TEST_SECRET".into()];
    p
}

#[test]
fn secret_variables_reach_the_child_on_start_and_restart() {
    let store = Arc::new(MemoryStore::default());
    secrets::set(
        store.as_ref(),
        "with-secret",
        "HANGAR_TEST_SECRET",
        SECRET_VALUE,
    )
    .unwrap();
    let manager = SessionManager::new(
        vec![secret_profile("with-secret"), secret_profile("no-secret")],
        Vec::new(),
        common::home(),
    )
    .with_secret_store(store);

    let (tx, rx) = channel();
    let info = manager
        .create("with-secret", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(
        output.contains(&format!("SECRET=[{SECRET_VALUE}]")),
        "Output: {output:?}"
    );
    wait_for_status(&manager, info.id, Status::Exited);
    let (tx, rx) = channel();
    manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(
        output.contains(SECRET_VALUE),
        "Output after restart: {output:?}"
    );

    // A profile without a stored value starts without the variable.
    let (output, _) = {
        let (tx, rx) = channel();
        let info = manager
            .create("no-secret", None, SIZE, move |e| tx.send(e).unwrap_or(()))
            .unwrap();
        collect_until_exit(&manager, info.id, &rx)
    };
    assert!(!output.contains(SECRET_VALUE), "Output: {output:?}");
    assert!(output.contains("SECRET=["), "Output: {output:?}");
}

#[test]
fn working_folder_argument_follows_the_profile_arguments() {
    let manager = SessionManager::new(Vec::new(), Vec::new(), common::home());
    let mut agent = agent_catalog::Agent::from_user(if cfg!(windows) {
        profile("folder-arg", "cmd", &["/d", "/c", "echo", "ARGS"])
    } else {
        profile("folder-arg", "echo", &["ARGS"])
    });
    agent.cwd_flag = Some("--cd");
    agent.source = agent_catalog::Source::Catalog;
    manager.set_wsl(vec![agent]);
    let cwd = common::home();
    let (tx, rx) = channel();
    let info = manager
        .create("folder-arg", Some(cwd.clone()), SIZE, move |e| {
            tx.send(e).unwrap_or(())
        })
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    let flat: String = output.split_whitespace().collect::<Vec<_>>().join(" ");
    let expected = format!("ARGS --cd {}", cwd.display());
    let expected: String = expected.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(flat.contains(&expected), "Output: {output:?}");
    // Entries found on this machine are not user profiles.
    let view = manager
        .profiles()
        .into_iter()
        .find(|p| p.id == "folder-arg")
        .unwrap();
    assert!(!view.editable);
    assert_eq!(manager.user_profile("folder-arg"), None);
}

// --- Conversation ids (session_id_args, resume_id_args) ---

const STORED_ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

/// Prints its arguments like an agent CLI would receive them: normal start with the appended
/// `session_id_args`, resume with `resume_id_args` that fails quickly (no such conversation).
fn id_profile() -> Profile {
    let mut p = if cfg!(windows) {
        let mut p = profile("ids", "cmd", &["/d", "/c", "echo hangar-normal"]);
        p.resume_id_args = Some(vec![
            "/d".into(),
            "/c".into(),
            "echo hangar-resume-id {id} & exit 2".into(),
        ]);
        p
    } else {
        let mut p = profile("ids", "sh", &["-c", "echo hangar-normal \"$0\""]);
        p.resume_id_args = Some(vec![
            "-c".into(),
            "echo hangar-resume-id {id}; exit 2".into(),
        ]);
        p
    };
    p.session_id_args = Some(vec!["hangar-sid={id}".into()]);
    p.sub_agents = Some(hangar_lib::subagents::SubAgentKind::Claude);
    p
}

#[test]
fn fresh_start_gets_a_conversation_id_and_restart_a_new_one() {
    let manager = SessionManager::new(vec![id_profile()], Vec::new(), common::home());
    let (tx, rx) = channel();
    let info = manager
        .create("ids", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let id = info.cli_session_id.clone().expect("conversation id");
    assert_eq!(id.len(), 36);
    assert!(info.sub_agents);
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(
        output.contains(&format!("hangar-normal hangar-sid={id}")),
        "Output: {output:?}"
    );
    let target = manager.sub_agent_target(info.id).unwrap();
    assert_eq!(target.session, id);

    wait_for_status(&manager, info.id, Status::Exited);
    let (tx, rx) = channel();
    let restarted = manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let new_id = restarted.cli_session_id.clone().unwrap();
    assert_ne!(new_id, id);
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains(&new_id), "Output: {output:?}");
}

#[test]
fn restore_resumes_the_stored_id_and_falls_back_under_the_same_id() {
    let manager = SessionManager::new(vec![id_profile()], Vec::new(), common::home());
    let (tx, rx) = channel();
    let upper = STORED_ID.to_uppercase();
    let info = manager
        .create_resuming(
            "ids",
            None,
            SIZE,
            true,
            Some(&upper),
            SessionMode::Private,
            move |e| tx.send(e).unwrap_or(()),
        )
        .unwrap();
    // The info is the state when the process was attached: still the resume attempt, or,
    // when the attempt failed before that (a loaded machine), already its fallback. Both run
    // under the stored id; the output below shows that the resume came first, and
    // `resume_succeeds_without_fallback` checks the flag of an attached resume.
    assert_eq!(info.cli_session_id.as_deref(), Some(STORED_ID));
    let deadline = Instant::now() + TIMEOUT;
    let mut output = String::new();
    let mut fallback_id = None;
    loop {
        match next_event(&manager, info.id, &rx, deadline) {
            Some(SessionEvent::Output { data, .. }) => output.push_str(&data),
            Some(SessionEvent::ResumeFallback {
                code,
                cli_session_id,
                sub_agents,
            }) => {
                assert_eq!(code, Some(2));
                assert!(sub_agents);
                output.push_str("[[fallback]]");
                fallback_id = cli_session_id;
            }
            Some(SessionEvent::Conversation { .. }) => {}
            Some(SessionEvent::Exit { .. }) => break,
            None => panic!("no exit; output so far: {output:?}"),
        }
    }
    assert_eq!(fallback_id.as_deref(), Some(STORED_ID));
    let resume = output
        .find(&format!("hangar-resume-id {STORED_ID}"))
        .unwrap_or_else(|| panic!("resume attempt missing: {output:?}"));
    let fallback = output.find("[[fallback]]").unwrap();
    let normal = output
        .find(&format!("hangar-normal hangar-sid={STORED_ID}"))
        .unwrap_or_else(|| panic!("normal start missing: {output:?}"));
    assert!(resume < fallback && fallback < normal, "Output: {output:?}");
    wait_for_status(&manager, info.id, Status::Exited);
    let listed = manager.list();
    assert_eq!(listed[0].cli_session_id.as_deref(), Some(STORED_ID));
    assert!(!listed[0].resumed);
}

/// Like Claude Code's `/clear`: the same process goes on under another conversation id.
#[test]
fn a_running_session_goes_on_with_the_conversation_its_program_names() {
    let mut ids = id_profile();
    ids.args = if cfg!(windows) {
        vec!["/d".into(), "/k".into(), "echo hangar-normal".into()]
    } else {
        vec!["-c".into(), "echo hangar-normal; sleep 60".into()]
    };
    let mut plain = ids.clone();
    plain.id = "plain".into();
    plain.session_id_args = None;
    plain.resume_id_args = None;
    let manager = SessionManager::new(vec![ids, plain], Vec::new(), common::home());
    let start = |profile: &str| {
        let (tx, rx) = channel();
        let info = manager
            .create(profile, None, SIZE, move |e| tx.send(e).unwrap_or(()))
            .unwrap();
        wait_for_output(&manager, info.id, &rx, "hangar-normal");
        (info, rx)
    };
    let id_of = |id: u64| {
        let listed = manager.list();
        let info = listed.iter().find(|s| s.id == id).unwrap();
        info.cli_session_id.clone()
    };
    let (first, rx) = start("ids");
    let (second, _rx) = start("ids");
    let (other, _rx) = start("plain");

    // No UUID, the other session's conversation, a program without ids: nothing changes.
    manager.adopt_conversation(first.id, "../elsewhere");
    manager.adopt_conversation(first.id, second.cli_session_id.as_deref().unwrap());
    manager.adopt_conversation(other.id, STORED_ID);
    assert_eq!(id_of(first.id), first.cli_session_id);
    assert_eq!(id_of(other.id), None);

    manager.adopt_conversation(first.id, &STORED_ID.to_uppercase());
    assert_eq!(id_of(first.id).as_deref(), Some(STORED_ID));
    let target = manager.sub_agent_target(first.id).unwrap();
    assert_eq!(target.session, STORED_ID);
    // The window hears it once, also when the next prompt names the same conversation.
    manager.adopt_conversation(first.id, STORED_ID);
    manager.kill(first.id).unwrap();
    let deadline = Instant::now() + TIMEOUT;
    let mut told = Vec::new();
    loop {
        match next_event(&manager, first.id, &rx, deadline) {
            Some(SessionEvent::Conversation {
                cli_session_id,
                sub_agents,
            }) => told.push((cli_session_id, sub_agents)),
            Some(SessionEvent::Exit { .. }) => break,
            Some(_) => {}
            None => panic!("no exit"),
        }
    }
    assert_eq!(told, [(STORED_ID.to_owned(), true)]);
    // An ended session keeps the conversation it had.
    wait_for_status(&manager, first.id, Status::Exited);
    manager.adopt_conversation(first.id, "e3a1c2b4-5d6f-4a7b-9c8d-0e1f2a3b4c5d");
    assert_eq!(id_of(first.id).as_deref(), Some(STORED_ID));
    manager.shutdown();
}

/// A program whose `--resume` prints the id and, after `wait`, ends with `code`; its normal start
/// ends with 1, like Claude Code's `--session-id` with an id that already names a conversation.
fn declining_profile(wait: bool, code: u32) -> Profile {
    let resume = match (cfg!(windows), wait) {
        (true, true) => {
            format!("echo hangar-resume-id {{id}} & ping -n 7 127.0.0.1 >nul & exit {code}")
        }
        (true, false) => format!("echo hangar-resume-id {{id}} & exit {code}"),
        (false, true) => format!("echo hangar-resume-id {{id}}; sleep 6; exit {code}"),
        (false, false) => format!("echo hangar-resume-id {{id}}; exit {code}"),
    };
    let mut p = if cfg!(windows) {
        let mut p = profile("ids", "cmd", &["/d", "/c", "exit 1"]);
        p.resume_id_args = Some(vec!["/d".into(), "/c".into(), resume]);
        p
    } else {
        let mut p = profile("ids", "sh", &["-c", "exit 1"]);
        p.resume_id_args = Some(vec!["-c".into(), resume]);
        p
    };
    p.session_id_args = Some(vec!["hangar-sid={id}".into()]);
    p
}

/// Restores [`STORED_ID`] with the profile `ids`.
fn restore_stored(manager: &SessionManager) -> (u64, Receiver<SessionEvent>) {
    let (tx, rx) = channel();
    let info = manager
        .create_resuming(
            "ids",
            None,
            SIZE,
            true,
            Some(STORED_ID),
            SessionMode::Private,
            move |e| tx.send(e).unwrap_or(()),
        )
        .unwrap();
    (info.id, rx)
}

/// A session that restored [`STORED_ID`] and has ended by itself.
fn restored_and_ended(profile: Profile) -> (SessionManager, u64) {
    let manager = SessionManager::new(vec![profile], Vec::new(), common::home());
    let (id, rx) = restore_stored(&manager);
    collect_until_exit(&manager, id, &rx);
    wait_for_status(&manager, id, Status::Exited);
    (manager, id)
}

/// Restarts and waits for the end; the info of the restart and the output.
fn restart_to_end(manager: &SessionManager, id: u64) -> (SessionInfo, String) {
    let (tx, rx) = channel();
    let info = manager
        .restart(id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(manager, id, &rx);
    wait_for_status(manager, id, Status::Exited);
    (info, output)
}

fn assert_resumes_stored((info, output): &(SessionInfo, String)) {
    assert_eq!(info.cli_session_id.as_deref(), Some(STORED_ID));
    assert!(
        output.contains(&format!("hangar-resume-id {STORED_ID}")),
        "Output: {output:?}"
    );
}

fn assert_starts_new((info, output): &(SessionInfo, String)) {
    assert!(!info.resumed);
    assert_ne!(info.cli_session_id.as_deref(), Some(STORED_ID));
    assert!(!output.contains("hangar-resume-id"), "Output: {output:?}");
}

#[test]
fn a_restart_after_a_declined_resume_resumes_the_same_conversation() {
    // Claude Code asks before it resumes a conversation of another account; its preselected
    // answer ends the program with 1, long after the window of the fallback.
    let (manager, id) = restored_and_ended(declining_profile(true, 1));
    let first = restart_to_end(&manager, id);
    assert!(first.0.resumed);
    assert_resumes_stored(&first);
    // Declined again: still the same conversation.
    assert_resumes_stored(&restart_to_end(&manager, id));
}

#[test]
fn a_restart_retries_a_resume_that_failed_at_once_only_once() {
    // The fallback starts under an id that is taken and fails too.
    let (manager, id) = restored_and_ended(declining_profile(false, 1));
    assert_resumes_stored(&restart_to_end(&manager, id));
    // A conversation that cannot be resumed at all must not block the session for good.
    assert_starts_new(&restart_to_end(&manager, id));
}

#[test]
fn a_restart_after_a_resumed_session_was_quit_starts_a_new_conversation() {
    let (manager, id) = restored_and_ended(declining_profile(false, 0));
    assert_starts_new(&restart_to_end(&manager, id));
}

#[test]
fn a_restart_after_the_user_ended_a_resumed_session_resumes_the_same_conversation() {
    let profile = declining_profile(true, 1);
    let manager = SessionManager::new(vec![profile], Vec::new(), common::home());
    let (id, rx) = restore_stored(&manager);
    manager.kill(id).unwrap();
    collect_until_exit(&manager, id, &rx);
    wait_for_status(&manager, id, Status::Exited);
    let restarted = restart_to_end(&manager, id);
    assert!(restarted.0.resumed);
    assert_resumes_stored(&restarted);
}

#[test]
fn a_restart_never_resumes_a_conversation_another_session_runs() {
    let (manager, id) = restored_and_ended(declining_profile(true, 1));
    let (other, _rx) = restore_stored(&manager);
    assert_starts_new(&restart_to_end(&manager, id));
    manager.close(other).unwrap();
}

#[test]
fn a_restart_without_resume_id_args_never_continues_some_other_conversation() {
    let mut profile = declining_profile(false, 1);
    profile.resume_args = profile.resume_id_args.take();
    let (manager, id) = restored_and_ended(profile);
    assert!(!restart_to_end(&manager, id).1.contains("hangar-resume-id"));
}

#[test]
fn a_restart_after_a_continue_that_fell_back_starts_a_new_conversation() {
    // Restored without a stored id: `--continue` fails, the fallback starts a fresh
    // conversation. Nothing was resumed, so a later failure starts fresh again.
    let mut profile = declining_profile(false, 1);
    let flags: &[&str] = if cfg!(windows) {
        &["/d", "/c"]
    } else {
        &["-c"]
    };
    profile.resume_args = Some(
        flags
            .iter()
            .chain(&["exit 2"])
            .map(|a| (*a).into())
            .collect(),
    );
    let manager = SessionManager::new(vec![profile], Vec::new(), common::home());
    let (tx, rx) = channel();
    let id = manager
        .create_resuming(
            "ids",
            None,
            SIZE,
            true,
            None,
            SessionMode::Private,
            move |e| tx.send(e).unwrap_or(()),
        )
        .unwrap()
        .id;
    collect_until_exit(&manager, id, &rx);
    wait_for_status(&manager, id, Status::Exited);
    assert!(!restart_to_end(&manager, id).1.contains("hangar-resume-id"));
}

#[test]
fn a_conversation_id_in_use_is_not_resumed_twice() {
    let mut long = id_profile();
    long.id = "ids-long".into();
    long.resume_id_args = Some(if cfg!(windows) {
        vec![
            "/d".into(),
            "/c".into(),
            "echo hangar-resume-id {id} & ping -n 30 127.0.0.1 >nul".into(),
        ]
    } else {
        vec!["-c".into(), "echo hangar-resume-id {id}; sleep 30".into()]
    });
    let manager = SessionManager::new(vec![long], Vec::new(), common::home());
    let first = manager
        .create_resuming(
            "ids-long",
            None,
            SIZE,
            true,
            Some(STORED_ID),
            SessionMode::Private,
            |_| {},
        )
        .unwrap();
    assert_eq!(first.cli_session_id.as_deref(), Some(STORED_ID));
    let second = manager
        .create_resuming(
            "ids-long",
            None,
            SIZE,
            true,
            Some(STORED_ID),
            SessionMode::Private,
            |_| {},
        )
        .unwrap();
    assert!(!second.resumed);
    let other = second.cli_session_id.clone().unwrap();
    assert_ne!(other, STORED_ID);
    manager.close(first.id).unwrap();
    manager.close(second.id).unwrap();
}

#[test]
fn invalid_conversation_id_is_refused_before_anything_starts() {
    let manager = SessionManager::new(vec![id_profile()], Vec::new(), common::home());
    for bad in ["", "../x", "0f8fad5b-d9cb-469f-a165-70867728950e x"] {
        let result = manager.create_resuming(
            "ids",
            None,
            SIZE,
            true,
            Some(bad),
            SessionMode::Private,
            |_| {},
        );
        assert!(
            matches!(result, Err(ManagerError::CliSessionId(_))),
            "{bad:?}"
        );
    }
    assert!(manager.list().is_empty());
    // Profiles without a sub-agent source have no target.
    let manager = self::manager();
    let (tx, rx) = channel();
    let info = manager
        .create("echo", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(info.cli_session_id, None);
    assert!(!info.sub_agents);
    assert!(matches!(
        manager.sub_agent_target(info.id),
        Err(ManagerError::NoSubAgents(_))
    ));
    let _ = collect_until_exit(&manager, info.id, &rx);
}

/// Stands in for the agent gate: hands one session start an argument and a token, and records
/// which sessions it was told about.
#[derive(Default)]
struct RecordingGate {
    prepared: std::sync::Mutex<Vec<u64>>,
    ended: std::sync::Mutex<Vec<u64>>,
    notified: std::sync::Mutex<Vec<u64>>,
    status_asked: std::sync::Mutex<Vec<String>>,
}

impl LaunchGate for RecordingGate {
    fn applies(&self, agent: &hangar_lib::agent_catalog::Agent) -> bool {
        agent.id() != "plain"
    }

    fn prepare(
        &self,
        session: u64,
        agent: &hangar_lib::agent_catalog::Agent,
        _program: &std::path::Path,
        _args: &[String],
        _version: Option<&str>,
        _cwd: &std::path::Path,
    ) -> GatePlan {
        self.prepared.lock().unwrap().push(session);
        match agent.id() {
            "gated" | "own-settings" | "repo-settings" => GatePlan::Launch(GateLaunch {
                prepend: Vec::new(),
                args: vec!["gate-arg-marker".into()],
                env: vec![(
                    hangar_lib::gate::TOKEN_ENV.into(),
                    Zeroizing::new("gate-token-marker".into()),
                )],
                status_line: false,
            }),
            "ungated" => GatePlan::Unavailable(GateStatus::Launcher),
            // Options before the user's arguments, like Codex's hook layer and Copilot's plugin
            // folder: `<program> <prepend> <profile args> <args>`.
            "prepended" => GatePlan::Launch(GateLaunch {
                prepend: if cfg!(windows) {
                    vec!["/d".into(), "/c".into(), "echo".into(), "BEFORE".into()]
                } else {
                    vec!["-c".into(), "echo BEFORE \"$@\"".into(), "sh".into()]
                },
                args: vec!["AFTER".into()],
                env: Vec::new(),
                status_line: false,
            }),
            _ => GatePlan::Skip,
        }
    }

    fn notify(
        &self,
        session: u64,
        agent: &hangar_lib::agent_catalog::Agent,
        _program: &std::path::Path,
        _version: Option<&str>,
    ) -> Option<GateLaunch> {
        self.notified.lock().unwrap().push(session);
        (agent.id() == "noticed").then(|| GateLaunch {
            prepend: Vec::new(),
            args: Vec::new(),
            env: vec![(
                hangar_lib::gate::NOTIFY_TOKEN_ENV.into(),
                Zeroizing::new("notice-token-marker".into()),
            )],
            status_line: false,
        })
    }

    fn status_only(
        &self,
        agent: &hangar_lib::agent_catalog::Agent,
        _program: &std::path::Path,
        _args: &[String],
    ) -> Option<GateLaunch> {
        self.status_asked
            .lock()
            .unwrap()
            .push(agent.id().to_owned());
        (agent.id() == "status-only").then(|| GateLaunch {
            prepend: Vec::new(),
            args: vec!["status-arg-marker".into()],
            env: Vec::new(),
            status_line: true,
        })
    }

    fn repo_status(
        &self,
        _session: u64,
        agent: &hangar_lib::agent_catalog::Agent,
        _cwd: &std::path::Path,
        _args: &[String],
    ) -> Option<GateStatus> {
        match agent.id() {
            "repo-settings" => Some(GateStatus::RepoSettings),
            "repo-hooks" => Some(GateStatus::RepoHooks),
            _ => None,
        }
    }

    fn ended(&self, session: u64) {
        self.ended.lock().unwrap().push(session);
    }
}

/// The working folder's own settings: hooks that may be switched off still go in but the
/// session never shows the gate as active; a folder with Codex hooks of its own gets none.
#[test]
fn the_folders_own_settings_keep_the_gate_from_showing_as_active() {
    let manager = SessionManager::new(
        vec![gate_probe("repo-settings"), gate_probe("repo-hooks")],
        vec![
            hooked_program("repo-settings"),
            hooked_program("repo-hooks"),
        ],
        common::home(),
    );
    let gate = Arc::new(RecordingGate::default());
    manager.set_launch_gate(gate.clone());

    let (limited, rx) = start_team(&manager, "repo-settings", false);
    assert_eq!(limited.gate, GateStatus::RepoSettings);
    let (output, _) = collect_until_exit(&manager, limited.id, &rx);
    assert!(output.contains("TOKEN=gate-token-marker"), "{output:?}");

    let (own, rx) = start_team(&manager, "repo-hooks", false);
    assert_eq!(own.gate, GateStatus::RepoHooks);
    let (output, _) = collect_until_exit(&manager, own.id, &rx);
    assert!(!output.contains("gate-arg-marker"), "{output:?}");
    assert!(!gate.prepared.lock().unwrap().contains(&own.id));
}

#[test]
fn the_gate_can_put_options_before_the_profiles_arguments() {
    let command = if cfg!(windows) { "cmd" } else { "sh" };
    let manager = SessionManager::new(
        vec![profile("prepended", command, &["PROFILE"])],
        vec![hooked_program("prepended")],
        common::home(),
    );
    manager.set_launch_gate(Arc::new(RecordingGate::default()));
    let (info, rx) = start_team(&manager, "prepended", false);
    assert_eq!(info.gate, GateStatus::Active);
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("BEFORE PROFILE AFTER"), "{output:?}");
}

/// Prints the gate's token and every argument after its own.
fn gate_probe(id: &str) -> Profile {
    let mut probe = if cfg!(windows) {
        profile(
            id,
            "cmd",
            &["/d", "/c", "echo", "TOKEN=%HANGAR_HOOK_TOKEN%", "ARGS="],
        )
    } else {
        profile(
            id,
            "sh",
            &[
                "-c",
                "echo TOKEN=${HANGAR_HOOK_TOKEN:-none} ARGS=$0",
                "none",
            ],
        )
    };
    // A profile cannot replace the gate's token.
    probe
        .env
        .insert("HANGAR_HOOK_TOKEN".into(), "profile-value".into());
    probe
}

#[test]
fn the_gate_adds_arguments_and_token_and_hears_of_every_end() {
    let gated = gate_probe("gated");
    let mut gated_unix = gated.clone();
    if cfg!(unix) {
        // `sh -c script $0`: the gate's argument replaces the placeholder `$0`.
        gated_unix.args.pop();
    }
    let manager = SessionManager::new(
        vec![gated_unix, gate_probe("plain"), gate_probe("ungated")],
        vec![
            hooked_program("gated"),
            hooked_program("plain"),
            hooked_program("ungated"),
        ],
        common::home(),
    );
    let gate = Arc::new(RecordingGate::default());
    manager.set_launch_gate(gate.clone());

    let (info, rx) = start_team(&manager, "gated", false);
    // The session tells the window that the gate watches it.
    assert_eq!(info.gate, GateStatus::Active);
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("TOKEN=gate-token-marker"), "{output:?}");
    assert!(output.contains("gate-arg-marker"), "{output:?}");
    wait_for_status(&manager, info.id, Status::Exited);
    assert!(gate.ended.lock().unwrap().contains(&info.id));

    // A restart asks the gate again.
    let (tx, rx) = channel();
    manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    collect_until_exit(&manager, info.id, &rx);
    assert_eq!(
        gate.prepared
            .lock()
            .unwrap()
            .iter()
            .filter(|id| **id == info.id)
            .count(),
        2
    );

    // Without the gate's answer, the profile's own variable stays.
    let (plain, rx) = start_team(&manager, "plain", false);
    assert_eq!(plain.gate, GateStatus::None);
    let (output, _) = collect_until_exit(&manager, plain.id, &rx);
    assert!(output.contains("TOKEN=profile-value"), "{output:?}");
    assert!(!output.contains("gate-arg-marker"), "{output:?}");

    // A program that could take the gate but does not get it says why.
    let (ungated, rx) = start_team(&manager, "ungated", false);
    assert_eq!(ungated.gate, GateStatus::Launcher);
    collect_until_exit(&manager, ungated.id, &rx);

    // Closing tells the gate as well.
    manager.close(plain.id).unwrap();
    assert!(gate.ended.lock().unwrap().contains(&plain.id));
}

#[test]
fn a_team_session_needs_a_program_with_a_hook_format() {
    // No catalog entry: the profile's program takes no hooks Hangar can write.
    let manager = SessionManager::new(vec![gate_probe("no-hooks")], Vec::new(), common::home());
    let team = manager.create_resuming(
        "no-hooks",
        None,
        SIZE,
        false,
        None,
        SessionMode::Team,
        |_| {},
    );
    assert!(
        matches!(team, Err(ManagerError::NoTeamSessions(_))),
        "{team:?}"
    );
    // Nothing was started or registered for it.
    assert!(manager.list().is_empty());
    // As a private session it starts.
    let (tx, rx) = channel();
    let private = manager
        .create("no-hooks", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(private.mode, SessionMode::Private);
    collect_until_exit(&manager, private.id, &rx);
}

#[test]
fn a_team_session_refuses_a_profile_with_a_folder_of_its_own() {
    let fixed = common::home();
    let worktree = std::env::current_dir().unwrap();
    assert_ne!(fixed, worktree);
    let mut probe = gate_probe("fixed");
    probe.cwd = Some(fixed.clone());
    let manager = SessionManager::new(vec![probe], vec![hooked_program("fixed")], common::home());
    // The profile's folder would win over the team session's worktree.
    for cwd in [Some(worktree), None] {
        let team = manager.create_resuming(
            "fixed",
            cwd.clone(),
            SIZE,
            false,
            None,
            SessionMode::Team,
            |_| {},
        );
        assert!(
            matches!(team, Err(ManagerError::TeamFolderFixed(_))),
            "{cwd:?}: {team:?}"
        );
    }
    assert!(manager.list().is_empty());
    // Started in exactly the profile's folder, nothing is bypassed.
    let (tx, rx) = channel();
    let same = manager
        .create_resuming(
            "fixed",
            Some(fixed),
            SIZE,
            false,
            None,
            SessionMode::Team,
            move |e| tx.send(e).unwrap_or(()),
        )
        .unwrap();
    assert_eq!(same.mode, SessionMode::Team);
    collect_until_exit(&manager, same.id, &rx);
}

#[test]
fn a_private_session_never_gets_the_gate_not_even_after_a_restart() {
    let manager = SessionManager::new(vec![gate_probe("gated")], Vec::new(), common::home());
    let gate = Arc::new(RecordingGate::default());
    manager.set_launch_gate(gate.clone());

    let (tx, rx) = channel();
    let info = manager
        .create("gated", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(info.mode, SessionMode::Private);
    assert_eq!(info.gate, GateStatus::None);
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    // Neither argument nor token: the profile's own variable stays.
    assert!(output.contains("TOKEN=profile-value"), "{output:?}");
    assert!(!output.contains("gate-arg-marker"), "{output:?}");
    wait_for_status(&manager, info.id, Status::Exited);

    let (tx, rx) = channel();
    let restarted = manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(restarted.mode, SessionMode::Private);
    assert_eq!(restarted.gate, GateStatus::None);
    collect_until_exit(&manager, info.id, &rx);
    // The gate was never asked for this session.
    assert!(!gate.prepared.lock().unwrap().contains(&info.id));
}

/// A private agent session gets the report-only notice hooks (ADR 0016) at every start, never the
/// gate: its status stays "none" and the gate's own token never reaches it.
#[test]
fn a_private_session_gets_the_notice_hooks_but_never_the_gate() {
    let probe = if cfg!(windows) {
        profile(
            "noticed",
            "cmd",
            &[
                "/d",
                "/c",
                "echo",
                "NOTICE=%HANGAR_NOTIFY_TOKEN%",
                "GATE=%HANGAR_HOOK_TOKEN%",
            ],
        )
    } else {
        profile(
            "noticed",
            "sh",
            &[
                "-c",
                "echo NOTICE=${HANGAR_NOTIFY_TOKEN:-none} GATE=${HANGAR_HOOK_TOKEN:-none}",
            ],
        )
    };
    let manager = SessionManager::new(vec![probe], Vec::new(), common::home());
    let gate = Arc::new(RecordingGate::default());
    manager.set_launch_gate(gate.clone());
    let (tx, rx) = channel();
    let info = manager
        .create("noticed", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(info.mode, SessionMode::Private);
    assert_eq!(info.gate, GateStatus::None);
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("NOTICE=notice-token-marker"), "{output:?}");
    assert!(!output.contains("gate-token-marker"), "{output:?}");
    wait_for_status(&manager, info.id, Status::Exited);
    let (tx, rx) = channel();
    manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    collect_until_exit(&manager, info.id, &rx);
    assert_eq!(gate.notified.lock().unwrap().as_slice(), [info.id, info.id]);
    assert!(!gate.prepared.lock().unwrap().contains(&info.id));
}

/// An agent start that gets neither the gate nor the notice hooks gets Hangar's status line alone
/// (ADR 0023), and the session says so; one with the notice hooks is never asked, since the
/// status line rides along with them.
#[test]
fn a_start_without_hooks_gets_the_status_line_alone() {
    let probe = if cfg!(windows) {
        profile("status-only", "cmd", &["/d", "/c", "echo"])
    } else {
        profile("status-only", "sh", &["-c", "echo \"$@\"", "sh"])
    };
    let noticed = if cfg!(windows) {
        profile("noticed", "cmd", &["/d", "/c", "echo", "NOTICED"])
    } else {
        profile("noticed", "sh", &["-c", "echo NOTICED"])
    };
    let manager = SessionManager::new(vec![probe, noticed], Vec::new(), common::home());
    let gate = Arc::new(RecordingGate::default());
    manager.set_launch_gate(gate.clone());
    let (tx, rx) = channel();
    let info = manager
        .create("status-only", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("status-arg-marker"), "{output:?}");
    let listed = manager
        .list()
        .into_iter()
        .find(|i| i.id == info.id)
        .unwrap();
    assert!(listed.status_line);
    let (tx, rx) = channel();
    let other = manager
        .create("noticed", None, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    collect_until_exit(&manager, other.id, &rx);
    assert!(!other.status_line);
    assert_eq!(
        gate.status_asked.lock().unwrap().as_slice(),
        ["status-only"]
    );
}

/// A catalog entry for the probe's program that takes Claude Code's hook format, so a user
/// profile with the same id and program inherits it.
fn hooked_program(id: &str) -> CatalogAgent {
    let command = if cfg!(windows) { "cmd" } else { "sh" };
    let toml = format!(
        "[[agent]]
id = {id:?}
name = {id:?}
commands = [{command:?}]
capabilities = {{ pre_edit_block = true, per_session_config = true, hook_format = \"claude_settings\", measured = true }}
"
    );
    agent_catalog::parse(&toml).unwrap().remove(0)
}

/// Answers every version query with one fixed version.
struct FixedVersion(Option<&'static str>);

impl VersionSource for FixedVersion {
    fn versions(
        &self,
        installed: &[(hangar_lib::agent_catalog::Agent, std::path::PathBuf)],
    ) -> std::collections::HashMap<String, Option<String>> {
        installed
            .iter()
            .map(|(agent, _)| (agent.id().to_owned(), self.0.map(str::to_owned)))
            .collect()
    }
}

#[test]
fn a_program_below_the_gates_floor_is_not_offered_for_team_sessions() {
    let mut floored = hooked_program("floored");
    floored.capabilities.min_version = agent_catalog::MinVersion::parse("2.0.0");
    let command = if cfg!(windows) { "cmd" } else { "sh" };
    let manager = SessionManager::new(
        vec![profile("floored", command, &[])],
        vec![floored],
        common::home(),
    );
    let team_capable = |manager: &SessionManager| {
        manager
            .profiles()
            .into_iter()
            .find(|p| p.id == "floored")
            .unwrap()
            .team_capable
    };
    // No version known (no source yet, or the query found none): not offered, and refused.
    assert!(!team_capable(&manager));
    manager.set_version_source(Arc::new(FixedVersion(None)));
    assert!(!team_capable(&manager));
    let team = manager.create_resuming(
        "floored",
        None,
        SIZE,
        false,
        None,
        SessionMode::Team,
        |_| {},
    );
    assert!(
        matches!(team, Err(ManagerError::NoTeamSessions(_))),
        "{team:?}"
    );
    manager.set_version_source(Arc::new(FixedVersion(Some("1.9.9"))));
    assert!(!team_capable(&manager));
    manager.set_version_source(Arc::new(FixedVersion(Some("2.0.0"))));
    assert!(team_capable(&manager));
    assert!(manager.list().is_empty());
}

#[test]
fn a_profile_with_its_own_settings_gets_no_second_one() {
    // Both spellings Claude Code accepts; the probe prints every argument after its own.
    let spaced = with_args(gate_probe("own-settings"), &["--settings", "user.json"]);
    let joined = {
        let mut probe = with_args(gate_probe("own-settings"), &["--settings=user.json"]);
        probe.id = "own-settings-joined".into();
        probe
    };
    let manager = SessionManager::new(
        vec![spaced, joined],
        vec![
            hooked_program("own-settings"),
            hooked_program("own-settings-joined"),
        ],
        common::home(),
    );
    let gate = Arc::new(RecordingGate::default());
    manager.set_launch_gate(gate.clone());

    for id in ["own-settings", "own-settings-joined"] {
        let (info, rx) = start_team(&manager, id, false);
        assert_eq!(info.gate, GateStatus::ProfileSettings, "{id}");
        let (output, _) = collect_until_exit(&manager, info.id, &rx);
        // Neither the gate's argument nor its token reach the child; the profile's value stays.
        assert!(!output.contains("gate-arg-marker"), "{id}: {output:?}");
        assert!(output.contains("TOKEN=profile-value"), "{id}: {output:?}");
        assert!(output.contains("user.json"), "{id}: {output:?}");
        // Nothing was registered for this session.
        assert!(!gate.prepared.lock().unwrap().contains(&info.id), "{id}");
    }
}

/// Appends `extra` to the probe's arguments so the probe prints them (on Unix `sh -c` takes the
/// first one as `$0`, so the placeholder goes).
fn with_args(mut probe: Profile, extra: &[&str]) -> Profile {
    if cfg!(unix) {
        probe.args.pop();
        let script = probe.args.pop().unwrap_or_default();
        probe.args.push(script.replace("ARGS=$0", "ARGS=\"$0 $*\""));
    }
    probe.args.extend(extra.iter().map(|arg| (*arg).to_owned()));
    probe
}

// --- First prompt of a fresh worktree session (instructions.rs) ---

/// Prints every argument after its own, like an agent CLI that takes a positional prompt.
fn prompt_probe(id: &str) -> CatalogAgent {
    let (command, args, resume): (&str, &[&str], &[&str]) = if cfg!(windows) {
        (
            "cmd",
            &["/d", "/c", "echo", "ARGS="],
            &["/d", "/c", "echo", "RESUMED"],
        )
    } else {
        (
            "sh",
            &["-c", "echo ARGS=\"$*\"", "none"],
            &["-c", "echo RESUMED", "none"],
        )
    };
    let toml = format!(
        "[[agent]]
id = {id:?}
name = {id:?}
commands = [{command:?}]
args = {args:?}
resume_args = {resume:?}
prompt_args = [\"{{prompt}}\"]
agent_args = [\"--agent\", \"{{agent}}\"]
"
    );
    agent_catalog::parse(&toml).unwrap().remove(0)
}

fn start_requested(
    manager: &SessionManager,
    profile_id: &str,
    resume: bool,
    request: StartRequest,
) -> (SessionInfo, Receiver<SessionEvent>) {
    let (tx, rx) = channel();
    let info = manager
        .create_requested(
            profile_id,
            None,
            SIZE,
            resume,
            None,
            SessionMode::Private,
            request,
            move |e| tx.send(e).unwrap_or(()),
        )
        .unwrap();
    (info, rx)
}

#[test]
fn only_a_fresh_worktree_start_gets_the_first_prompt() {
    let manager = SessionManager::new(Vec::new(), vec![prompt_probe("prompted")], common::home());
    let worktree = StartRequest {
        prompt: Some(StartPrompt::Worktree),
        ..StartRequest::default()
    };
    let marker = "Run git fetch";

    let (info, rx) = start_requested(&manager, "prompted", false, worktree.clone());
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains(marker), "{output:?}");

    // A restart continues in the same worktree: it is not asked again.
    wait_for_status(&manager, info.id, Status::Exited);
    let (tx, rx) = channel();
    manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("ARGS="), "{output:?}");
    assert!(!output.contains(marker), "{output:?}");

    // A session outside a fresh worktree, and a resumed one, never get it.
    let (info, rx) = start_requested(&manager, "prompted", false, StartRequest::default());
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("ARGS="), "{output:?}");
    assert!(!output.contains(marker), "{output:?}");
    let (info, rx) = start_requested(&manager, "prompted", true, worktree);
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("RESUMED"), "{output:?}");
    assert!(!output.contains(marker), "{output:?}");
}

// --- Starting as a sub-agent definition (agent_defs.rs, `agent_args`) ---

#[test]
fn a_sub_agent_session_keeps_its_agent_across_a_restart() {
    let manager = SessionManager::new(Vec::new(), vec![prompt_probe("prompted")], common::home());
    let request = StartRequest {
        sub_agent: Some("backend".into()),
        ..StartRequest::default()
    };
    let (info, rx) = start_requested(&manager, "prompted", false, request);
    assert_eq!(info.sub_agent.as_deref(), Some("backend"));
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("--agent backend"), "{output:?}");

    wait_for_status(&manager, info.id, Status::Exited);
    let (tx, rx) = channel();
    let restarted = manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(restarted.sub_agent.as_deref(), Some("backend"));
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("--agent backend"), "{output:?}");

    // Only a checked name, and only for programs that take one.
    let refuse = |profile: &str, name: &str| {
        manager.create_requested(
            profile,
            None,
            SIZE,
            false,
            None,
            SessionMode::Private,
            StartRequest {
                sub_agent: Some(name.to_owned()),
                ..StartRequest::default()
            },
            |_| {},
        )
    };
    assert!(matches!(
        refuse("prompted", "a & b"),
        Err(ManagerError::InvalidSubAgent(_))
    ));
    let plain = SessionManager::new(
        vec![profile(
            "plain",
            if cfg!(windows) { "cmd" } else { "sh" },
            &[],
        )],
        Vec::new(),
        common::home(),
    );
    let refused = plain.create_requested(
        "plain",
        None,
        SIZE,
        false,
        None,
        SessionMode::Private,
        StartRequest {
            sub_agent: Some("backend".into()),
            ..StartRequest::default()
        },
        |_| {},
    );
    assert!(matches!(refused, Err(ManagerError::NoSubAgentStart(_))));
}

// --- Model choice per start (ADR 0022, start_model.rs) ---

fn model_profile() -> Profile {
    let (command, args): (&str, &[&str]) = if cfg!(windows) {
        (
            "cmd",
            &[
                "/d",
                "/c",
                "echo",
                "MODEL=[%M_URL%][%M_KEY%][%M_PROFILE%]",
                "ARGS=",
            ],
        )
    } else {
        (
            "sh",
            &[
                "-c",
                "echo \"MODEL=[$M_URL][$M_KEY][$M_PROFILE]\" ARGS=\"$*\"",
                "none",
            ],
        )
    };
    let mut p = profile("modeled", command, args);
    p.env = [("M_PROFILE".to_owned(), "profile".to_owned())].into();
    p.secret_env = vec!["M_KEY".into()];
    p.models = Some(vec![ModelOption {
        id: "opus".into(),
        label: "Opus".into(),
        efforts: vec!["low".into(), "high".into()],
        default_effort: None,
    }]);
    p.model_args = Some(vec!["--model".into(), "{model}".into()]);
    p.effort_args = Some(vec!["--effort".into(), "{effort}".into()]);
    p.local = Some(LocalSpecs {
        ollama: Some(LocalLaunch {
            args: vec!["--local".into(), "ollama_chat/{model}".into()],
            env: [
                ("M_URL".to_owned(), "{base}".to_owned()),
                ("M_KEY".to_owned(), "local".to_owned()),
                ("M_PROFILE".to_owned(), "local".to_owned()),
            ]
            .into(),
            adapter: None,
            note: None,
        }),
        lmstudio: None,
        llamaapp: None,
        strata: None,
        unsloth: None,
        magnitude: None,
    });
    p
}

#[test]
fn a_chosen_model_reaches_the_program_and_survives_a_restart() {
    let store = Arc::new(MemoryStore::default());
    let manager = SessionManager::new(vec![model_profile()], Vec::new(), common::home())
        .with_secret_store(store.clone());
    let pick = |source, id: &str| StartRequest {
        model: Some(StartModel {
            source,
            id: id.into(),
            effort: None,
        }),
        ..StartRequest::default()
    };

    // A vendor model: its arguments after the start arguments, no variables.
    let (info, rx) = start_requested(
        &manager,
        "modeled",
        false,
        pick(ModelSource::Provider, "opus"),
    );
    assert_eq!(
        info.model,
        Some(StartModel {
            source: ModelSource::Provider,
            id: "opus".into(),
            effort: None
        })
    );
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("--model opus"), "{output:?}");

    // A local model: the server's variables win over the profile's and over a secret of the
    // same name, so a real key never goes to the local port.
    let (info, rx) = start_requested(
        &manager,
        "modeled",
        false,
        pick(ModelSource::Ollama, "qwen3:8b"),
    );
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(
        output.contains("MODEL=[http://127.0.0.1:11434][local][local]"),
        "{output:?}"
    );
    assert!(
        output.contains("--local ollama_chat/qwen3:8b"),
        "{output:?}"
    );
    secrets::set(store.as_ref(), "modeled", "M_KEY", SECRET_VALUE).unwrap();
    wait_for_status(&manager, info.id, Status::Exited);
    let (tx, rx) = channel();
    let restarted = manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(
        restarted.model.as_ref().map(|m| m.id.as_str()),
        Some("qwen3:8b")
    );
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(
        output.contains("MODEL=[http://127.0.0.1:11434][local][local]"),
        "{output:?}"
    );
    assert!(!output.contains(SECRET_VALUE), "{output:?}");
    assert!(output.contains("ollama_chat/qwen3:8b"), "{output:?}");

    // Refused before anything starts: unknown vendor model, bad id, no LM Studio entry.
    for request in [
        pick(ModelSource::Provider, "sonnet"),
        pick(ModelSource::Provider, "--dangerous"),
        pick(ModelSource::Lmstudio, "qwen3:8b"),
    ] {
        let refused = manager.create_requested(
            "modeled",
            None,
            SIZE,
            false,
            None,
            SessionMode::Private,
            request,
            |_| {},
        );
        assert!(matches!(refused, Err(ManagerError::Model(_))));
    }
}

#[test]
fn a_restore_whose_stored_model_is_gone_starts_without_it() {
    let manager = SessionManager::new(vec![model_profile()], Vec::new(), common::home());
    let request = |source, id: &str| StartRequest {
        model: Some(StartModel {
            source,
            id: id.into(),
            effort: None,
        }),
        ..StartRequest::default()
    };
    // `resume`: a restore, a restart of a placeholder or a reopened recent session.
    let (info, rx) = start_requested(
        &manager,
        "modeled",
        true,
        request(ModelSource::Provider, "sonnet"),
    );
    assert_eq!(info.model, None);
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(!output.contains("--model"), "{output:?}");
    assert!(!output.contains("--local"), "{output:?}");

    // A local model that no longer fits is not swapped for the program's own: that would move
    // the conversation from the user's machine to the vendor unasked.
    let refused = manager.create_requested(
        "modeled",
        None,
        SIZE,
        true,
        None,
        SessionMode::Private,
        request(ModelSource::Lmstudio, "qwen3:8b"),
        |_| {},
    );
    assert!(matches!(refused, Err(ManagerError::Model(_))));
}

#[test]
fn a_local_model_starts_and_restores_at_the_address_in_settings() {
    let book = Arc::new(hangar_lib::local_address::LocalAddressBook::default());
    let manager = SessionManager::new(vec![model_profile()], Vec::new(), common::home())
        .with_local_addresses(Arc::clone(&book));
    let request = || StartRequest {
        model: Some(StartModel {
            source: ModelSource::Ollama,
            id: "qwen3:8b".into(),
            effort: None,
        }),
        ..StartRequest::default()
    };
    // Set after the manager exists: a change applies to the next start without a restart.
    book.set(
        hangar_lib::start_model::LocalServer::Ollama,
        Some("HTTP://GPU-Box.example:11434/"),
    )
    .unwrap();
    for resume in [false, true] {
        let (info, rx) = start_requested(&manager, "modeled", resume, request());
        assert_eq!(info.model.as_ref().map(|m| m.id.as_str()), Some("qwen3:8b"));
        let (output, _) = collect_until_exit(&manager, info.id, &rx);
        assert!(
            output.contains("MODEL=[http://gpu-box.example:11434][local][local]"),
            "{output:?}"
        );
    }
}

/// Magnitude answers a model name it does not know with another model. So every process start asks
/// it first: a new one, a restore and a restart of a session whose model was removed meanwhile.
#[test]
fn a_magnitude_model_that_is_gone_starts_nothing() {
    use std::io::{Read as _, Write as _};
    use std::sync::atomic::{AtomicBool, Ordering};

    const ID: &str = "hf:a/b/c.gguf";
    let listed = Arc::new(AtomicBool::new(true));
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let answers = Arc::clone(&listed);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let mut buffer = [0u8; 4096];
            let read = stream.read(&mut buffer).unwrap_or(0);
            let body = if buffer[..read].starts_with(b"GET /health ") {
                r#"{"service":"magnitude-acn"}"#.to_owned()
            } else if answers.load(Ordering::SeqCst) {
                format!(r#"{{"data":[{{"id":"{ID}"}}]}}"#)
            } else {
                r#"{"data":[{"id":"hf:a/b/other.gguf"}]}"#.to_owned()
            };
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    let mut modeled = model_profile();
    let local = modeled.local.as_mut().unwrap();
    local.magnitude = local.ollama.clone();
    let book = Arc::new(hangar_lib::local_address::LocalAddressBook::default());
    book.set(hangar_lib::start_model::LocalServer::Magnitude, Some(&base))
        .unwrap();
    let manager =
        SessionManager::new(vec![modeled], Vec::new(), common::home()).with_local_addresses(book);
    let request = || StartRequest {
        model: Some(StartModel {
            source: ModelSource::Magnitude,
            id: ID.into(),
            effort: None,
        }),
        ..StartRequest::default()
    };
    let (info, rx) = start_requested(&manager, "modeled", false, request());
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains(&format!("ollama_chat/{ID}")), "{output:?}");
    wait_for_status(&manager, info.id, Status::Exited);

    listed.store(false, Ordering::SeqCst);
    let gone = |error: Option<ManagerError>| {
        assert!(matches!(
            error,
            Some(ManagerError::Model(
                hangar_lib::start_model::ModelError::NotListed { .. }
            ))
        ));
    };
    gone(manager.restart(info.id, SIZE, |_| {}).err());
    for resume in [false, true] {
        let refused = manager.create_requested(
            "modeled",
            None,
            SIZE,
            resume,
            None,
            SessionMode::Private,
            request(),
            |_| {},
        );
        gone(refused.err());
    }
}

fn pick_effort(effort: &str) -> StartRequest {
    StartRequest {
        model: Some(StartModel {
            source: ModelSource::Provider,
            id: "opus".into(),
            effort: Some(effort.into()),
        }),
        ..StartRequest::default()
    }
}

#[test]
fn a_chosen_effort_follows_the_model_and_survives_a_restart() {
    let manager = SessionManager::new(vec![model_profile()], Vec::new(), common::home());
    let (info, rx) = start_requested(&manager, "modeled", false, pick_effort("high"));
    assert_eq!(
        info.model.as_ref().and_then(|m| m.effort.as_deref()),
        Some("high")
    );
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("--model opus --effort high"), "{output:?}");
    wait_for_status(&manager, info.id, Status::Exited);
    let (tx, rx) = channel();
    let restarted = manager
        .restart(info.id, SIZE, move |e| tx.send(e).unwrap_or(()))
        .unwrap();
    assert_eq!(
        restarted.model.as_ref().and_then(|m| m.effort.as_deref()),
        Some("high")
    );
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("--model opus --effort high"), "{output:?}");

    // A new start with an effort the model does not list, or a bad one, is refused.
    for effort in ["max", "&x"] {
        let refused = manager.create_requested(
            "modeled",
            None,
            SIZE,
            false,
            None,
            SessionMode::Private,
            pick_effort(effort),
            |_| {},
        );
        assert!(matches!(refused, Err(ManagerError::Model(_))), "{effort}");
    }
}

#[test]
fn a_restore_whose_stored_effort_is_gone_keeps_the_model() {
    let manager = SessionManager::new(vec![model_profile()], Vec::new(), common::home());
    let (info, rx) = start_requested(&manager, "modeled", true, pick_effort("max"));
    assert_eq!(
        info.model,
        Some(StartModel {
            source: ModelSource::Provider,
            id: "opus".into(),
            effort: None,
        })
    );
    let (output, _) = collect_until_exit(&manager, info.id, &rx);
    assert!(output.contains("--model opus"), "{output:?}");
    assert!(!output.contains("--effort"), "{output:?}");
}
