//! Session manager: owns all child processes and their PTYs.
//!
//! Each session runs four threads:
//! - Read: read from the PTY (blocking) and hand off to the batcher (bounded channel = backpressure)
//! - Batch: collect output, send it to the frontend as UTF-8, wait for acknowledgements
//! - Wait: wait for the process to exit, then close the pseudo console
//! - Input: write keyboard input in order without blocking the caller
//!
//! Resume: with `resume`, a profile starts with `resume_args` instead of `args`. If that fails
//! within [`RESUME_WINDOW`], the batch thread of the failed process (without holding the
//! session lock) restarts it once normally and hands its event receiver over.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize, Serializer};
use zeroize::Zeroizing;

use crate::agent_catalog::{merge_all, Agent, CatalogAgent, ProfileView, Source, TeamBlock};
use crate::agent_models::{self, DefProgram, ModelChoice};
use crate::agent_provision;
use crate::batch;
use crate::cli_session::{self, Plan};
use crate::install_source::{self, PlanInput, SystemProbe, UpdatePlan};
use crate::instructions::{self, StartPrompt, StartPrompts};
use crate::local_adapter::{BASE_ENV, MODEL_ENV};
use crate::lock;
use crate::no_links::{self, FolderPlace};
use crate::output::{Batcher, Flow, Utf8Carry};
use crate::proctree::{self, LimitGroup, ProcTree, TreeUsage};
use crate::profile::Profile;
use crate::secrets::{self, KeyringStore, SecretStore};
use crate::session::{
    GateStatus, SessionId, SessionInfo, SessionKind, SessionMode, Status, TransitionError,
};
use crate::start_model::{self, KeyOwner, LocalAdapter, ModelError, ModelLaunch, StartModel};
use crate::subagents;
use crate::unattended;
use crate::updates::{self, CommandError};
use crate::wsl;

/// Batching window per the architecture: 8 to 16 ms.
const BATCH_DELAY: Duration = Duration::from_millis(12);
const BATCH_MAX_BYTES: usize = 256 * 1024;
const READ_BUFFER: usize = 64 * 1024;
/// At most this many read buffers sit between PTY and batcher; beyond that reading blocks
/// and the child process is slowed down when it writes.
const CHANNEL_DEPTH: usize = 64;
/// Input messages waiting for the PTY at most; beyond that a write is answered with
/// [`ManagerError::Busy`] and the window sends it again.
const INPUT_DEPTH: usize = 16;
/// Largest input of one write; the window splits a larger paste.
pub const MAX_WRITE: usize = 1024 * 1024;
/// At most this many unacknowledged bytes are in flight to the frontend.
const HIGH_WATER: usize = 2 * 1024 * 1024;
const FLOW_STALL: Duration = Duration::from_secs(5);
/// How long to keep waiting for remaining output after the process exits.
const EXIT_GRACE: Duration = Duration::from_secs(2);
const IDLE_WAIT: Duration = Duration::from_secs(3600);
/// If a resume fails this quickly, there was probably nothing to resume (or the
/// CLI does not know the option). The session then starts once normally.
pub const RESUME_WINDOW: Duration = Duration::from_secs(5);

/// Identifiers of a calling agent session that launched Hangar (such as `pnpm tauri dev` in
/// Claude Code). They belong to the calling session, not to the sessions in Hangar: Claude Code
/// would otherwise take itself for a sub-session (no transcript), and tokens such as
/// `CLAUDE_CODE_MESSAGING_TOKEN` would be passed on to every child. Real settings such as
/// `CLAUDE_CODE_GIT_BASH_PATH` are kept on purpose. A profile can set any of them again
/// through `env`.
pub const INHERITED_SESSION_MARKERS: &[&str] = &[
    "AI_AGENT",
    "CLAUDECODE",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_SESSION_ID",
    // The IDE connection of the calling Claude Code: a child would talk to that editor.
    "CLAUDE_CODE_SSE_PORT",
    "CLAUDE_EFFORT",
    "CLAUDE_PID",
    // VS Code's handle for its `code` command inside its terminal; the git extension's own
    // variables are found by prefix (`child_env::ide_variables`).
    "VSCODE_IPC_HOOK_CLI",
];

/// Windows: while the variable is set, the program search (`NeedCurrentDirectoryForExePath`,
/// used by cmd.exe among others) no longer looks in the current folder. Set as
/// [`no_cwd_lookup`] says; an empty value in the profile `env` removes it.
pub const NO_CWD_IN_EXE_PATH: &str = "NoDefaultCurrentDirectoryInExePath";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    /// `bytes` is the UTF-8 length of `data`; the frontend acknowledges exactly this number.
    Output {
        data: String,
        bytes: usize,
    },
    Exit {
        code: Option<u32>,
    },
    /// The resume (`resume_args`) ended within [`RESUME_WINDOW`] with a nonzero `code`. The
    /// session immediately restarts once normally, on the same channel and with the same id; its
    /// `Output` and `Exit` events follow. There is no `Exit` for the resume
    /// attempt. `cli_session_id` is the conversation id of the normal start (the same id after a
    /// failed `resume_id_args`, a new one after a failed `resume_args`, `null` without
    /// `session_id_args`); the frontend stores it like the one from `SessionInfo`. `sub_agents`
    /// is the new `SessionInfo.subAgents`: a failed `resume_args` had no id, the normal start
    /// has one.
    #[serde(rename_all = "camelCase")]
    ResumeFallback {
        code: Option<u32>,
        cli_session_id: Option<String>,
        sub_agents: bool,
    },
    /// The program went on to another conversation in the same process (Claude Code's `/clear` or
    /// `/resume`, [`SessionManager::adopt_conversation`]). The frontend stores both values like
    /// those from `SessionInfo`; nothing else about the session changes.
    #[serde(rename_all = "camelCase")]
    Conversation {
        cli_session_id: String,
        sub_agents: bool,
    },
}

/// What the agent gate (`gate_service.rs`) adds to one process start of an agent session.
pub struct GateLaunch {
    /// Placed before the start arguments: global options of programs whose own arguments may
    /// begin with a subcommand (`codex resume --last`).
    pub prepend: Vec<String>,
    /// Appended to the start arguments, before a working folder option.
    pub args: Vec<String>,
    /// Set in the child's environment only, after the profile's own variables.
    pub env: Vec<(String, Zeroizing<String>)>,
    /// The start carries Hangar's status line inside the program (ADR 0023).
    pub status_line: bool,
}

/// What the agent gate decided for one process start.
pub enum GatePlan {
    /// Not for this program, or the gate is off: the session shows nothing about it.
    Skip,
    Launch(GateLaunch),
    /// The program could take the hooks but does not get them; the session shows why.
    Unavailable(GateStatus),
}

impl GatePlan {
    fn status(&self) -> GateStatus {
        match self {
            GatePlan::Skip => GateStatus::None,
            GatePlan::Launch(_) => GateStatus::Active,
            GatePlan::Unavailable(status) => *status,
        }
    }
}

/// Installs the agent gate per process. `prepare` is called without the session lock for every
/// start of an agent session (first start, restart, resume and its fallback); `ended` is called
/// under the session lock when that process is gone or the session closed, so a restart that
/// follows can never lose its new registration to the old process's end.
pub trait LaunchGate: Send + Sync {
    /// Whether a start of `agent` would get the gate now (program and setting), without
    /// registering anything or starting the endpoint.
    fn applies(&self, agent: &Agent) -> bool;
    /// `args`: the start arguments the gate's own are added to. `version`: the installed
    /// version of the program as the version query found it, for a hook format whose settings
    /// depend on it (Claude Code's `onFailure`); `None` when unknown or not asked. `cwd`: the
    /// session's working folder, where some formats put their hook file.
    fn prepare(
        &self,
        session: SessionId,
        agent: &Agent,
        program: &Path,
        args: &[String],
        version: Option<&str>,
        cwd: &Path,
    ) -> GatePlan;
    /// For a private agent session (ADR 0016): the report-only notice hooks, which tell Hangar
    /// when the agent shows a permission or input dialog. Never a gate: `None` for a program
    /// without them, an unknown or older version, or when the endpoint cannot start.
    fn notify(
        &self,
        _session: SessionId,
        _agent: &Agent,
        _program: &Path,
        _version: Option<&str>,
    ) -> Option<GateLaunch> {
        None
    }
    /// What the working folder `cwd`'s own agent settings do to a start of `agent` with `args`
    /// (`repo_hooks.rs`), for a private or team agent session: `RepoSettings` when they may
    /// switch Hangar's hooks off (the session is then never taken as safe for an automatic
    /// Enter), `RepoHooks` when the folder brings hooks or plugins of its own that the gate's
    /// start would run unreviewed or that could switch the gate off. Reads the disk; `None` for
    /// nothing found or another program.
    fn repo_status(
        &self,
        _session: SessionId,
        _agent: &Agent,
        _cwd: &Path,
        _args: &[String],
    ) -> Option<GateStatus> {
        None
    }
    /// For an agent start that got neither the gate nor the notice hooks: Hangar's status line
    /// alone (ADR 0023), in the program's own settings format. `None` while the setting is off,
    /// for a program without a status line of Hangar's, or when the profile brings settings of
    /// its own.
    fn status_only(&self, _agent: &Agent, _program: &Path, _args: &[String]) -> Option<GateLaunch> {
        None
    }
    fn ended(&self, session: SessionId);
}

/// What sending with `hangar-send` (partner projects, ADR 0012; link groups, ADR 0014) adds to one
/// process start of an agent session; empty for a shell or without the client.
#[derive(Default)]
pub struct SendLaunch {
    /// Set in the child's environment only, last of all.
    pub env: Vec<(String, Zeroizing<String>)>,
    /// Put last on the child's `PATH`: a folder that holds only `hangar-send`.
    pub path_dir: Option<PathBuf>,
    /// A line for the agent's instructions ([`StartExtras::hint`]).
    pub hint: Option<String>,
    /// Config overrides placed before the start arguments (`codex -c ... resume --last`) and never
    /// dropped for length: what lets the commands the agent runs see the endpoint and keeps
    /// Hangar's tokens from them ([`crate::codex_shell_env`]). Never the token.
    pub prepend: Vec<String>,
}

/// Hands sessions the send client, called like [`LaunchGate`]: `prepare` without the session lock
/// for every process start of an agent session (private and team alike), `ended` under it when
/// that process is gone.
pub trait LaunchSend: Send + Sync {
    /// `program`: the resolved program of the start of `agent`, a shell gets nothing; `args`:
    /// its start arguments (`args`, `resume_args` and so on).
    fn prepare(
        &self,
        session: SessionId,
        cwd: &Path,
        agent: &Agent,
        program: &Path,
        args: &[String],
    ) -> SendLaunch;
    fn ended(&self, session: SessionId);
}

/// `path` (the child's `PATH` as it stands) with `dir` at its end, separated as the platform
/// does. `None` when the result cannot be a `PATH` (a separator inside `dir`): then the child
/// keeps its own.
pub fn path_with(dir: &Path, path: Option<&std::ffi::OsStr>) -> Option<std::ffi::OsString> {
    let before = path.map(std::env::split_paths).into_iter().flatten();
    std::env::join_paths(before.chain(std::iter::once(dir.to_path_buf()))).ok()
}

/// Receiver of a session's events (a Tauri channel in production, a closure in tests).
/// `Sync`, because after a fallback the batch thread of the new process uses the same receiver.
pub trait EventSink: Send + Sync + 'static {
    fn emit(&self, event: SessionEvent);
}

impl<F> EventSink for F
where
    F: Fn(SessionEvent) + Send + Sync + 'static,
{
    fn emit(&self, event: SessionEvent) {
        self(event);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct TermSize {
    pub cols: u16,
    pub rows: u16,
}

/// Largest terminal Hangar hands to a PTY. A window never gets near it; a larger request would
/// only make ConPTY and the programs allocate screen buffers for nothing.
pub const MAX_COLS: u16 = 4096;
pub const MAX_ROWS: u16 = 2048;

impl TermSize {
    /// Within 1..=[`MAX_COLS`] and 1..=[`MAX_ROWS`].
    pub fn clamped(self) -> Self {
        Self {
            cols: self.cols.clamp(1, MAX_COLS),
            rows: self.rows.clamp(1, MAX_ROWS),
        }
    }

    fn to_pty(self) -> PtySize {
        let size = self.clamped();
        PtySize {
            rows: size.rows,
            cols: size.cols,
            pixel_width: 0,
            pixel_height: 0,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ManagerError {
    #[error("Unknown profile '{0}'")]
    UnknownProfile(String),
    #[error("Unknown session {0}")]
    UnknownSession(SessionId),
    #[error("Session {0} is not running")]
    NotRunning(SessionId),
    #[error("Session {0} is still running")]
    StillRunning(SessionId),
    #[error("Command '{0}' was not found. Is it installed and on the PATH?")]
    CommandNotFound(String),
    /// The program is a script a global npm install put there; it needs Node.js to run.
    #[error("{0} needs Node.js, which was not found. Install Node.js and restart Hangar")]
    NodeMissing(String),
    #[error("Working folder '{0}' does not exist")]
    BadCwd(PathBuf),
    #[error(
        "Working folder '{0}' is a network share or device path; sessions start in local folders only"
    )]
    RemoteCwd(PathBuf),
    #[error("Session {0} is not reading its input; try again in a moment")]
    Busy(SessionId),
    #[error("At most {max} bytes can be sent to a session at once, not {len}")]
    InputTooLarge { len: usize, max: usize },
    #[error("The title must not be empty")]
    EmptyTitle,
    #[error("{0} cannot be a team session yet: Hangar cannot pause its edits")]
    NoTeamSessions(String),
    #[error(
        "{0} does not start as a team session: Hangar's entry in its configuration is missing. \
         Switch it on in Settings"
    )]
    HookEntryMissing(String),
    #[error(
        "{0} does not start as a team session: its profile or an administrator's policy sets \
         options under which Hangar cannot check its hook entry"
    )]
    HookEntryBypassed(String),
    #[error(
        "{0} cannot be a team session: its profile sets a working folder of its own, which would \
         replace the session's worktree"
    )]
    TeamFolderFixed(String),
    #[error(transparent)]
    CliSessionId(#[from] cli_session::InvalidId),
    #[error("Session {0} has no sub-agents Hangar can show")]
    NoSubAgents(SessionId),
    #[error("'{0}' is no valid sub-agent name")]
    InvalidSubAgent(String),
    #[error("{0} cannot start as a sub-agent")]
    NoSubAgentStart(String),
    #[error(transparent)]
    SkillTask(#[from] crate::skills::TaskError),
    #[error(transparent)]
    Model(#[from] start_model::ModelError),
    #[error("The update of {0} is already running")]
    UpdateRunning(String),
    #[error("The update of {0} changed since it was shown; check for updates again")]
    PlanChanged(String),
    #[error("{0} is already installed")]
    AlreadyInstalled(String),
    #[error("Hangar cannot install {0} itself on this machine")]
    NoInstallCommand(String),
    #[error("{profile} cannot be updated from Hangar: {reason}")]
    NoUpdateCommand {
        profile: String,
        reason: CommandError,
    },
    #[error("'{program}' is a cmd.exe script and will not start: {reason}")]
    UnsafeBatch {
        program: String,
        reason: batch::UnsafeBatch,
    },
    #[error("PTY error: {0}")]
    Pty(String),
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error(
        "The process tree of the session cannot be watched, so the program was not started: {0}"
    )]
    Watch(#[source] io::Error),
    #[error("I/O error: {0}")]
    Io(#[from] io::Error),
    #[error(transparent)]
    Transition(#[from] TransitionError),
}

impl ManagerError {
    /// A stable code for errors the window shows in its own words (`backendError.ts`); the
    /// English text after it is only the fallback, so its wording may change freely.
    fn code(&self) -> Option<&'static str> {
        match self {
            Self::NodeMissing(_) => Some("node_missing"),
            Self::BadCwd(_) => Some("bad_cwd"),
            Self::RemoteCwd(_) => Some("remote_cwd"),
            _ => None,
        }
    }
}

/// Errors reach the frontend as readable text, prefixed with `[code] ` when they have a code.
impl Serialize for ManagerError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self.code() {
            Some(code) => serializer.serialize_str(&format!("[{code}] {self}")),
            None => serializer.serialize_str(&self.to_string()),
        }
    }
}

fn pty_error(error: impl std::fmt::Display) -> ManagerError {
    ManagerError::Pty(error.to_string())
}

/// A failed process start, named by the program and the OS error code only. portable-pty's own
/// text carries the whole command line, which may hold a first prompt or the instructions, and
/// errors reach the window and its logs.
fn spawn_failed(program: &Path, error: &(dyn std::error::Error + 'static)) -> ManagerError {
    let code = std::iter::successors(Some(error), |e| e.source())
        .find_map(|e| {
            e.downcast_ref::<io::Error>()
                .and_then(io::Error::raw_os_error)
        })
        .or_else(|| os_error_code(&error.to_string()));
    let program = program.display();
    ManagerError::Pty(match code {
        Some(code) => format!("'{program}' could not be started (OS error {code})"),
        None => format!("'{program}' could not be started"),
    })
}

/// The code of the last "(os error N)" in a text, as `io::Error` writes it.
fn os_error_code(text: &str) -> Option<i32> {
    const MARK: &str = "(os error ";
    let start = text.rfind(MARK)? + MARK.len();
    let rest = &text[start..];
    rest[..rest.find(')')?].parse().ok()
}

pub use crate::no_links::is_network_or_device;

/// A session's working folder must be a local folder or one on a mapped drive the user chose:
/// not a share or device path and not reached through a link that leads to one. Checked before
/// anything else touches the folder ([`no_links::folder_place`]).
pub fn check_cwd(cwd: &Path) -> Result<(), ManagerError> {
    match no_links::folder_place(cwd) {
        FolderPlace::Local => Ok(()),
        FolderPlace::Remote => Err(ManagerError::RemoteCwd(cwd.to_owned())),
        // A relative folder would be resolved against Hangar's own working folder, which is
        // nothing the user chose.
        FolderPlace::NotAFolder => Err(ManagerError::BadCwd(cwd.to_owned())),
    }
}

/// Whether the child must not find programs in its working folder (Windows,
/// [`NO_CWD_IN_EXE_PATH`]): update sessions, every agent from the catalog, every `.cmd`/`.bat`
/// launcher and every program that is not an interactive shell. Decided on the resolved
/// `program`, not on where the profile came from: a user profile may well start an agent
/// (`command = "claude"`). Only a shell keeps the lookup, where calling a program in the folder
/// is what the user means.
pub fn no_cwd_lookup(kind: SessionKind, source: Source, batch: bool, program: &Path) -> bool {
    kind == SessionKind::Update
        || source == Source::Catalog
        || batch
        || !is_interactive_shell(program)
}

/// Shells by file name (case-insensitive, with or without `.exe`): cmd, Windows PowerShell,
/// PowerShell 7, WSL, Git Bash and the Unix shells a user may start on Windows. Anything else,
/// above all an agent CLI, counts as a program that runs commands on the user's behalf.
pub fn is_interactive_shell(program: &Path) -> bool {
    const SHELLS: &[&str] = &[
        "cmd",
        "powershell",
        "pwsh",
        "wsl",
        "bash",
        "sh",
        "zsh",
        "fish",
        "nu",
        "git-bash",
    ];
    let Some(name) = program.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let name = name.to_ascii_lowercase();
    let stem = name.strip_suffix(".exe").unwrap_or(&name);
    SHELLS.contains(&stem)
}

enum Message {
    Data(Vec<u8>),
    /// Exit code and time of the process exit.
    Exited(Option<u32>, Instant),
}

type SharedMaster = Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>;

/// Everything that exists only while a process is running. Drop ends the input and
/// (on Windows through the Job Object) every descendant still alive.
struct Runtime {
    master: SharedMaster,
    /// Bounded ([`INPUT_DEPTH`]): a program that stops reading cannot make Hangar queue
    /// input without end.
    input: SyncSender<Vec<u8>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    /// Shared so the resources can be read outside the session lock (`tree_usages`).
    tree: Option<Arc<ProcTree>>,
    flow: Arc<Flow>,
    /// The agent gate for this process, copied into the session's info when it attaches.
    gate: GateStatus,
    /// Hangar's status line runs inside this process's program, copied like `gate`.
    status_line: bool,
    /// Where this process's events go, for those that do not come from its output.
    sink: Arc<dyn EventSink>,
}

impl Runtime {
    fn kill(&self) -> io::Result<()> {
        if let Some(tree) = &self.tree {
            if tree.terminate_tree().is_ok() {
                return Ok(());
            }
        }
        lock(&self.killer).kill()
    }
}

/// How the conversation of a session's process came about, for a restart ([`SessionManager::restart`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Resuming {
    /// A new conversation: a restart starts another one.
    No,
    /// Resumed when the session was created. Stays when the fallback takes over, so a restart
    /// tries the conversation once more.
    First,
    /// Resumed by a restart. When that fails at once too, the fallback sets [`Resuming::No`]: a
    /// conversation that cannot be resumed must not keep the session from ever starting.
    Retry,
}

struct Entry {
    info: SessionInfo,
    /// The entry the session was started from; a restart looks up the program again.
    agent: Agent,
    /// Incremented on every restart so threads of an old process do not touch the new one.
    generation: u64,
    runtime: Option<Runtime>,
    /// Last known size; a fallback after a failed resume starts with it.
    size: TermSize,
    /// `HANGAR.md` when the session was started with it; restarts and fallbacks read it again.
    instructions: Option<PathBuf>,
    /// The sub-agent definition the session runs as; restarts and fallbacks keep it.
    sub_agent: Option<String>,
    /// What the chosen model adds to every process of the session (ADR 0022).
    model: Option<ModelLaunch>,
    /// The user ended the running process. Its exit code is then no sign of a
    /// failed resume.
    kill_requested: bool,
    /// Whether a restart tries the session's conversation again.
    resuming: Resuming,
    /// Whether the process of that generation runs without asking before tools, once read
    /// ([`SessionManager::unattended_known`]).
    unattended: Option<(u64, bool)>,
}

struct Shared {
    sessions: Mutex<HashMap<SessionId, Entry>>,
    /// Values of the profiles' `secret_env`, read at every start (also restart and fallback).
    secrets: Arc<dyn SecretStore>,
    /// The agent gate, once the app set it ([`SessionManager::set_launch_gate`]).
    gate: Mutex<Option<Arc<dyn LaunchGate>>>,
    /// Versions for the gate's minimum versions and version-bound settings
    /// ([`SessionManager::set_version_source`]). Never taken together with another lock:
    /// cloned, then asked.
    versions: Mutex<Option<Arc<dyn VersionSource>>>,
    /// The default model of every sub-agent per program, read at every agent process start
    /// ([`SessionManager::set_sub_agent_models`]).
    sub_agent_models: Mutex<BTreeMap<DefProgram, ModelChoice>>,
    /// The send client for agent sessions ([`SessionManager::set_launch_send`]).
    send: Mutex<Option<Arc<dyn LaunchSend>>>,
    /// Where Hangar writes the Pi extension for a local model
    /// ([`SessionManager::set_local_plugin_dir`]).
    local_plugins: Mutex<Option<PathBuf>>,
    /// The local servers' addresses, for the binding of a key at a process start
    /// ([`SessionManager::with_local_addresses`]); without them no local key is filled in.
    local_addresses: Mutex<Option<Arc<crate::local_address::LocalAddressBook>>>,
    /// Holds the process trees of all sessions, for the CPU limit they share
    /// ([`SessionManager::set_cpu_limit`]); `None` where the platform has none.
    limit_group: Option<LimitGroup>,
}

impl Shared {
    fn new(secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            sessions: Mutex::default(),
            secrets,
            gate: Mutex::new(None),
            versions: Mutex::new(None),
            sub_agent_models: Mutex::default(),
            send: Mutex::new(None),
            local_addresses: Mutex::new(None),
            local_plugins: Mutex::new(None),
            limit_group: LimitGroup::new().ok(),
        }
    }

    fn launch_send(&self) -> Option<Arc<dyn LaunchSend>> {
        lock(&self.send).clone()
    }

    /// What a process of `agent` gets for its sub-agents' default model.
    fn model_launch(&self, agent: &Agent, batch: bool) -> agent_models::ModelLaunch {
        let Some(program) = agent.prompting.agent_program else {
            return agent_models::ModelLaunch::default();
        };
        let choice = lock(&self.sub_agent_models)
            .get(&program)
            .cloned()
            .unwrap_or_default();
        agent_models::launch(program, &choice, &agent.profile.env, batch)
    }

    fn launch_gate(&self) -> Option<Arc<dyn LaunchGate>> {
        lock(&self.gate).clone()
    }

    /// The gate and the send client let go of the session's process. Under the session lock (see
    /// [`LaunchGate`]).
    fn gate_ended(&self, id: SessionId) {
        if let Some(gate) = self.launch_gate() {
            gate.ended(id);
        }
        if let Some(send) = self.launch_send() {
            send.ended(id);
        }
    }

    fn finish(&self, id: SessionId, generation: u64, code: Option<u32>) {
        let mut sessions = lock(&self.sessions);
        if let Some(entry) = sessions.get_mut(&id) {
            if entry.generation == generation {
                entry.runtime = None;
                // Already exited means another path was faster. Nothing to do.
                let _ = entry.info.mark_exited(code);
                self.gate_ended(id);
            }
        }
    }

    fn attach(
        &self,
        id: SessionId,
        generation: u64,
        runtime: Runtime,
    ) -> Result<SessionInfo, ManagerError> {
        let mut sessions = lock(&self.sessions);
        let Some(entry) = sessions.get_mut(&id) else {
            // Closed during startup. On Unix, Drop does not end the process, hence
            // explicitly; the signal does not block.
            runtime.flow.close();
            let _ = runtime.kill();
            return Err(ManagerError::UnknownSession(id));
        };
        // A newer process took over before this one was attached: a resume attempt that failed
        // so fast that its fallback started first. This process has exited and was reaped (no
        // kill: its pid may belong to another process by now); installing its runtime would
        // replace the live one's, whose own attach would then drop it.
        if entry.generation != generation {
            let info = entry.info.clone();
            drop(sessions);
            runtime.flow.close();
            return Ok(info);
        }
        entry.info.gate = runtime.gate;
        entry.info.status_line = runtime.status_line;
        // If the process has already exited again, the status stays `exited` and `runtime` is dropped.
        if entry.info.status == Status::Starting {
            entry.info.mark_running()?;
            entry.runtime = Some(runtime);
        }
        Ok(entry.info.clone())
    }

    /// Replaces a failed resume attempt with a normal start. `false` means
    /// no fallback (session closed, new process, ended by the user); the caller then reports
    /// the exit as usual.
    fn resume_fallback(
        self: &Arc<Self>,
        id: SessionId,
        generation: u64,
        code: Option<u32>,
        sink: &Arc<dyn EventSink>,
    ) -> bool {
        let (agent, cwd, size, next, plan, sub_agents) = {
            let mut sessions = lock(&self.sessions);
            let Some(entry) = sessions.get_mut(&id) else {
                return false;
            };
            if entry.generation != generation
                || entry.kill_requested
                || entry.info.status == Status::Exited
            {
                return false;
            }
            entry.runtime = None;
            // Running or starting to exited is always allowed, exited to starting as well.
            if entry.info.mark_exited(code).is_err() || entry.info.mark_restarting().is_err() {
                return false;
            }
            // The failed process is gone: its token, held edits and what it was told go with it,
            // so the fresh conversation starts with a clean slate like a restart.
            self.gate_ended(id);
            entry.info.resumed = false;
            if entry.resuming == Resuming::Retry {
                entry.resuming = Resuming::No;
            }
            entry.generation += 1;
            let plan = Plan::fallback(&entry.agent.profile, entry.info.cli_session_id.take());
            set_cli_session(&mut entry.info, &entry.agent, plan.cli_session_id.clone());
            (
                entry.agent.clone(),
                entry.info.cwd.clone(),
                entry.size,
                entry.generation,
                (
                    plan,
                    entry.info.mode,
                    (
                        entry.instructions.clone(),
                        entry.sub_agent.clone(),
                        entry.model.clone(),
                    ),
                ),
                entry.info.sub_agents,
            )
        };
        let (plan, mode, instructions) = plan;
        sink.emit(SessionEvent::ResumeFallback {
            code,
            cli_session_id: plan.cli_session_id.clone(),
            sub_agents,
        });
        let started = spawn(
            self,
            id,
            next,
            &agent,
            &Launch::normal(&plan.args, SessionKind::Agent, mode, instructions),
            &cwd,
            size,
            Arc::clone(sink),
        );
        match started {
            Ok(runtime) => {
                // If the session is gone by now, `attach` has already cleaned up; the batch thread
                // of the new process reports its exit itself.
                let _ = self.attach(id, next, runtime);
            }
            Err(error) => {
                eprintln!("hangar: session {id}: normal start after resume failed: {error}");
                self.finish(id, next, code);
                sink.emit(SessionEvent::Exit { code });
            }
        }
        true
    }
}

