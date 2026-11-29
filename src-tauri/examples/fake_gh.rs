//! Stands in for the GitHub CLI `gh` in Hangar's tests (`src-tauri/src/github.rs`); never shipped
//! and never run by the app. `cargo test` builds it next to the test binary.
//!
//! Each call appends one JSON line to the file `FAKE_GH_LOG` names: its arguments, its working
//! folder, the variables Hangar sets or removes for gh, and the text of a `--body-file=<path>`
//! as it was while gh ran. Then it prints the file `FAKE_GH_STDOUT` names, writes
//! `FAKE_GH_STDERR` to stderr, waits `FAKE_GH_SLEEP_MS` and ends with `FAKE_GH_EXIT` (0 without).

use std::io::Write;
use std::process::ExitCode;
use std::time::Duration;

/// The variables the log records; a missing one is `null`.
const WATCHED: [&str; 7] = [
    "GH_PROMPT_DISABLED",
    "GH_NO_UPDATE_NOTIFIER",
    "GH_SPINNER_DISABLED",
    "NO_COLOR",
    "GH_HOST",
    "GH_REPO",
    "GH_FORCE_TTY",
];

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let env: serde_json::Map<String, serde_json::Value> = WATCHED
        .iter()
        .map(|name| {
            let value =
                std::env::var(name).map_or(serde_json::Value::Null, serde_json::Value::from);
            ((*name).to_owned(), value)
        })
        .collect();
    let body_file = args
        .iter()
        .find_map(|arg| arg.strip_prefix("--body-file="))
        .and_then(|path| std::fs::read_to_string(path).ok());
    let cwd = std::env::current_dir()
        .map(|dir| dir.to_string_lossy().into_owned())
        .unwrap_or_default();
    let line = serde_json::json!({
        "args": args,
        "cwd": cwd,
        "env": env,
        "bodyFile": body_file,
    });
    if let Some(log) = std::env::var_os("FAKE_GH_LOG") {
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(log)
        {
            let _ = writeln!(file, "{line}");
        }
    }
    if let Some(answer) = std::env::var_os("FAKE_GH_STDOUT") {
        if let Ok(text) = std::fs::read(answer) {
            let _ = std::io::stdout().write_all(&text);
        }
    }
    if let Ok(text) = std::env::var("FAKE_GH_STDERR") {
        let _ = std::io::stderr().write_all(text.as_bytes());
    }
    if let Some(ms) = std::env::var("FAKE_GH_SLEEP_MS")
        .ok()
        .and_then(|ms| ms.parse().ok())
    {
        std::thread::sleep(Duration::from_millis(ms));
    }
    let code = std::env::var("FAKE_GH_EXIT")
        .ok()
        .and_then(|code| code.parse::<u8>().ok())
        .unwrap_or(0);
    ExitCode::from(code)
}
