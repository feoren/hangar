//! Whether the program of a local model server runs while its server does not answer (ADR 0022,
//! amendment 2026-12-08): "LM Studio runs, but its server is off" instead of a bare "off".
//!
//! Only process names are read, never command lines, paths or other data of a process: the
//! executable's file name (Windows), the `comm` name of `/proc` (Linux) or the name libproc gives
//! (macOS), lower case and without `.exe`. The match is on the whole name against the short lists
//! of [`app_names`], so a program that merely contains a name does not count. A list holds the
//! names the programs' own downloads use; names not read from a running program are marked in the
//! wiki ("Unverified"). Whether a name matches ([`is_running`]) is pure and tested with fixtures;
//! only [`running_names`] touches the system.
//!
//! The one thing Hangar may start for a server is LM Studio's own command line tool: `lms server
//! start` ([`start_lmstudio_server`]), an argv without a shell, only where `lms` sits in its
//! documented place (`~/.lmstudio/bin`).

use std::io;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::start_model::LocalServer;

/// How long `lms server start` gets before it is ended.
pub const START_LIMIT: Duration = Duration::from_secs(20);

/// The process names of a server's program, lower case, without `.exe`. A name read from a
/// program's own download is marked with `+` in the wiki; the others follow the vendor's naming.
pub fn app_names(server: LocalServer) -> &'static [&'static str] {
    match server {
        // `Ollama app.exe` is the tray app that starts `ollama serve`; Linux and macOS name the
        // server process `ollama`.
        LocalServer::Ollama => &["ollama app", "ollama"],
        LocalServer::Lmstudio => &["lm studio", "lm-studio", "lmstudio"],
        LocalServer::Llamaapp => &["llama", "llama-app"],
        LocalServer::Strata => &["strata-desktop", "strata"],
        // The desktop app's binary (its cargo package is `unsloth-studio`) and the `unsloth`
        // command of Studio; Linux cuts a name at 15 characters, both fit.
        LocalServer::Unsloth => &["unsloth-studio", "unsloth"],
        // The service (desktop app and command line alike) and the desktop app; Linux cuts both
        // names at 15 characters.
        LocalServer::Magnitude => &[
            "magnitude-service",
            "magnitude-servi",
            "magnitude",
            "magnitude-deskt",
        ],
    }
}

/// A process name as compared: lower case, without a trailing `.exe` or `.app`.
pub fn normalize(name: &str) -> String {
    let lower = name.trim().to_lowercase();
    lower
        .strip_suffix(".exe")
        .or_else(|| lower.strip_suffix(".app"))
        .unwrap_or(&lower)
        .to_owned()
}

/// Whether one of `names` (as [`running_names`] gives them) is a process of the server's program.
pub fn is_running(server: LocalServer, names: &[String]) -> bool {
    let wanted = app_names(server);
    names.iter().any(|name| wanted.contains(&name.as_str()))
}

/// The names of all running processes, normalized; empty when the system cannot be asked.
pub fn running_names() -> Vec<String> {
    platform::names()
        .into_iter()
        .map(|name| normalize(&name))
        .filter(|name| !name.is_empty())
        .collect()
}

#[cfg(windows)]
mod platform {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    /// The executable file names of the processes of a snapshot.
    pub fn names() -> Vec<String> {
        // SAFETY: Takes a snapshot of the process list; no pointer is passed.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        // SAFETY: An all-zero PROCESSENTRY32W is a valid value of the plain struct.
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = u32::try_from(std::mem::size_of::<PROCESSENTRY32W>()).unwrap_or(0);
        let mut names = Vec::new();
        // SAFETY: `snapshot` is a valid snapshot handle and `entry` a live struct with its size
        // set, as both calls require.
        let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
        while more {
            let end = entry
                .szExeFile
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(entry.szExeFile.len());
            names.push(String::from_utf16_lossy(&entry.szExeFile[..end]));
            // SAFETY: Same handle and struct as above.
            more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
        }
        // SAFETY: `snapshot` is a handle this function opened and closes once.
        unsafe { CloseHandle(snapshot) };
        names
    }
}

#[cfg(target_os = "linux")]
mod platform {
    /// The `comm` name of every process of `/proc`; one that ends meanwhile is left out.
    pub fn names() -> Vec<String> {
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| name.bytes().all(|b| b.is_ascii_digit()))
            })
            .filter_map(|entry| std::fs::read_to_string(entry.path().join("comm")).ok())
            .map(|name| name.trim_end().to_owned())
            .collect()
    }
}

