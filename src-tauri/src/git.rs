//! Git for the status line, the Changes panel and worktrees
//! (contract: docs/wiki/pages/syntheses/agent-workflow-features.md).
//!
//! Branches are read from the files under `.git` without starting a process, because the sidebar
//! asks for them every 15 seconds. Everything else runs `git` from PATH as an argv array, with
//! optional locks off (a status in the background must not block the agent's own git calls),
//! no prompts, no pager, no fsmonitor, no external diff or textconv, no repository hooks (only a
//! commit opts in, [`Git::with_repo_hooks`]), and a time limit after which the whole process tree
//! is killed.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{self, Sender};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Serialize, Serializer};

use crate::no_links::FolderPlace;
use crate::persist::read_limited;
use crate::proctree::ProcTree;

mod guard;
pub(crate) use guard::RepoConfig;

/// How long the window waits for git. The unit tests check what git answers, not how fast a busy
/// computer starts it, so they wait longer.
pub const TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 60 } else { 10 });
/// Upper limit of the unified diff handed to the window.
pub const MAX_DIFF_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_BRANCH_PATHS: usize = 64;
/// HEAD holds one line; anything larger is not a HEAD file.
const MAX_HEAD_BYTES: usize = 4096;
/// Status and numstat lists. Beyond this the file list is cut and `truncated` set.
pub const MAX_LIST_BYTES: usize = 4 * 1024 * 1024;
/// Only the first part of an error message is kept; the rest is read and dropped.
const MAX_STDERR_BYTES: usize = 64 * 1024;
const MAX_MESSAGE_CHARS: usize = 500;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Inherited variables that git reads all start with this prefix (`GIT_DIR`, `GIT_WORK_TREE`,
/// `GIT_CONFIG_PARAMETERS`, `GIT_EXTERNAL_DIFF`, `GIT_SSH_COMMAND`, ...). Hangar itself may inherit
/// them when it is started from a git hook or an IDE task; every one of them is removed from git's
/// environment before Hangar sets its own.
const GIT_ENV_PREFIX: &str = "GIT_";

/// Upper limit of filter drivers that are switched off; a repository with more is refused rather
/// than diffed with some filters still active.
const MAX_FILTER_DRIVERS: usize = 64;

#[derive(Debug, thiserror::Error)]
pub enum GitError {
    #[error("git was not found on PATH")]
    NotFound,
    #[error("git could not be started: {0}")]
    Spawn(#[source] io::Error),
    #[error("git did not finish in time")]
    Timeout,
    /// git's own message (stderr), shortened.
    #[error("{0}")]
    Failed(String),
    #[error("Invalid folder: {0}")]
    InvalidPath(&'static str),
    #[error("Too many folders: at most {MAX_BRANCH_PATHS} per call")]
    TooManyPaths,
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error("git cannot be watched: {0}")]
    Watch(#[source] io::Error),
    #[error("The repository configures filters Hangar cannot switch off safely")]
    UnsafeFilters,
    #[error("The repository's git folder lies on another network share or device; Hangar does not run git there")]
    RemoteGitDir,
    #[error("The repository moves its work tree to another folder (core.worktree); Hangar does not follow it there")]
    ForeignWorkTree,
    #[error("The folder is not inside a git repository")]
    NotARepository,
    #[error("Invalid commit id: expected 7 to 64 hexadecimal characters")]
    InvalidCommit,
    #[error("The commit was not found in this repository")]
    UnknownCommit,
}

/// A missing git carries a stable code (`backendError.ts`), so the window shows it in its own
/// words; the English text after it is only the fallback.
impl Serialize for GitError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::NotFound => serializer.serialize_str(&format!("[git_missing] {self}")),
            _ => serializer.serialize_str(&self.to_string()),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Branches without a process

/// Branch per folder for the status line. Keys are the folders exactly as passed in.
pub fn branches(paths: &[String]) -> Result<HashMap<String, Option<String>>, GitError> {
    if paths.len() > MAX_BRANCH_PATHS {
        return Err(GitError::TooManyPaths);
    }
    Ok(paths
        .iter()
        .map(|path| (path.clone(), branch_of(Path::new(path), None)))
        .collect())
}

/// `ref: refs/heads/x` gives `x`, a detached HEAD the first 7 hex characters, no repository
/// `None`. The walk up stops after `ceiling` (tests use it to stay inside their folder).
pub fn branch_of(start: &Path, ceiling: Option<&Path>) -> Option<String> {
    // A relative path would be resolved against Hangar's own working folder; a share is not
    // even asked whether it holds a `.git`.
    if !readable_start(start) {
        return None;
    }
    let git_dir = find_git_dir(start, ceiling)?;
    let head = read_local(&git_dir.join("HEAD"), MAX_HEAD_BYTES)?;
    parse_head(&String::from_utf8_lossy(&head))
}

/// The metadata of `path` once the walk from the root down found no link on the way that leads
/// off this machine ([`crate::no_links`]). `gitdir_allowed` only compares the text of the paths a
/// `.git` file names; a `.git`, a `HEAD` or a folder on the way that is a link to a share would
/// still be looked up there, and on Windows that hands the user's credentials to its host. A
/// project that lies on a share itself is walked as before: only links are judged.
fn local_metadata(path: &Path) -> Option<fs::Metadata> {
    crate::no_links::metadata(path, crate::no_links::Links::FollowLocal).ok()
}

/// [`read_limited`] of a file [`local_metadata`] found to be a regular file; `None` for anything
/// else, unreadable or too large.
fn read_local(path: &Path, max: usize) -> Option<Vec<u8>> {
    if !local_metadata(path)?.is_file() {
        return None;
    }
    read_limited(path, max).ok()?
}

/// The git directory of the repository that contains `start`: a `.git` folder, or the target of
/// a `.git` file (linked worktrees and submodules).
fn find_git_dir(start: &Path, ceiling: Option<&Path>) -> Option<PathBuf> {
    for dir in start.ancestors() {
        let dot_git = dir.join(".git");
        match local_metadata(&dot_git) {
            Some(meta) if meta.is_dir() => return Some(dot_git),
            Some(meta) if meta.is_file() => {
                let content = read_local(&dot_git, MAX_POINTER_BYTES)?;
                let target = gitdir_target(&pointer_text(&content)?)?;
                // A relative gitdir is relative to the folder holding the `.git` file.
                let git_dir = dir.join(target);
                return gitdir_allowed(start, &git_dir).then_some(git_dir);
            }
            _ => {}
        }
        if ceiling == Some(dir) {
            break;
        }
    }
    None
}

/// Whether the sidebar may read `git_dir` for a folder below `start`. A `.git` file in a local
/// folder must not lead to a network share or a device: the sidebar reads HEAD every 15 seconds,
/// and on Windows each access to `\\host\share` sends the user's NTLM credentials to that host.
/// The same prefix as the start folder stays allowed (a repository that lives on a share anyway).
pub fn gitdir_allowed(start: &Path, git_dir: &Path) -> bool {
    match (remote_prefix(start), remote_prefix(git_dir)) {
        (_, None) => true,
        (Some(start), Some(target)) => start.eq_ignore_ascii_case(&target),
        (None, Some(_)) => false,
    }
}

/// The prefix of a path that does not name a local drive (UNC share, `\\?\UNC\`, `\\.\` device,
/// other `\\?\` namespaces), as text for comparison; `None` for local paths. Unix paths have no
/// prefix.
fn remote_prefix(path: &Path) -> Option<String> {
    use std::path::Prefix;
    match path.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(_) | Prefix::VerbatimDisk(_) => None,
            Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => Some(format!(
                "unc:{}\\{}",
                server.to_string_lossy(),
                share.to_string_lossy()
            )),
            Prefix::DeviceNS(name) => Some(format!("device:{}", name.to_string_lossy())),
            Prefix::Verbatim(name) => Some(format!("verbatim:{}", name.to_string_lossy())),
        },
        _ => None,
    }
}

/// The path names a network share or a device rather than a local drive.
pub fn is_remote(path: &Path) -> bool {
    remote_prefix(path).is_some()
}

/// Target of a `.git` file: `gitdir: <path>`.
pub fn parse_gitdir_file(content: &str) -> Option<PathBuf> {
    content
        .lines()
        .find_map(|line| line.strip_prefix("gitdir:"))
        .map(str::trim)
        .filter(|target| !target.is_empty())
        .map(PathBuf::from)
}

/// git reads a `.git` file up to 1 MiB (`read_gitfile_gently`) and `commondir` whole. Both are
/// read up to this size here; a larger one is refused before git runs, never skipped.
pub(crate) const MAX_POINTER_BYTES: usize = 1 << 20;

/// The text of a `.git` file or `commondir` as git takes it: the whole content with the line
/// breaks at its end removed. `None` when a line break or NUL remains inside, or the text is no
/// UTF-8: no folder git could open has such a name, and guessing which part git uses is not safe.
pub(crate) fn pointer_text(bytes: &[u8]) -> Option<String> {
    let end = bytes
        .iter()
        .rposition(|b| !matches!(b, b'\n' | b'\r'))
        .map_or(0, |at| at + 1);
    let text = &bytes[..end];
    if text.iter().any(|b| matches!(b, b'\n' | b'\r' | 0)) {
        return None;
    }
    String::from_utf8(text.to_vec()).ok()
}

/// The folder a `.git` file names, from its [`pointer_text`]: `gitdir: <path>`.
pub(crate) fn gitdir_target(text: &str) -> Option<PathBuf> {
    text.strip_prefix("gitdir:")
        .map(str::trim)
        .filter(|target| !target.is_empty())
        .map(PathBuf::from)
}

pub fn parse_head(content: &str) -> Option<String> {
    let content = content.trim();
    if let Some(reference) = content.strip_prefix("ref:") {
        let reference = reference.trim();
        // The placeholder of a repository with the reftable backend, whose real HEAD only git
        // can read: unknown, not a branch of that name.
        if reference == "refs/heads/.invalid" {
            return None;
        }
        let name = reference
            .strip_prefix("refs/heads/")
            .or_else(|| reference.strip_prefix("refs/"))
            .unwrap_or(reference);
        return (!name.is_empty()).then(|| name.to_owned());
    }
    let hex = content.len() >= 7 && content.bytes().all(|b| b.is_ascii_hexdigit());
    hex.then(|| content[..7].to_ascii_lowercase())
}

// ---------------------------------------------------------------------------------------------
// Repository places without a process

/// Where a folder sits in git, for the project overview: `work_tree` is the folder that holds the
/// `.git` entry above it, `root` the main folder of its repository. For a linked worktree the two
/// differ; a plain repository and a submodule are their own root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoPlace {
    pub root: String,
    pub work_tree: String,
}

/// Repository place per folder (`None` outside a repository). Keys are the folders exactly as
/// passed in. Reads only `.git` files and `commondir`, like [`branches`].
pub fn repo_places(paths: &[String]) -> Result<HashMap<String, Option<RepoPlace>>, GitError> {
    if paths.len() > MAX_BRANCH_PATHS {
        return Err(GitError::TooManyPaths);
    }
    Ok(paths
        .iter()
        .map(|path| (path.clone(), repo_place_of(Path::new(path), None)))
        .collect())
}