/// The installed version of programs whose gate needs a minimum version ([`Capabilities`]'s
/// `min_version`), from the version query of ADR 0003. Set by the app; without one every such
/// version counts as unknown.
///
/// [`Capabilities`]: crate::agent_catalog::Capabilities
pub trait VersionSource: Send + Sync {
    /// profile id → version, for the given installed entries.
    fn versions(&self, installed: &[(Agent, PathBuf)]) -> HashMap<String, Option<String>>;
}

/// The adapter of the entry's local or cloud models that works only from some version on.
fn versioned_adapter(agent: &Agent) -> Option<LocalAdapter> {
    let local = agent.profile.local.as_ref();
    let remote = agent.profile.remote.as_ref();
    crate::start_model::LocalServer::ALL
        .into_iter()
        .filter_map(|server| local?.get(server)?.adapter)
        .chain(
            crate::start_model::CloudProvider::ALL
                .into_iter()
                .filter_map(|provider| remote?.get(provider)?.adapter),
        )
        .find(|adapter| crate::local_adapter::minimum_version(*adapter).is_some())
}

/// What a local model that goes through an adapter adds to one process start.
#[derive(Debug, Default)]
struct Adapted {
    /// Placed right after the gate's options, never dropped for length.
    args: Vec<String>,
    /// Set last: the merged configuration must win over the gate's own variable.
    env: Vec<(String, Zeroizing<String>)>,
}

/// Hands the model of a launch with an adapter to the program ([`crate::local_adapter`]). `env`
/// is the environment the process would get so far (profile and inherited values), `secrets` the
/// profile's values from the keychain, which replace those, and `gate` what the gate adds; each
/// may carry an OpenCode configuration of its own, which is kept.
fn adapt_local_model(
    shared: &Shared,
    agent: &Agent,
    model: Option<&ModelLaunch>,
    env: &CommandBuilder,
    secrets: &[(String, Zeroizing<String>)],
    gate: Option<&GateLaunch>,
    start: &[String],
) -> Result<Adapted, ModelError> {
    let Some((adapter, model)) = model.and_then(|model| Some((model.adapter?, model))) else {
        return Ok(Adapted::default());
    };
    let name = || agent.profile.name.clone();
    let value = |wanted: &str| {
        model
            .env
            .iter()
            .find(|(name, _)| name == wanted)
            .map(|(_, value)| value.as_str())
            .unwrap_or_default()
    };
    // The folder for what Hangar writes; without it nothing starts.
    let folder = || {
        lock(&shared.local_plugins)
            .clone()
            .ok_or_else(|| ModelError::PluginFile(name()))
    };
    let written = |file: std::io::Result<PathBuf>| {
        file.map(|file| file.to_string_lossy().into_owned())
            .map_err(|error| {
                eprintln!("hangar: local model file not written: {error}");
                ModelError::PluginFile(name())
            })
    };
    let extension = |omp: bool| {
        let file = written(crate::local_adapter::pi_extension_file(&folder()?, omp))?;
        Ok::<_, ModelError>([crate::hook_recipes::PI_EXTENSION_FLAG.to_owned(), file])
    };
    let files = |args: Vec<String>| Adapted {
        args,
        env: Vec::new(),
    };
    match adapter {
        // Checked right before the process starts, with the session's own variables.
        LocalAdapter::Qwen | LocalAdapter::Goose | LocalAdapter::Kimi | LocalAdapter::Hermes => {
            Ok(Adapted::default())
        }
        LocalAdapter::Pi => Ok(files(extension(false)?.into())),
        LocalAdapter::Omp => {
            let overlay = written(crate::local_adapter::omp_overlay_file(
                &folder()?,
                value(MODEL_ENV),
            ))?;
            let mut args = vec!["--config".to_owned(), overlay];
            args.extend(extension(true)?);
            Ok(files(args))
        }
        LocalAdapter::Aider => {
            let settings = written(crate::local_adapter::aider_settings_file(
                &folder()?,
                value(MODEL_ENV),
                value(BASE_ENV),
            ))?;
            Ok(files(vec!["--model-settings-file".to_owned(), settings]))
        }
        LocalAdapter::Opencode => {
            let variable = crate::hook_recipes::OPENCODE_CONFIG_CONTENT_ENV;
            let own = secrets
                .iter()
                .find(|(name, _)| name == variable)
                .map(|(_, value)| value.as_str())
                .or_else(|| env.get_env(variable).and_then(|value| value.to_str()));
            let gates = gate.into_iter().flat_map(|gate| {
                gate.env
                    .iter()
                    .filter(|(name, _)| name == variable)
                    .map(|(_, value)| value.as_str())
            });
            let texts: Vec<&str> = own
                .filter(|text| !text.trim().is_empty())
                .into_iter()
                .chain(gates)
                .collect();
            let config = crate::local_adapter::opencode_config(value(BASE_ENV), value(MODEL_ENV));
            let merged = crate::local_adapter::merge_config(&texts, config)
                .ok_or_else(|| ModelError::ConfigConflict(name()))?;
            // The background service never sees the session's variables: a private server does.
            let standalone = crate::hook_recipes::OPENCODE_STANDALONE_FLAG;
            let given = gate
                .map(|gate| gate.prepend.as_slice())
                .unwrap_or_default()
                .iter()
                .chain(start)
                .any(|arg| arg == standalone);
            Ok(Adapted {
                args: if given {
                    Vec::new()
                } else {
                    vec![standalone.to_owned()]
                },
                env: vec![(variable.to_owned(), Zeroizing::new(merged))],
            })
        }
    }
}

/// Time limit of each question to a program before its session starts ([`ask_program`]);
/// OpenCode took 1.4 s and Hermes Agent up to 3 s when measured.
const LIST_LIMIT: Duration = Duration::from_secs(20);

/// Asks OpenCode itself, in the session's folder and with its environment, what the session
/// could reach: the local model and nothing else, from one definition of Hangar's provider
/// ([`crate::local_adapter::only_local`], [`crate::local_adapter::defined_once`]). Its own and
/// managed settings can change that, so nothing starts unless both answers hold.
fn opencode_stays_local(
    program: &Path,
    command: &CommandBuilder,
    cwd: &Path,
    model: &str,
    limit: Duration,
) -> bool {
    let standalone = crate::hook_recipes::OPENCODE_STANDALONE_FLAG;
    let ask = |args: &[&str]| ask_program(program, args, command, cwd, limit);
    ask(&["models", standalone]).is_some_and(|out| crate::local_adapter::only_local(&out, model))
        && ask(&["debug", "config", standalone])
            .is_some_and(|out| crate::local_adapter::defined_once(&out))
}

/// Whether Hermes Agent itself says that it holds no key it could use for OpenRouter. Started
/// without one, it only shows a failed request. OpenRouter's key may also sit in Hermes' entry for
/// OpenAI, which it then uses, so both lists must be empty; a list without a key is an empty
/// output (measured with 0.22.2, docs/wiki/raw/2026-12-25-hermes-key-and-fallback-measurement.md).
/// An error or a timeout proves nothing: then Hermes starts and speaks for itself. So does a key
/// in the session's environment, which Hermes uses even where `hermes auth remove` took it off the
/// list.
fn hermes_lacks_key(program: &Path, command: &CommandBuilder, cwd: &Path, limit: Duration) -> bool {
    let in_environment = ["OPENROUTER_API_KEY", "OPENAI_API_KEY"]
        .into_iter()
        .any(|name| command.get_env(name).is_some_and(|key| !key.is_empty()));
    !in_environment
        && ["openrouter", "openai-api"].into_iter().all(|provider| {
            ask_program(program, &["auth", "list", provider], command, cwd, limit)
                .is_some_and(|out| out.trim().is_empty())
        })
}

/// What `program` prints for `args` in the session's folder and with its environment; `None` when
/// it fails or takes longer than `limit`.
fn ask_program(
    program: &Path,
    args: &[&str],
    command: &CommandBuilder,
    cwd: &Path,
    limit: Duration,
) -> Option<String> {
    let mut query = std::process::Command::new(program);
    query
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(command.iter_full_env_as_str());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        query.creation_flags(CREATE_NO_WINDOW);
    }
    crate::bounded_output::output_of(query, limit)
        .map(|output| String::from_utf8_lossy(&output).into_owned())
}

/// Why each of `agents` cannot be a team session on this machine, `None` when it can
/// ([`crate::agent_catalog::Capabilities::team_block`]): the gate's catalog data, the installed
/// version against its floor, and no administrator's system settings in the way. Asks
/// `versions` once, for the programs that need it. A fixed working folder is not judged here:
/// such a program can still be a team session that starts exactly there ([`team_allowed`]).
fn team_blocks(
    agents: &[Agent],
    versions: Option<&dyn VersionSource>,
    path: Option<&std::ffi::OsStr>,
    pathext: Option<&std::ffi::OsStr>,
) -> HashMap<String, Option<TeamBlock>> {
    let needing: Vec<(Agent, PathBuf)> = agents
        .iter()
        .filter(|agent| agent.capabilities.gate() && agent.capabilities.min_version.is_some())
        .filter_map(|agent| installed_entry(agent, path, pathext))
        .collect();
    let known = match (versions, needing.is_empty()) {
        (Some(source), false) => source.versions(&needing),
        _ => HashMap::new(),
    };
    agents
        .iter()
        .map(|agent| {
            let capabilities = agent.capabilities;
            let admin = capabilities
                .gate_format()
                .is_some_and(crate::hook_recipes::admin_settings_present);
            let version = known.get(agent.id()).and_then(Option::as_deref);
            let block = capabilities
                .team_block(version, admin)
                .or_else(|| entry_missing(agent).then_some(TeamBlock::HookEntryOff));
            (agent.id().to_owned(), block)
        })
        .collect()
}

/// The agent's gate relies on the entry the person switches on in its own configuration.
fn needs_user_entry(agent: &Agent) -> bool {
    agent
        .capabilities
        .gate_format()
        .is_some_and(crate::agent_catalog::HookFormat::needs_user_entry)
}

/// The gate needs the switched entry, and the file a session of this profile reads lacks it.
fn entry_missing(agent: &Agent) -> bool {
    needs_user_entry(agent) && !crate::kimi_hook::ready(&agent.profile.env)
}

/// What the window shows for a program under "Team": the backend's reason it cannot be a team
/// session, or `FixedFolder` for one that could but whose profile fixes a working folder that
/// would replace the worktree.
fn shown_team_block(agent: &Agent, block: Option<TeamBlock>) -> Option<TeamBlock> {
    match block {
        Some(block) => Some(block),
        None if agent
            .profile
            .cwd
            .as_ref()
            .is_some_and(|cwd| !cwd.as_os_str().is_empty()) =>
        {
            Some(TeamBlock::FixedFolder)
        }
        None => None,
    }
}

/// A team session needs the agent gate (a hook format for its program that works on this
/// machine, ADR 0008) and must run in the folder it was given, its own worktree: a folder fixed
/// in the profile would win over it ([`SessionManager::start`]), and the session would work in a
/// shared folder unnoticed.
fn team_allowed(agent: &Agent, ready: bool, cwd: Option<&Path>) -> Result<(), ManagerError> {
    if !ready {
        return Err(ManagerError::NoTeamSessions(agent.profile.name.clone()));
    }
    if let Some(fixed) = &agent.profile.cwd {
        if cwd != Some(fixed.as_path()) {
            return Err(ManagerError::TeamFolderFixed(agent.profile.name.clone()));
        }
    }
    Ok(())
}

/// What a new session is: kind and mode, both fixed for its life.
#[derive(Debug, Clone, Copy)]
struct Start {
    kind: SessionKind,
    mode: SessionMode,
}

/// How a process starts.
struct Launch<'a> {
    args: &'a [String],
    /// Started with `resume_args`: a quick failure triggers the fallback.
    resume: bool,
    kind: SessionKind,
    /// Only team sessions get the agent gate.
    mode: SessionMode,
    extras: StartExtras,
}

/// What every process of a session gets again: `HANGAR.md`, the sub-agent and the model.
type Kept = (Option<PathBuf>, Option<String>, Option<ModelLaunch>);

impl<'a> Launch<'a> {
    /// A restart or a fallback: `HANGAR.md` and the sub-agent again, but no first prompt.
    fn normal(
        args: &'a [String],
        kind: SessionKind,
        mode: SessionMode,
        (instructions, sub_agent, model): Kept,
    ) -> Self {
        Self {
            args,
            resume: false,
            kind,
            mode,
            extras: StartExtras {
                instructions,
                prompt: None,
                sub_agent,
                hint: None,
                model,
                project: None,
            },
        }
    }
}

/// What the window asks a new agent session to get besides its program's arguments
/// ([`crate::instructions`]).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StartRequest {
    /// `HANGAR.md` for the agent, where its program takes instructions.
    pub instructions: bool,
    /// A first prompt, where its program takes one; ignored when the session resumes.
    pub prompt: Option<StartPrompt>,
    /// Start as this sub-agent definition (`agent_args`); only programs that take one, and only
    /// a name [`crate::agent_defs::valid_name`] accepts.
    pub sub_agent: Option<String>,
    /// The skill a skill prompt ([`StartPrompt::is_skill`]) is about (ADR 0039).
    pub skill: Option<crate::skills::SkillRef>,
    /// Start with this model (ADR 0022): one of the program's vendor models or a model of a
    /// local server it can run against. Checked before anything starts ([`start_model::launch`]).
    pub model: Option<StartModel>,
}

/// [`StartRequest`] resolved by the manager: the file's path and the prompt's text.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StartExtras {
    /// `HANGAR.md`, read at every process start so an edit applies to the next one.
    pub instructions: Option<PathBuf>,
    /// The first user message; only the first process of a fresh session gets it.
    pub prompt: Option<String>,
    /// The sub-agent definition, every process of the session.
    pub sub_agent: Option<String>,
    /// A line of Hangar's own after `HANGAR.md` ([`instructions::with_hint`]); set per process
    /// start by [`LaunchSend`], never stored with the session.
    pub hint: Option<String>,
    /// The chosen model's arguments and variables, every process of the session.
    pub model: Option<ModelLaunch>,
    /// The allowed copy of the project's `HANGAR.md` ([`instructions::project_file`],
    /// [`crate::project_trust::allowed_copy`]), looked up at every process start while
    /// `instructions` is set, never stored with the session.
    pub project: Option<PathBuf>,
}

/// Arguments `extras` adds for `agent` started as `program`: the instructions go before the start
/// arguments (`codex -c ... resume --last`), the first prompt after them. What the program does not
/// take is left out; what cannot pass a cmd.exe launcher is left out with a logged warning, so the
/// session still starts. The length of the whole line is checked later ([`ArgParts::fitting`]).
pub fn extra_args(
    agent: &Agent,
    program: &Path,
    extras: &StartExtras,
) -> (Vec<String>, Vec<String>) {
    let leave_out = |what: &str, skipped: instructions::Skipped| {
        eprintln!("hangar: {}: {what} left out: {skipped}", agent.profile.name);
        Vec::new()
    };
    let before = match (&agent.prompting.instruction_args, &extras.instructions) {
        (Some(spec), Some(path)) => {
            let file = instructions::combine(
                instructions::read(path),
                extras.project.as_deref().and_then(instructions::read),
            );
            instructions::with_hint(file, extras.hint.as_deref(), path, spec).map_or_else(
                Vec::new,
                |text| {
                    let args = instructions::instruction_args(spec, &text);
                    instructions::check_launcher(program, spec, args)
                        .unwrap_or_else(|skipped| leave_out(instructions::FILE_NAME, skipped))
                },
            )
        }
        _ => Vec::new(),
    };
    // The name passed `valid_name` at the start, so it needs no launcher check; it goes right
    // after the start arguments, before a positional first prompt.
    let mut after = match (&agent.prompting.agent_args, &extras.sub_agent) {
        (Some(spec), Some(name)) => instructions::agent_args(spec, name),
        _ => Vec::new(),
    };
    after.extend(match (&agent.prompting.prompt_args, &extras.prompt) {
        (Some(spec), Some(prompt)) => {
            let args = instructions::prompt_args(spec, prompt);
            instructions::check_launcher(program, spec, args)
                .unwrap_or_else(|skipped| leave_out("the first prompt", skipped))
        }
        _ => Vec::new(),
    });
    (before, after)
}

/// The start arguments followed by the chosen model's (ADR 0022).
fn with_model(mut start: Vec<String>, model: Option<&ModelLaunch>) -> Vec<String> {
    if let Some(model) = model {
        start.extend(model.args.iter().cloned());
    }
    start
}

/// `before` with the config overrides of the sub-agent model default in front: they go before a
/// subcommand such as `codex resume --last`, like `HANGAR.md`.
fn with_overrides(mut before: Vec<String>, models: &agent_models::ModelLaunch) -> Vec<String> {
    before.splice(0..0, models.args.iter().cloned());
    before
}

/// The arguments of one process start before Hangar's extras are placed.
struct ArgParts<'a> {
    /// `args`, `resume_args` and so on, with the conversation id.
    start: Vec<String>,
    gate: Option<&'a GateLaunch>,
    /// [`SendLaunch::prepend`], right after the gate's options. Never dropped for length: without
    /// it the commands may lose `HANGAR_SEND` or get Hangar's tokens.
    send: &'a [String],
    /// What hands the program a local model ([`Adapted::args`]): never dropped either, or the
    /// session would start with another model.
    local: &'a [String],
    /// Option and folder of programs that take the working folder as an argument.
    cwd_flag: Option<(&'static str, String)>,
}

impl ArgParts<'_> {
    /// The whole argument list: gate options first, the send overrides, then the instructions (before a subcommand
    /// such as `codex resume --last`), the start arguments, the gate's arguments, the first prompt
    /// (last of all options: a positional prompt must not be taken for an option's value) and the
    /// working folder option.
    fn compose(&self, before: &[String], after: &[String]) -> Vec<String> {
        let (prepend, appended) = self.gate.map_or((&[][..], &[][..]), |gate| {
            (&gate.prepend[..], &gate.args[..])
        });
        let mut args: Vec<String> = prepend
            .iter()
            .chain(self.local)
            .chain(self.send)
            .chain(before)
            .chain(&self.start)
            .chain(appended)
            .chain(after)
            .cloned()
            .collect();
        if let Some((flag, folder)) = &self.cwd_flag {
            args.push((*flag).to_owned());
            args.push(folder.clone());
        }
        args
    }

    /// [`Self::compose`] whose fully quoted command line fits ([`instructions::check_length`]):
    /// the instructions go first, then the first prompt, each with a logged warning. Without
    /// either the line is what it always was.
    fn fitting(&self, program: &str, extra: (Vec<String>, Vec<String>), name: &str) -> Vec<String> {
        let (mut before, mut after) = extra;
        loop {
            let args = self.compose(&before, &after);
            let what = match instructions::check_length(program, &args) {
                Ok(()) => return args,
                Err(_) if before.is_empty() && after.is_empty() => return args,
                Err(skipped) if !before.is_empty() => {
                    before.clear();
                    (instructions::FILE_NAME, skipped)
                }
                Err(skipped) => {
                    after.clear();
                    ("the first prompt", skipped)
                }
            };
            eprintln!("hangar: {name}: {} left out: {}", what.0, what.1);
        }
    }
}

/// Is an update already running for this profile (other than in session `except`)? Two concurrent
/// updates of the same program write to the same files.
fn update_running(
    sessions: &HashMap<SessionId, Entry>,
    profile_id: &str,
    except: Option<SessionId>,
) -> bool {
    sessions.values().any(|e| {
        e.info.kind == SessionKind::Update
            && e.info.profile_id == profile_id
            && e.info.status != Status::Exited
            && Some(e.info.id) != except
    })
}

/// Inputs of the entry list and the merged result.
struct Entries {
    user: Vec<Profile>,
    /// WSL distributions; `None` until detected once ([`SessionManager::refresh_wsl`]).
    wsl: Option<Vec<Agent>>,
    merged: Arc<Vec<Agent>>,
}

pub struct SessionManager {
    /// Current state for new starts. Running sessions keep their own `Agent` in their
    /// entry; reloading the profiles ([`Self::set_profiles`]) therefore does not touch them.
    entries: Mutex<Entries>,
    /// Held while [`Self::ensure_wsl`] detects, so a second caller waits for that result
    /// instead of starting wsl.exe again. Never taken under `entries`.
    wsl_detection: Mutex<()>,
    catalog: Vec<CatalogAgent>,
    home: PathBuf,
    next_id: AtomicU64,
    shared: Arc<Shared>,
    /// `HANGAR.md` in the config folder ([`Self::with_instructions_file`]); `None`: no session
    /// gets instructions.
    instructions_file: Option<PathBuf>,
    /// Texts of the first prompts, from the embedded catalog; `None` if it had none (a test
    /// makes sure it has).
    start_prompts: Option<StartPrompts>,
    /// Where Ollama and LM Studio are, read at every start with a local model; the defaults until
    /// [`Self::with_local_addresses`].
    local_addresses: Arc<crate::local_address::LocalAddressBook>,
}

impl SessionManager {
    /// `profiles` from the user file take precedence; catalog agents with the same `id` are dropped.
    /// Secrets come from the OS keychain ([`KeyringStore`]); see [`Self::with_secret_store`].
    pub fn new(profiles: Vec<Profile>, catalog: Vec<CatalogAgent>, home: PathBuf) -> Self {
        let merged = Arc::new(merge_all(profiles.clone(), catalog.clone(), Vec::new()));
        Self {
            entries: Mutex::new(Entries {
                user: profiles,
                wsl: None,
                merged,
            }),
            wsl_detection: Mutex::new(()),
            catalog,
            home,
            next_id: AtomicU64::new(1),
            shared: Arc::new(Shared::new(Arc::new(KeyringStore::default()))),
            instructions_file: None,
            start_prompts: crate::agent_catalog::builtin_start_prompts()
                .inspect_err(|error| eprintln!("hangar: {error}"))
                .ok(),
            local_addresses: Arc::default(),
        }
    }

    /// The local servers' addresses Settings keep (ADR 0022); a new start or a restore with a
    /// local model reads them then, so a change applies without a restart of Hangar.
    #[must_use]
    pub fn with_local_addresses(
        mut self,
        book: Arc<crate::local_address::LocalAddressBook>,
    ) -> Self {
        *lock(&self.shared.local_addresses) = Some(Arc::clone(&book));
        self.local_addresses = book;
        self
    }

    /// Where `HANGAR.md` lives; sessions started with [`StartRequest::instructions`] read it.
    #[must_use]
    pub fn with_instructions_file(mut self, path: PathBuf) -> Self {
        self.instructions_file = Some(path);
        self
    }

    /// Another place for secret values, for tests. Only before the first session starts.
    #[must_use]
    pub fn with_secret_store(mut self, store: Arc<dyn SecretStore>) -> Self {
        self.shared = Arc::new(Shared::new(store));
        self
    }

    /// The default model of every sub-agent per program for every later process start (Settings >
    /// Sub-agents); running processes keep theirs.
    pub fn set_sub_agent_models(&self, models: BTreeMap<DefProgram, ModelChoice>) {
        *lock(&self.shared.sub_agent_models) = models;
    }

    /// The installed programs that read sub-agent definitions, each once. A program whose format
    /// was measured from a certain version on ([`agent_provision::min_version`]) counts only when
    /// the version query (ADR 0003) shows that version or a newer one.
    pub fn installed_programs(&self) -> Vec<DefProgram> {
        let installed = self.installed();
        let needing: Vec<(Agent, PathBuf)> = installed
            .iter()
            .filter(|(agent, _)| {
                agent
                    .prompting
                    .agent_program
                    .is_some_and(|program| agent_provision::min_version(program).is_some())
            })
            .cloned()
            .collect();
        let source = lock(&self.shared.versions).clone();
        let versions = match (source, needing.is_empty()) {
            (Some(source), false) => source.versions(&needing),
            _ => HashMap::new(),
        };
        let mut out: Vec<DefProgram> = installed
            .iter()
            .filter_map(|(agent, _)| {
                let program = agent.prompting.agent_program?;
                let version = versions.get(agent.id()).and_then(Option::as_deref);
                agent_provision::version_reaches(program, version).then_some(program)
            })
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// Hands every later agent start to the agent gate ([`LaunchGate`]).
    pub fn set_launch_gate(&self, gate: Arc<dyn LaunchGate>) {
        *lock(&self.shared.gate) = Some(gate);
    }

    /// Hands every later agent start to the send client ([`LaunchSend`]).
    pub fn set_launch_send(&self, send: Arc<dyn LaunchSend>) {
        *lock(&self.shared.send) = Some(send);
    }

    pub fn secret_store(&self) -> Arc<dyn SecretStore> {
        Arc::clone(&self.shared.secrets)
    }

    /// All startable entries including detection. The PATH search runs on every call so that
    /// a freshly installed agent shows up without restarting Hangar.
    pub fn profiles(&self) -> Vec<ProfileView> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        let agents = self.agents();
        let blocks = self.team_blocks_for(&agents);
        let unadapted = self.without_local_adapter(&agents);
        agents
            .iter()
            .map(|agent| {
                let mut view = agent.view(path.as_deref(), pathext.as_deref());
                if let Some(models) = live_models(agent) {
                    if !view.models.is_empty() {
                        let mut profile = agent.profile.clone();
                        profile.models = Some(models);
                        view.models = profile.model_spec().menu();
                    }
                }
                // Offered only where it works on this machine, not just in the catalog.
                let block = blocks
                    .get(agent.id())
                    .cloned()
                    .unwrap_or(Some(TeamBlock::NoHooks));
                view.team_capable = block.is_none();
                view.team_block = shown_team_block(agent, block);
                if unadapted.contains(agent.id()) {
                    view.local_sources.clear();
                    view.local_default_only.clear();
                    view.local_keyless.clear();
                    // A cloud model that needs the same version is not offered either.
                    if agent.profile.remote.as_ref().is_some_and(|remote| {
                        remote
                            .openrouter
                            .as_ref()
                            .is_some_and(|r| r.adapter.is_some())
                    }) {
                        view.remote_sources.clear();
                        view.remote_efforts.clear();
                        if let Some(support) = view.model_support.as_mut() {
                            support.openrouter_needs_newer_version();
                        }
                    }
                    // The table in Settings says why the menu offers none.
                    if let Some(support) = view.model_support.as_mut() {
                        support.local_needs_newer_version();
                    }
                }
                view
            })
            .collect()
    }