#[cfg(target_os = "macos")]
mod platform {
    /// The name libproc gives every process.
    pub fn names() -> Vec<String> {
        // SAFETY: A null buffer asks only for the number of processes.
        let estimate = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        let Ok(estimate) = usize::try_from(estimate) else {
            return Vec::new();
        };
        // Room for processes started between the two calls.
        let mut pids: Vec<libc::pid_t> = vec![0; estimate + 64];
        let Ok(bytes) = i32::try_from(pids.len() * std::mem::size_of::<libc::pid_t>()) else {
            return Vec::new();
        };
        // SAFETY: `pids` holds `bytes` writable bytes; libproc writes at most that many.
        let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
        let count = usize::try_from(count).unwrap_or(0).min(pids.len());
        pids.truncate(count);
        pids.into_iter()
            .filter(|pid| *pid > 0)
            .filter_map(|pid| {
                let mut buffer = [0u8; 256];
                // SAFETY: `buffer` has the length passed and libproc writes at most that many
                // bytes, a NUL-terminated name.
                let length = unsafe {
                    libc::proc_name(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32)
                };
                let length = usize::try_from(length).ok().filter(|length| *length > 0)?;
                Some(String::from_utf8_lossy(&buffer[..length.min(buffer.len())]).into_owned())
            })
            .collect()
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod platform {
    pub fn names() -> Vec<String> {
        Vec::new()
    }
}

/// Where LM Studio puts its command line tool: `~/.lmstudio/bin/lms` (`lms.exe` on Windows), when
/// the file is there. Only this place, never a search of `PATH`: the button starts nothing else.
pub fn lms_path() -> Option<PathBuf> {
    let name = if cfg!(windows) { "lms.exe" } else { "lms" };
    let path = dirs::home_dir()?.join(".lmstudio").join("bin").join(name);
    path.is_file().then_some(path)
}

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("The server cannot be started from here")]
    Unsupported,
    #[error("LM Studio's command line tool (lms) was not found")]
    NoTool,
    #[error("lms could not be run: {0}")]
    Spawn(#[source] io::Error),
    #[error("lms did not finish in time")]
    Timeout,
    #[error("lms reported an error")]
    Failed,
    #[error("A start is already running")]
    Busy,
}

impl serde::Serialize for StartError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // A short code for the window (`localLlm.ts`), never a path or the tool's output.
        serializer.serialize_str(match self {
            Self::Unsupported => "unsupported",
            Self::NoTool => "noTool",
            Self::Spawn(_) | Self::Failed => "failed",
            Self::Busy => "busy",
            Self::Timeout => "timeout",
        })
    }
}