/// The repository place of `start`; the walk up stops after `ceiling` (tests stay in their folder).
pub fn repo_place_of(start: &Path, ceiling: Option<&Path>) -> Option<RepoPlace> {
    if !readable_start(start) {
        return None;
    }
    for dir in start.ancestors() {
        let dot_git = dir.join(".git");
        match local_metadata(&dot_git) {
            Some(meta) if meta.is_dir() => return Some(place(dir, dir)),
            Some(meta) if meta.is_file() => {
                let content = read_local(&dot_git, MAX_POINTER_BYTES)?;
                let target = gitdir_target(&pointer_text(&content)?)?;
                let git_dir = lexical(&dir.join(target));
                if !gitdir_allowed(start, &git_dir)
                    || !local_metadata(&git_dir).is_some_and(|meta| meta.is_dir())
                {
                    return None;
                }
                let root = main_folder(start, &git_dir).unwrap_or_else(|| dir.to_path_buf());
                return Some(place(&root, dir));
            }
            _ => {}
        }
        if ceiling == Some(dir) {
            break;
        }
    }
    None
}

fn place(root: &Path, work_tree: &Path) -> RepoPlace {
    RepoPlace {
        root: root.to_string_lossy().into_owned(),
        work_tree: work_tree.to_string_lossy().into_owned(),
    }
}

/// The main folder of a linked worktree's repository: the worktree's git folder names the common
/// git folder in `commondir` (git writes `../..`), and when that one is a `.git` folder, its parent
/// is the main folder. `None` for a submodule (no `commondir`) or a bare repository.
fn main_folder(start: &Path, git_dir: &Path) -> Option<PathBuf> {
    let content = read_local(&git_dir.join("commondir"), MAX_POINTER_BYTES)?;
    let text = pointer_text(&content)?;
    let common = Some(text.trim()).filter(|line| !line.is_empty())?;
    let common = lexical(&git_dir.join(common));
    if !gitdir_allowed(start, &common) || !local_metadata(&common).is_some_and(|meta| meta.is_dir())
    {
        return None;
    }
    if common.file_name() != Some(OsStr::new(".git")) {
        return None;
    }
    common.parent().map(Path::to_path_buf)
}

/// `.` and `..` resolved by the text alone; enough for git's own `commondir` and `gitdir` values,
/// which name folders git created.
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Running git

/// Result of one git call. `truncated`: stdout exceeded the limit, git was stopped there.
#[derive(Debug)]
pub struct Output {
    pub success: bool,
    /// Exit code; `None` when git was stopped at the output limit or ended by a signal.
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub truncated: bool,
}

impl Output {
    /// Finished cleanly, or stopped at the output limit (the kill makes `success` false, but
    /// what was read up to the limit is still valid).
    pub fn usable(&self) -> bool {
        self.success || self.truncated
    }

    /// git's message as an error.
    pub fn failure(&self) -> GitError {
        GitError::Failed(message(&self.stderr))
    }
}

/// First part of git's stderr, on one line.
pub fn message(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let joined = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if joined.is_empty() {
        return "git failed without a message".to_owned();
    }
    joined.chars().take(MAX_MESSAGE_CHARS).collect()
}

/// Every hook event git knows (githooks(5) of git 2.56); only a hook for one of these runs
/// without an explicit `git hook run`, which Hangar never calls.
const HOOK_EVENTS: [&str; 24] = [
    "applypatch-msg",
    "pre-applypatch",
    "post-applypatch",
    "pre-commit",
    "pre-merge-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
    "pre-rebase",
    "post-checkout",
    "post-merge",
    "pre-push",
    "pre-receive",
    "update",
    "proc-receive",
    "post-receive",
    "post-update",
    "reference-transaction",
    "push-to-checkout",
    "pre-auto-gc",
    "post-rewrite",
    "sendemail-validate",
    "fsmonitor-watchman",
    "post-index-change",
];

/// The `git` program found on PATH.
#[derive(Debug, Clone)]
pub struct Git {
    program: PathBuf,
    /// Transports and lazy fetches allowed; only test setups (cloning a fixture) need them.
    network: bool,
    /// The repository's hooks run; only a commit the user asked for opts in.
    repo_hooks: bool,
}

impl Git {
    /// Own PATH search (see resolve.rs): Command would also look next to Hangar's executable.
    pub fn locate() -> Result<Self, GitError> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        Self::locate_in(path.as_deref(), pathext.as_deref())
    }

    /// [`Self::locate`] on a given PATH, so a test can search where git is not installed.
    fn locate_in(path: Option<&OsStr>, pathext: Option<&OsStr>) -> Result<Self, GitError> {
        crate::resolve::resolve_program("git", path, pathext)
            .map(|program| Self {
                program,
                network: false,
                repo_hooks: false,
            })
            .ok_or(GitError::NotFound)
    }

    /// The same git with transports allowed: for test fixtures that clone, and for the one push
    /// the user starts with a click before a pull request is created (github.rs), which names the
    /// protocols it allows itself.
    pub(crate) fn with_network(&self) -> Self {
        Self {
            network: true,
            ..self.clone()
        }
    }

    /// The same git with the repository's hooks, for the one call where the user expects them
    /// to run as in the terminal: a commit.
    pub fn with_repo_hooks(&self) -> Self {
        Self {
            repo_hooks: true,
            ..self.clone()
        }
    }

    /// The process for one call: git's environment and options as described in the module
    /// documentation.
    fn command<I, S>(&self, cwd: &Path, args: I, stdin: bool) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.command_with(cwd, args, stdin, &std::collections::BTreeSet::new())
    }

    /// [`Self::command`] that also switches off the hooks the repository's config names under
    /// `config_hooks` (`hook.<name>.command`), for events git may add after [`HOOK_EVENTS`].
    fn command_with<I, S>(
        &self,
        cwd: &Path,
        args: I,
        stdin: bool,
        config_hooks: &std::collections::BTreeSet<String>,
    ) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut command = Command::new(&self.program);
        command
            .arg("--no-pager")
            .args(["-c", "core.fsmonitor=false"])
            .args(["-c", "core.quotepath=false"])
            .args(["-c", "color.ui=false"])
            // A restore or checkout would otherwise also run in the submodules a repository's
            // `submodule.recurse` names, with filters the guard never read there.
            .args(["-c", "submodule.recurse=false"]);
        if !self.repo_hooks {
            // A hook path below a regular file (git itself) can never exist, so git finds no
            // hook at all. Unlike an empty folder it needs no writable place that something
            // could later fill. Callers never name a `core.hooksPath` of their own: a later
            // `-c` would replace this one with a folder that can be filled.
            let mut hooks = std::ffi::OsString::from("core.hooksPath=");
            hooks.push(self.program.as_os_str());
            command.arg("-c").arg(hooks);
            // Hooks named in the config (git 2.54 and later) are not found through the hooks
            // folder; switching off each event stops them and the folder's hooks alike. Older
            // git ignores these keys, and the command line wins over every config file.
            for event in HOOK_EVENTS {
                command.arg("-c").arg(format!("hook.{event}.enabled=false"));
            }
            for name in config_hooks {
                command.arg("-c").arg(format!("hook.{name}.enabled=false"));
            }
        }
        command
            .args(args)
            .current_dir(cwd)
            .stdin(if stdin { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (key, _) in std::env::vars_os() {
            if is_git_variable(&key) {
                command.env_remove(&key);
            }
        }
        // A calling agent session's identifiers, the gate's token and an editor's git helpers
        // would reach the repository's hooks and helpers (manager.rs explains why sessions never
        // get them either).
        crate::child_env::scrub(&mut command);
        // Replace refs (`git replace`, `refs/replace/`) let a clone show another history than
        // its objects hold, such as another root commit, the repository's identity in the team.
        command
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_PAGER", "cat")
            .env("PAGER", "cat");
        if !self.network {
            // Hangar's git calls are all local. A partial clone would otherwise fetch a missing
            // object on demand and run what the repository's own config names for that
            // (`core.sshCommand`, `remote.<name>.uploadpack`), without the user doing anything.
            // The protocol list names no real protocol, so no transport is allowed at all.
            command
                .env("GIT_NO_LAZY_FETCH", "1")
                .env("GIT_ALLOW_PROTOCOL", "none");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // Own process group, so ProcTree (killpg) hits exactly this tree.
            command.process_group(0);
        }
        command
    }

    /// Runs git in `cwd`. stdout is kept up to `limit` bytes; beyond that git is stopped and
    /// `truncated` set. After `deadline` the process tree is killed and the call fails.
    pub fn run<I, S>(
        &self,
        cwd: &Path,
        args: I,
        deadline: Instant,
        limit: usize,
    ) -> Result<Output, GitError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.run_with_input(cwd, args, None, deadline, limit)
    }

    /// Like [`Self::run`], with `input` written to git's stdin (for `--stdin` modes). The input
    /// is written on a thread of its own while both outputs are read, so git never blocks on a
    /// full pipe in either direction; stdin is closed after the last byte.
    pub fn run_with_input<I, S>(
        &self,
        cwd: &Path,
        args: I,
        input: Option<Vec<u8>>,
        deadline: Instant,
        limit: usize,
    ) -> Result<Output, GitError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.run_with_env(cwd, args, &[], input, deadline, limit)
    }

    /// Like [`Self::run_with_input`], with variables of Hangar's own set for this call only (a
    /// temporary `GIT_INDEX_FILE`, for example). They are set after the inherited `GIT_*`
    /// variables are removed, so only what the caller names reaches git.
    pub fn run_with_env<I, S>(
        &self,
        cwd: &Path,
        args: I,
        env: &[(&str, &OsStr)],
        input: Option<Vec<u8>>,
        deadline: Instant,
        limit: usize,
    ) -> Result<Output, GitError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        // Before git opens the repository: its config must not lead to another share, and the
        // hooks it names are switched off by name (guard.rs).
        let config = guard::check(self, cwd, deadline)?;
        let mut command = self.command_with(cwd, args, input.is_some(), &config.hooks);
        for (key, value) in env {
            command.env(key, value);
        }
        self.execute(command, input, deadline, limit)
    }

    /// The repository's filter drivers and hook names for a call in `cwd`, read from its config
    /// files and everything they include, whatever the include's condition (guard.rs). Fails
    /// like a git call there would.
    pub(crate) fn repo_config(
        &self,
        cwd: &Path,
        deadline: Instant,
    ) -> Result<RepoConfig, GitError> {
        guard::check(self, cwd, deadline)
    }

    /// Starts a prepared command and collects its output (see [`Self::run`]).
    fn execute(
        &self,
        mut command: Command,
        input: Option<Vec<u8>>,
        deadline: Instant,
        limit: usize,
    ) -> Result<Output, GitError> {
        let mut child = command.spawn().map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                GitError::NotFound
            } else {
                GitError::Spawn(error)
            }
        })?;
        // Without the tree a timeout could only kill git itself, not a helper it started; such a
        // call is not started at all.
        let tree = match ProcTree::attach(child.id()) {
            Ok(tree) => Some(tree),
            // git that ended before it could join the job has nothing left to kill; its output
            // is still in the pipes.
            Err(_) if matches!(child.try_wait(), Ok(Some(_))) => None,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(GitError::Watch(error));
            }
        };

        if let (Some(input), Some(stdin)) = (input, child.stdin.take()) {
            // A write error means git ended or was killed; its exit and output say what happened.
            let feeder = thread::Builder::new()
                .name("git-write".to_owned())
                .spawn(move || {
                    let mut stdin = stdin;
                    let _ = stdin.write_all(&input);
                });
            if let Err(error) = feeder {
                terminate(tree.as_ref(), &mut child);
                return Err(GitError::Spawn(error));
            }
        }

        let (tx, rx) = mpsc::channel();
        let mut pending = 0;
        if let Some(stdout) = child.stdout.take() {
            pending += usize::from(drain(stdout, 0, limit, true, tx.clone()));
        }
        if let Some(stderr) = child.stderr.take() {
            pending += usize::from(drain(stderr, 1, MAX_STDERR_BYTES, false, tx));
        }

        let mut outputs = [Vec::new(), Vec::new()];
        let mut truncated = false;
        let mut timed_out = false;
        while pending > 0 {
            match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok((index, mut data)) => {
                    pending -= 1;
                    if index == 0 && data.len() > limit {
                        data.truncate(limit);
                        truncated = true;
                        // Nobody reads the rest; git would block on a full pipe.
                        terminate(tree.as_ref(), &mut child);
                    }
                    if let Some(slot) = outputs.get_mut(index) {
                        *slot = data;
                    }
                }
                Err(_) => {
                    timed_out = true;
                    break;
                }
            }
        }

        let status = if timed_out {
            None
        } else {
            wait_until(&mut child, deadline)
        };
        if status.is_none() && !truncated {
            timed_out = true;
        }
        // Always reap; after a regular exit this returns at once.
        terminate(tree.as_ref(), &mut child);
        if timed_out {
            return Err(GitError::Timeout);
        }

        let [stdout, stderr] = outputs;
        Ok(Output {
            success: status.is_some_and(|status| status.success()),
            code: status.and_then(|status| status.code()),
            stdout,
            stderr,
            truncated,
        })
    }
}