    /// Ids of the entries whose program is a shell ([`crate::partners::is_shell_command`] on the
    /// command and every candidate), without the PATH search: a cross-project message never goes
    /// there, where its lines would run as commands.
    pub fn shell_profiles(&self) -> HashSet<String> {
        self.agents()
            .iter()
            .filter(|agent| {
                std::iter::once(&agent.profile.command)
                    .chain(&agent.candidates)
                    .any(|command| crate::partners::is_shell_command(command))
            })
            .map(|agent| agent.id().to_owned())
            .collect()
    }

    /// profile id → display name of every entry, without the PATH search and the version query
    /// of [`Self::profiles`]: cheap enough for callers on the main thread (the team's session
    /// labels, refreshed on every session state change).
    pub fn profile_names(&self) -> HashMap<String, String> {
        self.agents()
            .iter()
            .map(|agent| (agent.id().to_owned(), agent.profile.name.clone()))
            .collect()
    }

    /// The key the usage statistics count a session of `profile_id` under
    /// ([`crate::telemetry::program_key`]): a shell by its program, a catalog agent by its id,
    /// also when a profile of the person's own starts it, anything else `custom` or `other`.
    /// Looks only at the known entries, without the PATH search or a WSL detection.
    pub fn usage_program(&self, profile_id: &str) -> &'static str {
        let agents = self.agents();
        let Some(agent) = agents.iter().find(|agent| agent.id() == profile_id) else {
            return crate::telemetry_catalog::OTHER;
        };
        let stem = crate::telemetry::command_stem(&agent.profile.command);
        let catalog_id = match agent.source {
            Source::Catalog => Some(agent.id()),
            Source::User => self
                .catalog
                .iter()
                .find(|entry| {
                    entry
                        .commands
                        .iter()
                        .any(|command| crate::telemetry::command_stem(command) == stem)
                })
                .map(|entry| entry.id.as_str()),
        };
        crate::telemetry::program_key(
            &agent.profile.command,
            catalog_id,
            agent.source == Source::User,
        )
    }

    /// The usage statistics' key of every agent session that runs now (update sessions left
    /// out), once per session.
    pub fn running_programs(&self) -> Vec<&'static str> {
        let running: Vec<String> = lock(&self.shared.sessions)
            .values()
            .filter(|e| e.info.kind == SessionKind::Agent && e.info.status != Status::Exited)
            .map(|e| e.info.profile_id.clone())
            .collect();
        running
            .iter()
            .map(|profile_id| self.usage_program(profile_id))
            .collect()
    }

    /// The folder Hangar writes the Pi extension for a local model into ([`crate::local_adapter`]).
    pub fn set_local_plugin_dir(&self, dir: PathBuf) {
        // Sessions start after this, so no program is about to read one of these.
        if lock(&self.shared.sessions).is_empty() {
            crate::local_adapter::remove_model_files(&dir);
        }
        *lock(&self.shared.local_plugins) = Some(dir);
    }

    /// The entries whose local models go through an adapter the installed version does not take:
    /// their local models are not offered.
    fn without_local_adapter(&self, agents: &[Agent]) -> HashSet<String> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        let needing: Vec<(Agent, PathBuf)> = agents
            .iter()
            .filter(|agent| versioned_adapter(agent).is_some())
            .filter_map(|agent| installed_entry(agent, path.as_deref(), pathext.as_deref()))
            .collect();
        let source = lock(&self.shared.versions).clone();
        let known = match (source, needing.is_empty()) {
            (Some(source), false) => source.versions(&needing),
            _ => HashMap::new(),
        };
        needing
            .iter()
            .filter(|(agent, _)| {
                let version = known.get(agent.id()).and_then(Option::as_deref);
                versioned_adapter(agent)
                    .is_some_and(|adapter| !crate::local_adapter::supported(adapter, version))
            })
            .map(|(agent, _)| agent.id().to_owned())
            .collect()
    }

    /// Where the installed versions for the gate's minimum versions come from.
    pub fn set_version_source(&self, source: Arc<dyn VersionSource>) {
        *lock(&self.shared.versions) = Some(source);
    }

    /// [`team_blocks`] for `agents` with this manager's version source.
    fn team_blocks_for(&self, agents: &[Agent]) -> HashMap<String, Option<TeamBlock>> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        let source = lock(&self.shared.versions).clone();
        team_blocks(
            agents,
            source.as_deref(),
            path.as_deref(),
            pathext.as_deref(),
        )
    }

    /// Whether each of `agents` can be a team session on this machine.
    fn team_ready_for(&self, agents: &[Agent]) -> HashMap<String, bool> {
        self.team_blocks_for(agents)
            .into_iter()
            .map(|(id, block)| (id, block.is_none()))
            .collect()
    }

    /// The entry that needs the person's switch, preferring an installed one.
    fn user_entry_agent(&self) -> Option<(Agent, bool)> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        let installed =
            |agent: &Agent| agent.resolve(path.as_deref(), pathext.as_deref()).is_some();
        let agents = self.agents();
        let mut entries: Vec<Agent> = agents
            .iter()
            .filter(|agent| needs_user_entry(agent))
            .cloned()
            .collect();
        let found = entries.iter().position(installed);
        match found {
            Some(index) => Some((entries.swap_remove(index), true)),
            None => entries.into_iter().next().map(|agent| (agent, false)),
        }
    }

    /// Hangar's entry in Kimi Code's configuration as Settings shows it.
    pub fn kimi_hook(&self) -> crate::kimi_hook::EntryView {
        match self.user_entry_agent() {
            Some((agent, installed)) => crate::kimi_hook::view(&agent.profile.env, installed),
            None => crate::kimi_hook::view(&BTreeMap::new(), false),
        }
    }

    /// The person's switch. Off is refused while a team session relies on the entry.
    pub fn set_kimi_hook(
        &self,
        on: bool,
    ) -> Result<crate::kimi_hook::EntryView, crate::kimi_hook::EntryProblem> {
        use crate::kimi_hook::{base_command, config_of, switch, EntryProblem};
        let env = self
            .user_entry_agent()
            .map(|(agent, _)| agent.profile.env)
            .unwrap_or_default();
        if !on && self.has_running_entry_session() {
            return Err(EntryProblem::InUse);
        }
        let path = config_of(&base_command(&env)).ok_or(EntryProblem::Unreadable)?;
        switch(&path, on)?;
        Ok(self.kimi_hook())
    }

    fn has_running_entry_session(&self) -> bool {
        let agents = self.agents();
        self.list().iter().any(|session| {
            session.mode == SessionMode::Team
                // A starting session has read the file, or is about to.
                && session.status != Status::Exited
                && agents
                    .iter()
                    .any(|agent| agent.id() == session.profile_id && needs_user_entry(agent))
        })
    }

    /// Installed entries with their resolved program path, for version and icon queries.
    /// The search runs on every call, as in [`Self::profiles`]. Entries without a version source
    /// of their own get the built-in one for their program ([`updates::enrich`], Git Bash).
    pub fn installed(&self) -> Vec<(Agent, PathBuf)> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        self.agents()
            .iter()
            .filter_map(|agent| installed_entry(agent, path.as_deref(), pathext.as_deref()))
            .collect()
    }

    /// [`Self::installed`] for one entry; `None` if unknown or not installed.
    pub fn installed_one(&self, profile_id: &str) -> Option<(Agent, PathBuf)> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        let agent = self.agent(profile_id).ok()?;
        installed_entry(&agent, path.as_deref(), pathext.as_deref())
    }

    /// Profiles that run in an agent session right now (not exited), for the warning that an
    /// update may fail on locked files.
    pub fn running_profiles(&self) -> HashSet<String> {
        lock(&self.shared.sessions)
            .values()
            .filter(|e| e.info.kind == SessionKind::Agent && e.info.status != Status::Exited)
            .map(|e| e.info.profile_id.clone())
            .collect()
    }

    /// Profiles with an update session that has not ended. Their programs are being replaced; the
    /// periodic version query leaves them alone until the update reports its result.
    pub fn updating_profiles(&self) -> HashSet<String> {
        lock(&self.shared.sessions)
            .values()
            .filter(|e| e.info.kind == SessionKind::Update && e.info.status != Status::Exited)
            .map(|e| e.info.profile_id.clone())
            .collect()
    }

    /// How the update of the entry would run on this machine ([`install_source::plan`]).
    pub fn update_plan(&self, profile_id: &str) -> Result<(Agent, UpdatePlan), ManagerError> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        let mut agent = self.agent(profile_id)?;
        let program = agent
            .resolve(path.as_deref(), pathext.as_deref())
            .map(|r| r.program);
        if let Some(program) = &program {
            updates::enrich(&mut agent, program, &SystemProbe);
        }
        let plan = install_source::plan(
            &PlanInput {
                profile: &agent.profile,
                install_hint: agent.install_hint.as_deref(),
                program: program.as_deref(),
                candidates: &agent.candidates,
            },
            &SystemProbe,
        );
        Ok((agent, plan))
    }

    /// Replaces the user profiles (freshly read profiles.toml) and merges in the catalog as at
    /// startup. Affects new starts only.
    pub fn set_profiles(&self, profiles: Vec<Profile>) {
        let mut entries = lock(&self.entries);
        entries.user = profiles;
        self.remerge(&mut entries);
    }

    /// Replaces the detected WSL distributions ([`wsl::detect`]).
    pub fn set_wsl(&self, distributions: Vec<Agent>) {
        let mut entries = lock(&self.entries);
        entries.wsl = Some(distributions);
        self.remerge(&mut entries);
    }

    /// Detects the WSL distributions again (a few hundred milliseconds, up to the time limit);
    /// not under the lock.
    pub fn refresh_wsl(&self) {
        self.set_wsl(wsl::detect());
    }

    /// Detects once if that has not happened yet; a caller that comes while a detection runs
    /// waits for it.
    pub fn ensure_wsl(&self) {
        let _detecting = lock(&self.wsl_detection);
        if lock(&self.entries).wsl.is_none() {
            self.refresh_wsl();
        }
    }

    fn remerge(&self, entries: &mut Entries) {
        entries.merged = Arc::new(merge_all(
            entries.user.clone(),
            self.catalog.clone(),
            entries.wsl.clone().unwrap_or_default(),
        ));
    }

    /// Snapshot, so the PATH search does not run under the lock.
    fn agents(&self) -> Arc<Vec<Agent>> {
        Arc::clone(&lock(&self.entries).merged)
    }

    /// The profile `id` from profiles.toml, `None` for catalog and WSL entries and unknown ids.
    pub fn user_profile(&self, id: &str) -> Option<Profile> {
        self.agents()
            .iter()
            .find(|agent| agent.id() == id && agent.source == Source::User)
            .map(|agent| agent.profile.clone())
    }

    /// Ids of all entries (profiles, catalog, WSL).
    pub fn ids(&self) -> Vec<String> {
        self.agents()
            .iter()
            .map(|agent| agent.id().to_owned())
            .collect()
    }

    /// `secret_env` of any entry; `None` for an unknown id.
    pub fn secret_names(&self, id: &str) -> Option<Vec<String>> {
        self.agents()
            .iter()
            .find(|agent| agent.id() == id)
            .map(|agent| agent.profile.secret_env.clone())
    }

    pub fn home(&self) -> &Path {
        &self.home
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        let mut list: Vec<SessionInfo> = lock(&self.shared.sessions)
            .values()
            .map(|e| e.info.clone())
            .collect();
        list.sort_by_key(|info| info.id);
        list
    }

    /// What is known of each session's agent running without asking before tools
    /// ([`unattended::runs_unattended`]), and the sessions still to be read. Nothing is read
    /// here, so a command on the main thread may call it; the caller reads the probes off it
    /// ([`unattended::probe`]) and hands the results to [`Self::store_unattended`]. Read once per
    /// process: the CLI takes its start mode from its files when it starts.
    pub fn unattended_known(&self) -> (HashMap<SessionId, bool>, Vec<unattended::Probe>) {
        let mut known = HashMap::new();
        let mut missing = Vec::new();
        for (id, entry) in lock(&self.shared.sessions).iter() {
            match entry.unattended {
                Some((generation, value)) if generation == entry.generation => {
                    known.insert(*id, value);
                }
                _ => missing.push(unattended::Probe {
                    session: *id,
                    generation: entry.generation,
                    launch: unattended::Launch {
                        command: entry.agent.profile.command.clone(),
                        args: entry.agent.profile.args.clone(),
                        env: entry.agent.profile.env.clone(),
                        cwd: entry.info.cwd.clone(),
                    },
                }),
            }
        }
        (known, missing)
    }

    /// The session's program is no CLI whose prompts Hangar knows ([`unattended::prompts_unknown`]).
    /// Decided by the command alone, so no file is read.
    pub fn prompts_unknown(&self, id: SessionId) -> bool {
        lock(&self.shared.sessions)
            .get(&id)
            .is_some_and(|entry| unattended::prompts_unknown(&entry.agent.profile.command))
    }

    /// Keeps what was read for each probe, unless its session restarted meanwhile.
    pub fn store_unattended(&self, found: &[(unattended::Probe, bool)]) {
        let mut sessions = lock(&self.shared.sessions);
        for (probe, value) in found {
            if let Some(entry) = sessions.get_mut(&probe.session) {
                if entry.generation == probe.generation {
                    entry.unattended = Some((probe.generation, *value));
                }
            }
        }
    }

    /// Kind of the session, `None` for unknown ones.
    pub fn kind(&self, id: SessionId) -> Option<SessionKind> {
        lock(&self.shared.sessions).get(&id).map(|e| e.info.kind)
    }

    /// A private session ([`SessionMode::Private`]).
    pub fn create(
        &self,
        profile_id: &str,
        cwd: Option<PathBuf>,
        size: TermSize,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        self.create_with(profile_id, cwd, size, false, sink)
    }

    /// Like [`Self::create_with`], with the conversation id stored for this session and its
    /// mode. With `resume` and `resume_id_args`, exactly that conversation is resumed; without an
    /// id the profile's `resume_args` apply as before ([`Plan::first`]). An id that is not a UUID
    /// is an error. Only a team session gets the agent gate.
    #[allow(clippy::too_many_arguments)] // All values belong to exactly this one start.
    pub fn create_resuming(
        &self,
        profile_id: &str,
        cwd: Option<PathBuf>,
        size: TermSize,
        resume: bool,
        cli_session_id: Option<&str>,
        mode: SessionMode,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        self.create_requested(
            profile_id,
            cwd,
            size,
            resume,
            cli_session_id,
            mode,
            StartRequest::default(),
            sink,
        )
    }

    /// [`Self::create_resuming`] with what the window asks for besides the program's arguments:
    /// `HANGAR.md` and a first prompt ([`StartRequest`], [`extra_args`]).
    #[allow(clippy::too_many_arguments)] // All values belong to exactly this one start.
    pub fn create_requested(
        &self,
        profile_id: &str,
        cwd: Option<PathBuf>,
        size: TermSize,
        resume: bool,
        cli_session_id: Option<&str>,
        mode: SessionMode,
        request: StartRequest,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        let extras = StartExtras {
            instructions: self
                .instructions_file
                .clone()
                .filter(|_| request.instructions),
            // The skill prompts need the program's folders and are filled in below.
            prompt: request
                .prompt
                .filter(|prompt| !prompt.is_skill())
                .and_then(|prompt| {
                    self.start_prompts
                        .as_ref()
                        .map(|texts| texts.text(prompt).to_owned())
                }),
            sub_agent: request.sub_agent,
            hint: None,
            model: None,
            project: None,
        };
        let stored = cli_session_id.map(cli_session::validate).transpose()?;
        let agent = self.agent(profile_id)?;
        // The models the menu offered: Codex CLI's own current list where it keeps one.
        let mut profile_now = agent.profile.clone();
        if !profile_now.model_spec().offered().is_empty() {
            if let Some(models) = live_models(&agent) {
                profile_now.models = Some(models);
            }
        }
        // A new start with a model that cannot start is an error, never the program's default.
        // A restore, a restart or a reopened recent session (`resume`) brings a stored choice
        // that may be gone since (the catalog or the profile changed): it starts without it.
        let mut extras = extras;
        let store = Arc::clone(&self.shared.secrets);
        let has_key = |owner: KeyOwner| match owner {
            KeyOwner::Cloud(provider) => crate::cloud_models::key_stored(store.as_ref(), provider),
            KeyOwner::Local(server) => crate::local_keys::key_stored(store.as_ref(), server),
        };
        let addresses = self.local_addresses.current();
        let (launch, chosen) =
            model_for_start(&profile_now, request.model, resume, &has_key, &addresses)
                .map_err(ManagerError::from)?;
        extras.model = launch;
        if let Some(prompt) = request.prompt.filter(|prompt| prompt.is_skill()) {
            let known: Vec<&crate::agent_catalog::SkillDirs> = self
                .catalog
                .iter()
                .filter_map(|entry| entry.skill_dirs.as_ref())
                .collect();
            extras.prompt = Some(crate::skills::prompt_text(
                self.start_prompts.as_ref(),
                prompt,
                request.skill.as_ref(),
                agent.prompting.skill_dirs.as_ref(),
                &known,
            )?);
        }
        if let Some(name) = &extras.sub_agent {
            if !crate::agent_defs::valid_name(name) {
                return Err(ManagerError::InvalidSubAgent(name.clone()));
            }
            if agent.prompting.agent_args.is_none() {
                return Err(ManagerError::NoSubAgentStart(agent.profile.name.clone()));
            }
        }
        if mode == SessionMode::Team {
            let ready = self
                .team_ready_for(std::slice::from_ref(&agent))
                .get(agent.id())
                .copied()
                .unwrap_or(false);
            team_allowed(&agent, ready, cwd.as_deref())?;
        }
        let title = agent.profile.name.clone();
        let resume = resume
            && extras
                .model
                .as_ref()
                .and_then(|model| model.adapter)
                .is_none_or(LocalAdapter::resumes);
        let plan = Plan::first(&agent.profile, resume, stored.as_deref());
        let kind = Start {
            kind: SessionKind::Agent,
            mode,
        };
        self.start(agent, cwd, size, plan, kind, (extras, chosen), title, sink)
    }

    /// Like [`Self::create`]; with `resume` the program starts with `command` + `resume_args`
    /// instead of `args`, if the profile has any (otherwise normally, `resumed` stays `false`).
    /// If this attempt ends within [`RESUME_WINDOW`] with a nonzero exit code, one
    /// normal start follows ([`SessionEvent::ResumeFallback`]).
    pub fn create_with(
        &self,
        profile_id: &str,
        cwd: Option<PathBuf>,
        size: TermSize,
        resume: bool,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        self.create_resuming(
            profile_id,
            cwd,
            size,
            resume,
            None,
            SessionMode::Private,
            sink,
        )
    }

    /// Starts a program update as a normal session (`kind: update`, title
    /// "Update: <name>"). Only the plan's command runs ([`Self::update_plan`]: the profile's
    /// `update_hint`, the program's self-updater or its installer's update), as argv without a
    /// shell ([`updates::update_agent`]); the command text never comes from the frontend.
    /// Restarting the session repeats the update. If an update is already running for the
    /// profile, the result is [`ManagerError::UpdateRunning`].
    ///
    /// The working folder is always the user's home folder: neither the frontend nor the profile's
    /// fixed folder chooses it ([`updates::update_agent`] drops that folder), so no foreign
    /// project's `.npmrc` or `pip.conf` steers the installer. On Windows the update also runs
    /// without the program lookup in its folder ([`no_cwd_lookup`]).
    pub fn create_update(
        &self,
        profile_id: &str,
        size: TermSize,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        self.create_update_checked(profile_id, None, size, sink)
    }

    /// [`Self::create_update`] that first compares the plan with the one the user saw
    /// (`expected`, [`UpdatePlan::fingerprint`]); a different plan is refused with
    /// [`ManagerError::PlanChanged`] instead of running something that was not shown.
    pub fn create_update_checked(
        &self,
        profile_id: &str,
        expected: Option<&str>,
        size: TermSize,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        let (agent, plan) = self.update_plan(profile_id)?;
        if expected.is_some_and(|expected| expected != plan.fingerprint()) {
            return Err(ManagerError::PlanChanged(agent.profile.name.clone()));
        }
        let updater = updates::update_agent(&agent, &plan).map_err(|reason| {
            ManagerError::NoUpdateCommand {
                profile: agent.profile.name.clone(),
                reason,
            }
        })?;
        let title = format!("Update: {}", agent.profile.name);
        let plan = Plan::normal(&updater.profile, None);
        let kind = Start {
            kind: SessionKind::Update,
            mode: SessionMode::Private,
        };
        // An installer, not the agent: no instructions, no prompt.
        let extras = StartExtras::default();
        self.start(updater, None, size, plan, kind, (extras, None), title, sink)
    }

    /// Starts the install of a missing program as a visible session of its own, kind `Update` so
    /// the window treats it like one (never saved, never repeated on the next start). The
    /// command is the catalog's, run through [`crate::install_run`]; the first output line shows
    /// the exact argv. Restarting the session repeats the install. Like an update it runs in the
    /// home folder and, if one is running for the profile, answers
    /// [`ManagerError::UpdateRunning`].
    pub fn create_install(
        &self,
        profile_id: &str,
        size: TermSize,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        let agent = self.agent(profile_id)?;
        let name = agent.profile.name.clone();
        if agent.resolve(path.as_deref(), pathext.as_deref()).is_some() {
            return Err(ManagerError::AlreadyInstalled(name));
        }
        let argv = agent
            .install_command(path.as_deref(), pathext.as_deref())
            .ok_or_else(|| ManagerError::NoInstallCommand(name.clone()))?;
        let mut parts = argv.into_iter();
        let program = parts
            .next()
            .ok_or_else(|| ManagerError::NoInstallCommand(name.clone()))?;
        let installer = updates::runner_agent(&agent, program, parts.collect());
        let plan = Plan::normal(&installer.profile, None);
        let kind = Start {
            kind: SessionKind::Update,
            mode: SessionMode::Private,
        };
        self.start(
            installer,
            None,
            size,
            plan,
            kind,
            (StartExtras::default(), None),
            format!("Install: {name}"),
            sink,
        )
    }

    /// The working folder of a running Claude Code session (its program's sub-agent source is
    /// Claude Code's), whose own `/` commands the session menu offers. `None` for any other
    /// session, one that ended or an update session.
    pub fn claude_session_folder(&self, id: SessionId) -> Option<PathBuf> {
        let sessions = lock(&self.shared.sessions);
        let entry = sessions.get(&id)?;
        (entry.agent.profile.sub_agents == Some(subagents::SubAgentKind::Claude)
            && entry.info.status == Status::Running
            && entry.info.kind != SessionKind::Update)
            .then(|| entry.info.cwd.clone())
    }

    /// The catalog's programs that read skills, with their folders and switch (ADR 0039).
    pub fn skill_sources(&self) -> Vec<crate::skills::Source> {
        self.catalog
            .iter()
            .filter_map(|agent| {
                Some(crate::skills::Source {
                    program: agent.id.clone(),
                    dirs: agent.skill_dirs.clone()?,
                    switch: agent.skill_switch,
                })
            })
            .collect()
    }

    fn agent(&self, profile_id: &str) -> Result<Agent, ManagerError> {
        let find = || self.agents().iter().find(|a| a.id() == profile_id).cloned();
        // A restored WSL session may start before the first detection is done.
        let found = match find() {
            None if profile_id.starts_with(wsl::ID_PREFIX) => {
                self.ensure_wsl();
                find()
            }
            found => found,
        };
        found.ok_or_else(|| ManagerError::UnknownProfile(profile_id.to_owned()))
    }

    #[allow(clippy::too_many_arguments)] // All values belong to exactly this one start.
    fn start(
        &self,
        agent: Agent,
        cwd: Option<PathBuf>,
        size: TermSize,
        plan: Plan,
        start: Start,
        (mut extras, chosen): (StartExtras, Option<StartModel>),
        title: String,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        let Start { kind, mode } = start;
        let size = size.clamped();
        let profile = &agent.profile;
        // A folder fixed in the profile wins over the one chosen in the sidebar.
        let cwd = profile
            .cwd
            .clone()
            .or(cwd)
            .unwrap_or_else(|| self.home.clone());
        check_cwd(&cwd)?;

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        // Register first, then start: if the process exits at once, the threads find their session.
        // Check and register under the same lock so two quick clicks do not both
        // start an update, and two restores of one id do not both resume that conversation.
        let plan = {
            let mut sessions = lock(&self.shared.sessions);
            if kind == SessionKind::Update && update_running(&sessions, &profile.id, None) {
                return Err(ManagerError::UpdateRunning(agent.profile.name.clone()));
            }
            // Two processes writing one conversation would corrupt it: the second starts fresh.
            let taken = plan
                .cli_session_id
                .as_deref()
                .is_some_and(|cli| cli_session_in_use(&sessions, cli));
            let plan = if taken {
                Plan::normal(profile, None)
            } else {
                plan
            };
            let mut info =
                SessionInfo::new(id, profile.id.clone(), title, cwd.clone(), now_millis());
            info.resumed = plan.resume;
            info.kind = kind;
            info.mode = mode;
            info.sub_agent.clone_from(&extras.sub_agent);
            info.model = chosen;
            set_cli_session(&mut info, &agent, plan.cli_session_id.clone());
            sessions.insert(
                id,
                Entry {
                    info,
                    agent: agent.clone(),
                    generation: 0,
                    runtime: None,
                    size,
                    instructions: extras.instructions.clone(),
                    sub_agent: extras.sub_agent.clone(),
                    model: extras.model.clone(),
                    kill_requested: false,
                    // Without an id (`--continue`) Hangar does not know the conversation; the
                    // one its fallback starts is new.
                    resuming: if plan.resume && plan.cli_session_id.is_some() {
                        Resuming::First
                    } else {
                        Resuming::No
                    },
                    unattended: None,
                },
            );
            plan
        };
        // A first prompt belongs to a fresh conversation, never to a resumed one.
        if plan.resume {
            extras.prompt = None;
        }
        let launch = Launch {
            args: &plan.args,
            resume: plan.resume,
            kind,
            mode,
            extras,
        };

        match spawn(
            &self.shared,
            id,
            0,
            &agent,
            &launch,
            &cwd,
            size,
            Arc::new(sink),
        ) {
            Ok(runtime) => self.shared.attach(id, 0, runtime),
            Err(error) => {
                let mut sessions = lock(&self.shared.sessions);
                sessions.remove(&id);
                self.shared.gate_ended(id);
                Err(error)
            }
        }
    }

    /// Starts the session's program again. Normally that is a new conversation. When the session
    /// was resuming one and did not end by itself with code 0, it resumes that conversation again
    /// instead: Claude Code asks before it continues a conversation of another account, and its
    /// preselected answer ends the program with code 1, and stopping the process in Hangar ends
    /// the program, not the conversation. Neither must cost the user the conversation.
    pub fn restart(
        &self,
        id: SessionId,
        size: TermSize,
        sink: impl EventSink,
    ) -> Result<SessionInfo, ManagerError> {
        let (agent, cwd, generation, kind, mode, plan) = {
            let mut sessions = lock(&self.shared.sessions);
            let (kind, profile_id) = sessions
                .get(&id)
                .map(|e| (e.info.kind, e.info.profile_id.clone()))
                .ok_or(ManagerError::UnknownSession(id))?;
            if kind == SessionKind::Update && update_running(&sessions, &profile_id, Some(id)) {
                let name = sessions
                    .get(&id)
                    .map_or(profile_id.clone(), |e| e.agent.profile.name.clone());
                return Err(ManagerError::UpdateRunning(name));
            }
            // Two processes writing one conversation would corrupt it.
            let free = sessions
                .get(&id)
                .and_then(|e| e.info.cli_session_id.clone())
                .filter(|cli| !cli_session_in_use(&sessions, cli));
            let entry = sessions
                .get_mut(&id)
                .ok_or(ManagerError::UnknownSession(id))?;
            if entry.info.status != Status::Exited {
                return Err(ManagerError::StillRunning(id));
            }
            let unfinished = entry.info.exit_code != Some(0) || entry.kill_requested;
            // Without `resume_id_args`, `--continue` could pick another conversation.
            let by_id = entry.agent.profile.resume_id_args().is_some();
            let retry = free.filter(|_| entry.resuming != Resuming::No && unfinished && by_id);
            entry.info.mark_restarting()?;
            entry.generation += 1;
            entry.size = size.clamped();
            entry.kill_requested = false;
            // Otherwise a fresh conversation under a new id: the old id may already name one.
            let plan = Plan::first(&entry.agent.profile, retry.is_some(), retry.as_deref());
            entry.info.resumed = plan.resume;
            entry.resuming = if plan.resume {
                Resuming::Retry
            } else {
                Resuming::No
            };
            set_cli_session(&mut entry.info, &entry.agent, plan.cli_session_id.clone());
            (
                entry.agent.clone(),
                entry.info.cwd.clone(),
                entry.generation,
                kind,
                (
                    entry.info.mode,
                    (
                        entry.instructions.clone(),
                        entry.sub_agent.clone(),
                        entry.model.clone(),
                    ),
                ),
                plan,
            )
        };
        let (mode, instructions) = mode;
        match spawn(
            &self.shared,
            id,
            generation,
            &agent,
            &Launch {
                resume: plan.resume,
                ..Launch::normal(&plan.args, kind, mode, instructions)
            },
            &cwd,
            size,
            Arc::new(sink),
        ) {
            Ok(runtime) => self.shared.attach(id, generation, runtime),
            Err(error) => {
                if let Some(entry) = lock(&self.shared.sessions).get_mut(&id) {
                    let _ = entry.info.mark_exited(None);
                    self.shared.gate_ended(id);
                }
                Err(error)
            }
        }
    }

    /// Queues `data` for the session's input thread without waiting. A full queue (the program
    /// does not read) is [`ManagerError::Busy`]; more than [`MAX_WRITE`] bytes are refused.
    pub fn write(&self, id: SessionId, data: &str) -> Result<(), ManagerError> {
        if data.len() > MAX_WRITE {
            return Err(ManagerError::InputTooLarge {
                len: data.len(),
                max: MAX_WRITE,
            });
        }
        let sessions = lock(&self.shared.sessions);
        let runtime = running(&sessions, id)?;
        runtime
            .input
            .try_send(data.as_bytes().to_vec())
            .map_err(|error| match error {
                TrySendError::Full(_) => ManagerError::Busy(id),
                TrySendError::Disconnected(_) => ManagerError::NotRunning(id),
            })
    }

    pub fn resize(&self, id: SessionId, size: TermSize) -> Result<(), ManagerError> {
        let size = size.clamped();
        let master = {
            let mut sessions = lock(&self.shared.sessions);
            let master = Arc::clone(&running(&sessions, id)?.master);
            if let Some(entry) = sessions.get_mut(&id) {
                entry.size = size;
            }
            master
        };
        let master = lock(&master);
        if let Some(master) = master.as_ref() {
            master.resize(size.to_pty()).map_err(pty_error)?;
        }
        Ok(())
    }

    /// Acknowledgements for exited sessions are harmless and get ignored.
    pub fn ack(&self, id: SessionId, bytes: usize) -> Result<(), ManagerError> {
        let sessions = lock(&self.shared.sessions);
        let entry = sessions.get(&id).ok_or(ManagerError::UnknownSession(id))?;
        if let Some(runtime) = &entry.runtime {
            runtime.flow.ack(bytes);
        }
        Ok(())
    }

    pub fn kill(&self, id: SessionId) -> Result<(), ManagerError> {
        let mut sessions = lock(&self.shared.sessions);
        running(&sessions, id)?.kill()?;
        if let Some(entry) = sessions.get_mut(&id) {
            entry.kill_requested = true;
        }
        Ok(())
    }

    /// The program of session `id` now runs the conversation `cli_session_id`, as its own prompt
    /// hook says: `/clear` starts a new one in the same process, `/resume` takes up another.
    /// Everything that follows the conversation (context, costs, sub-agents, resuming) goes on
    /// with it. Ignored: anything but a UUID, a program that resumes no conversation by its id, a
    /// session without a running process, and an id another session runs under.
    pub fn adopt_conversation(&self, id: SessionId, cli_session_id: &str) {
        let Ok(cli_session_id) = cli_session::validate(cli_session_id) else {
            return;
        };
        let mut sessions = lock(&self.shared.sessions);
        if cli_session_in_use(&sessions, &cli_session_id) {
            return;
        }
        let Some(entry) = sessions.get_mut(&id) else {
            return;
        };
        let Some(runtime) = &entry.runtime else {
            return;
        };
        if entry.agent.profile.resume_id_args().is_none() {
            return;
        }
        let sink = Arc::clone(&runtime.sink);
        set_cli_session(&mut entry.info, &entry.agent, Some(cli_session_id.clone()));
        let sub_agents = entry.info.sub_agents;
        drop(sessions);
        sink.emit(SessionEvent::Conversation {
            cli_session_id,
            sub_agents,
        });
    }

    pub fn rename(&self, id: SessionId, title: &str) -> Result<SessionInfo, ManagerError> {
        let title = session_title(title)?;
        let mut sessions = lock(&self.shared.sessions);
        let entry = sessions
            .get_mut(&id)
            .ok_or(ManagerError::UnknownSession(id))?;
        entry.info.title = title;
        Ok(entry.info.clone())
    }

    /// What the sub-agent view needs to find the session's transcripts: the program's source,
    /// the conversation id and working folder, and only the source's path variables from the
    /// profile environment.
    pub fn sub_agent_target(&self, id: SessionId) -> Result<subagents::Target, ManagerError> {
        let sessions = lock(&self.shared.sessions);
        let entry = sessions.get(&id).ok_or(ManagerError::UnknownSession(id))?;
        let (Some(kind), Some(session)) = (
            entry.agent.profile.sub_agents,
            entry.info.cli_session_id.clone(),
        ) else {
            return Err(ManagerError::NoSubAgents(id));
        };
        let env = kind
            .env_names()
            .iter()
            .filter_map(|name| {
                let value = entry.agent.profile.env.get(*name)?;
                Some(((*name).to_owned(), value.clone()))
            })
            .collect();
        Ok(subagents::Target {
            kind,
            session,
            cwd: entry.info.cwd.clone(),
            env,
            home: self.home.clone(),
        })
    }

    /// The transcript target of a conversation of the program `profile_id` in `cwd`, for entries
    /// that are no running session (the recently opened list); `None` for a program without
    /// transcripts Hangar reads and for an id that is no conversation id.
    pub fn transcript_target(
        &self,
        profile_id: &str,
        cwd: &str,
        cli_session_id: &str,
    ) -> Option<subagents::Target> {
        let agents = self.agents();
        let agent = agents.iter().find(|agent| agent.id() == profile_id)?;
        let kind = agent.profile.sub_agents?;
        let session = crate::persist::normalize_key(cli_session_id).ok()?;
        let env = kind
            .env_names()
            .iter()
            .filter_map(|name| {
                let value = agent.profile.env.get(*name)?;
                Some(((*name).to_owned(), value.clone()))
            })
            .collect();
        Some(subagents::Target {
            kind,
            session,
            cwd: PathBuf::from(cwd),
            env,
            home: self.home.clone(),
        })
    }

    /// The transcript target of a session and its program's name, for the session report
    /// (`crate::report`); the same sessions as the sub-agent view.
    pub fn report_target(
        &self,
        id: SessionId,
    ) -> Result<(subagents::Target, String), ManagerError> {
        let target = self.sub_agent_target(id)?;
        let program = lock(&self.shared.sessions)
            .get(&id)
            .map(|entry| entry.agent.profile.name.clone())
            .ok_or(ManagerError::UnknownSession(id))?;
        Ok((target, program))
    }

    /// Every session whose program keeps transcripts Hangar can read (the same ones as the
    /// sub-agent view), for the context meter (`context_usage`) and the rows' sub-agent count
    /// (`subagent_counts`).
    pub fn context_targets(&self) -> Vec<(SessionId, subagents::Target)> {
        let ids: Vec<SessionId> = lock(&self.shared.sessions).keys().copied().collect();
        ids.into_iter()
            .filter_map(|id| Some((id, self.sub_agent_target(id).ok()?)))
            .collect()
    }

    /// [`Self::context_targets`] with each session's title and program name, for the cost
    /// overview (`cost_service`).
    pub fn cost_targets(&self) -> Vec<crate::cost_service::CostTarget> {
        let names = self.profile_names();
        let infos: HashMap<SessionId, SessionInfo> = self
            .list()
            .into_iter()
            .map(|info| (info.id, info))
            .collect();
        self.context_targets()
            .into_iter()
            .filter_map(|(id, target)| {
                let info = infos.get(&id)?;
                Some(crate::cost_service::CostTarget {
                    id,
                    target,
                    title: info.title.clone(),
                    program: names
                        .get(&info.profile_id)
                        .cloned()
                        .unwrap_or_else(|| info.profile_id.clone()),
                })
            })
            .collect()
    }

    /// The names of the programs of running sessions that are no shell and no Claude Code (whose
    /// sessions without a conversation id are a rarity of their own) and that
    /// [`Self::cost_targets`] leaves out:
    /// their usage logs cannot be tied to a session, so the cost overview names them instead of
    /// showing zero. Each name once, sorted.
    pub fn uncounted_programs(&self) -> Vec<String> {
        let counted: HashSet<SessionId> = self
            .context_targets()
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        let running: Vec<String> = lock(&self.shared.sessions)
            .iter()
            .filter(|(id, e)| {
                e.info.kind == SessionKind::Agent
                    && e.info.status != Status::Exited
                    && !counted.contains(id)
            })
            .map(|(_, e)| e.info.profile_id.clone())
            .collect();
        let names = self.profile_names();
        let mut programs: Vec<String> = running
            .iter()
            .filter(|profile_id| {
                let key = self.usage_program(profile_id);
                key != "claude" && !key.starts_with("shell:")
            })
            .map(|profile_id| {
                names
                    .get(profile_id)
                    .cloned()
                    .unwrap_or_else(|| profile_id.clone())
            })
            .collect();
        programs.sort();
        programs.dedup();
        programs
    }

    /// What the process tree of each running session uses right now (`resources.rs`). The trees
    /// are cloned under the session lock and asked after it is released: a few system calls per
    /// session on Windows, one pass over `/proc` on Linux.
    pub fn tree_usages(&self) -> Vec<(SessionId, TreeUsage)> {
        let (ids, trees): (Vec<SessionId>, Vec<Arc<ProcTree>>) = lock(&self.shared.sessions)
            .iter()
            .filter_map(|(id, entry)| {
                Some((*id, Arc::clone(entry.runtime.as_ref()?.tree.as_ref()?)))
            })
            .unzip();
        ids.into_iter()
            .zip(proctree::usages(&trees))
            .filter_map(|(id, usage)| Some((id, usage?)))
            .collect()
    }

    /// Whether [`Self::set_cpu_limit`] can cap anything on this computer.
    pub fn cpu_limit_supported(&self) -> bool {
        self.shared.limit_group.is_some()
    }

    /// Caps the CPU of all sessions together, running and future ones, at `percent` of the whole
    /// machine (a Microsoft Store program on its own, [`LimitGroup`]); `None` lifts the cap.
    pub fn set_cpu_limit(&self, percent: Option<u8>) -> std::io::Result<()> {
        match (&self.shared.limit_group, percent) {
            (Some(group), percent) => group.set_cpu(percent),
            (None, None) => Ok(()),
            (None, Some(_)) => Err(std::io::ErrorKind::Unsupported.into()),
        }
    }

    /// Ends the process (if it is running) and removes the session.
    pub fn close(&self, id: SessionId) -> Result<(), ManagerError> {
        let entry = {
            let mut sessions = lock(&self.shared.sessions);
            let entry = sessions
                .remove(&id)
                .ok_or(ManagerError::UnknownSession(id))?;
            self.shared.gate_ended(id);
            entry
        };
        if let Some(runtime) = entry.runtime {
            runtime.flow.close();
            // Failure usually means the process was already gone. Dropping `runtime` cleans up the rest.
            let _ = runtime.kill();
        }
        Ok(())
    }

    /// Ends all sessions when the app closes, and returns only once every tree got its last
    /// signal ([`proctree::end_all`]): on Unix at most [`proctree::KILL_GRACE`] for all sessions
    /// together, then SIGKILL, so no program that ignores SIGHUP outlives Hangar.
    pub fn shutdown(&self) {
        let entries: Vec<Entry> = {
            let mut sessions = lock(&self.shared.sessions);
            let entries: Vec<Entry> = sessions.drain().map(|(_, e)| e).collect();
            for entry in &entries {
                self.shared.gate_ended(entry.info.id);
            }
            entries
        };
        let runtimes: Vec<Runtime> = entries.into_iter().filter_map(|e| e.runtime).collect();
        let mut trees = Vec::new();
        for runtime in &runtimes {
            runtime.flow.close();
            match &runtime.tree {
                Some(tree) => trees.push(Arc::clone(tree)),
                // Failure usually means the process was already gone.
                None => {
                    let _ = lock(&runtime.killer).kill();
                }
            }
        }
        proctree::end_all(&trees);
        drop(runtimes);
    }
}