/// The command of [`run_server_start`], with the environment a helper gets: without the calling
/// agent session's markers, the gate's token and an editor's variables ([`crate::child_env::scrub`]),
/// like every program Hangar starts for itself.
fn server_start_command(tool: &std::path::Path) -> std::process::Command {
    let mut command = std::process::Command::new(tool);
    command
        .args(["server", "start"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    crate::child_env::scrub(&mut command);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        // CREATE_NO_WINDOW
        command.creation_flags(0x0800_0000);
    }
    command
}

/// Runs `tool server start` (argv, no shell, no window, no input, the output dropped) and waits up
/// to `limit`; a run that does not end in time is killed. The server itself belongs to LM Studio,
/// so ending the tool does not end it.
pub fn run_server_start(tool: &std::path::Path, limit: Duration) -> Result<(), StartError> {
    let mut child = server_start_command(tool)
        .spawn()
        .map_err(StartError::Spawn)?;
    let until = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) | Err(_) => return Err(StartError::Failed),
            Ok(None) if Instant::now() >= until => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(StartError::Timeout);
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

/// Lets one start run at a time: a second call while one runs fails at once instead of waiting
/// (the tool may take up to [`START_LIMIT`], and a second `lms` would only race the first).
#[derive(Default)]
pub struct StartGate(std::sync::Mutex<()>);

impl StartGate {
    pub fn run<T>(&self, start: impl FnOnce() -> Result<T, StartError>) -> Result<T, StartError> {
        let _running = match self.0.try_lock() {
            Ok(guard) => guard,
            Err(std::sync::TryLockError::WouldBlock) => return Err(StartError::Busy),
            // The guarded value is `()`: a panic in an earlier start left nothing to repair.
            Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        };
        start()
    }
}

/// Starts LM Studio's server with `lms server start`, for the server that has this tool.
pub fn start_lmstudio_server(server: LocalServer) -> Result<(), StartError> {
    if server != LocalServer::Lmstudio {
        return Err(StartError::Unsupported);
    }
    let tool = lms_path().ok_or(StartError::NoTool)?;
    run_server_start(&tool, START_LIMIT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|name| normalize(name)).collect()
    }

    #[test]
    fn the_tool_starts_without_the_gate_token() {
        let command = server_start_command(std::path::Path::new("lms"));
        let removed: Vec<_> = command
            .get_envs()
            .filter(|(_, value)| value.is_none())
            .map(|(name, _)| name.to_string_lossy().into_owned())
            .collect();
        assert!(
            removed.contains(&crate::gate::TOKEN_ENV.to_owned()),
            "{removed:?}"
        );
    }

    #[test]
    fn names_are_compared_whole_and_without_case_or_exe() {
        assert_eq!(normalize("LM Studio.exe"), "lm studio");
        assert_eq!(normalize("Ollama app.EXE"), "ollama app");
        assert_eq!(normalize("Strata.app"), "strata");
        assert_eq!(normalize("  llama\n"), "llama");
        // Windows fixture: a process list as ToolHelp gives it.
        let windows = names(&[
            "System",
            "explorer.exe",
            "LM Studio.exe",
            "strata-desktop.exe",
            "llama.exe",
        ]);
        assert!(is_running(LocalServer::Lmstudio, &windows));
        assert!(is_running(LocalServer::Strata, &windows));
        assert!(is_running(LocalServer::Llamaapp, &windows));
        assert!(!is_running(LocalServer::Ollama, &windows));
        assert!(!is_running(LocalServer::Unsloth, &windows));
        // Linux fixture: `comm` names, the Ollama server and a Unsloth Studio command.
        let linux = names(&["systemd", "ollama", "unsloth", "python3"]);
        assert!(is_running(LocalServer::Ollama, &linux));
        assert!(is_running(LocalServer::Unsloth, &linux));
        assert!(!is_running(LocalServer::Lmstudio, &linux));
        // macOS fixture: names as libproc gives them.
        let mac = names(&["launchd", "Ollama", "LM Studio", "Unsloth"]);
        assert!(is_running(LocalServer::Ollama, &mac));
        assert!(is_running(LocalServer::Lmstudio, &mac));
        assert!(is_running(LocalServer::Unsloth, &mac));
    }

    #[test]
    fn a_name_that_only_contains_one_does_not_count() {
        let others = names(&[
            "llama-server",
            "llamafile",
            "ollama-runner-helper",
            "unsloth-cli-helper",
            "mystrata",
            "lm studio helper",
            "jupyter-lab",
        ]);
        for server in LocalServer::ALL {
            assert!(!is_running(server, &others), "{server:?}");
        }
        assert!(!is_running(LocalServer::Ollama, &[]));
    }

    #[test]
    fn every_server_has_names_in_the_form_the_match_uses() {
        for server in LocalServer::ALL {
            let list = app_names(server);
            assert!(!list.is_empty());
            assert!(
                list.iter().all(|name| *name == normalize(name)),
                "{server:?}"
            );
        }
    }

    #[test]
    fn only_lm_studio_has_a_start() {
        for server in [
            LocalServer::Ollama,
            LocalServer::Llamaapp,
            LocalServer::Strata,
            LocalServer::Unsloth,
        ] {
            assert!(matches!(
                start_lmstudio_server(server),
                Err(StartError::Unsupported)
            ));
        }
    }

    #[test]
    fn a_second_start_while_one_runs_fails_at_once() {
        let gate = StartGate::default();
        let result = gate.run(|| {
            // Asked from inside the first: the gate is taken.
            assert!(matches!(gate.run(|| Ok(())), Err(StartError::Busy)));
            Ok(7)
        });
        assert!(matches!(result, Ok(7)));
        // Free again afterwards, also after a failed start.
        assert!(matches!(
            gate.run(|| Err::<(), _>(StartError::Failed)),
            Err(StartError::Failed)
        ));
        assert!(matches!(gate.run(|| Ok(())), Ok(())));
        assert_eq!(serde_json::to_value(StartError::Busy).unwrap(), "busy");
    }

    #[test]
    fn a_missing_tool_is_an_error() {
        let missing = std::path::Path::new("tests/.tmp/no-such-lms-tool");
        assert!(matches!(
            run_server_start(missing, Duration::from_secs(1)),
            Err(StartError::Spawn(_))
        ));
    }

    #[test]
    fn the_real_process_list_holds_this_test() {
        let names = running_names();
        // The test binary itself runs, so the list is not empty on a platform that reads it.
        if cfg!(any(windows, target_os = "linux", target_os = "macos")) {
            assert!(!names.is_empty());
            assert!(names.iter().all(|name| *name == name.to_lowercase()));
        }
    }
}