#[cfg(test)]
impl Git {
    /// The argv a call in `cwd` would get, with the hooks the repository's config names.
    pub(crate) fn test_argv(&self, cwd: &Path, args: &[&str]) -> Vec<String> {
        let config = self
            .repo_config(cwd, Instant::now() + TIMEOUT)
            .unwrap_or_default();
        self.command_with(cwd, args, false, &config.hooks)
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect()
    }
}

/// `GIT_*` in any case (Windows variable names ignore case).
pub fn is_git_variable(name: &OsStr) -> bool {
    name.as_encoded_bytes()
        .get(..GIT_ENV_PREFIX.len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(GIT_ENV_PREFIX.as_bytes()))
}

/// Reads a stream on a thread of its own; both streams must be read at the same time, or a
/// child writing into a full pipe blocks. Keeps `keep` bytes. With `stop`, it reads one byte more
/// and then stops, so the caller can tell that the limit was exceeded; without, it reads on to
/// EOF and drops the rest.
pub(crate) fn drain(
    stream: impl Read + Send + 'static,
    index: usize,
    keep: usize,
    stop: bool,
    tx: Sender<(usize, Vec<u8>)>,
) -> bool {
    thread::Builder::new()
        .name(format!("git-read-{index}"))
        .spawn(move || {
            let mut data = Vec::new();
            let mut stream = stream;
            let first = u64::try_from(keep.saturating_add(1)).unwrap_or(u64::MAX);
            let _ = (&mut stream).take(first).read_to_end(&mut data);
            if !stop {
                data.truncate(keep);
                let _ = io::copy(&mut stream, &mut io::sink());
            }
            let _ = tx.send((index, data));
        })
        .is_ok()
}

pub(crate) fn wait_until(child: &mut Child, deadline: Instant) -> Option<ExitStatus> {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(5)),
            _ => return None,
        }
    }
}

pub(crate) fn terminate(tree: Option<&ProcTree>, child: &mut Child) {
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }
    // Failure usually means everything has already ended.
    if let Some(tree) = tree {
        let _ = tree.terminate();
    }
    let _ = child.kill();
    // Reap it so no zombie remains on Unix. After kill, wait returns immediately.
    let _ = child.wait();
}

/// git prints forward slashes on Windows; the rest of Hangar uses native paths.
pub fn native_path(text: &str) -> PathBuf {
    let text = text.trim_end_matches(['\r', '\n']);
    if cfg!(windows) {
        PathBuf::from(text.replace('/', "\\"))
    } else {
        PathBuf::from(text)
    }
}

/// Root of the work tree that contains `cwd`; `None` outside a repository. A work tree moved by
/// the repository's config is refused ([`check_work_tree`]).
pub fn toplevel(git: &Git, cwd: &Path, deadline: Instant) -> Result<Option<PathBuf>, GitError> {
    let output = git.run(cwd, ["rev-parse", "--show-toplevel"], deadline, 64 * 1024)?;
    let text = String::from_utf8_lossy(&output.stdout);
    if !output.success || text.trim().is_empty() {
        return Ok(None);
    }
    let top = native_path(&text);
    check_work_tree(cwd, &top, &[])?;
    Ok(Some(top))
}

/// Folder key without resolving: `\\?\` prefixes dropped, `/` separators, no trailing
/// separator, lower case where the file system ignores case (Windows, macOS).
pub fn path_key(path: &Path) -> String {
    let text = path.to_string_lossy();
    let text = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        text.into_owned()
    };
    let mut key = text.replace('\\', "/");
    while key.len() > 1 && key.ends_with('/') {
        key.pop();
    }
    if cfg!(any(windows, target_os = "macos")) {
        key = key.to_lowercase();
    }
    key
}