fn installed_entry(
    agent: &Agent,
    path: Option<&std::ffi::OsStr>,
    pathext: Option<&std::ffi::OsStr>,
) -> Option<(Agent, PathBuf)> {
    let program = agent.resolve(path, pathext)?.program;
    let mut agent = agent.clone();
    updates::enrich(&mut agent, &program, &SystemProbe);
    Some((agent, program))
}

/// The conversation id of the process that starts now, and whether sub-agents can be shown.
fn set_cli_session(info: &mut SessionInfo, agent: &Agent, cli_session_id: Option<String>) {
    info.sub_agents = agent.profile.sub_agents.is_some() && cli_session_id.is_some();
    info.cli_session_id = cli_session_id;
}

/// A session that has not exited runs (or is about to run) under this conversation id.
fn cli_session_in_use(sessions: &HashMap<SessionId, Entry>, cli_session_id: &str) -> bool {
    sessions.values().any(|e| {
        e.info.status != Status::Exited && e.info.cli_session_id.as_deref() == Some(cli_session_id)
    })
}

fn running(sessions: &HashMap<SessionId, Entry>, id: SessionId) -> Result<&Runtime, ManagerError> {
    let entry = sessions.get(&id).ok_or(ManagerError::UnknownSession(id))?;
    entry.runtime.as_ref().ok_or(ManagerError::NotRunning(id))
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn spawn_thread(name: String, body: impl FnOnce() + Send + 'static) -> Result<(), ManagerError> {
    thread::Builder::new().name(name).spawn(body)?;
    Ok(())
}

/// The installed version of a program whose gate settings depend on it (Claude Code's hook
/// `onFailure`, [`crate::gate::claude_blocks_on_failure`]), from the cached version query;
/// `None` for every other program, without a version source or when it is not known.
fn gate_version(shared: &Shared, agent: &Agent, program: &Path) -> Option<String> {
    if agent.capabilities.gate_format() != Some(crate::agent_catalog::HookFormat::ClaudeSettings) {
        return None;
    }
    let source = lock(&shared.versions).clone()?;
    source
        .versions(&[(agent.clone(), program.to_path_buf())])
        .remove(agent.id())
        .flatten()
}

/// Whether `program` is the shim of a global npm install of one of the agent's npm packages and
/// starts Node.js: without it the shell prints a raw error inside the terminal. The folder layout
/// is the cheap first filter; the shim's own first bytes decide (a package that ships a native
/// program, such as OpenCode's `opencode.exe`, is started by its shim without Node.js).
fn runs_on_node(agent: &Agent, program: &Path) -> bool {
    let probe = crate::install_source::SystemProbe;
    let packages = agent
        .profile
        .packages
        .iter()
        .filter_map(|p| p.npm.as_deref());
    let variants = agent.npm_variants.iter().map(|v| v.npm.as_str());
    packages
        .chain(variants)
        .any(|name| crate::install_source::in_npm_package(program, name, &probe))
        && crate::tools::shim_needs_node(program)
}

#[allow(clippy::too_many_arguments)] // All values belong to exactly this one start.
fn spawn(
    shared: &Arc<Shared>,
    id: SessionId,
    generation: u64,
    agent: &Agent,
    launch: &Launch<'_>,
    cwd: &Path,
    size: TermSize,
    sink: Arc<dyn EventSink>,
) -> Result<Runtime, ManagerError> {
    let path = std::env::var_os("PATH");
    let pathext = std::env::var_os("PATHEXT");
    let program = agent
        .resolve(path.as_deref(), pathext.as_deref())
        .ok_or_else(|| ManagerError::CommandNotFound(agent.command_label()))?
        .program;
    if runs_on_node(agent, &program)
        && !crate::tools::node_for(&program, path.as_deref(), pathext.as_deref())
    {
        return Err(ManagerError::NodeMissing(agent.profile.name.clone()));
    }
    let profile = &agent.profile;
    let args = launch.args.to_vec();
    // Only team sessions get the gate; update sessions never: they run an installer, not the
    // agent.
    let own_hooks = agent
        .capabilities
        .gate_format()
        .is_some_and(|format| format.conflicts_with(&args, &profile.env, &profile.secret_env));
    // What the working folder's own settings do to the hooks (repo_hooks.rs): read for every
    // agent start, private ones too, since their notice hooks can be switched off the same way.
    let repo = match (launch.kind, shared.launch_gate()) {
        (SessionKind::Agent, Some(gate)) if !own_hooks => gate.repo_status(id, agent, cwd, &args),
        _ => None,
    };
    // Kimi's gate lives in the person's own file: where Hangar cannot vouch for it, the team
    // session does not start at all, also on a restart.
    let needs_entry = launch.kind == SessionKind::Agent
        && launch.mode == SessionMode::Team
        && needs_user_entry(agent);
    if needs_entry
        && (own_hooks
            || crate::hook_recipes::admin_settings_present(
                crate::agent_catalog::HookFormat::KimiUserConfig,
            ))
    {
        return Err(ManagerError::HookEntryBypassed(profile.name.clone()));
    }
    let plan = match (launch.kind, launch.mode, shared.launch_gate()) {
        (SessionKind::Agent, SessionMode::Team, Some(gate)) if own_hooks && gate.applies(agent) => {
            GatePlan::Unavailable(GateStatus::ProfileSettings)
        }
        (SessionKind::Agent, SessionMode::Team, Some(gate))
            if repo.is_some_and(GateStatus::refuses_gate) && gate.applies(agent) =>
        {
            repo.map_or(GatePlan::Skip, GatePlan::Unavailable)
        }
        (SessionKind::Agent, SessionMode::Team, Some(gate)) => {
            let version = gate_version(shared, agent, &program);
            gate.prepare(id, agent, &program, &args, version.as_deref(), cwd)
        }
        _ => GatePlan::Skip,
    };
    // The hooks still go in where the folder's settings may switch them off: if they run after
    // all, the gate works; the session just never claims it does.
    let gate_status = match (&plan, repo) {
        (GatePlan::Launch(_), Some(GateStatus::RepoSettings)) => GateStatus::RepoSettings,
        _ => plan.status(),
    };
    let gate = match plan {
        GatePlan::Launch(launch) => Some(launch),
        GatePlan::Skip | GatePlan::Unavailable(_) => None,
    };
    // A private agent session gets the report-only notice hooks (ADR 0016) in the gate's place:
    // the same start arguments and environment, but no gate, so its status stays as it is. A
    // profile with settings of its own keeps them.
    let gate = match (launch.kind, launch.mode, shared.launch_gate()) {
        (SessionKind::Agent, SessionMode::Private, Some(launcher)) if !own_hooks => {
            let version = gate_version(shared, agent, &program);
            launcher.notify(id, agent, &program, version.as_deref())
        }
        _ => gate,
    };
    // Without hooks of Hangar's the status line comes alone; it rides along with them otherwise,
    // since Claude Code takes one `--settings` only. A profile with settings of its own keeps
    // them.
    let gate = match (launch.kind, gate, shared.launch_gate()) {
        (SessionKind::Agent, None, Some(launcher)) if !own_hooks => {
            launcher.status_only(agent, &program, &args)
        }
        (_, gate, _) => gate,
    };
    let status_line = gate.as_ref().is_some_and(|gate| gate.status_line);
    // Update sessions run an installer, never the agent: neither instructions nor a prompt.
    let batch = batch::is_batch(&program);
    let models = if launch.kind == SessionKind::Agent {
        shared.model_launch(agent, batch)
    } else {
        agent_models::ModelLaunch::default()
    };
    // Private and team sessions alike may send (partner projects, link groups); an installer
    // never.
    let send = match (launch.kind, shared.launch_send()) {
        (SessionKind::Agent, Some(send)) => send.prepare(id, cwd, agent, &program, &args),
        _ => SendLaunch::default(),
    };
    let extra = if launch.kind == SessionKind::Agent {
        let extras = StartExtras {
            hint: send.hint.clone(),
            // The project's own HANGAR.md rides along with the global one only, and only as the
            // copy of a text the person allowed (ADR 0033, project_trust.rs): a cloned
            // repository's file never reaches the agent's system instructions unread.
            project: launch.extras.instructions.as_deref().and_then(|global| {
                let file = instructions::project_file(cwd, global)?;
                crate::project_trust::allowed_copy(global.parent()?, &file)
            }),
            ..launch.extras.clone()
        };
        let (before, after) = extra_args(agent, &program, &extras);
        (with_overrides(before, &models), after)
    } else {
        (Vec::new(), Vec::new())
    };
    // The model's arguments after the start arguments, before the sub-agent and the first
    // prompt; never dropped for length, like the start arguments.
    let model = launch
        .extras
        .model
        .as_ref()
        .filter(|_| launch.kind == SessionKind::Agent);
    let start = with_model(args, model);
    // A server that refused the stored key answers nothing else: the start says so instead of
    // sending that key again or starting a program that fails inside.
    if let Some(book) = lock(&shared.local_addresses).as_ref() {
        refused_key(model, book)?;
    }
    still_listed(shared, model)?;
    // OpenCode is asked itself below; an older version of another program would skip a setting
    // or a model name without a word.
    let checked = model
        .and_then(|model| model.adapter)
        .filter(|adapter| *adapter != LocalAdapter::Opencode);
    if let Some((adapter, from)) = checked.and_then(|adapter| {
        crate::local_adapter::minimum_version(adapter).map(|from| (adapter, from))
    }) {
        let source = lock(&shared.versions).clone();
        let version = source.and_then(|source| {
            source
                .versions(&[(agent.clone(), program.to_path_buf())])
                .remove(agent.id())
                .flatten()
        });
        if !crate::local_adapter::supported(adapter, version.as_deref()) {
            return Err(ModelError::NeedsVersion {
                program: profile.name.clone(),
                version: from,
            }
            .into());
        }
    }
    // A cloud model's key, read from the keychain now: without it the process does not start, so
    // a session never runs with an empty key or falls back to another provider unasked.
    let model_env = model_env(shared.secrets.as_ref(), model, &|server, base| {
        lock(&shared.local_addresses)
            .as_ref()
            .is_some_and(|book| key_goes_to(book, server, base))
    })?;
    let no_cwd_lookup = no_cwd_lookup(launch.kind, agent.source, batch, &program);
    // argv array, never an assembled shell string.
    let mut command = CommandBuilder::new(&program);
    crate::child_env::apply(&mut command, &profile.env, no_cwd_lookup);
    for (name, value) in &models.env {
        command.env(name, value);
    }
    // Straight into the child's environment; the values are not kept anywhere else.
    let secrets = secrets::for_launch(shared.secrets.as_ref(), &profile.id, &profile.secret_env);
    let adapted = adapt_local_model(
        shared,
        agent,
        model,
        &command,
        &secrets,
        gate.as_ref(),
        &start,
    )?;
    let parts = ArgParts {
        start,
        gate: gate.as_ref(),
        send: &send.prepend,
        local: &adapted.args,
        cwd_flag: agent
            .cwd_flag
            .map(|flag| (flag, cwd.to_string_lossy().into_owned())),
    };
    let args = parts.fitting(&program.to_string_lossy(), extra, &agent.profile.name);
    if batch {
        batch::check(&program, &args).map_err(|reason| ManagerError::UnsafeBatch {
            program: program.display().to_string(),
            reason,
        })?;
    }

    command.args(&args);
    command.cwd(cwd);
    let pair = native_pty_system()
        .openpty(size.to_pty())
        .map_err(pty_error)?;
    apply_secrets_then_model(&mut command, &secrets, &model_env);
    // Last, so no profile variable can replace the gate's token.
    for (name, value) in gate.iter().flat_map(|gate| &gate.env) {
        command.env(name, value.as_str());
    }
    for (name, value) in &adapted.env {
        command.env(name, value.as_str());
    }
    for (name, value) in &send.env {
        command.env(name, value.as_str());
    }
    // At the end, after the profile's own `PATH`: every program of the user's comes first, and
    // `hangar-send` is a name no other program has.
    if let Some(path) = send
        .path_dir
        .as_deref()
        .and_then(|dir| path_with(dir, command.get_env("PATH")))
    {
        command.env("PATH", path);
    }
    // Read from what the child gets, after everything that sets a variable.
    if needs_entry && !crate::kimi_hook::ready_in(&command) {
        return Err(ManagerError::HookEntryMissing(profile.name.clone()));
    }
    if let Some(model) = model.filter(|model| model.adapter == Some(LocalAdapter::Opencode)) {
        let id = model
            .env
            .iter()
            .find(|(name, _)| name == MODEL_ENV)
            .map(|(_, value)| value.as_str())
            .unwrap_or_default();
        if !opencode_stays_local(&program, &command, cwd, id, LIST_LIMIT) {
            return Err(ModelError::ProviderExcluded(profile.name.clone()).into());
        }
    }
    // Arguments of the profile's own can name another Hermes profile with keys of its own.
    if profile.args.is_empty()
        && model.is_some_and(|model| model.own_key && model.adapter == Some(LocalAdapter::Hermes))
        && hermes_lacks_key(&program, &command, cwd, LIST_LIMIT)
    {
        return Err(ModelError::NoOwnKey {
            program: profile.name.clone(),
            provider: crate::start_model::CloudProvider::Openrouter.name(),
        }
        .into());
    }
    if let Some(adapter) = model.and_then(|model| model.adapter) {
        let variable = |name: &str| {
            command
                .get_env(name)
                .and_then(|value| value.to_str())
                .map(str::to_owned)
        };
        if let Some(file) = crate::local_guard::redirecting_file(adapter, cwd, &variable) {
            return Err(ModelError::SettingsRedirect {
                program: profile.name.clone(),
                file: file.display().to_string(),
            }
            .into());
        }
    }
    let started = Instant::now();
    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| spawn_failed(&program, error.as_ref()))?;
    // Close our end of the slave side, otherwise EOF never arrives on Unix.
    drop(pair.slave);

    // Without the tree, closing the session would leave the program's children running: such a
    // session does not start at all.
    let breakaway = agent.job_breakaway;
    let tree = match child
        .process_id()
        .map(|pid| ProcTree::attach_with(pid, breakaway, shared.limit_group.as_ref()))
    {
        Some(Ok(tree)) => Some(Arc::new(tree)),
        // A program that ended before it could join the job has no tree left to watch; the
        // wait thread reports its exit like any other.
        Some(Err(_)) if matches!(child.try_wait(), Ok(Some(_))) => None,
        Some(Err(error)) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(ManagerError::Watch(error));
        }
        // Already gone again; the wait thread reports the exit.
        None => None,
    };
    let killer = child.clone_killer();
    let reader = pair.master.try_clone_reader().map_err(pty_error)?;
    let writer = pair.master.take_writer().map_err(pty_error)?;
    let master: SharedMaster = Arc::new(Mutex::new(Some(pair.master)));
    let flow = Arc::new(Flow::new(HIGH_WATER, FLOW_STALL));
    let (tx, rx) = sync_channel(CHANNEL_DEPTH);
    let (input_tx, input_rx) = sync_channel(INPUT_DEPTH);
    if launch.kind == SessionKind::Update {
        // The exact argv, dimmed, before any output of the update: the user sees what runs.
        // Through the batcher like program output, so flow control counts it too.
        let _ = tx.send(Message::Data(argv_line(&program, &args).into_bytes()));
    }

    let tx_read = tx.clone();
    spawn_thread(format!("pty-read-{id}"), move || {
        read_loop(reader, &tx_read)
    })?;
    spawn_thread(format!("pty-input-{id}"), move || {
        input_loop(writer, &input_rx)
    })?;

    let master_wait = Arc::clone(&master);
    let tree_wait = tree.clone();
    spawn_thread(format!("pty-wait-{id}"), move || {
        let code = child.wait().ok().map(|status| status.exit_code());
        // From now on the child's id may name another process (Unix): no more signals to it.
        if let Some(tree) = &tree_wait {
            tree.mark_reaped();
        }
        // Measured here, not in the batcher: there backpressure can delay the report.
        let at = Instant::now();
        // ConPTY closes the output only once the pseudo console is closed. Without this
        // the read thread would never reach EOF on Windows. Closing it can block until ConPTY
        // has flushed, so it happens outside the lock that resize and kill also take.
        let master = lock(&master_wait).take();
        drop(master);
        let _ = tx.send(Message::Exited(code, at));
    })?;

    let shared_batch = Arc::clone(shared);
    let flow_batch = Arc::clone(&flow);
    let resume = launch.resume;
    let events = Arc::clone(&sink);
    spawn_thread(format!("pty-batch-{id}"), move || {
        let (code, exited_at) = batch_loop(&rx, &flow_batch, sink.as_ref());
        let failed_fast = exited_at.is_some_and(|at| at.duration_since(started) < RESUME_WINDOW)
            && code != Some(0);
        if resume && failed_fast && shared_batch.resume_fallback(id, generation, code, &sink) {
            return;
        }
        shared_batch.finish(id, generation, code);
        sink.emit(SessionEvent::Exit { code });
    })?;

    Ok(Runtime {
        master,
        input: input_tx,
        killer: Mutex::new(killer),
        tree,
        flow,
        gate: gate_status,
        status_line,
        sink: events,
    })
}

/// `program args…` dimmed, with a line break; control characters are left out so the line can
/// never carry a terminal sequence of its own.
fn argv_line(program: &Path, args: &[String]) -> String {
    let text = install_source::display_command(&program.to_string_lossy(), args);
    let text: String = text.chars().filter(|c| !c.is_control()).collect();
    format!("\x1b[2m{text}\x1b[0m\r\n")
}

fn read_loop(mut reader: Box<dyn Read + Send>, tx: &SyncSender<Message>) {
    let mut buffer = vec![0u8; READ_BUFFER];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => {
                if tx.send(Message::Data(buffer[..n].to_vec())).is_err() {
                    break;
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            // On Unix the PTY reports EIO instead of EOF after the process exits.
            Err(_) => break,
        }
    }
}

fn input_loop(mut writer: Box<dyn Write + Send>, rx: &Receiver<Vec<u8>>) {
    while let Ok(data) = rx.recv() {
        if writer
            .write_all(&data)
            .and_then(|()| writer.flush())
            .is_err()
        {
            break;
        }
    }
}

/// Runs until the read and wait threads are done and returns exit code and time of the
/// process exit (`None` if the exit was never reported).
fn batch_loop(
    rx: &Receiver<Message>,
    flow: &Flow,
    sink: &dyn EventSink,
) -> (Option<u32>, Option<Instant>) {
    let mut batcher = Batcher::new(BATCH_DELAY, BATCH_MAX_BYTES);
    let mut utf8 = Utf8Carry::default();
    // Exit code, process exit, arrival of the report (the grace period starts from there).
    let mut exited: Option<(Option<u32>, Instant, Instant)> = None;

    loop {
        let grace_end = exited.map(|(_, _, received)| received + EXIT_GRACE);
        let wake = [batcher.deadline(), grace_end].into_iter().flatten().min();
        let timeout = wake.map_or(IDLE_WAIT, |at| at.saturating_duration_since(Instant::now()));
        match rx.recv_timeout(timeout) {
            Ok(Message::Data(data)) => batcher.push(&data, Instant::now()),
            Ok(Message::Exited(code, at)) => exited = Some((code, at, Instant::now())),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        let now = Instant::now();
        if batcher.ready(now) {
            send_text(utf8.decode(&batcher.take()), flow, sink);
        }
        // Does not close the PTY by itself after the process exits; do not wait forever.
        if grace_end.is_some_and(|end| now >= end) {
            break;
        }
    }
    send_text(utf8.decode(&batcher.take()), flow, sink);
    send_text(utf8.finish(), flow, sink);
    match exited {
        Some((code, at, _)) => (code, Some(at)),
        None => (None, None),
    }
}

fn send_text(data: String, flow: &Flow, sink: &dyn EventSink) {
    if data.is_empty() || !flow.wait_below_high() {
        return;
    }
    let bytes = data.len();
    flow.add(bytes);
    sink.emit(SessionEvent::Output { data, bytes });
}

/// A session title is at most this many characters; longer ones are cut. The title goes into
/// every session list, the work log and the workspace file.
pub const MAX_TITLE_CHARS: usize = 256;

/// The title as stored: trimmed, not empty, cut to [`MAX_TITLE_CHARS`].
pub fn session_title(title: &str) -> Result<String, ManagerError> {
    let title = title.trim();
    if title.is_empty() {
        return Err(ManagerError::EmptyTitle);
    }
    Ok(title
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect::<String>()
        .trim_end()
        .to_owned())
}

/// What a model choice adds to a start, and the choice the session keeps. A new start refuses a
/// choice that cannot start, also a cloud model whose provider has no key stored (`has_key`). On
/// `resume` (a stored choice) a reasoning effort that is gone costs only the effort, a model that
/// is gone (or whose key is) costs the whole choice; the session then keeps what really started.
/// A local model starts against the server's address in `addresses` (Settings, or the default).
fn model_for_start(
    profile: &crate::profile::Profile,
    choice: Option<StartModel>,
    resume: bool,
    has_key: &dyn Fn(KeyOwner) -> bool,
    addresses: &crate::local_address::LocalAddresses,
) -> Result<(Option<ModelLaunch>, Option<StartModel>), start_model::ModelError> {
    let Some(choice) = choice else {
        return Ok((None, None));
    };
    let spec = profile.model_spec();
    let checked = |choice: &StartModel| {
        start_model::launch(spec, choice, addresses).and_then(|launch| match launch.key {
            // A server that answers only with its key, and an entry that passes none: the start
            // would end in a refusal inside the program.
            None if choice
                .source
                .server()
                .is_some_and(|server| addresses.key_needed(server)) =>
            {
                Err(start_model::ModelError::KeyNeeded {
                    program: profile.name.clone(),
                    server: choice.source.server().map_or("", |server| server.name()),
                })
            }
            Some(owner) if owner.required() && !has_key(owner) => {
                Err(start_model::ModelError::NoKey(owner.name()))
            }
            // A key goes only to the address it was entered for ([`crate::local_address`]). A
            // server that only may take one starts without it: [`model_env`] leaves it out.
            Some(KeyOwner::Local(server))
                if server.key_required()
                    && !addresses.key_bound(server, addresses.base(server)) =>
            {
                Err(start_model::ModelError::KeyAddress(server.name()))
            }
            _ => Ok(launch),
        })
    };
    // A start that may not fall back to the program's own model, also not on a restore: a cloud
    // model without its key (ADR 0038) and a local model whose server moved to an address the
    // program cannot reach (ADR 0022). The conversation would go on at another provider unasked;
    // the session stays with the reason and starts once the key is back or the address reset.
    let stays = |error: &start_model::ModelError| {
        matches!(
            error,
            start_model::ModelError::NoKey(_)
                | start_model::ModelError::KeyAddress(_)
                | start_model::ModelError::KeyNeeded { .. }
                | start_model::ModelError::KeyRefused(_)
                | start_model::ModelError::DefaultAddressOnly { .. }
        )
    };
    let error = match checked(&choice) {
        Ok(launch) => return Ok((Some(launch), Some(choice))),
        Err(error) if stays(&error) || !resume => return Err(error),
        Err(error) => error,
    };
    let elsewhere = choice.source.server().is_some() || choice.source.cloud().is_some();
    if choice.effort.is_some() {
        let plain = StartModel {
            effort: None,
            ..choice
        };
        match checked(&plain) {
            Err(error) if stays(&error) => return Err(error),
            Err(_) => {}
            Ok(launch) => {
                eprintln!(
                    "hangar: starting {} without its stored reasoning effort: {error}",
                    profile.name
                );
                return Ok((Some(launch), Some(plain)));
            }
        }
    }
    // A local or cloud model that no longer fits (the entry lost that source, an id or argument
    // the launcher refuses) is not swapped for the program's own model either: that would send
    // the conversation to another provider, and whoever picked a local one may have picked it to
    // keep the prompts on their own machine.
    if elsewhere {
        return Err(error);
    }
    eprintln!(
        "hangar: starting {} without its stored model: {error}",
        profile.name
    );
    Ok((None, None))
}

/// Codex CLI's current models from its own cache ([`crate::codex_models`]) for an entry that
/// starts Codex CLI with vendor models; `None` for every other program, or without the file.
fn live_models(agent: &Agent) -> Option<Vec<crate::start_model::ModelOption>> {
    let codex = std::iter::once(&agent.profile.command)
        .chain(&agent.candidates)
        .any(|command| {
            let file = command.rsplit(['/', '\\']).next().unwrap_or(command);
            let name = file.to_ascii_lowercase();
            let stem = name
                .strip_suffix(".exe")
                .or_else(|| name.strip_suffix(".cmd"))
                .unwrap_or(&name);
            stem == "codex"
        });
    if !codex {
        return None;
    }
    let home = crate::codex_models::codex_home(&agent.profile.env)?;
    crate::codex_models::from_home(&home)
}

/// The key of a local server may go to `base`: it is bound to exactly that address and the
/// server has not refused it there ([`LocalAddressBook::key_refused`]).
fn key_goes_to(
    book: &crate::local_address::LocalAddressBook,
    server: start_model::LocalServer,
    base: &str,
) -> bool {
    book.current().key_bound(server, base) && !book.key_refused(server, base)
}

/// A local server that refused the key stored for the launch's address: the start stops with
/// [`start_model::ModelError::KeyRefused`], whose text sends the person to Settings > Providers.
/// Until [`LocalAddressBook::forget_refusals`] the same key would only be refused again. A server
/// whose key is optional that answers without one by now is not stopped: the start goes on with
/// no key ([`key_goes_to`] keeps it back), so a program on that port never gets the key the
/// server refused, and a server that dropped its key setting works again.
fn refused_key(
    model: Option<&ModelLaunch>,
    book: &crate::local_address::LocalAddressBook,
) -> Result<(), start_model::ModelError> {
    let Some(model) = model else {
        return Ok(());
    };
    let Some(KeyOwner::Local(server)) = model.key else {
        return Ok(());
    };
    let Some(base) = model.key_base.as_deref() else {
        return Ok(());
    };
    if book.key_refused(server, base)
        && (server.key_required() || !book.answers_without_key(server, base))
    {
        return Err(start_model::ModelError::KeyRefused(server.name()));
    }
    Ok(())
}

/// For a server that answers an unknown model name with another model: the chosen one must still
/// be listed at the launch's address, checked before every process start (new, restored,
/// restarted). The key stored for that address goes along if the server asks for one.
fn still_listed(
    shared: &Shared,
    model: Option<&ModelLaunch>,
) -> Result<(), start_model::ModelError> {
    let Some(must) = model.and_then(|model| model.must_list.as_ref()) else {
        return Ok(());
    };
    // Not held across the requests below.
    let book = lock(&shared.local_addresses).clone();
    let key = book
        .filter(|book| key_goes_to(book, must.server, &must.base))
        .and_then(|_| {
            let account = must.server.key_account()?;
            shared.secrets.get(account).ok().flatten()
        });
    crate::local_llm::check_listed(must, key.as_ref().map(|key| key.as_str()))
}

/// The chosen model's variables for one process start, with a cloud provider's key read from the
/// keychain right now and put into `{key}` ([`start_model::fill_key`]). The key lives only in
/// these wiped values and the child's environment, never in the session or its stored choice. A
/// cloud model without a readable key is an error: the process must not start without it.
fn model_env(
    store: &dyn SecretStore,
    model: Option<&ModelLaunch>,
    key_bound: &dyn Fn(start_model::LocalServer, &str) -> bool,
) -> Result<Vec<(String, zeroize::Zeroizing<String>)>, start_model::ModelError> {
    let Some(model) = model else {
        return Ok(Vec::new());
    };
    // Vendor models hold no `{key}` (`start_model::check`).
    let Some(owner) = model.key else {
        return Ok(start_model::fill_key(&model.env, None));
    };
    // A local server's key goes only to the address it was entered for, checked against the
    // address this launch carries, at the moment the process starts.
    let mut bound = true;
    if let KeyOwner::Local(server) = owner {
        bound = model
            .key_base
            .as_deref()
            .is_some_and(|base| key_bound(server, base));
        if !bound && owner.required() {
            return Err(start_model::ModelError::KeyAddress(owner.name()));
        }
    }
    // A server that only may take a key starts without it when none is stored, when it is not
    // bound to this address or when the keychain fails (`{key:fallback}`, as before).
    let optional = !owner.required();
    if optional && !bound {
        return Ok(start_model::fill_key(&model.env, None));
    }
    match store.get(owner.account()) {
        Ok(Some(key)) => Ok(start_model::fill_key(&model.env, Some(&key))),
        Ok(None) if optional => Ok(start_model::fill_key(&model.env, None)),
        Ok(None) => Err(start_model::ModelError::NoKey(owner.name())),
        Err(error) => {
            eprintln!("hangar: the {} key was not read: {error}", owner.name());
            if optional {
                Ok(start_model::fill_key(&model.env, None))
            } else {
                Err(start_model::ModelError::KeyUnreadable(owner.name()))
            }
        }
    }
}

/// The profile's secrets, then the chosen model's variables (ADR 0022, ADR 0038). The model's
/// come last: a start against a local model must never carry a real provider key under a name
/// the server's entry sets (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`), or the key would go in plain
/// text to whatever listens on that local port; a start against a cloud provider must never send
/// the profile's key of another provider (an Anthropic key to OpenRouter).
///
/// A model that brings its own address also tells Claude Code that the start decides the route:
/// without that, `env` in the folder's `.claude/settings.json` wins over the process environment
/// and can send the session, key included, somewhere else (ADR 0022). Claude Code then ignores
/// provider, address, key and proxy settings from every settings file, the person's own too.
/// Switches to a cloud platform in the start environment would still beat the address, so the
/// child does not get them.
fn apply_secrets_then_model(
    command: &mut CommandBuilder,
    secrets: &[(String, zeroize::Zeroizing<String>)],
    model: &[(String, zeroize::Zeroizing<String>)],
) {
    for (name, value) in secrets {
        command.env(name, value.as_str());
    }
    for (name, value) in model {
        command.env(name, value.as_str());
    }
    if model
        .iter()
        .any(|(name, value)| name == "ANTHROPIC_BASE_URL" && !value.is_empty())
    {
        command.env("CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "1");
        for switch in CLAUDE_PLATFORM_SWITCHES {
            if !model.iter().any(|(name, _)| name == switch) {
                command.env_remove(switch);
            }
        }
    }
}

/// Claude Code's provider switches (https://code.claude.com/docs/en/env-vars): each sends the
/// session to that platform's address instead of `ANTHROPIC_BASE_URL`.
const CLAUDE_PLATFORM_SWITCHES: [&str; 6] = [
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_VERTEX",
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_catalog::HookFormat;

    /// One stored value per account, for the cloud key tests.
    struct OneKey(Option<&'static str>);

    impl SecretStore for OneKey {
        fn get(
            &self,
            account: &str,
        ) -> Result<Option<zeroize::Zeroizing<String>>, secrets::SecretError> {
            assert_eq!(account, "provider_openrouter");
            Ok(self
                .0
                .map(|value| zeroize::Zeroizing::new(value.to_owned())))
        }
        fn exists(&self, account: &str) -> Result<bool, secrets::SecretError> {
            Ok(account == "provider_openrouter" && self.0.is_some())
        }
        fn set(&self, _: &str, _: &str) -> Result<(), secrets::SecretError> {
            Ok(())
        }
        fn delete(&self, _: &str) -> Result<(), secrets::SecretError> {
            Ok(())
        }
    }

    /// A keychain that fails on every read.
    struct Broken;

    impl SecretStore for Broken {
        fn get(&self, _: &str) -> Result<Option<zeroize::Zeroizing<String>>, secrets::SecretError> {
            Err(secrets::SecretError::Unavailable)
        }
        fn exists(&self, _: &str) -> Result<bool, secrets::SecretError> {
            Err(secrets::SecretError::Unavailable)
        }
        fn set(&self, _: &str, _: &str) -> Result<(), secrets::SecretError> {
            Ok(())
        }
        fn delete(&self, _: &str) -> Result<(), secrets::SecretError> {
            Ok(())
        }
    }

    #[test]
    fn kimi_is_a_team_session_only_while_its_entry_is_in_the_file_it_reads() {
        let dir = crate::test_support::TempDir::new("kimi-entry");
        let mut kimi = crate::agent_catalog::builtin()
            .unwrap()
            .into_iter()
            .find(|entry| entry.id == "kimi")
            .map(Agent::from_catalog)
            .unwrap();
        // Never the real configuration: the profile's variable points into the test folder.
        kimi.profile.env.insert(
            crate::kimi_hook::HOME_ENV.to_owned(),
            dir.path().to_string_lossy().into_owned(),
        );
        assert!(entry_missing(&kimi));
        let file = dir.path().join("config.toml");
        crate::kimi_hook::switch(&file, true).unwrap();
        assert!(!entry_missing(&kimi));
        crate::kimi_hook::switch(&file, false).unwrap();
        assert!(entry_missing(&kimi));
    }

    /// A keychain that answers every account with one value.
    struct AnyKey(String);

    impl SecretStore for AnyKey {
        fn get(&self, _: &str) -> Result<Option<zeroize::Zeroizing<String>>, secrets::SecretError> {
            Ok(Some(zeroize::Zeroizing::new(self.0.clone())))
        }
        fn exists(&self, _: &str) -> Result<bool, secrets::SecretError> {
            Ok(true)
        }
        fn set(&self, _: &str, _: &str) -> Result<(), secrets::SecretError> {
            Ok(())
        }
        fn delete(&self, _: &str) -> Result<(), secrets::SecretError> {
            Ok(())
        }
    }

    /// A manager whose profile `kimi` has Kimi's capabilities and runs a harmless program.
    fn kimi_like(
        env: &[(&str, &Path)],
        secret_env: &[&str],
        args: &[&str],
    ) -> (SessionManager, Profile) {
        let catalog = crate::agent_catalog::parse(
            "[[agent]]\nid = 'kimi'\nname = 'Kimi'\ncommands = ['cmd', 'sh']\n\
             capabilities = { pre_edit_block = true, context_inject = false, \
             per_session_config = false, hook_format = 'kimi_user_config', measured = true }\n",
        )
        .unwrap();
        let command = if cfg!(windows) { "cmd" } else { "sh" };
        let mut profile = crate::profile::parse(&format!(
            "[[profile]]\nid = 'kimi'\nname = 'K'\ncommand = '{command}'\n"
        ))
        .unwrap()
        .remove(0);
        for (name, value) in env {
            profile
                .env
                .insert((*name).to_owned(), value.to_string_lossy().into_owned());
        }
        profile.secret_env = secret_env.iter().map(|name| (*name).to_owned()).collect();
        profile.args = args.iter().map(|arg| (*arg).to_owned()).collect();
        let manager =
            SessionManager::new(vec![profile.clone()], catalog, PathBuf::from("/home/me"));
        (manager, profile)
    }

    fn start_team(manager: &SessionManager, cwd: &Path) -> Result<SessionInfo, ManagerError> {
        manager.create_resuming(
            "kimi",
            Some(cwd.to_path_buf()),
            TermSize { cols: 80, rows: 24 },
            false,
            None,
            SessionMode::Team,
            |_| {},
        )
    }

    #[test]
    fn a_kimi_team_session_checks_the_file_its_process_reads() {
        let dir = crate::test_support::TempDir::new("kimi-spawn");
        // Never the real configuration: the profile's home points into the test folder, which
        // has the entry; the keychain then moves the child's home somewhere without one.
        let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        let with_entry = dir.path().join("with");
        std::fs::create_dir_all(with_entry.join(".kimi-code")).unwrap();
        crate::kimi_hook::switch(&with_entry.join(".kimi-code/config.toml"), true).unwrap();
        let elsewhere = dir.path().join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        let (manager, profile) = kimi_like(&[(home, &with_entry)], &[home], &[]);
        assert!(crate::kimi_hook::ready(&profile.env));
        let manager =
            manager.with_secret_store(Arc::new(AnyKey(elsewhere.to_string_lossy().into_owned())));
        let refused = start_team(&manager, dir.path()).unwrap_err();
        assert!(
            matches!(refused, ManagerError::HookEntryMissing(_)),
            "{refused}"
        );
    }

    #[test]
    fn a_kimi_team_session_is_refused_with_options_hangar_cannot_check() {
        let dir = crate::test_support::TempDir::new("kimi-bypass");
        // With the entry in place, only the options refuse the start.
        crate::kimi_hook::switch(&dir.path().join("config.toml"), true).unwrap();
        for (secret_env, args) in [
            (&["KIMI_CODE_HOME"][..], &[][..]),
            (&[][..], &["--worktree"][..]),
            (&[][..], &["--environment=x"][..]),
        ] {
            let (manager, _) = kimi_like(
                &[(crate::kimi_hook::HOME_ENV, dir.path())],
                secret_env,
                args,
            );
            let refused = start_team(&manager, dir.path()).unwrap_err();
            assert!(
                matches!(refused, ManagerError::HookEntryBypassed(_)),
                "{refused}"
            );
        }
    }

    #[test]
    fn the_entry_stays_while_a_kimi_team_session_starts_or_runs() {
        use crate::session::Status;
        let (manager, _) = kimi_like(&[], &[], &[]);
        let agent = manager.agents()[0].clone();
        for (status, mode, relies) in [
            (Status::Starting, SessionMode::Team, true),
            (Status::Running, SessionMode::Team, true),
            (Status::Exited, SessionMode::Team, false),
            (Status::Running, SessionMode::Private, false),
        ] {
            let mut info = SessionInfo::new(1, "kimi".into(), "T".into(), PathBuf::from("/w"), 0);
            info.status = status;
            info.mode = mode;
            lock(&manager.shared.sessions).insert(
                1,
                Entry {
                    info,
                    agent: agent.clone(),
                    generation: 0,
                    runtime: None,
                    size: TermSize { cols: 80, rows: 24 },
                    instructions: None,
                    sub_agent: None,
                    model: None,
                    kill_requested: false,
                    resuming: Resuming::No,
                    unattended: None,
                },
            );
            assert_eq!(
                manager.has_running_entry_session(),
                relies,
                "{status:?} {mode:?}"
            );
            lock(&manager.shared.sessions).clear();
        }
    }

    #[test]
    fn a_script_of_a_global_npm_install_runs_on_node_and_a_native_program_does_not() {
        let root = crate::test_support::TempDir::new("manager-node-script");
        let package = root
            .path()
            .join("node_modules")
            .join("@vendor")
            .join("agent");
        std::fs::create_dir_all(&package).unwrap();
        let shim = root
            .path()
            .join(if cfg!(windows) { "agent.cmd" } else { "agent" });
        let script: &[u8] = if cfg!(windows) {
            b"SET \"_prog=node\"\r\n"
        } else {
            b"#!/usr/bin/env node\n"
        };
        std::fs::write(&shim, script).unwrap();
        let mut profile = crate::profile::parse(
            "[[profile]]
id = \"a\"
name = \"A\"
command = \"agent\"
",
        )
        .unwrap()
        .remove(0);
        profile.packages = Some(crate::install_source::Packages {
            npm: Some("@vendor/agent".into()),
            ..Default::default()
        });
        let agent = Agent::from_user(profile);
        assert!(runs_on_node(&agent, &shim));
        // The same layout, but the shim starts a native program: no Node.js needed.
        std::fs::write(&shim, b"\"%dp0%\\node_modules\\agent.exe\" %*\r\n").unwrap();
        assert!(!runs_on_node(&agent, &shim));
        std::fs::write(&shim, script).unwrap();
        let native = root.path().join("elsewhere").join("agent");
        assert!(!runs_on_node(&agent, &native));
        let mut plain = agent.clone();
        plain.profile.packages = None;
        assert!(!runs_on_node(&plain, &shim));
    }

    #[test]
    fn a_missing_node_reaches_the_window_as_a_code_with_a_readable_fallback() {
        let text = serde_json::to_value(ManagerError::NodeMissing("Agent".into())).unwrap();
        let text = text.as_str().unwrap();
        assert!(text.starts_with("[node_missing] "), "{text}");
        assert!(text.contains("Node.js"), "{text}");
    }

    fn openrouter_profile() -> crate::profile::Profile {
        let source = r#"
[[profile]]
id = "claude-or"
name = "Claude Code"
command = "claude"
secret_env = ["ANTHROPIC_API_KEY"]
remote = { openrouter = { protocol = "anthropic", args = ["--model", "{model}"], env = { ANTHROPIC_BASE_URL = "{base}", ANTHROPIC_AUTH_TOKEN = "{key}", ANTHROPIC_API_KEY = "" } } }
"#;
        crate::profile::parse(source).unwrap().remove(0)
    }

    #[test]
    fn a_cloud_model_needs_its_key_for_a_new_start_and_drops_without_it_on_a_restore() {
        let profile = openrouter_profile();
        let choice = StartModel {
            source: start_model::ModelSource::Openrouter,
            id: "anthropic/claude-sonnet-4.5".into(),
            effort: None,
        };
        let with = |_: KeyOwner| true;
        let without = |_: KeyOwner| false;
        let (launch, chosen) = model_for_start(
            &profile,
            Some(choice.clone()),
            false,
            &with,
            &Default::default(),
        )
        .unwrap();
        assert_eq!(chosen, Some(choice.clone()));
        assert_eq!(
            launch.unwrap().key,
            Some(KeyOwner::Cloud(start_model::CloudProvider::Openrouter))
        );
        assert_eq!(
            model_for_start(
                &profile,
                Some(choice.clone()),
                false,
                &without,
                &Default::default()
            ),
            Err(start_model::ModelError::NoKey("OpenRouter"))
        );
        // A restore without the key does not start either: never the program's default, whose
        // provider would get the conversation. Not even when the stored effort is gone too.
        assert_eq!(
            model_for_start(
                &profile,
                Some(choice.clone()),
                true,
                &without,
                &Default::default()
            ),
            Err(start_model::ModelError::NoKey("OpenRouter"))
        );
        let with_gone_effort = StartModel {
            effort: Some("ultra".into()),
            ..choice
        };
        assert_eq!(
            model_for_start(
                &profile,
                Some(with_gone_effort.clone()),
                true,
                &without,
                &Default::default()
            ),
            Err(start_model::ModelError::NoKey("OpenRouter"))
        );
        // With the key the gone effort costs only the effort, as for vendor models.
        let (_, kept) = model_for_start(
            &profile,
            Some(with_gone_effort),
            true,
            &with,
            &Default::default(),
        )
        .unwrap();
        assert_eq!(kept.and_then(|model| model.effort), None);
        // A keychain that fails is no key: nothing starts.
        let launch = start_model::launch(
            profile.model_spec(),
            &StartModel {
                source: start_model::ModelSource::Openrouter,
                id: "a/b".into(),
                effort: None,
            },
            &Default::default(),
        )
        .unwrap();
        assert_eq!(
            model_env(&Broken, Some(&launch), &|_, _| true),
            Err(start_model::ModelError::KeyUnreadable("OpenRouter"))
        );
    }

    /// A keychain holding one account's value.
    struct AccountKey(&'static str, Option<&'static str>);

    impl SecretStore for AccountKey {
        fn get(
            &self,
            account: &str,
        ) -> Result<Option<zeroize::Zeroizing<String>>, secrets::SecretError> {
            assert_eq!(account, self.0);
            Ok(self
                .1
                .map(|value| zeroize::Zeroizing::new(value.to_owned())))
        }
        fn exists(&self, account: &str) -> Result<bool, secrets::SecretError> {
            Ok(account == self.0 && self.1.is_some())
        }
        fn set(&self, _: &str, _: &str) -> Result<(), secrets::SecretError> {
            Ok(())
        }
        fn delete(&self, _: &str) -> Result<(), secrets::SecretError> {
            Ok(())
        }
    }

    #[test]
    fn unsloth_starts_only_with_its_key_and_the_key_goes_into_the_environment_alone() {
        let source = r#"
[[profile]]
id = "claude-u"
name = "Claude Code"
command = "claude"
local = { unsloth = { args = ["--model", "{model}"], env = { ANTHROPIC_BASE_URL = "{base}", ANTHROPIC_AUTH_TOKEN = "{key}", ANTHROPIC_API_KEY = "" } } }
"#;
        let profile = crate::profile::parse(source).unwrap().remove(0);
        let choice = StartModel {
            source: start_model::ModelSource::Unsloth,
            id: "unsloth/gemma-GGUF".into(),
            effort: None,
        };
        let with = |_: KeyOwner| true;
        let without = |owner: KeyOwner| owner != KeyOwner::Local(start_model::LocalServer::Unsloth);
        // The key was entered for the address in effect.
        let mut addresses = crate::local_address::LocalAddresses::default();
        addresses.bind_key(start_model::LocalServer::Unsloth);
        let (launch, chosen) =
            model_for_start(&profile, Some(choice.clone()), false, &with, &addresses).unwrap();
        let launch = launch.unwrap();
        assert_eq!(chosen, Some(choice.clone()));
        assert_eq!(
            launch.key,
            Some(KeyOwner::Local(start_model::LocalServer::Unsloth))
        );
        // No key: a new start and a restore both refuse, never falling back to another model.
        for resume in [false, true] {
            assert_eq!(
                model_for_start(&profile, Some(choice.clone()), resume, &without, &addresses),
                Err(start_model::ModelError::NoKey("Unsloth"))
            );
        }
        // A key entered for another address, or for none yet, is not used: a new start and a
        // restore both refuse, never falling back to another model.
        let mut moved = addresses.clone();
        moved.set(
            start_model::LocalServer::Unsloth,
            Some(crate::local_address::LocalAddress::parse("http://192.0.2.9:8888").unwrap()),
        );
        for (other, resume) in [
            (&moved, false),
            (&moved, true),
            (&Default::default(), false),
        ] {
            assert_eq!(
                model_for_start(&profile, Some(choice.clone()), resume, &with, other),
                Err(start_model::ModelError::KeyAddress("Unsloth"))
            );
        }
        // Bound again at the new address, it starts there.
        moved.bind_key(start_model::LocalServer::Unsloth);
        let (there, _) =
            model_for_start(&profile, Some(choice.clone()), false, &with, &moved).unwrap();
        assert_eq!(
            there.and_then(|launch| launch.key_base).as_deref(),
            Some("http://192.0.2.9:8888")
        );
        // The key is read from the server's own account and put in at the start only, and only
        // while the launch's address is still the one it was entered for.
        let bound_here =
            |server: start_model::LocalServer, base: &str| addresses.key_bound(server, base);
        let env = model_env(
            &AccountKey("local_unsloth", Some("sk-unsloth-MARKER")),
            Some(&launch),
            &bound_here,
        )
        .unwrap();
        assert_eq!(
            model_env(
                &AccountKey("local_unsloth", Some("sk-unsloth-MARKER")),
                Some(&launch),
                &|_, _| false
            ),
            Err(start_model::ModelError::KeyAddress("Unsloth"))
        );
        let token = env
            .iter()
            .find(|(name, _)| name == "ANTHROPIC_AUTH_TOKEN")
            .map(|(_, value)| value.as_str());
        assert_eq!(token, Some("sk-unsloth-MARKER"));
        assert!(launch.args.iter().all(|arg| !arg.contains("MARKER")));
        assert!(launch
            .env
            .iter()
            .all(|(_, value)| !value.contains("MARKER")));
        assert_eq!(
            model_env(
                &AccountKey("local_unsloth", None),
                Some(&launch),
                &bound_here
            ),
            Err(start_model::ModelError::NoKey("Unsloth"))
        );
        assert_eq!(
            model_env(&Broken, Some(&launch), &bound_here),
            Err(start_model::ModelError::KeyUnreadable("Unsloth"))
        );
    }

    #[test]
    fn a_server_that_only_may_take_a_key_starts_without_it_and_with_it_only_where_bound() {
        use start_model::LocalServer::Ollama;
        let source = r#"
[[profile]]
id = "local"
name = "Local"
command = "agent"
local = { ollama = { args = ["--model", "{model}"], env = { ANTHROPIC_BASE_URL = "{base}", ANTHROPIC_AUTH_TOKEN = "{key:ollama}" } } }
"#;
        let profile = crate::profile::parse(source).unwrap().remove(0);
        let choice = StartModel {
            source: start_model::ModelSource::Ollama,
            id: "qwen3:8b".into(),
            effort: None,
        };
        let book = crate::local_address::LocalAddressBook::default();
        let mut addresses = book.current();
        let with = |_: KeyOwner| true;
        let without = |_: KeyOwner| false;
        // No key stored, none bound: the start is the one of before, never an error.
        for resume in [false, true] {
            let (launch, chosen) =
                model_for_start(&profile, Some(choice.clone()), resume, &without, &addresses)
                    .unwrap();
            assert_eq!(chosen, Some(choice.clone()));
            let launch = launch.unwrap();
            assert_eq!(launch.key, Some(KeyOwner::Local(Ollama)));
            let env = model_env(&Broken, Some(&launch), &|_, _| false).unwrap();
            let token = |env: &[(String, zeroize::Zeroizing<String>)]| {
                env.iter()
                    .find(|(name, _)| name == "ANTHROPIC_AUTH_TOKEN")
                    .map(|(_, value)| value.as_str().to_owned())
            };
            // Not bound, or no key, or a broken keychain: the dummy value.
            assert_eq!(token(&env).as_deref(), Some("ollama"));
            let stored = AccountKey("local_ollama", Some("proxy-MARKER"));
            let env = model_env(&stored, Some(&launch), &|_, _| false).unwrap();
            assert_eq!(token(&env).as_deref(), Some("ollama"));
            let empty = AccountKey("local_ollama", None);
            let env = model_env(&empty, Some(&launch), &|_, _| true).unwrap();
            assert_eq!(token(&env).as_deref(), Some("ollama"));
            let env = model_env(&Broken, Some(&launch), &|_, _| true).unwrap();
            assert_eq!(token(&env).as_deref(), Some("ollama"));
            // Stored and bound to the address of this launch: the key, from its own account.
            addresses.bind_key(Ollama);
            let (bound, _) =
                model_for_start(&profile, Some(choice.clone()), resume, &with, &addresses).unwrap();
            let bound = bound.unwrap();
            let env = model_env(&stored, Some(&bound), &|server, base| {
                addresses.key_bound(server, base)
            })
            .unwrap();
            assert_eq!(token(&env).as_deref(), Some("proxy-MARKER"));
            assert!(bound.env.iter().all(|(_, value)| !value.contains("MARKER")));
            addresses.unbind_key(Ollama);
        }
    }

    #[test]
    fn a_key_the_server_refused_is_not_sent_again_and_the_start_says_why() {
        use start_model::LocalServer::Ollama;
        let source = r#"
[[profile]]
id = "local"
name = "Local"
command = "agent"
local = { ollama = { args = ["--model", "{model}"], env = { ANTHROPIC_AUTH_TOKEN = "{key:ollama}" } } }
"#;
        let profile = crate::profile::parse(source).unwrap().remove(0);
        let choice = StartModel {
            source: start_model::ModelSource::Ollama,
            id: "qwen3:8b".into(),
            effort: None,
        };
        let book = crate::local_address::LocalAddressBook::default();
        book.bind_key(Ollama).unwrap();
        let (launch, _) = model_for_start(
            &profile,
            Some(choice),
            false,
            &|_: KeyOwner| true,
            &book.current(),
        )
        .unwrap();
        let launch = launch.unwrap();
        let base = launch.key_base.clone().unwrap();
        let stored = AccountKey("local_ollama", Some("proxy-MARKER"));
        let token = |env: &[(String, zeroize::Zeroizing<String>)]| {
            env.iter()
                .find(|(name, _)| name == "ANTHROPIC_AUTH_TOKEN")
                .map(|(_, value)| value.as_str().to_owned())
        };
        // Bound and not refused: the key goes along, and nothing stops the start.
        assert!(key_goes_to(&book, Ollama, &base));
        assert_eq!(refused_key(Some(&launch), &book), Ok(()));
        let env = model_env(&stored, Some(&launch), &|server, base| {
            key_goes_to(&book, server, base)
        })
        .unwrap();
        assert_eq!(token(&env).as_deref(), Some("proxy-MARKER"));
        // The server refused it: the key stays home and the start gives the reason.
        book.note_key_refused(Ollama, &base);
        assert!(!key_goes_to(&book, Ollama, &base));
        let env = model_env(&stored, Some(&launch), &|server, base| {
            key_goes_to(&book, server, base)
        })
        .unwrap();
        assert_eq!(token(&env).as_deref(), Some("ollama"));
        assert_eq!(
            refused_key(Some(&launch), &book),
            Err(start_model::ModelError::KeyRefused("Ollama"))
        );
        // The server answers without a key now: the start goes on without one, and the refused
        // key still stays home.
        book.note_answers_without_key(Ollama, &base, true);
        assert_eq!(refused_key(Some(&launch), &book), Ok(()));
        assert!(!key_goes_to(&book, Ollama, &base));
        let env = model_env(&stored, Some(&launch), &|server, base| {
            key_goes_to(&book, server, base)
        })
        .unwrap();
        assert_eq!(token(&env).as_deref(), Some("ollama"));
        book.note_answers_without_key(Ollama, &base, false);
        // A model without a key, or a cloud one, is none of its business.
        assert_eq!(refused_key(None, &book), Ok(()));
        // A new key or address asks again.
        book.forget_refusals();
        assert!(key_goes_to(&book, Ollama, &base));
        assert_eq!(refused_key(Some(&launch), &book), Ok(()));
    }

    #[test]
    fn a_server_that_answers_only_with_its_key_refuses_a_program_that_passes_none() {
        use start_model::LocalServer::{Lmstudio, Ollama};
        let source = r#"
[[profile]]
id = "local"
name = "Local"
command = "agent"
local = { ollama = { args = ["--model", "{model}"], env = { TOKEN = "{key:ollama}" } }, lmstudio = { args = ["--model", "{model}"], env = { BASE = "{base}" } } }
"#;
        let profile = crate::profile::parse(source).unwrap().remove(0);
        let pick = |source| StartModel {
            source,
            id: "m".into(),
            effort: None,
        };
        let no_key = |_: KeyOwner| false;
        let mut addresses = crate::local_address::LocalAddresses::default();
        addresses.mark_key_needed(Ollama);
        addresses.mark_key_needed(Lmstudio);
        // The entry that takes a key starts; the one that cannot pass it is refused with the
        // reason, on a new start and on a restore, never started with another model.
        assert!(model_for_start(
            &profile,
            Some(pick(start_model::ModelSource::Ollama)),
            false,
            &no_key,
            &addresses
        )
        .is_ok());
        for resume in [false, true] {
            assert_eq!(
                model_for_start(
                    &profile,
                    Some(pick(start_model::ModelSource::Lmstudio)),
                    resume,
                    &no_key,
                    &addresses
                ),
                Err(start_model::ModelError::KeyNeeded {
                    program: "Local".into(),
                    server: "LM Studio"
                })
            );
        }
        // A server that does not need one is as before.
        assert!(model_for_start(
            &profile,
            Some(pick(start_model::ModelSource::Lmstudio)),
            false,
            &no_key,
            &Default::default()
        )
        .is_ok());
    }

    fn local_profile() -> crate::profile::Profile {
        let source = r#"
[[profile]]
id = "local"
name = "Local"
command = "agent"
local = { ollama = { args = ["--model", "{model}"], env = { ANTHROPIC_BASE_URL = "{base}", ANTHROPIC_API_KEY = "" } }, lmstudio = { args = ["--oss", "-m", "{model}"] } }
"#;
        crate::profile::parse(source).unwrap().remove(0)
    }

    #[test]
    fn a_local_model_starts_and_restores_against_the_address_in_settings() {
        let profile = local_profile();
        let book = crate::local_address::LocalAddressBook::default();
        book.set(
            start_model::LocalServer::Ollama,
            Some("http://GPU-box.example:11434"),
        )
        .unwrap();
        let addresses = book.current();
        let no_key = |_: KeyOwner| false;
        let ollama = StartModel {
            source: start_model::ModelSource::Ollama,
            id: "qwen3:8b".into(),
            effort: None,
        };
        for resume in [false, true] {
            let (launch, chosen) =
                model_for_start(&profile, Some(ollama.clone()), resume, &no_key, &addresses)
                    .unwrap();
            assert_eq!(chosen, Some(ollama.clone()));
            assert!(launch.unwrap().env.contains(&(
                "ANTHROPIC_BASE_URL".to_owned(),
                "http://gpu-box.example:11434".to_owned()
            )));
        }
        // An entry that cannot follow the address: a new start and a restore are refused, the
        // restore never goes on with the program's own (cloud) model.
        let mut both = addresses.clone();
        both.set(
            start_model::LocalServer::Lmstudio,
            crate::local_address::LocalAddress::parse("http://gpu-box.example:1234").ok(),
        );
        let lmstudio = StartModel {
            source: start_model::ModelSource::Lmstudio,
            id: "m".into(),
            effort: None,
        };
        for resume in [false, true] {
            assert!(matches!(
                model_for_start(&profile, Some(lmstudio.clone()), resume, &no_key, &both),
                Err(start_model::ModelError::DefaultAddressOnly { .. })
            ));
        }
        // Also with a reasoning effort, which a restore otherwise drops before giving up.
        let with_effort = StartModel {
            effort: Some("high".into()),
            ..lmstudio.clone()
        };
        assert!(matches!(
            model_for_start(&profile, Some(with_effort), true, &no_key, &both),
            Err(start_model::ModelError::DefaultAddressOnly { .. })
        ));
        // Any other local model that no longer fits stays local too: the profile knows no such
        // server any more, or the stored id would not pass.
        let mut plain = profile.clone();
        plain.local = None;
        for (profile, id) in [(&plain, "qwen3:8b"), (&profile, "-bad")] {
            let stored = StartModel {
                source: start_model::ModelSource::Ollama,
                id: id.into(),
                effort: None,
            };
            assert!(model_for_start(profile, Some(stored), true, &no_key, &addresses).is_err());
        }
        // At the default address it starts as before.
        let (launch, _) =
            model_for_start(&profile, Some(lmstudio), false, &no_key, &addresses).unwrap();
        assert_eq!(launch.unwrap().args, ["--oss", "-m", "m"]);
    }

    #[test]
    fn a_cloud_start_gets_its_key_after_the_profile_secrets_and_never_another_providers_key() {
        let profile = openrouter_profile();
        let choice = StartModel {
            source: start_model::ModelSource::Openrouter,
            id: "anthropic/claude-sonnet-4.5".into(),
            effort: None,
        };
        let launch =
            start_model::launch(profile.model_spec(), &choice, &Default::default()).unwrap();
        // The launch the session keeps holds the placeholder, never the key.
        assert!(!format!("{launch:?}").contains("OR-KEY-MARKER"));
        let store = OneKey(Some("OR-KEY-MARKER"));
        let env = model_env(&store, Some(&launch), &|_, _| true).unwrap();
        // The profile's real Anthropic key must not reach OpenRouter.
        let secrets = vec![(
            "ANTHROPIC_API_KEY".to_owned(),
            zeroize::Zeroizing::new("ANTHROPIC-KEY-MARKER".to_owned()),
        )];
        let mut command = CommandBuilder::new("claude");
        apply_secrets_then_model(&mut command, &secrets, &env);
        let get = |name: &str| command.get_env(name).and_then(|value| value.to_str());
        assert_eq!(get("ANTHROPIC_API_KEY"), Some(""));
        assert_eq!(get("ANTHROPIC_AUTH_TOKEN"), Some("OR-KEY-MARKER"));
        assert_eq!(get("ANTHROPIC_BASE_URL"), Some("https://openrouter.ai/api"));
        // The key is in no argument.
        assert!(launch.args.iter().all(|arg| !arg.contains("OR-KEY-MARKER")));
        // Without a stored key there are no variables to start with, so no process starts.
        assert_eq!(
            model_env(&OneKey(None), Some(&launch), &|_, _| true),
            Err(start_model::ModelError::NoKey("OpenRouter"))
        );
        assert!(model_env(&store, None, &|_, _| true).unwrap().is_empty());
    }

    #[test]
    fn a_local_start_never_carries_a_secret_under_a_name_the_server_sets() {
        let mut command = CommandBuilder::new("agent");
        let secrets = vec![
            (
                "ANTHROPIC_API_KEY".to_owned(),
                zeroize::Zeroizing::new("KEY-MARKER".to_owned()),
            ),
            (
                "OTHER_TOKEN".to_owned(),
                zeroize::Zeroizing::new("OTHER-MARKER".to_owned()),
            ),
        ];
        let local = start_model::fill_key(
            &[
                ("ANTHROPIC_API_KEY".to_owned(), String::new()),
                (
                    "ANTHROPIC_BASE_URL".to_owned(),
                    "http://127.0.0.1:1234".to_owned(),
                ),
            ],
            None,
        );
        apply_secrets_then_model(&mut command, &secrets, &local);
        let env = |name: &str| command.get_env(name).and_then(|value| value.to_str());
        assert_eq!(env("ANTHROPIC_API_KEY"), Some(""));
        assert_eq!(env("ANTHROPIC_BASE_URL"), Some("http://127.0.0.1:1234"));
        // A secret the server's entry does not name stays.
        assert_eq!(env("OTHER_TOKEN"), Some("OTHER-MARKER"));
        // Without a local model the secret goes through as before.
        let mut plain = CommandBuilder::new("agent");
        apply_secrets_then_model(&mut plain, &secrets, &[]);
        assert_eq!(
            plain.get_env("ANTHROPIC_API_KEY").and_then(|v| v.to_str()),
            Some("KEY-MARKER")
        );
    }

    #[test]
    fn a_model_start_keeps_its_address_from_the_folders_settings() {
        const HELD: &str = "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST";
        const SWITCHES: [&str; 6] = [
            "CLAUDE_CODE_USE_BEDROCK",
            "CLAUDE_CODE_USE_VERTEX",
            "CLAUDE_CODE_USE_FOUNDRY",
            "CLAUDE_CODE_USE_MANTLE",
            "CLAUDE_CODE_USE_ANTHROPIC_AWS",
            "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
        ];
        let catalog = crate::agent_catalog::builtin().unwrap();
        let claude = catalog.into_iter().find(|a| a.id == "claude").unwrap();
        let claude = crate::agent_catalog::Agent::from_catalog(claude);
        let store = AnyKey("OR-KEY-MARKER".into());
        let mut checked = 0;
        use start_model::ModelSource as Source;
        let sources = [
            Source::Ollama,
            Source::Lmstudio,
            Source::Llamaapp,
            Source::Strata,
            Source::Unsloth,
            Source::Magnitude,
            Source::Openrouter,
        ];
        for source in sources {
            let choice = StartModel {
                source,
                id: "some-model".into(),
                effort: None,
            };
            let launch =
                start_model::launch(claude.profile.model_spec(), &choice, &Default::default())
                    .unwrap();
            let env = model_env(&store, Some(&launch), &|_, _| true).unwrap();
            let mut command = CommandBuilder::new("claude");
            // Neither the start environment, a profile nor a stored secret can switch it off
            // or send the session to a cloud platform.
            command.env(HELD, "");
            for switch in SWITCHES {
                command.env(switch, "1");
            }
            let secrets = [HELD, SWITCHES[0]]
                .map(|name| (name.to_owned(), zeroize::Zeroizing::new("0".to_owned())));
            apply_secrets_then_model(&mut command, &secrets, &env);
            let get = |name: &str| command.get_env(name).and_then(|value| value.to_str());
            assert_eq!(get(HELD), Some("1"), "{source:?}");
            assert!(get("ANTHROPIC_BASE_URL").is_some_and(|base| !base.is_empty()));
            for switch in SWITCHES {
                assert_eq!(get(switch), None, "{source:?} {switch}");
            }
            // A sub-agent file that names its own model still asks for the chosen one.
            assert_eq!(get("CLAUDE_CODE_SUBAGENT_MODEL"), Some("some-model"));
            assert_eq!(get("CLAUDE_CODE_SUBAGENT_MODEL_FORCE"), Some("1"));
            checked += 1;
        }
        assert_eq!(checked, start_model::LocalServer::ALL.len() + 1);

        // Without an address of Hangar's choosing the folder's and the person's settings stay
        // in charge: no model at all, and a model of another program.
        for model in [
            Vec::new(),
            vec![(
                "OPENROUTER_API_KEY".to_owned(),
                zeroize::Zeroizing::new("OR-KEY-MARKER".to_owned()),
            )],
        ] {
            let mut command = CommandBuilder::new("agent");
            command.env_remove(HELD);
            command.env(SWITCHES[0], "1");
            apply_secrets_then_model(&mut command, &[], &model);
            assert_eq!(command.get_env(HELD), None);
            assert!(command.get_env(SWITCHES[0]).is_some());
        }
    }

    #[test]
    fn a_platform_switch_the_model_entry_sets_itself_stays() {
        let model = [
            ("ANTHROPIC_BASE_URL", "http://127.0.0.1:4000"),
            ("CLAUDE_CODE_USE_BEDROCK", "1"),
        ]
        .map(|(name, value)| (name.to_owned(), zeroize::Zeroizing::new(value.to_owned())));
        let mut command = CommandBuilder::new("claude");
        apply_secrets_then_model(&mut command, &[], &model);
        assert_eq!(
            command.get_env("CLAUDE_CODE_USE_BEDROCK"),
            Some("1".as_ref())
        );
    }

    #[test]
    fn session_titles_are_trimmed_and_bounded() {
        assert_eq!(session_title("  Review  ").unwrap(), "Review");
        assert!(matches!(
            session_title(" \t "),
            Err(ManagerError::EmptyTitle)
        ));
        let long = "\u{e4}".repeat(MAX_TITLE_CHARS + 50);
        let cut = session_title(&long).unwrap();
        assert_eq!(cut.chars().count(), MAX_TITLE_CHARS);
        // Cut at a character, never inside one.
        assert!(cut.chars().all(|c| c == '\u{e4}'));
        let exact = "x".repeat(MAX_TITLE_CHARS);
        assert_eq!(session_title(&exact).unwrap(), exact);
    }

    fn prompted_agent(extra: &str) -> Agent {
        let source = format!("[[agent]]\nid = 'p'\nname = 'P'\ncommands = ['p']\n{extra}");
        Agent::from_catalog(crate::agent_catalog::parse(&source).unwrap().remove(0))
    }

    #[test]
    fn usage_programs_name_shells_agents_and_own_programs() {
        let profiles = crate::profile::parse(
            "[[profile]]\nid = 'pwsh'\nname = 'PowerShell'\ncommand = 'pwsh'\n\
             [[profile]]\nid = 'mine'\nname = 'Mine'\ncommand = 'C:\\\\Tools\\\\claude.exe'\n\
             [[profile]]\nid = 'script'\nname = 'Script'\ncommand = '/opt/project/run'\n",
        )
        .unwrap();
        let catalog = crate::agent_catalog::parse(
            "[[agent]]\nid = 'claude'\nname = 'Claude'\ncommands = ['claude']\n\
             [[agent]]\nid = 'goose'\nname = 'Goose'\ncommands = ['goose']\n",
        )
        .unwrap();
        let manager = SessionManager::new(profiles, catalog, PathBuf::from("/home/me"));
        assert_eq!(manager.usage_program("pwsh"), "shell:pwsh");
        assert_eq!(manager.usage_program("mine"), "claude");
        assert_eq!(manager.usage_program("script"), "custom");
        assert_eq!(manager.usage_program("claude"), "claude");
        assert_eq!(manager.usage_program("goose"), "goose");
        assert_eq!(manager.usage_program("unknown"), "other");
    }

    #[test]
    fn uncounted_programs_name_running_agents_without_readable_usage() {
        let profiles = crate::profile::parse(
            "[[profile]]\nid = 'pwsh'\nname = 'PowerShell'\ncommand = 'pwsh'\n\
             [[profile]]\nid = 'script'\nname = 'Script'\ncommand = '/opt/project/run'\n",
        )
        .unwrap();
        let catalog = crate::agent_catalog::parse(
            "[[agent]]\nid = 'claude'\nname = 'Claude'\ncommands = ['claude']\n\
             sub_agents = 'claude'\n\
             [[agent]]\nid = 'goose'\nname = 'Goose'\ncommands = ['goose']\n",
        )
        .unwrap();
        let manager = SessionManager::new(profiles, catalog, PathBuf::from("/home/me"));
        let agent_of = |profile_id: &str| {
            manager
                .agents()
                .iter()
                .find(|agent| agent.id() == profile_id)
                .unwrap()
                .clone()
        };
        let add = |id: SessionId, profile_id: &str, conversation: Option<&str>, exited: bool| {
            let mut info =
                SessionInfo::new(id, profile_id.into(), "T".into(), PathBuf::from("/w"), 0);
            info.cli_session_id = conversation.map(str::to_owned);
            if exited {
                info.mark_exited(Some(0)).unwrap();
            }
            lock(&manager.shared.sessions).insert(
                id,
                Entry {
                    info,
                    agent: agent_of(profile_id),
                    generation: 0,
                    runtime: None,
                    size: TermSize { cols: 80, rows: 24 },
                    instructions: None,
                    sub_agent: None,
                    model: None,
                    kill_requested: false,
                    resuming: Resuming::No,
                    unattended: None,
                },
            );
        };
        // Counted: Claude Code with its conversation; left out: Claude Code before it has one, a
        // shell, and an exited program.
        add(
            1,
            "claude",
            Some("0f8fad5b-d9cb-469f-a165-70867728950e"),
            false,
        );
        add(2, "claude", None, false);
        add(3, "pwsh", None, false);
        add(4, "script", None, true);
        assert!(manager.uncounted_programs().is_empty());
        // Named once each, by the program's name, sorted.
        add(5, "goose", None, false);
        add(6, "goose", None, false);
        add(7, "script", None, false);
        assert_eq!(manager.uncounted_programs(), ["Goose", "Script"]);
    }

    /// The own commands' folder comes from the session alone: only a running Claude Code session
    /// that is no update session names its folder; a starting, ended or other one gets none.
    #[test]
    fn only_a_running_claude_code_session_names_its_folder_for_own_commands() {
        let profiles = crate::profile::parse(
            "[[profile]]\nid = 'pwsh'\nname = 'PowerShell'\ncommand = 'pwsh'\n",
        )
        .unwrap();
        let catalog = crate::agent_catalog::parse(
            "[[agent]]\nid = 'claude'\nname = 'Claude'\ncommands = ['claude']\n\
             sub_agents = 'claude'\n",
        )
        .unwrap();
        let manager = SessionManager::new(profiles, catalog, PathBuf::from("/home/me"));
        let agent_of = |profile_id: &str| {
            manager
                .agents()
                .iter()
                .find(|agent| agent.id() == profile_id)
                .unwrap()
                .clone()
        };
        let add = |id: SessionId, profile_id: &str, kind: SessionKind, status: Status| {
            let mut info = SessionInfo::new(
                id,
                profile_id.into(),
                "T".into(),
                PathBuf::from(format!("/w{id}")),
                0,
            );
            info.kind = kind;
            if status != Status::Starting {
                info.mark_running().unwrap();
            }
            if status == Status::Exited {
                info.mark_exited(Some(0)).unwrap();
            }
            lock(&manager.shared.sessions).insert(
                id,
                Entry {
                    info,
                    agent: agent_of(profile_id),
                    generation: 0,
                    runtime: None,
                    size: TermSize { cols: 80, rows: 24 },
                    instructions: None,
                    sub_agent: None,
                    model: None,
                    kill_requested: false,
                    resuming: Resuming::No,
                    unattended: None,
                },
            );
        };
        add(1, "claude", SessionKind::Agent, Status::Running);
        add(2, "claude", SessionKind::Agent, Status::Exited);
        add(3, "claude", SessionKind::Update, Status::Running);
        add(4, "pwsh", SessionKind::Agent, Status::Running);
        add(5, "claude", SessionKind::Agent, Status::Starting);
        assert_eq!(manager.claude_session_folder(1), Some(PathBuf::from("/w1")));
        for id in [2, 3, 4, 5, 99] {
            assert_eq!(manager.claude_session_folder(id), None, "session {id}");
        }
    }

    #[test]
    fn unattended_is_read_once_per_process() {
        let manager = SessionManager::new(Vec::new(), Vec::new(), PathBuf::from("/home/me"));
        let entry = |generation| Entry {
            info: SessionInfo::new(1, "p".into(), "T".into(), PathBuf::from("/w"), 0),
            agent: prompted_agent(""),
            generation,
            runtime: None,
            size: TermSize { cols: 80, rows: 24 },
            instructions: None,
            sub_agent: None,
            model: None,
            kill_requested: false,
            resuming: Resuming::No,
            unattended: None,
        };
        lock(&manager.shared.sessions).insert(1, entry(0));

        let (known, probes) = manager.unattended_known();
        assert!(known.is_empty());
        assert_eq!(probes.len(), 1);
        assert_eq!(probes[0].launch.cwd, PathBuf::from("/w"));
        let found = vec![(probes[0].clone(), true)];
        manager.store_unattended(&found);
        // The same process is not read again.
        let (known, probes) = manager.unattended_known();
        assert_eq!(known.get(&1), Some(&true));
        assert!(probes.is_empty());

        // A restart reads again.
        lock(&manager.shared.sessions)
            .get_mut(&1)
            .unwrap()
            .generation = 1;
        let (known, probes) = manager.unattended_known();
        assert!(known.is_empty());
        assert_eq!(probes[0].generation, 1);

        // What was read for a process that restarted meanwhile is not kept.
        lock(&manager.shared.sessions)
            .get_mut(&1)
            .unwrap()
            .generation = 2;
        manager.store_unattended(&[(probes[0].clone(), true)]);
        let (known, probes) = manager.unattended_known();
        assert!(known.is_empty());
        assert_eq!(probes[0].generation, 2);
    }

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn extras_reach_only_programs_that_take_them() {
        let tmp = crate::test_support::TempDir::new("manager-extras");
        let file = tmp.path().join(instructions::FILE_NAME);
        std::fs::write(&file, "<!-- hidden -->\nUse tabs.\n").unwrap();
        let program = Path::new("/bin/p");
        let extras = StartExtras {
            instructions: Some(file.clone()),
            prompt: Some("Check upstream.".into()),
            sub_agent: None,
            hint: None,
            model: None,
            project: None,
        };
        let both = prompted_agent(
            "instruction_args = ['--append-system-prompt', '{text}']\nprompt_args = ['{prompt}']\n",
        );
        assert_eq!(
            extra_args(&both, program, &extras),
            (
                strings(&["--append-system-prompt", "Use tabs."]),
                strings(&["Check upstream."])
            )
        );
        let by_file = prompted_agent("instruction_args = ['--read', '{file}']\n");
        assert_eq!(
            extra_args(&by_file, program, &extras),
            (
                vec!["--read".to_owned(), file.to_string_lossy().into_owned()],
                Vec::new()
            )
        );
        // A program without either field gets nothing, whatever the window asked for.
        let plain = prompted_agent("");
        assert_eq!(
            extra_args(&plain, program, &extras),
            (Vec::new(), Vec::new())
        );
        // Off, or an empty file: no arguments at all.
        assert_eq!(
            extra_args(&both, program, &StartExtras::default()),
            (Vec::new(), Vec::new())
        );
        std::fs::write(&file, "<!-- only the template -->\n").unwrap();
        assert_eq!(extra_args(&both, program, &extras).0, Vec::<String>::new());
    }

    #[test]
    fn the_partner_hint_rides_along_with_hangar_md_only() {
        let tmp = crate::test_support::TempDir::new("manager-hint");
        let file = tmp.path().join(instructions::FILE_NAME);
        std::fs::write(&file, "Use tabs.\n").unwrap();
        let program = Path::new("/bin/p");
        let inline = prompted_agent("instruction_args = ['--append-system-prompt', '{text}']\n");
        let with = |instructions: Option<PathBuf>| StartExtras {
            instructions,
            hint: Some("Hangar: partners.".into()),
            ..StartExtras::default()
        };
        assert_eq!(
            extra_args(&inline, program, &with(Some(file.clone()))).0,
            strings(&["--append-system-prompt", "Use tabs.\n\nHangar: partners."])
        );
        // HANGAR.md on but empty: the hint alone.
        std::fs::write(&file, "<!-- only the template -->\n").unwrap();
        assert_eq!(
            extra_args(&inline, program, &with(Some(file.clone()))).0,
            strings(&["--append-system-prompt", "Hangar: partners."])
        );
        // HANGAR.md off: nothing of Hangar's own reaches the agent's instructions.
        assert!(extra_args(&inline, program, &with(None)).0.is_empty());
        // A program that reads the file gets the file as it is.
        let by_file = prompted_agent("instruction_args = ['--read', '{file}']\n");
        std::fs::write(&file, "Use tabs.\n").unwrap();
        assert_eq!(
            extra_args(&by_file, program, &with(Some(file.clone()))).0,
            vec!["--read".to_owned(), file.to_string_lossy().into_owned()]
        );
    }

    #[test]
    fn the_project_file_follows_the_global_one() {
        let tmp = crate::test_support::TempDir::new("manager-project");
        let global = tmp.path().join(instructions::FILE_NAME);
        let project = tmp.path().join("repo").join(instructions::FILE_NAME);
        std::fs::create_dir_all(project.parent().unwrap()).unwrap();
        std::fs::write(&global, "Global.\n").unwrap();
        std::fs::write(&project, "<!-- note -->\nProject.\n").unwrap();
        let program = Path::new("/bin/p");
        let inline = prompted_agent("instruction_args = ['--append-system-prompt', '{text}']\n");
        let extras = |global: Option<PathBuf>| StartExtras {
            instructions: global,
            project: Some(project.clone()),
            ..StartExtras::default()
        };
        assert_eq!(
            extra_args(&inline, program, &extras(Some(global.clone()))).0,
            strings(&["--append-system-prompt", "Global.\n\nProject."])
        );
        // An empty global file: the project's text alone.
        std::fs::write(&global, "<!-- only the template -->\n").unwrap();
        assert_eq!(
            extra_args(&inline, program, &extras(Some(global.clone()))).0,
            strings(&["--append-system-prompt", "Project."])
        );
        // The switch off: neither file.
        assert!(extra_args(&inline, program, &extras(None)).0.is_empty());
        // A program that reads files gets both.
        std::fs::write(&global, "Global.\n").unwrap();
        let by_file = prompted_agent("instruction_args = ['--read', '{file}']\n");
        assert_eq!(
            extra_args(&by_file, program, &extras(Some(global.clone()))).0,
            vec![
                "--read".to_owned(),
                global.to_string_lossy().into_owned(),
                "--read".to_owned(),
                project.to_string_lossy().into_owned(),
            ]
        );
    }

    #[test]
    fn the_send_folder_goes_last_on_path() {
        let dir = Path::new(if cfg!(windows) {
            r"C:\data\bin"
        } else {
            "/data/bin"
        });
        let rest = std::env::join_paths([
            Path::new(if cfg!(windows) {
                r"C:\Windows"
            } else {
                "/usr/bin"
            }),
            Path::new(if cfg!(windows) { r"C:\tools" } else { "/bin" }),
        ])
        .unwrap();
        let joined = path_with(dir, Some(&rest)).unwrap();
        let parts: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(parts.len(), 3);
        // The user's own folders keep their order in front of it.
        assert_eq!(parts[2], dir);
        assert_eq!(
            parts[..2],
            std::env::split_paths(&rest).collect::<Vec<_>>()[..]
        );
        assert_eq!(path_with(dir, None).unwrap(), std::ffi::OsString::from(dir));
        // A folder with the separator in its name cannot go on PATH.
        let bad = format!(
            "{}x{}y",
            dir.display(),
            if cfg!(windows) { ';' } else { ':' }
        );
        if cfg!(windows) {
            // Windows quotes such a part instead of refusing it.
            assert!(path_with(Path::new(&bad), None).is_some());
        } else {
            assert!(path_with(Path::new(&bad), None).is_none());
        }
    }

    #[test]
    fn the_sub_agent_goes_before_the_first_prompt() {
        let program = Path::new("/bin/p");
        let agent =
            prompted_agent("prompt_args = ['{prompt}']\nagent_args = ['--agent', '{agent}']\n");
        let extras = StartExtras {
            instructions: None,
            prompt: Some("Go.".into()),
            sub_agent: Some("backend".into()),
            hint: None,
            model: None,
            project: None,
        };
        assert_eq!(
            extra_args(&agent, program, &extras),
            (Vec::new(), strings(&["--agent", "backend", "Go."]))
        );
        // A program without agent_args never gets the option.
        let plain = prompted_agent("prompt_args = ['{prompt}']\n");
        assert_eq!(
            extra_args(&plain, program, &extras),
            (Vec::new(), strings(&["Go."]))
        );
    }

    #[test]
    fn send_overrides_go_before_a_subcommand() {
        let models = agent_models::ModelLaunch {
            env: Vec::new(),
            args: strings(&["-c", "agents.default_subagent_model=gpt-5"]),
        };
        let send = strings(&["-c", "shell_environment_policy.inherit=all"]);
        let before = with_overrides(strings(&["-c", "developer_instructions=x"]), &models);
        let parts = ArgParts {
            local: &[],
            start: strings(&["resume", "--last"]),
            gate: None,
            send: &send,
            cwd_flag: None,
        };
        assert_eq!(
            parts.compose(&before, &[]),
            strings(&[
                "-c",
                "shell_environment_policy.inherit=all",
                "-c",
                "agents.default_subagent_model=gpt-5",
                "-c",
                "developer_instructions=x",
                "resume",
                "--last",
            ])
        );
    }

    #[test]
    fn a_too_long_command_line_keeps_the_send_overrides() {
        let send = strings(&["-c", "shell_environment_policy.exclude=['HANGAR_GATE']"]);
        let parts = ArgParts {
            local: &[],
            start: strings(&["resume", "--last"]),
            gate: None,
            send: &send,
            cwd_flag: None,
        };
        let huge = vec!["x".repeat(instructions::COMMAND_LINE_MAX)];
        // Only the instructions fall away; the policy stays in front of the subcommand.
        assert_eq!(
            parts.fitting("p", (huge, Vec::new()), "P"),
            strings(&[
                "-c",
                "shell_environment_policy.exclude=['HANGAR_GATE']",
                "resume",
                "--last",
            ])
        );
    }

    #[test]
    fn a_too_long_command_line_loses_the_instructions_first() {
        let gate = GateLaunch {
            prepend: strings(&["--hook-trust"]),
            args: strings(&["--settings", "gate.json"]),
            env: Vec::new(),
            status_line: false,
        };
        let parts = ArgParts {
            local: &[],
            start: strings(&["resume", "--last"]),
            gate: Some(&gate),
            send: &[],
            cwd_flag: Some(("--cd", "/work".to_owned())),
        };
        let before = strings(&["--append-system-prompt=Use tabs."]);
        let after = strings(&["Check upstream."]);
        // Everything in its place.
        assert_eq!(
            parts.fitting("p", (before.clone(), after.clone()), "P"),
            strings(&[
                "--hook-trust",
                "--append-system-prompt=Use tabs.",
                "resume",
                "--last",
                "--settings",
                "gate.json",
                "Check upstream.",
                "--cd",
                "/work",
            ])
        );
        // The gate's arguments count: instructions that fit alone but not with them go.
        let base = instructions::command_line_units("p", &parts.compose(&[], &after));
        let room = instructions::COMMAND_LINE_MAX - base - 1;
        let exactly = vec!["x".repeat(room)];
        assert_eq!(
            parts.fitting("p", (exactly.clone(), after.clone()), "P"),
            parts.compose(&exactly, &after)
        );
        let one_more = vec!["x".repeat(room + 1)];
        assert_eq!(
            parts.fitting("p", (one_more, after.clone()), "P"),
            parts.compose(&[], &after)
        );
        // Quoting counts: the same length of quotes does not fit.
        let quoted = vec!["\"".repeat(room)];
        assert_eq!(
            parts.fitting("p", (quoted, after.clone()), "P"),
            parts.compose(&[], &after)
        );
        // A prompt that alone is too long goes as well; the start itself stays.
        let huge = vec!["y".repeat(instructions::COMMAND_LINE_MAX)];
        assert_eq!(
            parts.fitting("p", (before, huge), "P"),
            parts.compose(&[], &[])
        );
    }

    #[test]
    fn a_profile_inherits_prompting_only_for_the_catalogs_program() {
        let catalog = crate::agent_catalog::parse(
            "[[agent]]\nid = 'p'\nname = 'P'\ncommands = ['p']\nprompt_args = ['{prompt}']\n",
        )
        .unwrap();
        let profile = |command: &str| {
            let text = format!("id = 'p'\nname = 'Mine'\ncommand = '{command}'\n");
            toml::from_str::<Profile>(&text).unwrap()
        };
        let same = merge_all(vec![profile("p")], catalog.clone(), Vec::new());
        assert_eq!(same[0].prompting.prompt_args, Some(strings(&["{prompt}"])));
        let wrapper = merge_all(vec![profile("my-wrapper")], catalog, Vec::new());
        assert_eq!(wrapper[0].prompting.prompt_args, None);
    }

    #[test]
    fn own_settings_are_found_in_both_spellings_only() {
        let args = |list: &[&str]| list.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>();
        let has_own_settings = |list: &[String]| {
            HookFormat::ClaudeSettings.conflicts_with(list, &std::collections::BTreeMap::new(), &[])
        };
        assert!(has_own_settings(&args(&[
            "--model",
            "x",
            "--settings",
            "a.json"
        ])));
        assert!(has_own_settings(&args(&["--settings={}"])));
        assert!(!has_own_settings(&args(&["--setting-sources", "user"])));
        assert!(!has_own_settings(&args(&["--settingsx", "-settings"])));
        assert!(!has_own_settings(&args(&[])));
    }

    #[test]
    fn a_fixed_folder_is_shown_only_when_nothing_else_stands_in_the_way() {
        let agent = |cwd: &str| {
            let text = format!("id = 'x'\nname = 'X'\ncommand = 'x'\ncwd = '{cwd}'\n");
            Agent::from_user(toml::from_str(&text).unwrap())
        };
        let fixed = agent("/work/fixed");
        assert_eq!(shown_team_block(&fixed, None), Some(TeamBlock::FixedFolder));
        assert_eq!(
            shown_team_block(&fixed, Some(TeamBlock::UnknownVersion)),
            Some(TeamBlock::UnknownVersion)
        );
        assert_eq!(shown_team_block(&agent(""), None), None);
        let free =
            Agent::from_user(toml::from_str("id = 'y'\nname = 'Y'\ncommand = 'y'\n").unwrap());
        assert_eq!(shown_team_block(&free, None), None);
        assert_eq!(
            shown_team_block(&free, Some(TeamBlock::NoHooks)),
            Some(TeamBlock::NoHooks)
        );
    }

    #[test]
    fn only_shells_of_the_users_own_profiles_keep_the_program_lookup_in_the_folder() {
        use SessionKind::{Agent as A, Update as U};
        // The resolved program is a native path; a Windows path has no file name on Unix.
        let (shell, agent) = if cfg!(windows) {
            (
                Path::new(r"C:\Windows\System32\cmd.exe"),
                Path::new(r"C:\Users\x\.local\bin\claude.exe"),
            )
        } else {
            (
                Path::new("/bin/bash"),
                Path::new("/home/x/.local/bin/claude"),
            )
        };
        // (kind, source, batch, program) -> protected
        let table = [
            (A, Source::User, false, shell, false),
            (A, Source::User, true, shell, true),
            // A user profile that starts an agent (`command = "claude"`) is protected as well.
            (A, Source::User, false, agent, true),
            (A, Source::Catalog, false, shell, true),
            (A, Source::Catalog, false, agent, true),
            (A, Source::Catalog, true, agent, true),
            (U, Source::User, false, shell, true),
            (U, Source::Catalog, false, agent, true),
        ];
        for (kind, source, batch, program, expected) in table {
            assert_eq!(
                no_cwd_lookup(kind, source, batch, program),
                expected,
                "{kind:?} {source:?} batch={batch} {program:?}"
            );
        }
    }

    #[test]
    fn shells_are_known_by_their_file_name() {
        // Paths as the platform resolves them: `\` separates folders on Windows only.
        #[cfg(windows)]
        let (shells, programs) = (
            [
                r"C:\Windows\System32\cmd.exe",
                r"C:\Windows\System32\WindowsPowerShell\v1.0\PowerShell.EXE",
                r"C:\Program Files\PowerShell\7\pwsh.exe",
                r"C:\Windows\System32\wsl.exe",
                r"C:\Program Files\Git\bin\bash.exe",
                r"C:\Program Files\Git\git-bash.exe",
                r"C:\tools\nu.exe",
            ],
            [
                r"C:\Users\x\.local\bin\claude.exe",
                r"C:\tools\cmd-agent.exe",
                r"C:\tools\bash.cmd",
            ],
        );
        #[cfg(not(windows))]
        let (shells, programs) = (
            [
                "/bin/bash",
                "/usr/bin/pwsh",
                "/opt/homebrew/bin/nu",
                "/usr/local/bin/PowerShell",
            ],
            [
                "/home/x/.local/bin/claude",
                "/opt/tools/cmd-agent",
                "/opt/tools/bash.cmd",
            ],
        );
        for shell in shells
            .into_iter()
            .chain(["/bin/sh", "/usr/bin/zsh", "/usr/local/bin/fish"])
        {
            assert!(is_interactive_shell(Path::new(shell)), "{shell}");
        }
        for program in programs.into_iter().chain(["/usr/bin/codex", ""]) {
            assert!(!is_interactive_shell(Path::new(program)), "{program}");
        }
    }

    #[test]
    fn terminal_sizes_are_clamped() {
        let huge = TermSize {
            cols: u16::MAX,
            rows: u16::MAX,
        };
        assert_eq!(
            huge.clamped(),
            TermSize {
                cols: MAX_COLS,
                rows: MAX_ROWS
            }
        );
        let pty = huge.to_pty();
        assert_eq!((pty.cols, pty.rows), (4096, 2048));
        let zero = TermSize { cols: 0, rows: 0 }.to_pty();
        assert_eq!((zero.cols, zero.rows), (1, 1));
        let normal = TermSize {
            cols: 120,
            rows: 40,
        };
        assert_eq!(normal.clamped(), normal);
    }

    #[test]
    fn a_failed_start_names_the_program_and_the_code_only() {
        let program = Path::new(r"C:\tools\agent.exe");
        // The shape of portable-pty's ConPTY error: the whole command line, then the OS error.
        let text = "CreateProcessW `\"agent.exe\" HANGAR-SECRET-MARKER` in cwd `None` failed: \
                    The system cannot find the file specified. (os error 2)";
        let error: Box<dyn std::error::Error> = text.into();
        let shown = spawn_failed(program, error.as_ref()).to_string();
        assert!(!shown.contains("HANGAR-SECRET-MARKER"), "{shown}");
        assert!(shown.contains(r"C:\tools\agent.exe"), "{shown}");
        assert!(shown.contains("OS error 2"), "{shown}");
        // An io::Error in the chain gives its code directly.
        let io = io::Error::from_raw_os_error(13);
        let shown = spawn_failed(program, &io).to_string();
        assert!(shown.contains("OS error 13"), "{shown}");
        let plain: Box<dyn std::error::Error> = "HANGAR-SECRET-MARKER broke".into();
        let shown = spawn_failed(program, plain.as_ref()).to_string();
        assert!(!shown.contains("HANGAR-SECRET-MARKER"), "{shown}");
        assert_eq!(os_error_code("x (os error 5) y (os error 32)"), Some(32));
        assert_eq!(os_error_code("no code"), None);
    }

    #[cfg(windows)]
    #[test]
    fn network_and_device_folders_are_recognized() {
        for remote in [
            r"\\host\share\project",
            r"\\?\UNC\host\share\project",
            r"\\.\PhysicalDrive0",
            r"\\?\GLOBALROOT\Device",
        ] {
            assert!(is_network_or_device(Path::new(remote)), "{remote}");
        }
        for local in [r"C:\work", r"\\?\C:\work", r"D:\", r"relative\folder"] {
            assert!(!is_network_or_device(Path::new(local)), "{local}");
        }
    }

    #[test]
    fn working_folders_must_be_local_folders() {
        let here = std::env::current_dir().unwrap();
        assert!(check_cwd(&here).is_ok());
        assert!(matches!(
            check_cwd(Path::new("relative")),
            Err(ManagerError::BadCwd(_))
        ));
        assert!(matches!(
            check_cwd(&here.join("hangar-missing-folder")),
            Err(ManagerError::BadCwd(_))
        ));
        // A verbatim drive path is a local folder: `canonicalize` and junction targets come in
        // this form, so it stays allowed.
        #[cfg(windows)]
        {
            let verbatim = std::fs::canonicalize(&here).unwrap();
            assert!(
                verbatim.to_string_lossy().starts_with(r"\\?\"),
                "{verbatim:?}"
            );
            assert!(check_cwd(&verbatim).is_ok(), "{verbatim:?}");
        }
        #[cfg(windows)]
        for remote in [
            r"\\hangar-test.invalid\share",
            "//hangar-test.invalid/share/x",
            r"\\?\UNC\hangar-test.invalid\share",
            r"\\.\PhysicalDrive0",
            r"\\.\pipe\hangar-test",
            r"\\?\GLOBALROOT\Device\Mup\hangar-test.invalid\share",
            r"\\?\Volume{00000000-0000-0000-0000-000000000000}\",
        ] {
            assert!(
                matches!(
                    check_cwd(Path::new(remote)),
                    Err(ManagerError::RemoteCwd(_))
                ),
                "{remote}"
            );
        }
    }

    #[test]
    fn local_unix_paths_are_never_network_paths() {
        assert!(!is_network_or_device(Path::new("/home/user/work")));
        assert!(!is_network_or_device(Path::new("work")));
    }

    #[cfg(windows)]
    #[test]
    fn a_network_folder_is_refused_before_it_is_touched() {
        let home = crate::test_support::TempDir::new("mgr-unc");
        let manager = SessionManager::new(
            Vec::new(),
            crate::agent_catalog::parse(
                "[[agent]]\nid = 'p'\nname = 'P'\ncommands = ['hangar-not-needed']\n",
            )
            .unwrap(),
            home.path().to_path_buf(),
        );
        let size = TermSize { cols: 80, rows: 24 };
        // The host name is reserved (RFC 2606); the check comes before any lookup.
        let error = manager
            .create(
                "p",
                Some(PathBuf::from(r"\\hangar-test.invalid\share")),
                size,
                |_| {},
            )
            .unwrap_err();
        assert!(matches!(error, ManagerError::RemoteCwd(_)), "{error}");
    }

    #[test]
    fn folder_errors_carry_a_stable_code_for_the_window() {
        let text = |error: ManagerError| serde_json::to_value(error).unwrap();
        let remote = text(ManagerError::RemoteCwd(PathBuf::from(r"\\server\share")));
        assert!(
            remote.as_str().unwrap().starts_with("[remote_cwd] "),
            "{remote}"
        );
        let missing = text(ManagerError::BadCwd(PathBuf::from("/gone")));
        assert!(
            missing.as_str().unwrap().starts_with("[bad_cwd] "),
            "{missing}"
        );
        // Errors without a code stay plain text.
        assert_eq!(
            text(ManagerError::EmptyTitle),
            "The title must not be empty"
        );
    }

    #[test]
    fn argv_line_is_dimmed_and_plain() {
        let line = argv_line(
            Path::new("/usr/bin/npm"),
            &["install".into(), "a b".into(), "x\x1b[31m".into()],
        );
        assert_eq!(line, "\x1b[2m/usr/bin/npm install \"a b\" x[31m\x1b[0m\r\n");
    }

    /// Counts kills instead of signalling anything, so a test sees whether `attach` tried one.
    #[derive(Debug)]
    struct CountingKiller(Arc<AtomicU64>);

    impl ChildKiller for CountingKiller {
        fn kill(&mut self) -> io::Result<()> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }

        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
            Box::new(Self(Arc::clone(&self.0)))
        }
    }

    /// A runtime without a process: its flow and kill counter tell what `attach` did with it.
    fn fake_runtime(gate: GateStatus) -> (Runtime, Arc<Flow>, Arc<AtomicU64>, Receiver<Vec<u8>>) {
        let flow = Arc::new(Flow::new(HIGH_WATER, FLOW_STALL));
        let kills = Arc::new(AtomicU64::new(0));
        let (input, input_rx) = sync_channel(INPUT_DEPTH);
        let runtime = Runtime {
            master: Arc::new(Mutex::new(None)),
            input,
            killer: Mutex::new(Box::new(CountingKiller(Arc::clone(&kills)))),
            tree: None,
            flow: Arc::clone(&flow),
            gate,
            status_line: false,
            sink: Arc::new(|_| {}),
        };
        (runtime, flow, kills, input_rx)
    }

    #[test]
    fn a_stale_attach_neither_replaces_nor_kills_the_live_process() {
        let shared = Shared::new(Arc::new(KeyringStore::default()));
        let id: SessionId = 7;
        // The state right after `resume_fallback`: the resume attempt (generation 0) exited, the
        // fallback (generation 1) is spawned but not yet attached.
        let mut info = SessionInfo::new(id, "p".into(), "T".into(), PathBuf::from("/w"), 0);
        info.mark_exited(Some(1)).unwrap();
        info.mark_restarting().unwrap();
        lock(&shared.sessions).insert(
            id,
            Entry {
                info,
                agent: prompted_agent(""),
                generation: 1,
                runtime: None,
                size: TermSize { cols: 80, rows: 24 },
                instructions: None,
                sub_agent: None,
                model: None,
                kill_requested: false,
                resuming: Resuming::No,
                unattended: None,
            },
        );

        let (stale, stale_flow, stale_kills, stale_input) = fake_runtime(GateStatus::Active);
        let reported = shared.attach(id, 0, stale).unwrap();
        // Left alone: not installed, not marked running, its gate not taken over.
        assert_eq!(reported.status, Status::Starting);
        assert_eq!(reported.gate, GateStatus::None);
        {
            let sessions = lock(&shared.sessions);
            let entry = &sessions[&id];
            assert!(entry.runtime.is_none());
            assert_eq!(entry.generation, 1);
        }
        // Closed (its batch thread stops waiting for acknowledgements) and dropped, never
        // killed: its pid is already released.
        assert!(!stale_flow.wait_below_high());
        assert_eq!(stale_kills.load(Ordering::SeqCst), 0);
        assert!(stale_input.recv().is_err());

        // The fallback's own attach then installs it as usual.
        let (live, live_flow, live_kills, _live_input) = fake_runtime(GateStatus::NoEndpoint);
        let reported = shared.attach(id, 1, live).unwrap();
        assert_eq!(reported.status, Status::Running);
        assert_eq!(reported.gate, GateStatus::NoEndpoint);
        {
            let sessions = lock(&shared.sessions);
            let installed = sessions[&id].runtime.as_ref().unwrap();
            assert!(Arc::ptr_eq(&installed.flow, &live_flow));
        }
        assert!(live_flow.wait_below_high());
        assert_eq!(live_kills.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_failed_normal_start_after_resume_keeps_the_exit_code_of_the_resume_attempt() {
        let shared = Arc::new(Shared::new(Arc::new(KeyringStore::default())));
        let id: SessionId = 9;
        // The command is not installed, so the normal start after the failed resume cannot spawn.
        let source =
            "[[agent]]\nid = 'p'\nname = 'P'\ncommands = ['hangar-test-missing-program']\n";
        let agent = Agent::from_catalog(crate::agent_catalog::parse(source).unwrap().remove(0));
        lock(&shared.sessions).insert(
            id,
            Entry {
                info: SessionInfo::new(id, "p".into(), "T".into(), PathBuf::from("/w"), 0),
                agent,
                generation: 0,
                runtime: None,
                size: TermSize { cols: 80, rows: 24 },
                instructions: None,
                sub_agent: None,
                model: None,
                kill_requested: false,
                resuming: Resuming::No,
                unattended: None,
            },
        );
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink: Arc<dyn EventSink> = {
            let events = Arc::clone(&events);
            Arc::new(move |event: SessionEvent| lock(&events).push(event))
        };

        assert!(shared.resume_fallback(id, 0, Some(7), &sink));

        let sessions = lock(&shared.sessions);
        let info = &sessions[&id].info;
        assert_eq!(info.status, Status::Exited);
        assert_eq!(info.exit_code, Some(7));
        let events = lock(&events);
        assert!(matches!(
            events.last(),
            Some(SessionEvent::Exit { code: Some(7) })
        ));
    }

    #[test]
    fn events_serialize_as_in_contract() {
        let json = |event| serde_json::to_value(event).unwrap();
        assert_eq!(
            json(SessionEvent::ResumeFallback {
                code: Some(2),
                cli_session_id: Some("0f8fad5b-d9cb-469f-a165-70867728950e".into()),
                sub_agents: true,
            }),
            serde_json::json!({ "type": "resumeFallback", "code": 2,
                "cliSessionId": "0f8fad5b-d9cb-469f-a165-70867728950e", "subAgents": true })
        );
        assert_eq!(
            json(SessionEvent::ResumeFallback {
                code: None,
                cli_session_id: None,
                sub_agents: false,
            }),
            serde_json::json!({ "type": "resumeFallback", "code": null, "cliSessionId": null,
                "subAgents": false })
        );
        assert_eq!(
            json(SessionEvent::Conversation {
                cli_session_id: "0f8fad5b-d9cb-469f-a165-70867728950e".into(),
                sub_agents: true,
            }),
            serde_json::json!({ "type": "conversation",
                "cliSessionId": "0f8fad5b-d9cb-469f-a165-70867728950e", "subAgents": true })
        );
        assert_eq!(
            json(SessionEvent::Exit { code: Some(0) }),
            serde_json::json!({ "type": "exit", "code": 0 })
        );
    }

    /// The builtin entry `id` with its launch for one local server, adapter and all.
    fn local_launch(id: &str, source: crate::start_model::ModelSource) -> (Agent, ModelLaunch) {
        let entry = crate::agent_catalog::builtin()
            .unwrap()
            .into_iter()
            .find(|entry| entry.id == id)
            .unwrap();
        let agent = Agent::from_catalog(entry);
        let choice = crate::start_model::StartModel {
            source,
            id: "local:q4:c6".into(),
            effort: None,
        };
        let launch =
            crate::start_model::launch(agent.profile.model_spec(), &choice, &Default::default())
                .unwrap();
        (agent, launch)
    }

    fn adapter_manager() -> SessionManager {
        SessionManager::new(Vec::new(), Vec::new(), PathBuf::from("/home/me"))
    }

    fn opencode_gate(prepend: &[&str]) -> GateLaunch {
        GateLaunch {
            prepend: prepend.iter().map(|arg| (*arg).to_owned()).collect(),
            args: Vec::new(),
            env: vec![(
                crate::hook_recipes::OPENCODE_CONFIG_CONTENT_ENV.to_owned(),
                Zeroizing::new(r#"{"plugins":["gate"]}"#.to_owned()),
            )],
            status_line: false,
        }
    }

    #[test]
    fn opencode_gets_one_configuration_with_the_gate_and_its_own_server() {
        let manager = adapter_manager();
        let (agent, launch) = local_launch("opencode", crate::start_model::ModelSource::Magnitude);
        let mut env = CommandBuilder::new("opencode");
        env.env_clear();
        env.env(
            crate::hook_recipes::OPENCODE_CONFIG_CONTENT_ENV,
            r#"{"theme":"own","plugins":["mine"]}"#,
        );
        let standalone = crate::hook_recipes::OPENCODE_STANDALONE_FLAG;

        let adapt = |gate: Option<&GateLaunch>, start: &[String]| {
            adapt_local_model(
                &manager.shared,
                &agent,
                Some(&launch),
                &env,
                &[],
                gate,
                start,
            )
            .unwrap()
        };
        let gate = opencode_gate(&[]);
        let adapted = adapt(Some(&gate), &[]);
        assert_eq!(adapted.args, [standalone]);
        let config: serde_json::Value = serde_json::from_str(&adapted.env[0].1).unwrap();
        assert_eq!(config["theme"], "own");
        assert_eq!(config["plugins"], serde_json::json!(["mine", "gate"]));
        assert_eq!(config["model"], "hangar-local/local:q4:c6");

        // Given once by the gate or by the start arguments, the flag is not repeated.
        let gate = opencode_gate(&[standalone]);
        assert!(adapt(Some(&gate), &[]).args.is_empty());
        assert!(adapt(None, &[standalone.to_owned()]).args.is_empty());
    }

    #[test]
    fn a_configuration_hangar_cannot_read_stops_the_start() {
        let manager = adapter_manager();
        let (agent, launch) = local_launch("opencode", crate::start_model::ModelSource::Ollama);
        let mut env = CommandBuilder::new("opencode");
        env.env_clear();
        env.env(
            crate::hook_recipes::OPENCODE_CONFIG_CONTENT_ENV,
            "// not JSON",
        );
        let adapted =
            adapt_local_model(&manager.shared, &agent, Some(&launch), &env, &[], None, &[]);
        assert!(matches!(adapted, Err(ModelError::ConfigConflict(_))));
    }

    #[test]
    fn pi_and_omp_load_their_extension_or_nothing_starts() {
        let manager = adapter_manager();
        let env = CommandBuilder::new("pi");
        let (agent, launch) = local_launch("pi", crate::start_model::ModelSource::Strata);
        let adapt = |agent: &Agent, launch: &ModelLaunch| {
            adapt_local_model(&manager.shared, agent, Some(launch), &env, &[], None, &[])
        };
        assert!(matches!(
            adapt(&agent, &launch),
            Err(ModelError::PluginFile(_))
        ));

        let dir = crate::test_support::TempDir::new("local-plugin");
        manager.set_local_plugin_dir(dir.path().to_owned());
        let adapted = adapt(&agent, &launch).unwrap();
        assert_eq!(adapted.args[0], crate::hook_recipes::PI_EXTENSION_FLAG);
        assert!(adapted.args[1].ends_with(crate::local_adapter::PI_FILE));
        assert!(dir.path().join(crate::local_adapter::PI_FILE).is_file());
        assert!(adapted.env.is_empty());

        let (agent, launch) = local_launch("omp", crate::start_model::ModelSource::Strata);
        let adapted = adapt(&agent, &launch).unwrap();
        assert_eq!(adapted.args[0], "--config");
        assert!(adapted.args[1].starts_with(&dir.path().to_string_lossy().into_owned()));
        assert!(std::fs::read_to_string(&adapted.args[1])
            .unwrap()
            .contains("hangar-local/local:q4:c6"));
        assert_eq!(adapted.args[2], crate::hook_recipes::PI_EXTENSION_FLAG);
        assert!(adapted.args[3].ends_with(crate::local_adapter::OMP_FILE));

        let (agent, launch) = local_launch("aider", crate::start_model::ModelSource::Ollama);
        let adapted = adapt(&agent, &launch).unwrap();
        assert_eq!(adapted.args[0], "--model-settings-file");
        assert!(std::fs::read_to_string(&adapted.args[1])
            .unwrap()
            .contains("ollama_chat/local:q4:c6"));
    }

    /// A stored choice of a source the entry no longer offers is an error, also on a restore: the
    /// session never starts with the program's own model instead.
    #[test]
    fn a_stored_choice_that_is_no_longer_offered_starts_nothing() {
        use crate::start_model::{ModelSource, StartModel};
        for (id, source) in [
            ("hermes", ModelSource::Unsloth),
            ("amp", ModelSource::Openrouter),
            ("goose", ModelSource::Magnitude),
        ] {
            let agent = Agent::from_catalog(
                crate::agent_catalog::builtin()
                    .unwrap()
                    .into_iter()
                    .find(|entry| entry.id == id)
                    .unwrap(),
            );
            let choice = StartModel {
                source,
                id: "a/b".into(),
                effort: None,
            };
            for resume in [false, true] {
                assert!(
                    model_for_start(
                        &agent.profile,
                        Some(choice.clone()),
                        resume,
                        &|_| true,
                        &Default::default(),
                    )
                    .is_err(),
                    "{id} {source:?} {resume}"
                );
            }
        }
    }

    /// Hermes Agent answers for OpenRouter with its own key: a start asks for none of Hangar's, and
    /// the other programs still do.
    #[test]
    fn only_a_program_with_its_own_key_starts_without_hangars() {
        use crate::start_model::{ModelSource, StartModel};
        for (id, starts) in [("hermes", true), ("aider", false)] {
            let agent = Agent::from_catalog(
                crate::agent_catalog::builtin()
                    .unwrap()
                    .into_iter()
                    .find(|entry| entry.id == id)
                    .unwrap(),
            );
            let choice = StartModel {
                source: ModelSource::Openrouter,
                id: "a/b".into(),
                effort: None,
            };
            let start = model_for_start(
                &agent.profile,
                Some(choice),
                false,
                &|_| false,
                &Default::default(),
            );
            match start {
                Ok(_) => assert!(starts, "{id}"),
                Err(error) => assert!(
                    !starts && matches!(error, ModelError::NoKey(_)),
                    "{id}: {error}"
                ),
            }
        }
    }

    /// Every installed program reports this version.
    struct Reports(&'static str);

    impl VersionSource for Reports {
        fn versions(&self, installed: &[(Agent, PathBuf)]) -> HashMap<String, Option<String>> {
            installed
                .iter()
                .map(|(agent, _)| (agent.id().to_owned(), Some(self.0.to_owned())))
                .collect()
        }
    }

    /// A settings file that would take the session elsewhere stops the start and is named.
    #[test]
    fn a_settings_file_with_its_own_provider_stops_the_start() {
        let dir = crate::test_support::TempDir::new("guard-spawn");
        let program = dir
            .path()
            .join(if cfg!(windows) { "qwen.cmd" } else { "qwen" });
        std::fs::write(
            &program,
            if cfg!(windows) {
                "@echo off\r\n"
            } else {
                "#!/bin/sh\n"
            },
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let project = dir.path().join("project");
        let settings = project.join(".qwen").join("settings.json");
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        std::fs::write(&settings, "{\"modelProviders\": {\"openai\": [{}]}}").unwrap();
        let mut catalog = crate::agent_catalog::parse(
            "[[agent]]\nid = 'qwen'\nname = 'Qwen Code'\ncommands = ['qwen']\n\
             local = { ollama = { adapter = 'qwen', env = { M = '{model}' } } }\n",
        )
        .unwrap();
        catalog[0].commands = vec![program.to_string_lossy().into_owned()];
        let manager = SessionManager::new(Vec::new(), catalog, dir.path().to_owned());
        manager.set_version_source(Arc::new(Reports("0.31.0")));
        let started = manager.create_requested(
            "qwen",
            Some(project),
            TermSize { cols: 80, rows: 24 },
            false,
            None,
            SessionMode::Private,
            StartRequest {
                model: Some(crate::start_model::StartModel {
                    source: crate::start_model::ModelSource::Ollama,
                    id: "m".into(),
                    effort: None,
                }),
                ..StartRequest::default()
            },
            |_| {},
        );
        match started {
            Err(ManagerError::Model(ModelError::SettingsRedirect { file, .. })) => {
                assert_eq!(file, settings.display().to_string());
            }
            other => panic!("{:?}", other.err()),
        }
    }

    /// Kimi's resumed conversation would keep its own model, so a chosen one starts fresh.
    #[test]
    fn a_kimi_or_hermes_session_with_a_chosen_model_never_resumes() {
        for (id, version) in [("kimi", "2.10.2"), ("hermes", "0.22.2")] {
            let dir = crate::test_support::TempDir::new(&format!("{id}-resume"));
            let program = dir.path().join(if cfg!(windows) {
                format!("{id}.cmd")
            } else {
                id.to_owned()
            });
            std::fs::write(
                &program,
                if cfg!(windows) {
                    "@echo off\r\n"
                } else {
                    "#!/bin/sh\n"
                },
            )
            .unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            let mut catalog = crate::agent_catalog::parse(&format!(
                "[[agent]]\nid = '{id}'\nname = '{id}'\ncommands = ['{id}']\n\
                     resume_args = ['--continue']\n\
                     local = {{ ollama = {{ adapter = '{id}', env = {{ M = '{{model}}' }} }} }}\n"
            ))
            .unwrap();
            catalog[0].commands = vec![program.to_string_lossy().into_owned()];
            let manager = SessionManager::new(Vec::new(), catalog, dir.path().to_owned());
            manager.set_version_source(Arc::new(Reports(version)));
            let chosen = crate::start_model::StartModel {
                source: crate::start_model::ModelSource::Ollama,
                id: "m".into(),
                effort: None,
            };
            for (model, resumed) in [(Some(chosen), false), (None, true)] {
                let info = manager
                    .create_requested(
                        id,
                        Some(dir.path().to_owned()),
                        TermSize { cols: 80, rows: 24 },
                        true,
                        None,
                        SessionMode::Private,
                        StartRequest {
                            model,
                            ..StartRequest::default()
                        },
                        |_| {},
                    )
                    .unwrap();
                assert_eq!(info.resumed, resumed);
            }
        }
    }

    /// An Oh My Pi whose version is unknown or older than the measured one starts no local model.
    #[test]
    fn an_unmeasured_oh_my_pi_starts_no_local_model() {
        let dir = crate::test_support::TempDir::new("omp-spawn");
        let program = dir
            .path()
            .join(if cfg!(windows) { "omp.cmd" } else { "omp" });
        std::fs::write(
            &program,
            if cfg!(windows) {
                "@echo off\r\n"
            } else {
                "#!/bin/sh\n"
            },
        )
        .unwrap();
        let mut catalog = crate::agent_catalog::parse(
            "[[agent]]\nid = 'omp'\nname = 'Oh My Pi'\ncommands = ['omp']\n\
             local = { ollama = { adapter = 'omp', env = { \
             HANGAR_LOCAL_BASE = '{base}/v1', HANGAR_LOCAL_MODEL = '{model}', \
             HANGAR_LOCAL_KEY = '{key:ollama}' } } }\n",
        )
        .unwrap();
        catalog[0].commands = vec![program.to_string_lossy().into_owned()];
        let manager = SessionManager::new(Vec::new(), catalog, dir.path().to_owned());
        manager.set_local_plugin_dir(dir.path().to_owned());
        let started = manager.create_requested(
            "omp",
            Some(dir.path().to_owned()),
            TermSize { cols: 80, rows: 24 },
            false,
            None,
            SessionMode::Private,
            StartRequest {
                model: Some(crate::start_model::StartModel {
                    source: crate::start_model::ModelSource::Ollama,
                    id: "m".into(),
                    effort: None,
                }),
                ..StartRequest::default()
            },
            |_| {},
        );
        assert!(matches!(
            started,
            Err(ManagerError::Model(ModelError::NeedsVersion { .. }))
        ));
        // The menu offers none either, and the table in Settings says why.
        let view = manager
            .profiles()
            .into_iter()
            .find(|view| view.id == "omp")
            .unwrap();
        assert!(view.local_sources.is_empty());
        assert_eq!(
            view.model_support.unwrap().ollama,
            crate::model_sources::SourceSupport::No {
                reason: crate::model_sources::NoReason::NeedsNewerVersion
            }
        );
        manager.shutdown();
    }

    #[test]
    fn an_opencode_configuration_from_the_keychain_is_kept() {
        let manager = adapter_manager();
        let (agent, launch) = local_launch("opencode", crate::start_model::ModelSource::Ollama);
        let variable = crate::hook_recipes::OPENCODE_CONFIG_CONTENT_ENV;
        let mut env = CommandBuilder::new("opencode");
        env.env_clear();
        env.env(variable, r#"{"theme":"inherited"}"#);
        let secrets = vec![(
            variable.to_owned(),
            Zeroizing::new(r#"{"theme":"secret","policies":[{"action":"provider.use","resource":"*","effect":"allow"}]}"#.to_owned()),
        )];
        let adapted = adapt_local_model(
            &manager.shared,
            &agent,
            Some(&launch),
            &env,
            &secrets,
            None,
            &[],
        )
        .unwrap();
        let config: serde_json::Value = serde_json::from_str(&adapted.env[0].1).unwrap();
        assert_eq!(config["theme"], "secret");
        // Hangar's policies come last, so they decide over the value's own.
        assert_eq!(config["policies"][1]["effect"], "deny");
        assert_eq!(config["policies"][2]["resource"], "hangar-local");
    }

    /// A stand-in for OpenCode in `dir`: `models` prints `models.txt` and ends with `code`,
    /// `debug config` prints `config.json`, after `wait` seconds.
    fn fake_opencode(dir: &Path, code: u8, wait: u8) -> PathBuf {
        if cfg!(windows) {
            let path = dir.join("opencode.cmd");
            // Named in full: cargo's PATH can pass 8191 characters, and cmd then finds nothing in it.
            let text = format!(
                "@echo off\r\nif {wait} GTR 0 %SystemRoot%\\System32\\ping.exe -n {} 127.0.0.1 >nul\r\n\
                 if \"%1\"==\"models\" (type models.txt & exit /b {code})\r\n\
                 type config.json\r\n",
                wait + 1
            );
            std::fs::write(&path, text).unwrap();
            path
        } else {
            let path = dir.join("opencode.sh");
            let text = format!(
                "#!/bin/sh\nsleep {wait}\n\
                 if [ \"$1\" = models ]; then cat models.txt; exit {code}; fi\ncat config.json\n"
            );
            std::fs::write(&path, text).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            path
        }
    }

    #[test]
    fn opencode_starts_only_when_it_answers_that_the_session_stays_local() {
        let dir = crate::test_support::TempDir::new("opencode-local");
        let ours = r#"{"type":"document","info":{"providers":{"hangar-local":{}}}}"#;
        let check = |models: &str, config: &str, code: u8, wait: u8, limit: u64| {
            std::fs::write(dir.path().join("models.txt"), models).unwrap();
            std::fs::write(dir.path().join("config.json"), config).unwrap();
            let program = fake_opencode(dir.path(), code, wait);
            let command = CommandBuilder::new(&program);
            opencode_stays_local(
                &program,
                &command,
                dir.path(),
                "m",
                Duration::from_secs(limit),
            )
        };
        let listed = "hangar-local/m\n";
        let once = format!("[{ours}]");
        assert!(check(listed, &once, 0, 0, 20));
        assert!(!check("cloud/x\n", &once, 0, 0, 20), "model missing");
        assert!(
            !check("hangar-local/m\ncloud/x\n", &once, 0, 0, 20),
            "another provider"
        );
        assert!(!check(listed, &once, 1, 0, 20), "error code");
        assert!(
            !check(listed, &format!("[{ours},{ours}]"), 0, 0, 20),
            "redefined"
        );
        assert!(!check(listed, &once, 0, 5, 1), "time limit");
    }

    /// A stand-in for Hermes Agent in `dir`: `auth list <provider>` prints `<provider>.txt`, if it
    /// is there, and ends with `code` after `wait` seconds.
    fn fake_hermes(dir: &Path, code: u8, wait: u8) -> PathBuf {
        if cfg!(windows) {
            let path = dir.join("hermes.cmd");
            let text = format!(
                "@echo off\r\nif {wait} GTR 0 %SystemRoot%\\System32\\ping.exe -n {} 127.0.0.1 >nul\r\n\
                 if exist %3.txt type %3.txt\r\nexit /b {code}\r\n",
                wait + 1
            );
            std::fs::write(&path, text).unwrap();
            path
        } else {
            let path = dir.join("hermes.sh");
            let text = format!(
                "#!/bin/sh\nsleep {wait}\nif [ -f \"$3.txt\" ]; then cat \"$3.txt\"; fi\nexit {code}\n"
            );
            std::fs::write(&path, text).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            path
        }
    }

    /// A command without the keys that the computer running the tests may have set.
    fn keyless(program: &Path) -> CommandBuilder {
        let mut command = CommandBuilder::new(program);
        command.env_remove("OPENROUTER_API_KEY");
        command.env_remove("OPENAI_API_KEY");
        command
    }

    #[test]
    fn hermes_lacks_a_key_only_when_it_says_so_itself() {
        let check = |listed: Option<&str>, code: u8, wait: u8, limit: u64| {
            let dir = crate::test_support::TempDir::new("hermes-key");
            if let Some(provider) = listed {
                let file = dir.path().join(format!("{provider}.txt"));
                std::fs::write(file, "one credential\n").unwrap();
            }
            let program = fake_hermes(dir.path(), code, wait);
            hermes_lacks_key(
                &program,
                &keyless(&program),
                dir.path(),
                Duration::from_secs(limit),
            )
        };
        assert!(check(None, 0, 0, 20));
        assert!(!check(Some("openrouter"), 0, 0, 20), "a key");
        assert!(
            !check(Some("openai-api"), 0, 0, 20),
            "a key kept for OpenAI"
        );
        assert!(!check(None, 1, 0, 20), "error code");
        assert!(!check(None, 0, 5, 1), "time limit");

        let dir = crate::test_support::TempDir::new("hermes-key-env");
        let program = fake_hermes(dir.path(), 0, 0);
        for name in ["OPENROUTER_API_KEY", "OPENAI_API_KEY"] {
            let mut command = keyless(&program);
            command.env(name, "placeholder");
            let lacks = hermes_lacks_key(&program, &command, dir.path(), Duration::from_secs(20));
            assert!(!lacks, "{name}");
        }
    }

    #[test]
    fn hermes_without_a_key_does_not_start_with_an_openrouter_model() {
        if ["OPENROUTER_API_KEY", "OPENAI_API_KEY"]
            .iter()
            .any(|name| std::env::var_os(name).is_some())
        {
            eprintln!("this computer has a key in its environment, case skipped");
            return;
        }
        let dir = crate::test_support::TempDir::new("hermes-spawn");
        let program = fake_hermes(dir.path(), 0, 0);
        let entry = |id: &str, args: &str| {
            format!(
                "[[agent]]\nid = '{id}'\nname = 'Hermes'\ncommands = ['hermes']\nargs = {args}\n\
                 remote = {{ openrouter = {{ protocol = 'openai', adapter = 'hermes', \
                 note = 'own_key', args = ['chat', '-m', '{{model}}'] }} }}\n"
            )
        };
        let mut catalog = crate::agent_catalog::parse(&format!(
            "{}{}",
            entry("hermes", "[]"),
            entry("work", "['--profile', 'work']")
        ))
        .unwrap();
        // The catalog file takes bare names only; the stand-in is named by its path.
        for agent in &mut catalog {
            agent.commands = vec![program.to_string_lossy().into_owned()];
        }
        let manager = SessionManager::new(Vec::new(), catalog, dir.path().to_owned());
        manager.set_version_source(Arc::new(Reports("0.22.2")));
        let start = |id: &str, model: bool| {
            manager.create_requested(
                id,
                Some(dir.path().to_owned()),
                TermSize { cols: 80, rows: 24 },
                false,
                None,
                SessionMode::Private,
                StartRequest {
                    model: model.then(|| crate::start_model::StartModel {
                        source: crate::start_model::ModelSource::Openrouter,
                        id: "a/b".into(),
                        effort: None,
                    }),
                    ..StartRequest::default()
                },
                |_| {},
            )
        };
        let refused = start("hermes", true);
        assert!(
            matches!(
                refused,
                Err(ManagerError::Model(ModelError::NoOwnKey { .. }))
            ),
            "{refused:?}"
        );
        // Its own model is Hermes' own business, and so is another Hermes profile's key.
        assert!(start("hermes", false).is_ok());
        assert!(start("work", true).is_ok());
        std::fs::write(dir.path().join("openrouter.txt"), "one credential\n").unwrap();
        assert!(start("hermes", true).is_ok());
        manager.shutdown();
    }

    #[test]
    fn a_session_opencode_could_leave_does_not_start() {
        let dir = crate::test_support::TempDir::new("opencode-spawn");
        let program = fake_opencode(dir.path(), 0, 0);
        let mut catalog = crate::agent_catalog::parse(
            "[[agent]]\nid = 'opencode'\nname = 'OpenCode'\ncommands = ['opencode']\n\
             local = { ollama = { adapter = 'opencode', env = { \
             HANGAR_LOCAL_BASE = '{base}/v1', HANGAR_LOCAL_MODEL = '{model}', \
             HANGAR_LOCAL_KEY = '{key:ollama}' } } }\n",
        )
        .unwrap();
        // The catalog file takes bare names only; the stand-in is named by its path.
        catalog[0].commands = vec![program.to_string_lossy().into_owned()];
        let manager = SessionManager::new(Vec::new(), catalog, dir.path().to_owned());
        std::fs::write(
            dir.path().join("config.json"),
            r#"[{"info":{"providers":{"hangar-local":{}}}}]"#,
        )
        .unwrap();
        let start = |models: &str| {
            std::fs::write(dir.path().join("models.txt"), models).unwrap();
            manager.create_requested(
                "opencode",
                Some(dir.path().to_owned()),
                TermSize { cols: 80, rows: 24 },
                false,
                None,
                SessionMode::Private,
                StartRequest {
                    model: Some(crate::start_model::StartModel {
                        source: crate::start_model::ModelSource::Ollama,
                        id: "m".into(),
                        effort: None,
                    }),
                    ..StartRequest::default()
                },
                |_| {},
            )
        };
        assert!(matches!(
            start("hangar-local/m\ncloud/x\n"),
            Err(ManagerError::Model(ModelError::ProviderExcluded(_)))
        ));
        assert!(start("hangar-local/m\n").is_ok());
        manager.shutdown();
    }
}