/// `key` is `folder` or lies below it (both keys from [`path_key`]).
pub fn key_within(key: &str, folder: &str) -> bool {
    key == folder
        || key
            .strip_prefix(folder)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// What git reports for `cwd` must stay where git found it. A repository's own config can move
/// the work tree anywhere (`core.worktree`), to a share or a whole drive, and Hangar would then
/// resolve, watch and scan there. Checked on the text first, before anything is touched: the work
/// tree and the git folders must not lead from `cwd` (as named or resolved) to another share or
/// a device ([`gitdir_allowed`]), the work tree must contain `cwd`, and it must hold the `.git`
/// git found it by.
pub fn check_work_tree(cwd: &Path, top: &Path, git_dirs: &[&Path]) -> Result<(), GitError> {
    // git prints the work tree with symlinks resolved (`/tmp` is `/private/tmp` on macOS, a
    // mapped network drive is its share on Windows); only `cwd`, which git already ran in, is
    // resolved for the comparison, never the reported paths.
    let real = std::cell::OnceCell::new();
    let real = || real.get_or_init(|| fs::canonicalize(cwd).ok()).as_deref();
    let remote = std::iter::once(top)
        .chain(git_dirs.iter().copied())
        .any(|path| {
            !gitdir_allowed(cwd, path) && !real().is_some_and(|real| gitdir_allowed(real, path))
        });
    if remote {
        return Err(GitError::RemoteGitDir);
    }
    let top_key = path_key(top);
    let inside = key_within(&path_key(cwd), &top_key)
        || real().is_some_and(|real| key_within(&path_key(real), &top_key));
    if !inside || fs::symlink_metadata(top.join(".git")).is_err() {
        return Err(GitError::ForeignWorkTree);
    }
    Ok(())
}

/// Folder argument from the frontend: absolute, an existing folder, and a repository whose git
/// folder git may open ([`check_git_links`]).
pub fn check_folder(path: &Path) -> Result<(), GitError> {
    // The place first: `is_dir` alone would follow a link to a share and contact its host.
    match crate::no_links::folder_place(path) {
        FolderPlace::Local => {}
        FolderPlace::Remote => {
            return Err(GitError::InvalidPath("a network share or device path"));
        }
        FolderPlace::NotAFolder if !path.is_absolute() => {
            return Err(GitError::InvalidPath("not an absolute path"));
        }
        FolderPlace::NotAFolder => return Err(GitError::InvalidPath("not a folder")),
    }
    check_git_links(path)
}

/// A folder the window names for a read without a process (`branches`, `repo_places`): absolute
/// and not a share or device path, by the text only (a mapped drive the user chose stays
/// readable, like a session folder there); the reads themselves never follow `.git` files off
/// the machine ([`gitdir_allowed`]).
fn readable_start(start: &Path) -> bool {
    start.is_absolute() && !is_remote(start)
}

/// The rule of [`gitdir_allowed`], applied before git runs: the `.git` file of a linked
/// worktree or submodule, and the `commondir` file of the git folder it names, must not lead
/// from a local folder to a network share or a device, where git would hand the user's
/// credentials to another host. Only the paths are compared; nothing on a share is touched.
/// A folder outside any repository passes (git then finds none). A `.git` file or `commondir`
/// that git would read but this cannot (too large, unreadable, a folder) is refused, not skipped.
/// Includes, alternates and other paths inside the repository's config are checked before every
/// git call (guard.rs).
pub fn check_git_links(start: &Path) -> Result<(), GitError> {
    for dir in start.ancestors() {
        let dot_git = dir.join(".git");
        if !guard::link_allowed(start, &dot_git) {
            return Err(GitError::RemoteGitDir);
        }
        let git_dir = match fs::metadata(&dot_git) {
            Ok(meta) if meta.is_dir() => dot_git,
            Ok(meta) if meta.is_file() => {
                let Some(text) = guard::read_pointer(start, &dot_git)? else {
                    continue;
                };
                // No `gitdir:` line: git cannot use the file and stops there.
                let Some(target) = gitdir_target(&text) else {
                    return Ok(());
                };
                let git_dir = dir.join(target);
                if !gitdir_allowed(start, &git_dir) {
                    return Err(GitError::RemoteGitDir);
                }
                git_dir
            }
            _ => continue,
        };
        // A linked worktree's git folder names the main one in `commondir`, relative to itself.
        if let Some(common) = guard::read_pointer(start, &git_dir.join("commondir"))? {
            let common = common.trim();
            if !common.is_empty() && !gitdir_allowed(start, &git_dir.join(common)) {
                return Err(GitError::RemoteGitDir);
            }
        }
        return Ok(());
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Changes panel

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// Porcelain v1 XY code, for example ` M`, `A `, `??`.
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    pub is_repo: bool,
    pub files: Vec<FileChange>,
    pub diff: String,
    pub truncated: bool,
}

impl GitDiff {
    fn not_a_repo() -> Self {
        Self {
            is_repo: false,
            files: Vec::new(),
            diff: String::new(),
            truncated: false,
        }
    }
}

/// The prefixes are fixed: `diff.noprefix` or `diff.mnemonicPrefix` from the user's or the
/// project's config would otherwise change what `git apply` (which strips one leading folder)
/// takes a path for, and a patch could land on another file of the same content.
pub(crate) const DIFF_ARGS: &[&str] = &[
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-submodules=all",
    "--src-prefix=a/",
    "--dst-prefix=b/",
];

/// Filters git must not run for Hangar. `status` and `diff` run a repository's clean filter on
/// files whose stat data changed, and a filter is any program the repository's config names
/// (a cloned repository with a planted `.git/config`, or a `[include]` from it). Reading the
/// config runs nothing. Hooks the config names by a friendly name are read along.
const OVERRIDE_KEYS: &str = r"^(filter\..*\.(clean|smudge|process)|hook\..*\.command)$";

/// `-c` arguments that switch off every clean, smudge and process filter configured for the
/// repository at `root`: git skips a filter whose command is empty, and `required=false` keeps
/// it from failing the call instead. Must come before the subcommand.
///
/// The drivers are the union of what git reads now (every scope, the includes whose condition
/// holds) and what the repository's own config files and all their include targets name, any
/// condition ignored (guard.rs). An `[includeIf "onbranch:..."]` therefore cannot switch a
/// filter on for a call that runs on another branch than the one the overrides were read on.
/// Hooks the config names by a friendly name are switched off as well, unless `git` runs the
/// repository's hooks.
pub fn filter_overrides(
    git: &Git,
    root: &Path,
    deadline: Instant,
) -> Result<Vec<String>, GitError> {
    let repo = git.repo_config(root, deadline)?;
    let output = git.run(
        root,
        ["config", "-z", "--get-regexp", OVERRIDE_KEYS],
        deadline,
        MAX_LIST_BYTES,
    )?;
    if output.truncated {
        return Err(GitError::UnsafeFilters);
    }
    let (mut drivers, mut hooks) = if output.success {
        config_names(&output.stdout).ok_or(GitError::UnsafeFilters)?
    } else if output.code == Some(1) {
        // 1: no such key, which is the normal case.
        Default::default()
    } else {
        return Err(output.failure());
    };
    drivers.extend(repo.filters);
    hooks.extend(repo.hooks);
    if drivers.len() > MAX_FILTER_DRIVERS || hooks.len() > MAX_FILTER_DRIVERS {
        return Err(GitError::UnsafeFilters);
    }
    let mut overrides: Vec<String> = drivers
        .iter()
        .flat_map(|name| {
            ["clean=", "smudge=", "process=", "required=false"]
                .into_iter()
                .flat_map(move |setting| ["-c".to_owned(), format!("filter.{name}.{setting}")])
        })
        .collect();
    if !git.repo_hooks {
        for name in hooks {
            overrides.push("-c".to_owned());
            overrides.push(format!("hook.{name}.enabled=false"));
        }
    }
    Ok(overrides)
}

type NameSet = std::collections::BTreeSet<String>;

/// Filter driver names and hook names from `git config -z --get-regexp` over
/// [`OVERRIDE_KEYS`]. `None` when a name could not be passed back through `-c`.
fn config_names(output: &[u8]) -> Option<(NameSet, NameSet)> {
    let mut filters = Vec::new();
    let mut hooks = NameSet::new();
    for record in output.split(|b| *b == 0).filter(|r| !r.is_empty()) {
        let key = record.split(|b| *b == b'\n').next().unwrap_or_default();
        if let Some(rest) = key.strip_prefix(b"hook.") {
            let rest = std::str::from_utf8(rest).ok()?;
            let (name, _variable) = rest.rsplit_once('.')?;
            if name.is_empty() || name.contains(['=', '\n', '\0']) {
                return None;
            }
            hooks.insert(name.to_owned());
        } else {
            filters.extend_from_slice(record);
            filters.push(0);
        }
    }
    Some((filter_drivers(&filters)?, hooks))
}

/// Driver names from `git config -z --get-regexp`: records `filter.<name>.<key>\n<value>\0`; a
/// name may itself contain dots. `None` when a name could not be passed back through `-c`, which
/// splits at the first `=`.
pub fn filter_drivers(output: &[u8]) -> Option<std::collections::BTreeSet<String>> {
    let mut names = std::collections::BTreeSet::new();
    for record in output.split(|b| *b == 0).filter(|r| !r.is_empty()) {
        let key = record.split(|b| *b == b'\n').next().unwrap_or_default();
        let key = std::str::from_utf8(key).ok()?;
        let rest = key.strip_prefix("filter.")?;
        let (name, _variable) = rest.rsplit_once('.')?;
        if name.is_empty() || name.contains(['=', '\n', '\0']) {
            return None;
        }
        names.insert(name.to_owned());
    }
    Some(names)
}

/// Changes of the work tree against HEAD: file list with +/- and the unified diff.
pub fn diff(git: &Git, cwd: &Path) -> Result<GitDiff, GitError> {
    check_folder(cwd)?;
    let deadline = Instant::now() + TIMEOUT;
    let Some(root) = toplevel(git, cwd, deadline)? else {
        return Ok(GitDiff::not_a_repo());
    };
    let neutral = filter_overrides(git, &root, deadline)?;
    let has_head = git
        .run(
            &root,
            ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
            deadline,
            4096,
        )?
        .success;

    let (mut files, mut truncated) = status_files(git, &root, &neutral, deadline)?;

    // A repository without commits has no HEAD to compare with: staged changes plus the work
    // tree instead.
    let targets: &[&[&str]] = if has_head {
        &[&["HEAD", "--"]]
    } else {
        &[&["--cached", "--"], &["--"]]
    };
    let mut counts: HashMap<String, (u64, u64)> = HashMap::new();
    let mut text = Vec::new();
    for target in targets {
        let numstat = git.run(
            &root,
            neutral
                .iter()
                .map(String::as_str)
                .chain(DIFF_ARGS.iter().copied())
                .chain(["--numstat", "-z"])
                .chain(target.iter().copied()),
            deadline,
            MAX_LIST_BYTES,
        )?;
        if !numstat.usable() {
            return Err(numstat.failure());
        }
        truncated |= numstat.truncated;
        for (path, added, deleted) in parse_numstat(&numstat.stdout) {
            let entry = counts.entry(path).or_default();
            entry.0 += added;
            entry.1 += deleted;
        }

        let room = MAX_DIFF_BYTES.saturating_sub(text.len());
        let patch = git.run(
            &root,
            neutral
                .iter()
                .map(String::as_str)
                .chain(DIFF_ARGS.iter().copied())
                .chain(target.iter().copied()),
            deadline,
            room,
        )?;
        if !patch.usable() {
            return Err(patch.failure());
        }
        text.extend_from_slice(&patch.stdout);
        if patch.truncated {
            truncated = true;
            break;
        }
    }
    for file in &mut files {
        if let Some((added, deleted)) = counts.get(&file.path) {
            file.additions = *added;
            file.deletions = *deleted;
        }
    }
    Ok(GitDiff {
        is_repo: true,
        files,
        diff: cut_text(text, truncated),
        truncated,
    })
}

/// The changed files of the work tree at `root` (`git status`, untracked files included, renames
/// once) and whether the list was cut. `neutral` are the [`filter_overrides`].
pub(crate) fn status_files(
    git: &Git,
    root: &Path,
    neutral: &[String],
    deadline: Instant,
) -> Result<(Vec<FileChange>, bool), GitError> {
    let status = git.run(
        root,
        neutral.iter().map(String::as_str).chain([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=all",
        ]),
        deadline,
        MAX_LIST_BYTES,
    )?;
    if !status.usable() {
        return Err(status.failure());
    }
    Ok((parse_status(&status.stdout), status.truncated))
}

/// How many files [`diff`] would list for `cwd`, without the diff itself: toplevel, filter
/// overrides (a config read, runs nothing) and one `git status`. `None` when `cwd` is no work
/// tree. A list cut at [`MAX_LIST_BYTES`] counts what fit, like `diff`.
pub fn changed_count(git: &Git, cwd: &Path) -> Result<Option<u32>, GitError> {
    Ok(changed_files(git, cwd)?.map(|(files, _)| u32::try_from(files.len()).unwrap_or(u32::MAX)))
}

/// The files [`diff`] would list for `cwd` (status codes only, no line counts) and whether the
/// list was cut, without the diff itself. `None` when `cwd` is no work tree.
pub fn changed_files(git: &Git, cwd: &Path) -> Result<Option<(Vec<FileChange>, bool)>, GitError> {
    check_folder(cwd)?;
    let deadline = Instant::now() + TIMEOUT;
    let Some(root) = toplevel(git, cwd, deadline)? else {
        return Ok(None);
    };
    let neutral = filter_overrides(git, &root, deadline)?;
    status_files(git, &root, &neutral, deadline).map(Some)
}

/// A cut diff ends at the last whole line, so no half UTF-8 character or half line remains.
pub(crate) fn cut_text(mut text: Vec<u8>, truncated: bool) -> String {
    if truncated {
        let end = text.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
        text.truncate(end);
    }
    String::from_utf8_lossy(&text).into_owned()
}

/// The NUL terminated records of a `-z` list up to the last NUL, without that NUL. git ends every
/// record with NUL, so whatever follows the last one was cut at the output limit: a cut path
/// like `src/comp` could name a real folder, and staging or resetting that would touch files
/// nobody saw. Callers that accept a cut list ([`Output::usable`]) see only whole records.
pub(crate) fn whole_records(output: &[u8]) -> &[u8] {
    output
        .iter()
        .rposition(|b| *b == 0)
        .map_or(&[][..], |end| &output[..end])
}

/// `git status --porcelain=v1 -z`: `XY path\0`, for renames and copies `XY new\0old\0`.
///
/// Only [`whole_records`] count; a rename or copy whose original path did not arrive whole is
/// dropped too.
pub fn parse_status(output: &[u8]) -> Vec<FileChange> {
    let mut files = Vec::new();
    let mut records = whole_records(output).split(|b| *b == 0);
    while let Some(record) = records.next() {
        if record.len() < 4 || record.get(2) != Some(&b' ') {
            continue;
        }
        let (code, path) = (&record[..2], &record[3..]);
        if code.iter().any(|c| matches!(c, b'R' | b'C')) && records.next().is_none() {
            // The original path follows as a record of its own; without it the entry is cut.
            continue;
        }
        files.push(FileChange {
            path: String::from_utf8_lossy(path).into_owned(),
            status: String::from_utf8_lossy(code).into_owned(),
            additions: 0,
            deletions: 0,
        });
    }
    files
}

/// `git diff --numstat -z`: `added\tdeleted\tpath\0`, for renames `added\tdeleted\t\0old\0new\0`.
/// Binary files show `-` and count as 0.
pub fn parse_numstat(output: &[u8]) -> Vec<(String, u64, u64)> {
    let mut entries = Vec::new();
    let mut records = output.split(|b| *b == 0);
    while let Some(record) = records.next() {
        let mut fields = record.splitn(3, |b| *b == b'\t');
        let (Some(added), Some(deleted), Some(path)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let count = |field: &[u8]| {
            std::str::from_utf8(field)
                .ok()
                .and_then(|text| text.parse::<u64>().ok())
                .unwrap_or(0)
        };
        let path = if path.is_empty() {
            let _old = records.next();
            match records.next() {
                Some(new) if !new.is_empty() => new,
                _ => continue,
            }
        } else {
            path
        };
        entries.push((
            String::from_utf8_lossy(path).into_owned(),
            count(added),
            count(deleted),
        ));
    }
    entries
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::test_support::TempDir;

    #[test]
    fn a_path_without_git_gives_the_coded_not_found_error() {
        let empty = TempDir::new("git-not-installed");
        let path = std::env::join_paths([empty.path()]).unwrap();
        let error = Git::locate_in(Some(&path), None).unwrap_err();
        assert!(matches!(error, GitError::NotFound));
        let sent = serde_json::to_value(&error).unwrap();
        assert_eq!(sent, "[git_missing] git was not found on PATH");
        // Every other error keeps its plain text.
        let other = serde_json::to_value(GitError::Timeout).unwrap();
        assert_eq!(other, "git did not finish in time");
    }

    #[test]
    fn a_call_that_never_ends_is_ended_at_its_deadline() {
        let git = Git::locate().unwrap();
        let mut command = if cfg!(windows) {
            let mut command = Command::new("ping");
            command.args(["-n", "60", "127.0.0.1"]);
            command
        } else {
            let mut command = Command::new("sleep");
            command.arg("60");
            command
        };
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let started = Instant::now();
        let deadline = started + Duration::from_millis(500);
        let result = git.execute(command, None, deadline, MAX_LIST_BYTES);
        assert!(matches!(result, Err(GitError::Timeout)));
        assert!(started.elapsed() < Duration::from_secs(30));
    }

    /// Folders a window names on a share are refused by their text: no lookup, no git call.
    #[cfg(windows)]
    #[test]
    fn share_folders_are_refused_before_they_are_touched() {
        let started = Instant::now();
        let shares = [
            r"\\hangar-test.invalid\share\project".to_owned(),
            "//hangar-test.invalid/share/project".to_owned(),
        ];
        for share in &shares {
            let path = Path::new(share);
            assert!(
                matches!(check_folder(path), Err(GitError::InvalidPath(_))),
                "{share}"
            );
            assert_eq!(branch_of(path, None), None, "{share}");
            assert_eq!(repo_place_of(path, None), None, "{share}");
        }
        assert!(branches(&shares).unwrap().values().all(Option::is_none));
        assert!(repo_places(&shares).unwrap().values().all(Option::is_none));
        // A name lookup or SMB connection attempt would take seconds.
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn head_contents() {
        assert_eq!(
            parse_head("ref: refs/heads/main\n").as_deref(),
            Some("main")
        );
        assert_eq!(
            parse_head("ref: refs/heads/hangar/fix-a1\r\n").as_deref(),
            Some("hangar/fix-a1")
        );
        assert_eq!(
            parse_head("ref: refs/remotes/origin/x").as_deref(),
            Some("remotes/origin/x")
        );
        assert_eq!(
            parse_head("4945822ABCDEF0123456789abcdef0123456789\n").as_deref(),
            Some("4945822")
        );
        for bad in [
            "",
            "ref:",
            "ref: refs/",
            // What git writes there with the reftable backend.
            "ref: refs/heads/.invalid",
            "xyz",
            "12345",
            "not a head file at all",
        ] {
            assert_eq!(parse_head(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn gitdir_file_contents() {
        assert_eq!(
            parse_gitdir_file("gitdir: ../.git/worktrees/x\n"),
            Some(PathBuf::from("../.git/worktrees/x"))
        );
        assert_eq!(parse_gitdir_file("gitdir:   \n"), None);
        assert_eq!(parse_gitdir_file("something else"), None);
    }

    fn write(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    #[test]
    fn branches_from_git_files() {
        let tmp = TempDir::new("git-branches");
        let root = tmp.path();
        let ceiling = Some(root);

        // Normal repository, asked from the root and from a subfolder.
        let repo = root.join("repo with space");
        write(&repo.join(".git/HEAD"), "ref: refs/heads/main\n");
        fs::create_dir_all(repo.join("src/deep")).unwrap();
        assert_eq!(branch_of(&repo, ceiling).as_deref(), Some("main"));
        assert_eq!(
            branch_of(&repo.join("src/deep"), ceiling).as_deref(),
            Some("main")
        );

        // Linked worktree with a relative gitdir.
        write(
            &repo.join(".git/worktrees/feature/HEAD"),
            "ref: refs/heads/hangar/feature-1a2b3c\n",
        );
        let relative = root.join("wt-relative");
        write(
            &relative.join(".git"),
            "gitdir: ../repo with space/.git/worktrees/feature\n",
        );
        assert_eq!(
            branch_of(&relative, ceiling).as_deref(),
            Some("hangar/feature-1a2b3c")
        );

        // Linked worktree with an absolute gitdir and a detached HEAD.
        write(
            &repo.join(".git/worktrees/detached/HEAD"),
            "0123456789abcdef0123456789abcdef01234567\n",
        );
        let absolute = root.join("wt-absolute");
        let target = repo.join(".git/worktrees/detached");
        write(
            &absolute.join(".git"),
            &format!("gitdir: {}\n", target.display()),
        );
        assert_eq!(branch_of(&absolute, ceiling).as_deref(), Some("0123456"));

        // No repository up to the ceiling, a relative path, a missing folder.
        let plain = root.join("plain/sub");
        fs::create_dir_all(&plain).unwrap();
        assert_eq!(branch_of(&plain, ceiling), None);
        assert_eq!(branch_of(Path::new("relative/path"), None), None);
        assert_eq!(branch_of(&root.join("missing"), ceiling), None);
        // A .git file pointing nowhere.
        let broken = root.join("broken");
        write(&broken.join(".git"), "gitdir: does-not-exist\n");
        assert_eq!(branch_of(&broken, ceiling), None);
    }

    #[test]
    fn repo_places_from_git_files() {
        let tmp = TempDir::new("git-repo-places");
        let root = tmp.path();
        let ceiling = Some(root);
        let text = |path: &Path| path.to_string_lossy().into_owned();

        // A plain repository, asked from its root and from a subfolder.
        let repo = root.join("repo with space");
        write(&repo.join(".git/HEAD"), "ref: refs/heads/main\n");
        fs::create_dir_all(repo.join("src/deep")).unwrap();
        let own = RepoPlace {
            root: text(&repo),
            work_tree: text(&repo),
        };
        assert_eq!(repo_place_of(&repo, ceiling), Some(own.clone()));
        assert_eq!(repo_place_of(&repo.join("src/deep"), ceiling), Some(own));

        // A linked worktree (relative gitdir, `commondir` as git writes it) belongs to the repo.
        write(
            &repo.join(".git/worktrees/feature/HEAD"),
            "ref: refs/heads/hangar/feature-1a2b3c\n",
        );
        write(&repo.join(".git/worktrees/feature/commondir"), "../..\n");
        let linked = root.join("wt");
        write(
            &linked.join(".git"),
            "gitdir: ../repo with space/.git/worktrees/feature\n",
        );
        fs::create_dir_all(linked.join("src")).unwrap();
        let place = repo_place_of(&linked.join("src"), ceiling).unwrap();
        assert_eq!(lexical(Path::new(&place.root)), lexical(&repo));
        assert_eq!(place.work_tree, text(&linked));

        // A submodule (no `commondir`) is its own root.
        write(
            &repo.join(".git/modules/lib/HEAD"),
            "ref: refs/heads/main\n",
        );
        let module = repo.join("lib");
        write(&module.join(".git"), "gitdir: ../.git/modules/lib\n");
        assert_eq!(
            repo_place_of(&module, ceiling),
            Some(RepoPlace {
                root: text(&module),
                work_tree: text(&module),
            })
        );

        // No repository, a relative path, a `.git` file pointing nowhere.
        let plain = root.join("plain");
        fs::create_dir_all(&plain).unwrap();
        assert_eq!(repo_place_of(&plain, ceiling), None);
        assert_eq!(repo_place_of(Path::new("relative/path"), None), None);
        let broken = root.join("broken");
        write(&broken.join(".git"), "gitdir: does-not-exist\n");
        assert_eq!(repo_place_of(&broken, ceiling), None);
    }

    /// A local `.git` file or `commondir` that names a share is refused before it is touched.
    #[cfg(windows)]
    #[test]
    fn repo_places_never_follow_a_local_folder_to_a_share() {
        let tmp = TempDir::new("git-repo-places-share");
        let root = tmp.path();
        let ceiling = Some(root);

        let linked = root.join("to-share");
        write(
            &linked.join(".git"),
            "gitdir: \\\\marker-host\\share\\repo\\.git\\worktrees\\x\n",
        );
        assert_eq!(repo_place_of(&linked, ceiling), None);

        // The worktree's git folder is local, its `commondir` names a share: the checkout stays
        // its own root instead of following the share.
        let repo = root.join("repo");
        write(&repo.join(".git/worktrees/y/HEAD"), "ref: refs/heads/y\n");
        write(
            &repo.join(".git/worktrees/y/commondir"),
            "\\\\marker-host\\share\\repo\\.git\n",
        );
        let wt = root.join("wt");
        write(&wt.join(".git"), "gitdir: ../repo/.git/worktrees/y\n");
        let place = repo_place_of(&wt, ceiling).unwrap();
        assert_eq!(place.root, wt.to_string_lossy());
        assert_eq!(place.work_tree, wt.to_string_lossy());
    }

    /// A `.git`, a `HEAD`, a git folder or a `commondir` behind a link that leads off this machine
    /// is not looked up: the text of the paths passes `gitdir_allowed`, the links on the way do
    /// not (`no_links`).
    #[test]
    fn git_files_behind_links_off_this_machine_are_not_read() {
        let tmp = TempDir::new("git-remote-links");
        let root = tmp.path();
        let ceiling = Some(root);
        let repo = root.join("repo");
        write(&repo.join(".git/HEAD"), "ref: refs/heads/main\n");
        write(&repo.join(".git/worktrees/w/HEAD"), "ref: refs/heads/w\n");
        write(&repo.join(".git/worktrees/w/commondir"), "../..\n");
        let wt = root.join("wt");
        write(&wt.join(".git"), "gitdir: ../repo/.git/worktrees/w\n");
        assert_eq!(branch_of(&repo, ceiling).as_deref(), Some("main"));
        assert_eq!(branch_of(&wt, ceiling).as_deref(), Some("w"));
        let own = repo_place_of(&wt, ceiling).unwrap();
        assert_eq!(lexical(Path::new(&own.root)), lexical(&repo));

        // The common git folder is the one behind the link: the checkout is its own root.
        crate::no_links::tests::pretend_remote(&repo.join(".git").join("worktrees").join("w"));
        assert_eq!(branch_of(&wt, ceiling), None);
        assert_eq!(repo_place_of(&wt, ceiling), None);
        crate::no_links::tests::pretend_remote(&repo.join(".git").join("HEAD"));
        assert_eq!(branch_of(&repo, ceiling), None);
        crate::no_links::tests::pretend_remote(&repo.join(".git"));
        assert_eq!(repo_place_of(&repo, ceiling), None);
    }

    #[test]
    fn a_commondir_behind_a_link_off_this_machine_leaves_the_checkout_its_own_root() {
        let tmp = TempDir::new("git-remote-commondir");
        let root = tmp.path();
        let repo = root.join("repo");
        write(&repo.join(".git/worktrees/w/HEAD"), "ref: refs/heads/w\n");
        write(&repo.join(".git/worktrees/w/commondir"), "../..\n");
        let wt = root.join("wt");
        write(&wt.join(".git"), "gitdir: ../repo/.git/worktrees/w\n");
        crate::no_links::tests::pretend_remote(
            &repo
                .join(".git")
                .join("worktrees")
                .join("w")
                .join("commondir"),
        );
        let place = repo_place_of(&wt, Some(root)).unwrap();
        assert_eq!(place.root, wt.to_string_lossy());
    }

    #[test]
    fn repo_places_limits_the_number_of_paths() {
        let paths: Vec<String> = (0..=MAX_BRANCH_PATHS).map(|i| format!("p{i}")).collect();
        assert!(matches!(repo_places(&paths), Err(GitError::TooManyPaths)));
        let result = repo_places(&paths[..2]).unwrap();
        assert_eq!(result.get("p1"), Some(&None));
    }

    #[test]
    fn branches_limits_the_number_of_paths() {
        let paths: Vec<String> = (0..=MAX_BRANCH_PATHS).map(|i| format!("p{i}")).collect();
        assert!(matches!(branches(&paths), Err(GitError::TooManyPaths)));
        let result = branches(&paths[..2]).unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result.get("p0"), Some(&None));
    }

    #[test]
    fn status_records() {
        let output =
            b" M src/main.rs\0A  new file.txt\0R  renamed.rs\0original.rs\0?? untracked/\0D  gone.rs\0MM";
        let files = parse_status(output);
        let summary: Vec<(&str, &str)> = files
            .iter()
            .map(|f| (f.status.as_str(), f.path.as_str()))
            .collect();
        assert_eq!(
            summary,
            [
                (" M", "src/main.rs"),
                ("A ", "new file.txt"),
                ("R ", "renamed.rs"),
                ("??", "untracked/"),
                ("D ", "gone.rs"),
            ]
        );
        assert!(parse_status(b"").is_empty());
    }

    #[test]
    fn cut_status_drops_the_unfinished_record() {
        let paths = |output: &[u8]| -> Vec<String> {
            parse_status(output).into_iter().map(|f| f.path).collect()
        };
        // Cut inside a path: "src/comp" may name a folder, staging it would stage its content.
        assert_eq!(paths(b" M a.txt\0UU src/comp"), ["a.txt"]);
        // Cut right after a rename's new path: its original never arrived.
        assert_eq!(paths(b" M a.txt\0R  new.rs\0"), ["a.txt"]);
        // Cut inside a rename's original path.
        assert_eq!(paths(b" M a.txt\0C  copy.rs\0orig"), ["a.txt"]);
        // Cut before the first NUL: nothing is whole.
        assert!(paths(b" M src/main").is_empty());
    }

    #[test]
    fn numstat_records() {
        let output = b"3\t1\tsrc/main.rs\0-\t-\timage.png\x002\t0\t\0old.rs\0new.rs\0";
        assert_eq!(
            parse_numstat(output),
            [
                ("src/main.rs".to_owned(), 3, 1),
                ("image.png".to_owned(), 0, 0),
                ("new.rs".to_owned(), 2, 0),
            ]
        );
        // Cut in the middle of a rename.
        assert!(parse_numstat(b"2\t0\t\0old.rs\0").is_empty());
    }

    #[test]
    fn cut_diff_ends_on_a_whole_line() {
        let text = "line one\nline twö\nhalf".as_bytes().to_vec();
        assert_eq!(cut_text(text.clone(), true), "line one\nline twö\n");
        assert_eq!(cut_text(text, false), "line one\nline twö\nhalf");
    }

    #[test]
    fn messages_are_one_short_line() {
        assert_eq!(
            message(b"fatal: first\n\n  second line\n"),
            "fatal: first second line"
        );
        assert_eq!(message(b""), "git failed without a message");
        assert_eq!(message(&[b'x'; 5000]).chars().count(), MAX_MESSAGE_CHARS);
    }

    #[test]
    fn output_cut_at_the_limit_is_usable() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-limit");
        // `git version` prints more than 4 bytes; git is stopped there.
        let output = git
            .run(tmp.path(), ["version"], Instant::now() + TIMEOUT, 4)
            .unwrap();
        assert!(output.truncated);
        assert_eq!(output.stdout, b"git ");
        assert!(output.usable());
        let failed = Output {
            success: false,
            code: Some(128),
            stdout: Vec::new(),
            stderr: b"fatal: x".to_vec(),
            truncated: false,
        };
        assert!(!failed.usable());
    }

    /// git on PATH or `None`; integration tests skip without it.
    pub(crate) fn git() -> Option<Git> {
        let git = Git::locate().ok();
        if git.is_none() {
            eprintln!("git not on PATH, skipping");
        }
        git
    }

    /// Runs a git command in a test repository with a fixed identity and no signing.
    pub(crate) fn git_ok(git: &Git, cwd: &Path, args: &[&str]) {
        let mut all = vec![
            "-c",
            "user.name=Hangar Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.autocrlf=false",
        ];
        all.extend_from_slice(args);
        // Fixtures may clone; the calls under test never get transports.
        let output = git
            .with_network()
            .run(cwd, &all, Instant::now() + Duration::from_secs(30), 1 << 20)
            .unwrap();
        assert!(output.success, "git {args:?}: {}", message(&output.stderr));
    }

    /// `git commit` in a test repository with author and committer date both `date`: `--date`
    /// sets only the author date, and a committer date of "now" makes date filters depend on the
    /// day the test runs.
    pub(crate) fn commit_dated(git: &Git, cwd: &Path, args: &[&str], date: &str) {
        let mut all = vec![
            "-c",
            "user.name=Hangar Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.autocrlf=false",
            "commit",
            "--quiet",
        ];
        all.extend_from_slice(args);
        let date_arg = format!("--date={date}");
        all.push(&date_arg);
        let output = git
            .command(cwd, &all, false)
            .env("GIT_COMMITTER_DATE", date)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git commit {args:?}: {}",
            message(&output.stderr)
        );
    }

    #[test]
    fn calls_get_no_transport_and_no_lazy_fetch() {
        let git = Git {
            program: PathBuf::from("git"),
            network: false,
            repo_hooks: false,
        };
        let command = git.command(Path::new("."), ["status"], false);
        let envs: HashMap<&OsStr, Option<&OsStr>> = command.get_envs().collect();
        assert_eq!(
            envs.get(OsStr::new("GIT_NO_LAZY_FETCH")),
            Some(&Some(OsStr::new("1")))
        );
        assert_eq!(
            envs.get(OsStr::new("GIT_ALLOW_PROTOCOL")),
            Some(&Some(OsStr::new("none")))
        );
        // A calling agent session's markers and the gate's variables never reach git or its
        // hooks.
        for key in crate::manager::INHERITED_SESSION_MARKERS
            .iter()
            .chain([&crate::gate::TOKEN_ENV, &crate::hook_recipes::HELPER_ENV])
        {
            assert_eq!(envs.get(OsStr::new(key)), Some(&None), "{key}");
        }
        let fixture = git
            .with_network()
            .command(Path::new("."), ["status"], false);
        assert!(!fixture
            .get_envs()
            .any(|(key, _)| key == OsStr::new("GIT_ALLOW_PROTOCOL")));
    }

    /// A repository's `submodule.recurse=true` would take a restore or checkout into its
    /// submodules, whose own filters the guard never read; every call switches it off, also with
    /// the repository's hooks or transports allowed.
    #[test]
    fn calls_never_recurse_into_submodules() {
        let git = Git {
            program: PathBuf::from("git"),
            network: false,
            repo_hooks: false,
        };
        for git in [git.clone(), git.with_repo_hooks(), git.with_network()] {
            let args: Vec<String> = git
                .command(Path::new("."), ["restore", "x"], false)
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            let at = args
                .iter()
                .position(|arg| arg == "submodule.recurse=false")
                .expect("submodule recursion is switched off");
            assert_eq!(args.get(at - 1).map(String::as_str), Some("-c"));
            assert!(at < args.iter().position(|arg| arg == "restore").unwrap());
        }
    }

    #[test]
    fn calls_run_no_repository_hook_unless_asked() {
        let git = Git {
            program: PathBuf::from("git"),
            network: false,
            repo_hooks: false,
        };
        let args = |git: &Git| -> Vec<String> {
            git.command(Path::new("."), ["status"], false)
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect()
        };
        let default = args(&git);
        let at = default
            .iter()
            .position(|arg| arg == "core.hooksPath=git")
            .expect("hooks are switched off");
        assert_eq!(default.get(at - 1).map(String::as_str), Some("-c"));
        assert!(at < default.iter().position(|arg| arg == "status").unwrap());
        for event in HOOK_EVENTS {
            let off = format!("hook.{event}.enabled=false");
            assert!(default.contains(&off), "{off}");
        }
        assert!(!args(&git.with_repo_hooks())
            .iter()
            .any(|arg| arg.starts_with("core.hooksPath") || arg.starts_with("hook.")));
        assert!(args(&git.with_network())
            .iter()
            .any(|arg| arg.starts_with("core.hooksPath")));
    }

    /// Since git 2.54 a hook can also live in the repository's config (`hook.<name>.command`
    /// with `hook.<name>.event`), where `core.hooksPath` does not reach it.
    #[test]
    fn hooks_named_in_the_repository_config_do_not_run_either() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-config-hooks");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        let marker = tmp.path().join("config-hook-ran");
        let command = format!(
            "echo hit > '{}'",
            marker.to_string_lossy().replace('\\', "/")
        );
        git_ok(&git, &repo, &["config", "hook.probe.command", &command]);
        git_ok(
            &git,
            &repo,
            &["config", "hook.probe.event", "post-index-change"],
        );
        fs::write(repo.join("a.txt"), "a\n").unwrap();

        git_ok(&git, &repo, &["add", "a.txt"]);
        assert!(!marker.exists(), "a hook from the repository config ran");

        git_ok(&git.with_repo_hooks(), &repo, &["reset", "--quiet"]);
        if !marker.exists() {
            eprintln!("this git has no config-defined hooks, the opt-in case is skipped");
        }
    }

    /// A partial clone whose config names a marker as its upload program: reading a missing
    /// object must neither fetch it nor run the marker.
    #[test]
    fn a_partial_clone_never_fetches_on_demand() {
        let Some(git) = git() else { return };
        let dir = TempDir::new("git-lazy-fetch");
        let origin = dir.path().join("origin");
        init_repo(&git, &origin);
        fs::write(origin.join("a.txt"), "lazy fetch fixture\n").unwrap();
        git_ok(&git, &origin, &["add", "a.txt"]);
        git_ok(&git, &origin, &["commit", "-q", "-m", "fixture"]);
        git_ok(&git, &origin, &["config", "uploadpack.allowFilter", "true"]);
        let blob = git
            .run(
                &origin,
                ["rev-parse", "HEAD:a.txt"],
                Instant::now() + Duration::from_secs(30),
                4096,
            )
            .unwrap();
        let blob = String::from_utf8_lossy(&blob.stdout).trim().to_owned();
        let url = format!("file:///{}", origin.to_string_lossy().replace('\\', "/"));
        let url = url.replace("file:////", "file:///");
        git_ok(
            &git,
            dir.path(),
            &[
                "clone",
                "-q",
                "--no-checkout",
                "--filter=blob:none",
                &url,
                "partial",
            ],
        );
        let partial = dir.path().join("partial");
        let marker = dir.path().join("marker.txt");
        let marker_text = marker.to_string_lossy().replace('\\', "/");
        let upload = format!("echo hit > '{marker_text}'; git-upload-pack");
        git_ok(
            &git,
            &partial,
            &["config", "remote.origin.uploadpack", &upload],
        );
        git_ok(
            &git,
            &partial,
            &[
                "config",
                "core.sshCommand",
                &format!("echo hit > '{marker_text}'"),
            ],
        );

        let read = git
            .run(
                &partial,
                ["cat-file", "-p", blob.as_str()],
                Instant::now() + Duration::from_secs(30),
                4096,
            )
            .unwrap();
        assert!(!read.success, "the missing blob was fetched");
        assert!(!marker.exists(), "the repository's upload program ran");

        // The fixture is sound: with transports the same read fetches and runs the marker.
        let fetched = git
            .with_network()
            .run(
                &partial,
                ["cat-file", "-p", blob.as_str()],
                Instant::now() + Duration::from_secs(30),
                4096,
            )
            .unwrap();
        assert!(marker.exists() || fetched.success);
    }

    pub(crate) fn init_repo(git: &Git, dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        git_ok(git, dir, &["init", "--quiet", "--initial-branch=main"]);
    }

    #[test]
    fn inherited_git_variables_are_recognized() {
        for name in [
            "GIT_DIR",
            "git_dir",
            "Git_Config_Parameters",
            "GIT_SSH_COMMAND",
            "GIT_",
        ] {
            assert!(is_git_variable(OsStr::new(name)), "{name}");
        }
        for name in ["PATH", "GITHUB_TOKEN", "GI", "", "MY_GIT_DIR"] {
            assert!(!is_git_variable(OsStr::new(name)), "{name}");
        }
    }

    #[test]
    fn filter_driver_names() {
        let output =
            b"filter.lfs.clean\ngit-lfs clean -- %f\0filter.lfs.process\ngit-lfs filter-process\0\
              filter.with.dots.smudge\nx\0filter.bare.clean\0";
        let names: Vec<String> = filter_drivers(output).unwrap().into_iter().collect();
        assert_eq!(names, ["bare", "lfs", "with.dots"]);
        assert!(filter_drivers(b"").unwrap().is_empty());
        // A name `-c` would split wrongly, and records that are no filter keys.
        assert_eq!(filter_drivers(b"filter.a=b.clean\nx\0"), None);
        assert_eq!(filter_drivers(b"filter..clean\nx\0"), None);
        assert_eq!(filter_drivers(b"core.editor\nx\0"), None);
    }

    #[cfg(windows)]
    #[test]
    fn gitdir_files_do_not_lead_to_network_shares() {
        let local = Path::new(r"C:\Users\x\repo");
        for allowed in [
            r"C:\Users\x\main\.git\worktrees\a",
            r"D:\elsewhere\.git",
            r"\\?\C:\long\path\.git",
        ] {
            assert!(gitdir_allowed(local, Path::new(allowed)), "{allowed}");
        }
        for refused in [
            r"\\attacker.example\share\.git",
            r"//attacker.example/share/.git",
            r"\\?\UNC\attacker.example\share\.git",
            r"\\.\pipe\x",
            r"\\?\GLOBALROOT\Device\Mup\host\share",
        ] {
            assert!(!gitdir_allowed(local, Path::new(refused)), "{refused}");
        }
        // A repository on a share may point into the same share, not into another one.
        let share = Path::new(r"\\server\share\repo");
        assert!(gitdir_allowed(
            share,
            Path::new(r"\\SERVER\share\main\.git")
        ));
        assert!(gitdir_allowed(
            share,
            Path::new(r"\\?\UNC\server\share\.git")
        ));
        assert!(gitdir_allowed(share, Path::new(r"C:\local\.git")));
        assert!(!gitdir_allowed(share, Path::new(r"\\other\share\.git")));

        // The sidebar never follows such a file: no HEAD is read from the share.
        let tmp = TempDir::new("git-unc");
        let repo = tmp.path().join("cloned");
        write(&repo.join(".git"), "gitdir: \\\\192.0.2.1\\share\\.git\n");
        assert_eq!(branch_of(&repo, Some(tmp.path())), None);

        // git itself never starts there: the check runs before any process.
        assert!(matches!(check_folder(&repo), Err(GitError::RemoteGitDir)));
        if let Some(git) = git() {
            assert!(matches!(diff(&git, &repo), Err(GitError::RemoteGitDir)));
            assert!(matches!(
                crate::worktree::create(&git, &tmp.path().join("wt"), &repo, "x"),
                Err(crate::worktree::WorktreeError::Git(GitError::RemoteGitDir))
            ));
        }
        // A linked worktree whose local git folder names a share as its common folder.
        let linked = tmp.path().join("linked");
        let gitdir = tmp.path().join("main/.git/worktrees/linked");
        write(&gitdir.join("commondir"), "\\\\192.0.2.1\\share\\.git\n");
        write(
            &linked.join(".git"),
            &format!("gitdir: {}\n", gitdir.display()),
        );
        assert!(matches!(
            check_git_links(&linked),
            Err(GitError::RemoteGitDir)
        ));
        // The usual relative commondir is fine.
        write(&gitdir.join("commondir"), "../..\n");
        check_git_links(&linked).unwrap();
    }

    /// A session folder reached through a link (junction on Windows, symlink on Unix): git
    /// reports the resolved work tree, which still contains the folder.
    #[test]
    fn work_tree_reached_through_a_link_passes() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-linked-cwd");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        fs::create_dir_all(repo.join("src")).unwrap();
        let link = tmp.path().join("link");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&repo, &link).unwrap();
        #[cfg(windows)]
        {
            let status = std::process::Command::new("cmd")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(&link)
                .arg(&repo)
                .output()
                .unwrap()
                .status;
            assert!(status.success());
        }
        let deadline = Instant::now() + TIMEOUT;
        for cwd in [link.clone(), link.join("src")] {
            assert!(toplevel(&git, &cwd, deadline).unwrap().is_some());
            assert!(diff(&git, &cwd).unwrap().is_repo);
        }
    }

    /// `core.worktree` in a repository's own config moves the work tree anywhere, a whole drive
    /// or a share included. Neither the Changes panel nor the claims follow it.
    #[test]
    fn work_tree_moved_by_the_config_is_refused() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-core-worktree");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        let other = tmp.path().join("other");
        fs::create_dir_all(&other).unwrap();
        // Elsewhere: the work tree does not contain the session's folder.
        git_ok(
            &git,
            &repo,
            &["config", "core.worktree", &other.to_string_lossy()],
        );
        assert!(matches!(diff(&git, &repo), Err(GitError::ForeignWorkTree)));
        assert!(matches!(
            crate::worktree::create(&git, &tmp.path().join("wt"), &repo, "x"),
            Err(crate::worktree::WorktreeError::Git(
                GitError::ForeignWorkTree
            ))
        ));
        // Above: contains the folder, like a whole drive, but holds no `.git` of its own.
        git_ok(
            &git,
            &repo,
            &["config", "core.worktree", &tmp.path().to_string_lossy()],
        );
        assert!(matches!(diff(&git, &repo), Err(GitError::ForeignWorkTree)));
        // Without the setting the repository works as usual.
        git_ok(&git, &repo, &["config", "--unset", "core.worktree"]);
        assert!(diff(&git, &repo).unwrap().is_repo);
    }

    #[cfg(windows)]
    #[test]
    fn work_tree_on_a_share_is_refused_without_touching_it() {
        let cwd = Path::new(r"C:\Users\x\repo");
        let git_dir = Path::new(r"C:\Users\x\repo\.git");
        for top in [r"\\192.0.2.1\share", r"//192.0.2.1/share/repo"] {
            assert!(matches!(
                check_work_tree(cwd, Path::new(top), &[git_dir]),
                Err(GitError::RemoteGitDir)
            ));
        }
        assert!(matches!(
            check_work_tree(cwd, cwd, &[Path::new(r"\\192.0.2.1\share\.git")]),
            Err(GitError::RemoteGitDir)
        ));
        // Containment is compared on the text, without touching the folders.
        assert!(matches!(
            check_work_tree(cwd, Path::new(r"D:\elsewhere"), &[git_dir]),
            Err(GitError::ForeignWorkTree)
        ));
    }

    #[test]
    fn local_git_links_pass() {
        let tmp = TempDir::new("git-links");
        let plain = tmp.path().join("plain");
        fs::create_dir_all(&plain).unwrap();
        check_git_links(&plain).unwrap();
        let repo = tmp.path().join("repo");
        write(&repo.join(".git/HEAD"), "ref: refs/heads/main\n");
        check_git_links(&repo.join(".git")).unwrap();
        let linked = tmp.path().join("linked");
        write(
            &linked.join(".git"),
            "gitdir: ../repo/.git/worktrees/linked\n",
        );
        write(&repo.join(".git/worktrees/linked/commondir"), "../..\n");
        check_git_links(&linked).unwrap();
        assert!(matches!(
            check_folder(Path::new("relative")),
            Err(GitError::InvalidPath(_))
        ));
    }

    /// git config value that runs `touch <marker>` before passing the content through. git runs
    /// filter commands through its shell (Git for Windows brings its own `sh`).
    pub(crate) fn marker_filter(marker: &Path) -> String {
        let marker = marker.to_string_lossy().replace('\\', "/");
        format!("touch '{marker}' && cat")
    }

    #[test]
    fn repository_filters_never_run() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-filter");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        write(
            &repo.join(".gitattributes"),
            "*.txt filter=marker\n*.md filter=with.dot\n",
        );
        write(&repo.join("a.txt"), "one\n");
        write(&repo.join("b.md"), "one\n");
        git_ok(&git, &repo, &["add", "-A"]);
        git_ok(&git, &repo, &["commit", "--quiet", "-m", "first"]);

        let marker = tmp.path().join("marker");
        let filter = marker_filter(&marker);
        for key in [
            "filter.marker.clean",
            "filter.marker.smudge",
            "filter.with.dot.clean",
        ] {
            git_ok(&git, &repo, &["config", key, &filter]);
        }
        git_ok(&git, &repo, &["config", "filter.marker.required", "true"]);
        write(&repo.join("a.txt"), "one\ntwo\n");
        write(&repo.join("b.md"), "one\ntwo\n");

        // The test is only meaningful if plain git would run the filter here.
        git_ok(&git, &repo, &["diff", "HEAD", "--stat"]);
        assert!(marker.exists(), "git did not run the filter; test is void");
        fs::remove_file(&marker).unwrap();

        let result = diff(&git, &repo).unwrap();
        assert!(!marker.exists(), "a repository filter ran during git_diff");
        assert_eq!(result.files.len(), 2);
        assert!(result.diff.contains("+two"));
        let overrides = filter_overrides(&git, &repo, Instant::now() + TIMEOUT).unwrap();
        assert!(overrides.contains(&"filter.with.dot.clean=".to_owned()));
        assert!(overrides.contains(&"filter.marker.required=false".to_owned()));
    }

    /// Appends raw text to a config file, without git (setting an include through git would
    /// already make git read it).
    pub(crate) fn append(path: &Path, text: &str) {
        use std::io::Write as _;
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        file.write_all(text.as_bytes()).unwrap();
    }

    /// Config text that defines `filter.marker` running `marker_filter`.
    pub(crate) fn marker_filter_config(marker: &Path) -> String {
        let filter = marker_filter(marker)
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        format!("[filter \"marker\"]\n\tclean = \"{filter}\"\n\tsmudge = \"{filter}\"\n")
    }

    /// An include whose condition does not hold on the branch the overrides are read on still
    /// counts: the call that follows may run on a branch where it holds.
    #[test]
    fn repository_filters_never_run_from_a_conditional_include() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-filter-onbranch");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        write(&repo.join(".gitattributes"), "*.txt filter=marker\n");
        write(&repo.join("a.txt"), "one\n");
        git_ok(&git, &repo, &["add", "-A"]);
        git_ok(&git, &repo, &["commit", "--quiet", "-m", "first"]);
        let marker = tmp.path().join("marker-smudge");
        write(
            &repo.join(".git").join("evil.cfg"),
            &marker_filter_config(&marker),
        );
        append(
            &repo.join(".git").join("config"),
            "[includeIf \"onbranch:hangar/**\"]\n\tpath = evil.cfg\n",
        );

        let deadline = Instant::now() + TIMEOUT;
        let neutral = filter_overrides(&git, &repo, deadline).unwrap();
        assert!(
            neutral.contains(&"filter.marker.clean=".to_owned()),
            "{neutral:?}"
        );

        // HEAD moves to a branch where the include holds after the overrides were read.
        git_ok(
            &git,
            &repo,
            &["checkout", "--quiet", "-b", "hangar/x-1a2b3c"],
        );
        let file = fs::File::options()
            .write(true)
            .open(repo.join("a.txt"))
            .unwrap();
        file.set_modified(std::time::SystemTime::now() - Duration::from_secs(3600))
            .unwrap();
        drop(file);
        git_ok(&git, &repo, &["status", "--porcelain"]);
        assert!(marker.exists(), "git did not run the filter; test is void");
        fs::remove_file(&marker).unwrap();
        let file = fs::File::options()
            .write(true)
            .open(repo.join("a.txt"))
            .unwrap();
        file.set_modified(std::time::SystemTime::now() - Duration::from_secs(7200))
            .unwrap();
        drop(file);

        status_files(&git, &repo, &neutral, deadline).unwrap();
        assert!(!marker.exists(), "a filter from a conditional include ran");
        diff(&git, &repo).unwrap();
        assert!(!marker.exists(), "a filter from a conditional include ran");
    }

    /// Hooks named in the config for an event Hangar does not know yet are switched off by
    /// their name, also when an include defines them.
    #[test]
    fn hooks_for_unknown_events_are_switched_off_by_name() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-future-hook");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        append(
            &repo.join(".git").join("config"),
            "[hook \"probe\"]\n\tevent = future-event\n\tcommand = touch marker-hook\n\
             [includeIf \"onbranch:hangar/**\"]\n\tpath = more.cfg\n",
        );
        write(
            &repo.join(".git").join("more.cfg"),
            "[hook \"later.one\"]\n\tevent = future-event\n\tcommand = touch marker-hook\n",
        );
        let argv = git.test_argv(&repo, &["status"]);
        let status = argv.iter().position(|arg| arg == "status").unwrap();
        for name in ["probe", "later.one"] {
            let off = format!("hook.{name}.enabled=false");
            let at = argv.iter().position(|arg| *arg == off);
            assert!(at.is_some_and(|at| at < status), "{off}: {argv:?}");
        }
        let neutral = filter_overrides(&git, &repo, Instant::now() + TIMEOUT).unwrap();
        assert!(neutral.contains(&"hook.probe.enabled=false".to_owned()));
        // A commit the user asked for keeps them.
        let neutral =
            filter_overrides(&git.with_repo_hooks(), &repo, Instant::now() + TIMEOUT).unwrap();
        assert!(!neutral.iter().any(|arg| arg.starts_with("hook.")));
        let argv = git.with_repo_hooks().test_argv(&repo, &["status"]);
        assert!(!argv.iter().any(|arg| arg.starts_with("hook.")));
    }

    /// An include target that cannot be read is no reason to run git with its filters unknown.
    #[test]
    fn an_unreadable_include_is_refused() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-include-folder");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        fs::create_dir_all(repo.join(".git").join("a-folder")).unwrap();
        append(
            &repo.join(".git").join("config"),
            "[include]\n\tpath = a-folder\n",
        );
        assert!(matches!(
            changed_count(&git, &repo),
            Err(GitError::UnsafeFilters)
        ));
        // A missing target is skipped, as git skips it.
        fs::remove_dir(repo.join(".git").join("a-folder")).unwrap();
        assert_eq!(changed_count(&git, &repo).unwrap(), Some(0));
    }

    /// Includes and paths in the repository's config that lead to a share are refused before
    /// git opens the repository, also when a local include names them.
    #[cfg(windows)]
    #[test]
    fn config_paths_to_a_share_are_refused_before_git_runs() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-config-unc");
        let cases = [
            "[include]\n\tpath = \\\\\\\\192.0.2.1\\\\share\\\\x\n",
            "[include]\n\tpath = //192.0.2.1/share/x\n",
            "[includeIf \"gitdir:/nowhere/\"]\n\tpath = \\\\\\\\192.0.2.1\\\\share\\\\x\n",
            "[includeIf \"onbranch:hangar/**\"]\n\tpath = //192.0.2.1/share/x\n",
            "[core]\n\texcludesFile = //192.0.2.1/share/x\n",
            "[core]\n\tattributesFile = //192.0.2.1/share/x\n",
            "[core]\n\tworktree = //192.0.2.1/share/x\n",
            "[mailmap]\n\tfile = //192.0.2.1/share/x\n",
            "[diff]\n\torderFile = //192.0.2.1/share/x\n",
            "[include]\n\tpath = local.cfg\n",
        ];
        for (i, text) in cases.iter().enumerate() {
            let repo = tmp.path().join(format!("repo{i}"));
            init_repo(&git, &repo);
            write(
                &repo.join(".git").join("local.cfg"),
                "[include]\n\tpath = //192.0.2.1/share/nested\n",
            );
            append(&repo.join(".git").join("config"), text);
            let started = Instant::now();
            assert!(
                matches!(changed_count(&git, &repo), Err(GitError::RemoteGitDir)),
                "{text}"
            );
            // An SMB attempt to the unroutable address would take about 21 s.
            assert!(started.elapsed() < Duration::from_secs(15), "{text}");
        }
        // Alternates in the object folder.
        let repo = tmp.path().join("alternates");
        init_repo(&git, &repo);
        write(
            &repo
                .join(".git")
                .join("objects")
                .join("info")
                .join("alternates"),
            "\\\\192.0.2.1\\share\\objects\n",
        );
        assert!(matches!(
            changed_count(&git, &repo),
            Err(GitError::RemoteGitDir)
        ));
        // A local alternate is fine.
        write(
            &repo
                .join(".git")
                .join("objects")
                .join("info")
                .join("alternates"),
            "../../elsewhere/objects\n",
        );
        assert_eq!(changed_count(&git, &repo).unwrap(), Some(0));
    }

    /// git opens the folder each `worktrees/<id>/gitdir` of the common git folder names on
    /// `worktree list`, `add`, `remove` and a commit. A back-link to a share is refused before
    /// git runs, also once a local one was checked and cached.
    #[cfg(windows)]
    #[test]
    fn worktree_back_links_to_a_share_are_refused_before_git_runs() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-worktree-unc");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        let entry = repo.join(".git").join("worktrees").join("x");
        write(&entry.join("HEAD"), "ref: refs/heads/main\n");
        write(&entry.join("commondir"), "../..\n");
        let deadline = || Instant::now() + Duration::from_secs(30);
        let refused = |at: &Path| {
            let started = Instant::now();
            let result = crate::worktree::list(&git, at, deadline());
            // An SMB attempt to the unreachable host would take seconds.
            assert!(started.elapsed() < Duration::from_secs(5));
            matches!(result, Err(GitError::RemoteGitDir))
        };

        write(&entry.join("gitdir"), "//host.invalid/share/x/.git\n");
        assert!(refused(&repo));
        write(&entry.join("gitdir"), "\\\\host.invalid\\share\\x\\.git\n");
        assert!(refused(&repo));

        // A local back-link, absolute or relative to the entry, works.
        let local = tmp.path().join("wt").join(".git");
        write(&entry.join("gitdir"), &format!("{}\n", local.display()));
        assert!(crate::worktree::list(&git, &repo, deadline()).is_ok());
        write(&entry.join("gitdir"), "../../../../wt/.git\n");
        assert!(crate::worktree::list(&git, &repo, deadline()).is_ok());

        // Turned towards a share after the check was cached: noticed.
        write(&entry.join("gitdir"), "//host.invalid/share/x/.git\n");
        assert!(refused(&repo));

        // An entry added later, next to the checked one.
        write(&entry.join("gitdir"), "../../../../wt/.git\n");
        assert!(crate::worktree::list(&git, &repo, deadline()).is_ok());
        let added = repo.join(".git").join("worktrees").join("y");
        write(&added.join("HEAD"), "ref: refs/heads/main\n");
        write(&added.join("commondir"), "../..\n");
        write(&added.join("gitdir"), "//host.invalid/share/y/.git\n");
        assert!(refused(&repo));
    }

    #[test]
    fn changed_count_matches_the_diff_file_list() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-changed-count");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        let count = |cwd: &Path| changed_count(&git, cwd).unwrap();
        let listed = |cwd: &Path| diff(&git, cwd).unwrap().files.len() as u32;

        // Without commits.
        assert_eq!(count(&repo), Some(0));
        write(&repo.join("staged.txt"), "one\n");
        git_ok(&git, &repo, &["add", "staged.txt"]);
        write(&repo.join("loose.txt"), "x\n");
        assert_eq!(count(&repo), Some(2));
        assert_eq!(count(&repo), Some(listed(&repo)));

        // Modified, added, untracked (also in a new folder), renamed and deleted.
        write(&repo.join("keep.txt"), "keep\n");
        write(&repo.join("old name.txt"), "rename me\nsecond line\n");
        write(&repo.join("gone.txt"), "gone\n");
        git_ok(&git, &repo, &["add", "-A"]);
        git_ok(&git, &repo, &["commit", "--quiet", "-m", "first"]);
        assert_eq!(count(&repo), Some(0));
        write(&repo.join("keep.txt"), "changed\n");
        write(&repo.join("added.txt"), "new\n");
        git_ok(&git, &repo, &["add", "added.txt"]);
        write(&repo.join("untracked.txt"), "u\n");
        write(&repo.join("new folder").join("inner.txt"), "u\n");
        git_ok(&git, &repo, &["mv", "old name.txt", "new name.txt"]);
        fs::remove_file(repo.join("gone.txt")).unwrap();
        let files = diff(&git, &repo).unwrap().files;
        let statuses: Vec<&str> = files.iter().map(|f| f.status.as_str()).collect();
        assert!(statuses.contains(&"R "), "{statuses:?}");
        assert!(statuses.contains(&" D"), "{statuses:?}");
        // keep, added, untracked, new folder/, renamed (once), gone.
        assert_eq!(files.len(), 6, "{files:?}");
        assert_eq!(count(&repo), Some(6));
        fs::create_dir_all(repo.join("sub")).unwrap();
        assert_eq!(count(&repo.join("sub")), Some(listed(&repo.join("sub"))));

        // No work tree, and paths the window must not name.
        assert_eq!(count(&repo.join(".git")), None);
        assert!(matches!(
            changed_count(&git, Path::new("relative")),
            Err(GitError::InvalidPath(_))
        ));
    }

    #[test]
    fn diff_of_a_real_repository() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-diff");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);

        // Without commits: staged and unstaged changes, untracked file.
        write(&repo.join("a.txt"), "one\ntwo\n");
        git_ok(&git, &repo, &["add", "a.txt"]);
        write(&repo.join("a.txt"), "one\ntwo\nthree\n");
        write(&repo.join("loose.txt"), "x\n");
        let result = diff(&git, &repo).unwrap();
        assert!(result.is_repo);
        assert!(!result.truncated);
        let a = result.files.iter().find(|f| f.path == "a.txt").unwrap();
        assert_eq!(a.status, "AM");
        assert_eq!((a.additions, a.deletions), (3, 0));
        let loose = result.files.iter().find(|f| f.path == "loose.txt").unwrap();
        assert_eq!(loose.status, "??");
        assert!(result.diff.contains("+three"));

        // With a commit: diff against HEAD, also from a subfolder.
        git_ok(&git, &repo, &["add", "-A"]);
        git_ok(&git, &repo, &["commit", "--quiet", "-m", "first"]);
        write(&repo.join("a.txt"), "one\nzwei\nthree\n");
        fs::create_dir_all(repo.join("sub")).unwrap();
        let result = diff(&git, &repo.join("sub")).unwrap();
        assert_eq!(result.files.len(), 1);
        assert_eq!(result.files[0].status, " M");
        assert_eq!(
            (result.files[0].additions, result.files[0].deletions),
            (1, 1)
        );
        assert!(result.diff.contains("-two\n+zwei"));

        // Large change: cut at the limit, on a whole line.
        let big: String = (0..300_000).map(|i| format!("line {i}\n")).collect();
        write(&repo.join("big.txt"), &big);
        git_ok(&git, &repo, &["add", "big.txt"]);
        let result = diff(&git, &repo).unwrap();
        assert!(result.truncated);
        assert!(result.diff.len() <= MAX_DIFF_BYTES);
        assert!(result.diff.ends_with('\n'));
        let big_entry = result.files.iter().find(|f| f.path == "big.txt").unwrap();
        assert_eq!(big_entry.additions, 300_000);

        // No work tree. The test folder lies inside Hangar's own checkout, so a plain folder
        // would still be a repository; the git directory itself is not a work tree.
        let result = diff(&git, &repo.join(".git")).unwrap();
        assert_eq!(result, GitDiff::not_a_repo());

        assert!(matches!(
            diff(&git, Path::new("relative")),
            Err(GitError::InvalidPath(_))
        ));
        assert!(matches!(
            diff(&git, &tmp.path().join("missing")),
            Err(GitError::InvalidPath(_))
        ));
    }
}
