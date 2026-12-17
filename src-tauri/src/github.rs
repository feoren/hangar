//! GitHub issues and pull requests through the GitHub CLI `gh` (ADR 0032,
//! docs/wiki/pages/decisions/0032-github-issues-and-pull-requests.md).
//!
//! `gh` is an external program of the user's. It is found on PATH like git (on macOS and Linux
//! that is the login shell's PATH, login_path.rs) and started as an argv array without a shell,
//! with the helper environment of [`crate::child_env::scrub`], no prompts, no update notice, no
//! spinner and no color. It always runs in a folder of Hangar's own (`<app data>/github`), never in
//! the repository: every call names the repository with `--repo github.com/<owner>/<name>`, so
//! gh's own git calls never read a repository's config. Its output is never logged; `gh auth
//! status` is judged by its exit code alone, since it prints part of the token.
//!
//! Hangar offers these functions only where they work ([`Readiness`]): a git repository with a
//! remote on github.com, `gh` installed and signed in there. A branch is pushed only by
//! [`create_pull_request`], which runs after the click in the pull request dialog: a plain
//! `git push --set-upstream <remote> refs/heads/<branch>:refs/heads/<branch>`, never forced, with
//! the repository's hooks off and only the https and ssh transports allowed.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize, Serializer};

use crate::git::{self, Git, GitError};
use crate::proctree::ProcTree;
use crate::worktree::{self, Worktree, WorktreeError, BRANCH_PREFIX};

/// The one host Hangar works with; GitHub Enterprise servers are not offered (ADR 0032).
pub const HOST: &str = "github.com";
/// Hangar's own working folder for gh below the app data folder; it also holds the body file of
/// a pull request while gh reads it.
pub const DIR_NAME: &str = "github";
/// Protocols the push may use: GitHub's own. No `ext::` or `file://` transport a remote's URL
/// could name.
pub const PUSH_PROTOCOLS: &str = "https:ssh";
/// The policy of every push the app makes.
pub const GITHUB_PUSH: PushPolicy<'static> = PushPolicy {
    protocols: PUSH_PROTOCOLS,
    check_target: true,
};
/// Body files older than this are left over from a run that ended while gh read one; a create
/// waits at most [`CREATE_TIMEOUT`] for gh, so none of them is still in use.
const STALE_BODY_FILE: Duration = Duration::from_secs(10 * 60);
/// Prefix of the slug of a worktree made for an issue (`hangar/issue-<number>-<title>-<suffix>`).
pub const ISSUE_SLUG_PREFIX: &str = "issue-";

/// Issues per listing; enough to pick from, the search narrows the rest.
pub const MAX_ISSUES: usize = 50;
pub const MAX_SEARCH_CHARS: usize = 200;
/// An issue's text is cut here before it reaches the window; the prompt cuts it further.
pub const MAX_ISSUE_BODY_CHARS: usize = 20_000;
pub const MAX_TITLE_CHARS: usize = 256;
/// GitHub refuses longer bodies (65,536 characters, ADR 0032); a little below that.
pub const MAX_BODY_CHARS: usize = 60_000;
/// Commit subjects a draft lists.
const MAX_COMMITS: usize = 50;
const MAX_LABELS: usize = 20;
const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
const MAX_STDERR_BYTES: usize = 64 * 1024;
const MAX_MESSAGE_CHARS: usize = 500;

/// `gh auth status` asks GitHub; a slow network must not hold the window for long.
const STATUS_TIMEOUT: Duration = Duration::from_secs(15);
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const CREATE_TIMEOUT: Duration = Duration::from_secs(60);
const PUSH_TIMEOUT: Duration = Duration::from_secs(120);
/// How long a sign-in answer counts. A "no" counts shortly, so signing in with `gh auth login`
/// shows the entries soon; a "yes" for an hour, since the window asks often, and a real gh call
/// that reports a sign-in problem ends it at once ([`auth_failure`]).
const SIGNED_IN_TTL: Duration = Duration::from_secs(60 * 60);
const SIGNED_OUT_TTL: Duration = Duration::from_secs(30);
/// Names of the default branch when the remote names none (`<remote>/HEAD`).
const DEFAULT_NAMES: [&str; 2] = ["main", "master"];

/// Variables gh reads that would point it elsewhere than the repository Hangar names, make it
/// print debugging output, treat the pipe as a terminal, or color its JSON in spite of `NO_COLOR`.
const GH_REMOVED_VARIABLES: [&str; 6] = [
    "GH_HOST",
    "GH_REPO",
    "GH_DEBUG",
    "DEBUG",
    "GH_FORCE_TTY",
    "CLICOLOR_FORCE",
];
/// Set for every call: no prompt (stdin is empty anyway), no notices, no animation, no color.
const GH_VARIABLES: [(&str, &str); 5] = [
    ("GH_PROMPT_DISABLED", "1"),
    ("GH_NO_UPDATE_NOTIFIER", "1"),
    ("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1"),
    ("GH_SPINNER_DISABLED", "1"),
    ("NO_COLOR", "1"),
];

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, thiserror::Error)]
pub enum GithubError {
    #[error("The GitHub CLI (gh) was not found on PATH")]
    NotInstalled,
    #[error("gh could not be started: {0}")]
    Spawn(String),
    #[error("gh did not finish in time")]
    Timeout,
    #[error("gh did not answer as expected")]
    UnexpectedAnswer,
    /// gh's or git's own message, shortened, with credentials and tokens masked ([`redact`]).
    #[error("{0}")]
    Failed(String),
    #[error("GitHub is not available for this folder")]
    NotReady,
    #[error("No base branch was found for a pull request")]
    NoBase,
    #[error("The branch has no commits ahead of {0}")]
    NothingAhead(String),
    #[error("Invalid {0}")]
    Invalid(&'static str),
    #[error("Folder {path} cannot be used: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error(transparent)]
    Git(#[from] GitError),
    #[error(transparent)]
    Worktree(#[from] WorktreeError),
    #[error("Background task aborted: {0}")]
    Task(String),
    /// A push URL of the remote (`pushurl`, or one rewritten by `insteadOf`) names another
    /// place than the pull request's repository.
    #[error("The branch would be pushed somewhere else than {0}")]
    PushTarget(String),
    /// The repository's own config names a program or rewrite for the push (the key only).
    #[error(
        "The repository's own git config sets {0} for the push; push the branch in the terminal"
    )]
    PushConfig(String),
}

impl GithubError {
    /// The stable code the window words itself (backendError.ts); `None` for the rest, whose
    /// text is gh's, git's or a fallback.
    fn code(&self) -> Option<&'static str> {
        match self {
            Self::PushTarget(_) => Some("github_push_target"),
            Self::PushConfig(_) => Some("github_push_config"),
            _ => None,
        }
    }
}

impl Serialize for GithubError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self.code() {
            Some(code) => serializer.serialize_str(&format!("[{code}] {self}")),
            None => serializer.serialize_str(&self.to_string()),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Repositories and remotes

/// `owner/name` of a repository on github.com, both in GitHub's own character set.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoSlug {
    pub owner: String,
    pub name: String,
}

/// GitHub's names: letters, digits, `-`, `_` and `.`, never `.` or `..` alone and never starting
/// with `-` (which a program could take for an option).
fn valid_name_part(part: &str) -> bool {
    !part.is_empty()
        && part.len() <= 100
        && part != "."
        && part != ".."
        && !part.starts_with('-')
        && part
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn strip_prefix_ignore_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| text.get(prefix.len()..))
        .flatten()
}

impl RepoSlug {
    /// The repository a remote URL names when it lies on github.com: `https://github.com/o/r`,
    /// `ssh://git@github.com/o/r.git` or the scp form `git@github.com:o/r.git`. A user name or
    /// token in an https URL is dropped, never kept. Every other host and form gives `None`.
    pub fn from_url(url: &str) -> Option<Self> {
        let url = url.trim();
        let (authority, path) = if let Some(rest) = strip_prefix_ignore_case(url, "https://")
            .or_else(|| strip_prefix_ignore_case(url, "ssh://"))
        {
            rest.split_once('/')?
        } else if url.contains("://") {
            return None;
        } else {
            // scp form: `[user@]host:path`, no slash before the colon.
            let (authority, path) = url.split_once(':')?;
            if authority.contains('/') {
                return None;
            }
            (authority, path)
        };
        let host = authority
            .rsplit_once('@')
            .map_or(authority, |(_, host)| host);
        if !host.eq_ignore_ascii_case(HOST) {
            return None;
        }
        let path = path.trim_matches('/');
        let path = path.strip_suffix(".git").unwrap_or(path);
        let (owner, name) = path.split_once('/')?;
        (valid_name_part(owner) && valid_name_part(name)).then(|| Self {
            owner: owner.to_owned(),
            name: name.to_owned(),
        })
    }

    /// `owner/name`, as the window shows it.
    pub fn full_name(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }

    /// The value of gh's `--repo`, with the host, so no `GH_HOST` can lead elsewhere.
    pub fn repo_arg(&self) -> String {
        format!("{HOST}/{}/{}", self.owner, self.name)
    }

    /// The issue's page; built here rather than taken from gh's answer.
    pub fn issue_url(&self, number: u64) -> String {
        format!(
            "https://{HOST}/{}/{}/issues/{number}",
            self.owner, self.name
        )
    }

    /// The number of a pull request page of this repository (`https://github.com/o/r/pull/7`);
    /// owner and name compare without case, as GitHub does.
    fn pull_number(&self, url: &str) -> Option<u64> {
        let rest = strip_prefix_ignore_case(url.trim(), "https://github.com/")?;
        let mut parts = rest.split('/');
        let (Some(owner), Some(name), Some("pull"), Some(number), None) = (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ) else {
            return None;
        };
        if !owner.eq_ignore_ascii_case(&self.owner) || !name.eq_ignore_ascii_case(&self.name) {
            return None;
        }
        if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        number.parse().ok().filter(|n| *n > 0)
    }
}

/// A remote of the repository that lies on github.com.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GithubRemote {
    pub name: String,
    pub slug: RepoSlug,
}

/// Remote names Hangar passes to git: plain names that can never be taken for an option.
fn valid_remote_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// `(name, url)` of every fetch line of `git remote -v` (`origin\thttps://... (fetch)`).
pub fn parse_remotes(output: &str) -> Vec<(String, String)> {
    output
        .lines()
        .filter_map(|line| {
            let (name, rest) = line.split_once('\t')?;
            let url = rest.strip_suffix(" (fetch)")?;
            Some((name.to_owned(), url.to_owned()))
        })
        .collect()
}

/// The remote a pull request goes through: `origin` when it lies on GitHub, otherwise the first
/// GitHub remote in git's order (by name). `None` without one.
pub fn pick_remote(remotes: &[(String, String)]) -> Option<GithubRemote> {
    let github = |(name, url): &(String, String)| {
        if !valid_remote_name(name) {
            return None;
        }
        RepoSlug::from_url(url).map(|slug| GithubRemote {
            name: name.clone(),
            slug,
        })
    };
    remotes
        .iter()
        .filter(|(name, _)| name == "origin")
        .find_map(github)
        .or_else(|| remotes.iter().find_map(github))
}

/// What the repository of a folder offers for GitHub, found without starting gh.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RepoFacts {
    NotARepository,
    NoGithubRemote,
    Github { root: PathBuf, remote: GithubRemote },
}

/// The repository of `cwd` and its GitHub remote. A share or device path is never asked
/// (no_links.rs), and git's own checks run first (git.rs).
pub fn repo_facts(git: &Git, cwd: &Path) -> RepoFacts {
    if crate::no_links::folder_place(cwd) == crate::no_links::FolderPlace::Remote
        || git::is_remote(cwd)
        || git::check_folder(cwd).is_err()
    {
        return RepoFacts::NotARepository;
    }
    let deadline = Instant::now() + git::TIMEOUT;
    let Ok(Some(root)) = git::toplevel(git, cwd, deadline) else {
        return RepoFacts::NotARepository;
    };
    match remotes(git, &root, deadline) {
        Ok(listed) => match pick_remote(&listed) {
            Some(remote) => RepoFacts::Github { root, remote },
            None => RepoFacts::NoGithubRemote,
        },
        Err(_) => RepoFacts::NoGithubRemote,
    }
}

fn remotes(git: &Git, root: &Path, deadline: Instant) -> Result<Vec<(String, String)>, GitError> {
    let output = git.run(root, ["remote", "-v"], deadline, 256 * 1024)?;
    if !output.success {
        return Err(output.failure());
    }
    Ok(parse_remotes(&String::from_utf8_lossy(&output.stdout)))
}

// ---------------------------------------------------------------------------------------------
// Whether GitHub can be offered

/// Whether the GitHub functions work for a folder. Serialized as `{ "state": "...", ... }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum Readiness {
    NotARepository,
    NoGithubRemote,
    /// gh is not on PATH.
    NotInstalled,
    /// gh is installed, but not signed in to github.com (or the check failed).
    SignedOut,
    Ready {
        /// `owner/name`.
        repo: String,
    },
}

/// The decision, cheapest check first: the repository (local), gh on PATH, then the sign-in,
/// which asks GitHub and is therefore only asked last.
pub fn readiness<G>(
    facts: &RepoFacts,
    gh: Option<G>,
    signed_in: impl FnOnce(G) -> bool,
) -> Readiness {
    let repo = match facts {
        RepoFacts::NotARepository => return Readiness::NotARepository,
        RepoFacts::NoGithubRemote => return Readiness::NoGithubRemote,
        RepoFacts::Github { remote, .. } => remote.slug.full_name(),
    };
    let Some(gh) = gh else {
        return Readiness::NotInstalled;
    };
    if signed_in(gh) {
        Readiness::Ready { repo }
    } else {
        Readiness::SignedOut
    }
}

struct SignedIn {
    program: PathBuf,
    yes: bool,
    at: Instant,
}

static SIGNED_IN: Mutex<Option<SignedIn>> = Mutex::new(None);

/// `gh auth status --hostname github.com --active`, judged by its exit code (gh 2.106: 1 when
/// the active account has a problem). Remembered for a while per gh program. The lock is held
/// while gh answers, so the offers of many sessions asked at once share one call instead of each
/// asking GitHub; the others wait at most [`STATUS_TIMEOUT`] for the same answer.
pub fn signed_in(gh: &Gh, dir: &Path) -> bool {
    let mut cached = SIGNED_IN.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(entry) = cached.as_ref() {
        let ttl = if entry.yes {
            SIGNED_IN_TTL
        } else {
            SIGNED_OUT_TTL
        };
        if entry.program == gh.program && entry.at.elapsed() < ttl {
            return entry.yes;
        }
    }
    let yes = ask_signed_in(gh, dir);
    *cached = Some(SignedIn {
        program: gh.program.clone(),
        yes,
        at: Instant::now(),
    });
    yes
}

/// Forgets the remembered sign-in, so the next question asks gh again.
fn forget_sign_in() {
    *SIGNED_IN.lock().unwrap_or_else(PoisonError::into_inner) = None;
}

/// Whether gh's message says the sign-in no longer works: gh 2.106 names `gh auth login` when
/// it has no usable token, and GitHub answers a revoked or expired one with HTTP 401 "Bad
/// credentials".
pub fn auth_failure(stderr: &[u8]) -> bool {
    let text = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    [
        "gh auth login",
        "http 401",
        "bad credentials",
        "authentication required",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

/// The uncached question of [`signed_in`]. Its output stays unread: it holds part of the token.
fn ask_signed_in(gh: &Gh, dir: &Path) -> bool {
    let args = ["auth", "status", "--hostname", HOST, "--active"];
    gh.run(dir, &args, Instant::now() + STATUS_TIMEOUT)
        .is_ok_and(|output| output.success)
}

// ---------------------------------------------------------------------------------------------
// Running gh

/// The `gh` program found on PATH.
#[derive(Debug, Clone)]
pub struct Gh {
    program: PathBuf,
    /// Variables of the call; only a test program standing in for gh gets any.
    env: Vec<(OsString, OsString)>,
}

/// Result of one gh call.
#[derive(Debug)]
pub struct GhOutput {
    pub success: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl GhOutput {
    /// gh's message as an error. A message about the sign-in also ends the remembered
    /// "signed in", so the entries go until gh works again.
    fn failure(&self) -> GithubError {
        if auth_failure(&self.stderr) {
            forget_sign_in();
        }
        GithubError::Failed(message(&self.stderr, "gh failed without a message"))
    }
}

impl Gh {
    /// Own PATH search (resolve.rs), like git. A cmd.exe launcher is not taken: its arguments
    /// would pass through cmd.exe's parser, and the official gh is a program of its own.
    pub fn locate() -> Option<Self> {
        let path = std::env::var_os("PATH");
        let pathext = std::env::var_os("PATHEXT");
        crate::resolve::resolve_program("gh", path.as_deref(), pathext.as_deref())
            .filter(|program| !crate::batch::is_batch(program))
            .map(Self::at)
    }

    /// The program at `program`, without searching.
    pub fn at(program: PathBuf) -> Self {
        Self {
            program,
            env: Vec::new(),
        }
    }

    /// A test program standing in for gh, with `env` set for every call.
    #[cfg(test)]
    fn stand_in(program: PathBuf, env: Vec<(OsString, OsString)>) -> Self {
        Self { program, env }
    }

    fn command(&self, dir: &Path, args: &[&str]) -> Command {
        let mut command = Command::new(&self.program);
        command
            .args(args)
            .current_dir(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for name in GH_REMOVED_VARIABLES {
            command.env_remove(name);
        }
        crate::child_env::scrub(&mut command);
        for (key, value) in GH_VARIABLES {
            command.env(key, value);
        }
        for (key, value) in &self.env {
            command.env(key, value);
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

    /// Runs gh in `dir` with `args`. stdout beyond [`MAX_OUTPUT_BYTES`] fails the call; after
    /// `deadline` the whole process tree is ended.
    pub fn run(
        &self,
        dir: &Path,
        args: &[&str],
        deadline: Instant,
    ) -> Result<GhOutput, GithubError> {
        let mut child = self.command(dir, args).spawn().map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                GithubError::NotInstalled
            } else {
                GithubError::Spawn(error.to_string())
            }
        })?;
        let tree = match ProcTree::attach(child.id()) {
            Ok(tree) => Some(tree),
            // gh that ended before it could join has nothing left to end; its output waits in
            // the pipes.
            Err(_) if matches!(child.try_wait(), Ok(Some(_))) => None,
            Err(error) => {
                git::terminate(None, &mut child);
                return Err(GithubError::Spawn(error.to_string()));
            }
        };
        let (tx, rx) = mpsc::channel();
        let mut pending = 0;
        if let Some(stdout) = child.stdout.take() {
            pending += usize::from(git::drain(stdout, 0, MAX_OUTPUT_BYTES, true, tx.clone()));
        }
        if let Some(stderr) = child.stderr.take() {
            pending += usize::from(git::drain(stderr, 1, MAX_STDERR_BYTES, false, tx));
        }
        let mut outputs = [Vec::new(), Vec::new()];
        let mut too_much = false;
        while pending > 0 {
            match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok((index, data)) => {
                    pending -= 1;
                    if index == 0 && data.len() > MAX_OUTPUT_BYTES {
                        too_much = true;
                        git::terminate(tree.as_ref(), &mut child);
                    }
                    if let Some(slot) = outputs.get_mut(index) {
                        *slot = data;
                    }
                }
                Err(_) => {
                    git::terminate(tree.as_ref(), &mut child);
                    return Err(GithubError::Timeout);
                }
            }
        }
        let status = git::wait_until(&mut child, deadline);
        git::terminate(tree.as_ref(), &mut child);
        if too_much {
            return Err(GithubError::UnexpectedAnswer);
        }
        let Some(status) = status else {
            return Err(GithubError::Timeout);
        };
        let [stdout, stderr] = outputs;
        Ok(GhOutput {
            success: status.success(),
            stdout,
            stderr,
        })
    }
}

/// Hangar's working folder for gh, created on first use. Body files a run left behind (it ended
/// while gh read one) are removed once older than [`STALE_BODY_FILE`].
pub fn work_dir(data_dir: &Path) -> Result<PathBuf, GithubError> {
    let dir = data_dir.join(DIR_NAME);
    crate::persist::create_private_dir(&dir).map_err(|source| GithubError::Io {
        path: dir.clone(),
        source,
    })?;
    remove_stale_body_files(&dir, std::time::SystemTime::now());
    Ok(dir)
}

/// Removes `pr-body-*.md` files in `dir` last changed more than [`STALE_BODY_FILE`] before
/// `now`; only regular files, never a link. Failures are left for the next time.
fn remove_stale_body_files(dir: &Path, now: std::time::SystemTime) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with("pr-body-") || !name.ends_with(".md") {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        let old = meta
            .modified()
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > STALE_BODY_FILE);
        if meta.is_file() && old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Texts from GitHub and from the window

/// Characters that hide text from the person while an agent still reads it: bidi controls
/// (including the Arabic letter mark), zero-width and other invisible format characters (soft
/// hyphen, Mongolian vowel separator, interlinear annotation, musical formatting), the tag block
/// (instructions spelled in invisible "ASCII") and the supplementary variation selectors, which
/// can carry hidden bytes after any visible character. The basic selectors (U+FE00 to U+FE0F)
/// stay: emoji need them.
fn hidden(c: char) -> bool {
    matches!(c,
        '\u{00ad}'
        | '\u{061c}'
        | '\u{180e}'
        | '\u{200b}'..='\u{200f}'
        | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{2064}'
        | '\u{2066}'..='\u{2069}'
        | '\u{feff}'
        | '\u{fff9}'..='\u{fffb}'
        | '\u{1d173}'..='\u{1d17a}'
        | '\u{e0000}'..='\u{e007f}'
        | '\u{e0100}'..='\u{e01ef}')
}

/// Text with line breaks: CRLF and CR become LF, tabs stay, every other control character and
/// every [`hidden`] one goes. Cut to `max` characters.
pub fn clean_text(text: &str, max: usize) -> String {
    text.replace("\r\n", "\n")
        .chars()
        .map(|c| if c == '\r' { '\n' } else { c })
        .filter(|c| matches!(c, '\n' | '\t') || !(c.is_control() || hidden(*c)))
        .take(max)
        .collect()
}

/// One line: line breaks and tabs become spaces, runs of spaces one, trimmed, cut to `max`.
pub fn clean_line(text: &str, max: usize) -> String {
    let spaced: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| !(c.is_control() || hidden(*c)))
        .collect();
    spaced
        .split(' ')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

/// `text` with the user name and password of every URL (`https://user:token@host`) and every
/// token secret_scan.rs knows masked: git and gh may quote a remote URL in an error.
pub fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find("://") {
        let (head, tail) = rest.split_at(index + 3);
        out.push_str(head);
        let end = tail
            .find(|c: char| c == '/' || c.is_whitespace() || c == '\'' || c == '"')
            .unwrap_or(tail.len());
        let authority = tail.get(..end).unwrap_or_default();
        match authority.rfind('@') {
            Some(at) => {
                out.push_str("***");
                out.push_str(authority.get(at..).unwrap_or_default());
            }
            None => out.push_str(authority),
        }
        rest = tail.get(end..).unwrap_or_default();
    }
    out.push_str(rest);
    crate::secret_scan::mask(&out).into_owned()
}

/// The first part of a program's stderr on one line, redacted.
fn message(stderr: &[u8], empty: &str) -> String {
    let text = String::from_utf8_lossy(stderr);
    let joined = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if joined.is_empty() {
        return empty.to_owned();
    }
    clean_line(&redact(&joined), MAX_MESSAGE_CHARS)
}

// ---------------------------------------------------------------------------------------------
// Issues

/// An open issue as the window shows it. Title, text and labels are foreign content: cleaned of
/// control and hidden characters ([`clean_text`]), never run, only shown and, after the person
/// saw the prompt, pasted into an agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub number: u64,
    pub title: String,
    pub body: String,
    pub labels: Vec<String>,
    /// Built from the repository and the number ([`RepoSlug::issue_url`]).
    pub url: String,
}

#[derive(Deserialize)]
struct RawIssue {
    number: u64,
    title: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    labels: Vec<RawLabel>,
}

#[derive(Deserialize)]
struct RawLabel {
    name: String,
}

impl RawIssue {
    fn into_issue(self, slug: &RepoSlug) -> Option<Issue> {
        let title = clean_line(&self.title, MAX_TITLE_CHARS);
        (self.number > 0 && !title.is_empty()).then(|| Issue {
            number: self.number,
            title,
            body: clean_text(
                self.body.as_deref().unwrap_or_default(),
                MAX_ISSUE_BODY_CHARS,
            )
            .trim()
            .to_owned(),
            labels: self
                .labels
                .into_iter()
                .map(|label| clean_line(&label.name, 50))
                .filter(|label| !label.is_empty())
                .take(MAX_LABELS)
                .collect(),
            url: slug.issue_url(self.number),
        })
    }
}

/// gh's answer to `issue list --json number,title,body,labels,url`.
pub fn parse_issues(json: &[u8], slug: &RepoSlug) -> Result<Vec<Issue>, GithubError> {
    let raw: Vec<RawIssue> =
        serde_json::from_slice(json).map_err(|_| GithubError::UnexpectedAnswer)?;
    Ok(raw
        .into_iter()
        .filter_map(|issue| issue.into_issue(slug))
        .take(MAX_ISSUES)
        .collect())
}

/// gh's answer to `issue view <n> --json number,title,body,labels,url`.
pub fn parse_issue(json: &[u8], slug: &RepoSlug) -> Result<Issue, GithubError> {
    let raw: RawIssue = serde_json::from_slice(json).map_err(|_| GithubError::UnexpectedAnswer)?;
    raw.into_issue(slug).ok_or(GithubError::UnexpectedAnswer)
}

/// The search for `gh issue list --search`: one line, at most [`MAX_SEARCH_CHARS`]; `None` when
/// nothing is left.
pub fn search_query(search: Option<&str>) -> Option<String> {
    let query = clean_line(search.unwrap_or_default(), MAX_SEARCH_CHARS);
    (!query.is_empty()).then_some(query)
}

/// The argv of an issue listing. Values go in the `--flag=value` form, so a search starting
/// with `-` stays a value.
pub fn issue_list_args(slug: &RepoSlug, search: Option<&str>) -> Vec<String> {
    let mut args = vec![
        "issue".to_owned(),
        "list".to_owned(),
        format!("--repo={}", slug.repo_arg()),
        "--state=open".to_owned(),
        format!("--limit={MAX_ISSUES}"),
        "--json=number,title,body,labels,url".to_owned(),
    ];
    if let Some(query) = search {
        args.push(format!("--search={query}"));
    }
    args
}

/// The open issues of the repository of `cwd`, with an optional search.
pub fn list_issues(
    gh: &Gh,
    git: &Git,
    dir: &Path,
    cwd: &Path,
    search: Option<&str>,
) -> Result<Vec<Issue>, GithubError> {
    let RepoFacts::Github { remote, .. } = repo_facts(git, cwd) else {
        return Err(GithubError::NotReady);
    };
    let query = search_query(search);
    let args = issue_list_args(&remote.slug, query.as_deref());
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = gh.run(dir, &args, Instant::now() + CALL_TIMEOUT)?;
    if !output.success {
        return Err(output.failure());
    }
    parse_issues(&output.stdout, &remote.slug)
}

/// The issue number of a worktree branch made for an issue (`hangar/issue-42-fix-login-1a2b3c`);
/// `None` for every other branch.
pub fn issue_number(branch: &str) -> Option<u64> {
    let rest = branch
        .strip_prefix(BRANCH_PREFIX)?
        .strip_prefix(ISSUE_SLUG_PREFIX)?;
    let digits = rest.split('-').next()?;
    if digits.is_empty() || digits.len() > 12 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok().filter(|n| *n > 0)
}

// ---------------------------------------------------------------------------------------------
// Pull requests

/// What a worktree's branch offers for a pull request. Serialized as `{ "kind": "...", ... }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum PrOffer {
    /// GitHub cannot be used for the worktree's repository.
    NotReady { readiness: Readiness },
    /// Neither the remote nor the repository names a default branch.
    NoBase,
    /// Nothing to propose: no commit ahead of the base branch.
    NothingAhead { base: String },
    Ready {
        branch: String,
        base: String,
        ahead: u32,
        /// `owner/name`.
        repo: String,
    },
}

/// The branch, its base and how far it is ahead, all read locally.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrTarget {
    pub root: PathBuf,
    pub remote: GithubRemote,
    pub branch: String,
    /// Branch name of the base, as gh's `--base` takes it.
    pub base: String,
    /// The ref the commits are counted against (`refs/remotes/<remote>/<base>` or the local one).
    pub base_ref: String,
    pub ahead: u32,
}

/// Where [`pr_target`] stopped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TargetState {
    NoRepository(RepoFacts),
    NoBase,
    Found(PrTarget),
}

/// The base branch: the one `<remote>/HEAD` names, otherwise `main` or `master` of the remote,
/// otherwise the local one.
pub fn base_branch(
    git: &Git,
    root: &Path,
    remote: &str,
    deadline: Instant,
) -> Option<(String, String)> {
    let remote_head = git
        .run(
            root,
            [
                "symbolic-ref",
                "-q",
                format!("refs/remotes/{remote}/HEAD").as_str(),
            ],
            deadline,
            4096,
        )
        .ok()
        .filter(|output| output.success)
        .and_then(|output| {
            let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            let name = text
                .strip_prefix(&format!("refs/remotes/{remote}/"))?
                .to_owned();
            Some((name, text))
        });
    if remote_head.is_some() {
        return remote_head;
    }
    let exists = |full: &str| {
        git.run(root, ["rev-parse", "--verify", "-q", full], deadline, 4096)
            .is_ok_and(|output| output.success)
    };
    for prefix in [format!("refs/remotes/{remote}/"), "refs/heads/".to_owned()] {
        for name in DEFAULT_NAMES {
            let full = format!("{prefix}{name}");
            if exists(&full) {
                return Some((name.to_owned(), full));
            }
        }
    }
    None
}

/// Commits of `branch` that `base_ref` does not have.
fn ahead_count(
    git: &Git,
    root: &Path,
    base_ref: &str,
    branch: &str,
    deadline: Instant,
) -> Result<u32, GitError> {
    let range = format!("{base_ref}..refs/heads/{branch}");
    let output = git.run(
        root,
        ["rev-list", "--count", range.as_str()],
        deadline,
        4096,
    )?;
    if !output.success {
        return Err(output.failure());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .unwrap_or(0))
}

/// The worktree must be one of Hangar's own, as for removing it (worktree.rs); then its
/// repository's GitHub remote, the base branch and the commits ahead of it.
pub fn pr_target(
    git: &Git,
    worktrees: &Path,
    worktree: &Worktree,
) -> Result<TargetState, GithubError> {
    worktree::check_shape(worktree)?;
    worktree::check_managed(worktrees, &worktree.path, &worktree.repo_root)?;
    let facts = repo_facts(git, &worktree.repo_root);
    let RepoFacts::Github { root, remote } = facts else {
        return Ok(TargetState::NoRepository(facts));
    };
    let deadline = Instant::now() + git::TIMEOUT;
    let Some((base, base_ref)) = base_branch(git, &root, &remote.name, deadline) else {
        return Ok(TargetState::NoBase);
    };
    let ahead = ahead_count(git, &root, &base_ref, &worktree.branch, deadline)?;
    Ok(TargetState::Found(PrTarget {
        root,
        remote,
        branch: worktree.branch.clone(),
        base,
        base_ref,
        ahead,
    }))
}

/// The offer for the session menu and the Changes tab: everything local first, gh only for a
/// branch that has something to propose.
pub fn pr_offer<G>(
    state: TargetState,
    gh: Option<G>,
    signed_in: impl FnOnce(G) -> bool,
) -> PrOffer {
    match state {
        TargetState::NoRepository(facts) => PrOffer::NotReady {
            readiness: readiness(&facts, None::<G>, |_| false),
        },
        TargetState::NoBase => PrOffer::NoBase,
        TargetState::Found(target) if target.ahead == 0 => {
            PrOffer::NothingAhead { base: target.base }
        }
        TargetState::Found(target) => {
            let facts = RepoFacts::Github {
                root: target.root.clone(),
                remote: target.remote.clone(),
            };
            match readiness(&facts, gh, signed_in) {
                Readiness::Ready { repo } => PrOffer::Ready {
                    branch: target.branch,
                    base: target.base,
                    ahead: target.ahead,
                    repo,
                },
                readiness => PrOffer::NotReady { readiness },
            }
        }
    }
}

/// An issue a pull request refers to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueRef {
    pub number: u64,
    pub title: String,
    pub url: String,
}

/// What the pull request dialog starts from; the window words title and text from it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrDraft {
    pub branch: String,
    pub base: String,
    pub ahead: u32,
    pub repo: String,
    /// Subjects of the commits ahead, oldest first, at most [`MAX_COMMITS`].
    pub commits: Vec<String>,
    /// The issue of a worktree made for one ([`issue_number`]), as GitHub has it now; `None`
    /// for other branches or when gh cannot read it.
    pub issue: Option<IssueRef>,
    /// An open pull request of this branch that already exists; the dialog then links to it
    /// instead of proposing a second one. `None` also when gh cannot tell.
    pub existing: Option<PrCreated>,
}

fn commit_subjects(
    git: &Git,
    target: &PrTarget,
    deadline: Instant,
) -> Result<Vec<String>, GitError> {
    let range = format!("{}..refs/heads/{}", target.base_ref, target.branch);
    let max = format!("--max-count={MAX_COMMITS}");
    let output = git.run(
        &target.root,
        [
            "log",
            // `log.showSignature` of the user's config would run gpg and print its lines
            // between the subjects.
            "--no-show-signature",
            "--no-merges",
            "--format=%s",
            max.as_str(),
            range.as_str(),
        ],
        deadline,
        256 * 1024,
    )?;
    if !output.success {
        return Err(output.failure());
    }
    let mut subjects: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(|line| clean_line(line, MAX_TITLE_CHARS))
        .filter(|line| !line.is_empty())
        .collect();
    subjects.reverse();
    Ok(subjects)
}

fn view_issue(gh: &Gh, dir: &Path, slug: &RepoSlug, number: u64) -> Result<Issue, GithubError> {
    let number = number.to_string();
    let repo = format!("--repo={}", slug.repo_arg());
    let args = [
        "issue",
        "view",
        number.as_str(),
        repo.as_str(),
        "--json=number,title,body,labels,url",
    ];
    let output = gh.run(dir, &args, Instant::now() + CALL_TIMEOUT)?;
    if !output.success {
        return Err(output.failure());
    }
    parse_issue(&output.stdout, slug)
}

/// The draft for the dialog. Fails like the offer would not offer it.
pub fn pr_draft(
    gh: &Gh,
    git: &Git,
    dir: &Path,
    worktrees: &Path,
    worktree: &Worktree,
) -> Result<PrDraft, GithubError> {
    let target = match pr_target(git, worktrees, worktree)? {
        TargetState::Found(target) => target,
        TargetState::NoBase => return Err(GithubError::NoBase),
        TargetState::NoRepository(_) => return Err(GithubError::NotReady),
    };
    if target.ahead == 0 {
        return Err(GithubError::NothingAhead(target.base));
    }
    let commits = commit_subjects(git, &target, Instant::now() + git::TIMEOUT)?;
    // The issue only words the proposal; without it the commits do.
    let issue = issue_number(&target.branch)
        .and_then(|number| view_issue(gh, dir, &target.remote.slug, number).ok())
        .map(|issue| IssueRef {
            number: issue.number,
            title: issue.title,
            url: issue.url,
        });
    let existing = open_pull_request(gh, dir, &target.remote.slug, &target.branch);
    Ok(PrDraft {
        branch: target.branch,
        base: target.base,
        ahead: target.ahead,
        repo: target.remote.slug.full_name(),
        commits,
        issue,
        existing,
    })
}

#[derive(Deserialize)]
struct RawPull {
    number: u64,
    url: String,
}

/// gh's answer to `pr list --json number,url`: the first entry that is a pull request page of
/// this repository with the number it names.
pub fn parse_open_pull(json: &[u8], slug: &RepoSlug) -> Option<PrCreated> {
    let pulls: Vec<RawPull> = serde_json::from_slice(json).ok()?;
    pulls.into_iter().find_map(|pull| {
        (slug.pull_number(&pull.url) == Some(pull.number)).then(|| PrCreated {
            url: pull.url.trim().to_owned(),
            number: pull.number,
        })
    })
}

/// The open pull request whose head is `branch` in the repository, if gh can tell.
fn open_pull_request(gh: &Gh, dir: &Path, slug: &RepoSlug, branch: &str) -> Option<PrCreated> {
    let repo = format!("--repo={}", slug.repo_arg());
    let head = format!("--head={branch}");
    let args = [
        "pr",
        "list",
        repo.as_str(),
        head.as_str(),
        "--state=open",
        "--limit=1",
        "--json=number,url",
    ];
    let output = gh.run(dir, &args, Instant::now() + CALL_TIMEOUT).ok()?;
    if !output.success {
        return None;
    }
    parse_open_pull(&output.stdout, slug)
}

/// The pull request gh created.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrCreated {
    pub url: String,
    pub number: u64,
}

/// Title and text as the window sent them, checked: a title of one line, at most
/// [`MAX_TITLE_CHARS`]; a text of at most [`MAX_BODY_CHARS`].
pub fn checked_pr_text(title: &str, body: &str) -> Result<(String, String), GithubError> {
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(GithubError::Invalid("pull request title: too long"));
    }
    let title = clean_line(title, MAX_TITLE_CHARS);
    if title.is_empty() {
        return Err(GithubError::Invalid("pull request title: empty"));
    }
    if body.chars().count() > MAX_BODY_CHARS {
        return Err(GithubError::Invalid("pull request text: too long"));
    }
    Ok((title, clean_text(body, MAX_BODY_CHARS)))
}

/// The argv of `gh pr create`, every value in the `--flag=value` form.
pub fn pr_create_args(
    slug: &RepoSlug,
    branch: &str,
    base: &str,
    title: &str,
    body_file: &Path,
) -> Vec<OsString> {
    let mut body = OsString::from("--body-file=");
    body.push(body_file.as_os_str());
    vec![
        OsString::from("pr"),
        OsString::from("create"),
        OsString::from(format!("--repo={}", slug.repo_arg())),
        OsString::from(format!("--head={branch}")),
        OsString::from(format!("--base={base}")),
        OsString::from(format!("--title={title}")),
        body,
    ]
}

/// The URL of the created pull request: the last line of gh's output that is a pull request page
/// of this repository (gh 2.106 prints it on success).
pub fn created_url(stdout: &[u8], slug: &RepoSlug) -> Option<PrCreated> {
    String::from_utf8_lossy(stdout)
        .lines()
        .rev()
        .find_map(|line| {
            let line = line.trim();
            slug.pull_number(line).map(|number| PrCreated {
                url: line.to_owned(),
                number,
            })
        })
}

/// What a push may do. The app always uses [`GITHUB_PUSH`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PushPolicy<'a> {
    /// The transports allowed (`GIT_ALLOW_PROTOCOL`); a test names `file`.
    pub protocols: &'a str,
    /// Every push URL must name the pull request's repository, and no local `insteadOf` or
    /// `pushInsteadOf` may rewrite it. Only a test that pushes into a local bare repository
    /// through `pushInsteadOf` turns this off.
    pub check_target: bool,
}

/// `[A-Za-z0-9._-]` names ([`valid_remote_name`]) with the dot escaped for git's regex.
fn regex_name(name: &str) -> String {
    name.replace('.', "\\.")
}

/// Keys of the repository's own config (scopes `local` and `worktree`) that change what a push
/// starts or where it goes: a program for ssh, the proxy, the password prompt, a credential
/// helper (a `!command` runs as a shell command), the remote's receive-pack and helper, and with
/// `rewrites` the URL rewrites. The user's global config is the user's own and stays.
pub fn push_config_regex(remote: &str, rewrites: bool) -> String {
    let remote = regex_name(remote);
    let mut keys = vec![
        "core\\.sshcommand".to_owned(),
        "core\\.gitproxy".to_owned(),
        "core\\.askpass".to_owned(),
        "credential\\..*helper".to_owned(),
        // A proxy with TLS checks off or a foreign CA would read the credentials git sends.
        "http\\.(.*\\.)?(proxy|sslverify|sslcainfo|sslcapath|curloptresolve)".to_owned(),
        format!("remote\\.{remote}\\.(receivepack|proxy)"),
        format!("remote\\.{remote}\\.vcs"),
    ];
    if rewrites {
        keys.push("url\\..*\\.(push)?insteadof".to_owned());
    }
    format!("^({})$", keys.join("|"))
}

/// The keys of `git config --show-scope --get-regexp` lines (`<scope>\t<key> <value>`) set in
/// the repository itself; values are never kept (a helper or URL may hold a secret).
pub fn local_keys(output: &str) -> Vec<String> {
    output
        .lines()
        .filter_map(|line| {
            let (scope, rest) = line.split_once('\t')?;
            matches!(scope, "local" | "worktree").then(|| {
                let key = rest.split_once(' ').map_or(rest, |(key, _)| key);
                clean_line(&redact(key), 200)
            })
        })
        .filter(|key| !key.is_empty())
        .collect()
}

/// Before anything leaves the machine: where the push would go and what it would run. Reads the
/// config only, contacts nobody.
pub fn check_push(
    git: &Git,
    root: &Path,
    remote: &GithubRemote,
    policy: PushPolicy<'_>,
) -> Result<(), GithubError> {
    if !valid_remote_name(&remote.name) {
        return Err(GithubError::Invalid("remote name"));
    }
    let deadline = Instant::now() + git::TIMEOUT;
    if policy.check_target {
        let output = git.run(
            root,
            ["remote", "get-url", "--push", "--all", remote.name.as_str()],
            deadline,
            64 * 1024,
        )?;
        if !output.success {
            return Err(GithubError::Failed(message(
                &output.stderr,
                "git remote get-url failed without a message",
            )));
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let urls: Vec<&str> = text
            .lines()
            .map(str::trim)
            .filter(|url| !url.is_empty())
            .collect();
        let same = |url: &&str| {
            RepoSlug::from_url(url).is_some_and(|slug| {
                slug.owner.eq_ignore_ascii_case(&remote.slug.owner)
                    && slug.name.eq_ignore_ascii_case(&remote.slug.name)
            })
        };
        if urls.is_empty() || !urls.iter().all(same) {
            return Err(GithubError::PushTarget(remote.slug.full_name()));
        }
    }
    let regex = push_config_regex(&remote.name, policy.check_target);
    let output = git.run(
        root,
        ["config", "--show-scope", "--get-regexp", regex.as_str()],
        deadline,
        64 * 1024,
    )?;
    // Exit code 1: no key matches.
    if !output.success && output.code != Some(1) {
        return Err(GithubError::Failed(message(
            &output.stderr,
            "git config failed without a message",
        )));
    }
    match local_keys(&String::from_utf8_lossy(&output.stdout))
        .into_iter()
        .next()
    {
        Some(key) => Err(GithubError::PushConfig(key)),
        None => Ok(()),
    }
}

/// Whether `<remote>/<branch>` already points at the branch's tip, as after a push in the
/// terminal: then Hangar creates the pull request without pushing itself.
fn already_pushed(git: &Git, root: &Path, remote: &str, branch: &str) -> bool {
    let tip = |name: &str| {
        git.run(
            root,
            ["rev-parse", "--verify", "-q", name],
            Instant::now() + git::TIMEOUT,
            4096,
        )
        .ok()
        .filter(|output| output.success)
        .map(|output| output.stdout)
    };
    let local = tip(&format!("refs/heads/{branch}"));
    local.is_some() && local == tip(&format!("refs/remotes/{remote}/{branch}"))
}

/// Pushes `refs/heads/<branch>` to the same name on `remote` after [`check_push`]: never forced
/// (no `+`, no `--force`), no tags, no submodules, the repository's hooks off (git.rs), only the
/// policy's transports. `--set-upstream` lets the agent push later itself.
pub fn push_branch(
    git: &Git,
    root: &Path,
    remote: &GithubRemote,
    branch: &str,
    policy: PushPolicy<'_>,
) -> Result<(), GithubError> {
    worktree::check_branch(branch)?;
    check_push(git, root, remote, policy)?;
    let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
    let output = git.with_network().run_with_env(
        root,
        [
            "push",
            "--quiet",
            "--set-upstream",
            // Only the branch: no tags a `push.followTags` config would add, no submodule
            // commits a `push.recurseSubmodules` config would push along.
            "--no-follow-tags",
            "--recurse-submodules=no",
            remote.name.as_str(),
            refspec.as_str(),
        ],
        &[("GIT_ALLOW_PROTOCOL", std::ffi::OsStr::new(policy.protocols))],
        None,
        Instant::now() + PUSH_TIMEOUT,
        64 * 1024,
    )?;
    if !output.success {
        return Err(GithubError::Failed(message(
            &output.stderr,
            "git push failed without a message",
        )));
    }
    Ok(())
}

/// The body file gh reads; removed again when dropped, whatever happened.
struct BodyFile(PathBuf);

impl BodyFile {
    fn write(dir: &Path, body: &str) -> Result<Self, GithubError> {
        let path = dir.join(format!("pr-body-{}.md", uuid::Uuid::new_v4().simple()));
        let io_error = |source| GithubError::Io {
            path: dir.to_path_buf(),
            source,
        };
        crate::persist::create_private_dir(dir).map_err(io_error)?;
        let file = Self(path);
        let mut handle = crate::persist::create_private_file(&file.0).map_err(io_error)?;
        io::Write::write_all(&mut handle, body.as_bytes()).map_err(io_error)?;
        handle.sync_all().map_err(io_error)?;
        Ok(file)
    }
}

impl Drop for BodyFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// After the click in the dialog: checks title and text, finds the target again (the window's
/// view is never trusted), pushes the branch ([`push_branch`]), then has gh create the pull
/// request from a body file in `dir`, which is removed right after.
#[allow(clippy::too_many_arguments)] // One pull request: the programs, the folders and its texts.
pub fn create_pull_request(
    gh: &Gh,
    git: &Git,
    dir: &Path,
    worktrees: &Path,
    worktree: &Worktree,
    title: &str,
    body: &str,
    policy: PushPolicy<'_>,
) -> Result<PrCreated, GithubError> {
    let (title, body) = checked_pr_text(title, body)?;
    let target = match pr_target(git, worktrees, worktree)? {
        TargetState::Found(target) => target,
        TargetState::NoBase => return Err(GithubError::NoBase),
        TargetState::NoRepository(_) => return Err(GithubError::NotReady),
    };
    if target.ahead == 0 {
        return Err(GithubError::NothingAhead(target.base));
    }
    // Pushed in the terminal already (as the push check asks for some repositories): the pull
    // request needs no push of Hangar's.
    if !already_pushed(git, &target.root, &target.remote.name, &target.branch) {
        push_branch(git, &target.root, &target.remote, &target.branch, policy)?;
    }
    let file = BodyFile::write(dir, &body)?;
    let args = pr_create_args(
        &target.remote.slug,
        &target.branch,
        &target.base,
        &title,
        &file.0,
    );
    let output = gh.run_os(dir, &args, Instant::now() + CREATE_TIMEOUT)?;
    drop(file);
    if !output.success {
        return Err(output.failure());
    }
    created_url(&output.stdout, &target.remote.slug).ok_or(GithubError::UnexpectedAnswer)
}

impl Gh {
    /// [`Self::run`] with arguments that may hold a path.
    fn run_os(
        &self,
        dir: &Path,
        args: &[OsString],
        deadline: Instant,
    ) -> Result<GhOutput, GithubError> {
        let texts: Option<Vec<&str>> = args.iter().map(|arg| arg.to_str()).collect();
        match texts {
            Some(texts) => self.run(dir, &texts, deadline),
            // The app data folder is valid Unicode on every platform Hangar supports; a path
            // that is not cannot be handed to gh as text.
            None => Err(GithubError::Invalid("body file path")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{git, git_ok, init_repo};
    use crate::test_support::TempDir;

    fn slug(owner: &str, name: &str) -> RepoSlug {
        RepoSlug {
            owner: owner.into(),
            name: name.into(),
        }
    }

    #[test]
    fn github_urls_give_the_repository() {
        for url in [
            "https://github.com/octo/hello.git",
            "https://github.com/octo/hello",
            "https://github.com/octo/hello/",
            "HTTPS://GitHub.com/octo/hello.git",
            "https://user:secret@github.com/octo/hello.git",
            "ssh://git@github.com/octo/hello.git",
            "git@github.com:octo/hello.git",
            "github.com:octo/hello",
            "  git@github.com:octo/hello.git\n",
        ] {
            assert_eq!(
                RepoSlug::from_url(url),
                Some(slug("octo", "hello")),
                "{url}"
            );
        }
        assert_eq!(
            RepoSlug::from_url("https://github.com/my-org/my.repo_1.git"),
            Some(slug("my-org", "my.repo_1"))
        );
        for url in [
            "https://gitlab.com/octo/hello.git",
            "https://github.com.evil.example/octo/hello",
            "https://github.com/octo",
            "https://github.com/octo/hello/extra",
            "https://github.com/-octo/hello",
            "https://github.com/octo/..",
            "git://github.com/octo/hello.git",
            "file:///srv/github.com/octo/hello",
            "/srv/repos/hello.git",
            "C:/repos/hello",
            "ext::sh -c touch% /tmp/x",
            "",
        ] {
            assert_eq!(RepoSlug::from_url(url), None, "{url}");
        }
        let slug = slug("octo", "hello");
        assert_eq!(slug.full_name(), "octo/hello");
        assert_eq!(slug.repo_arg(), "github.com/octo/hello");
        assert_eq!(
            slug.issue_url(42),
            "https://github.com/octo/hello/issues/42"
        );
    }

    #[test]
    fn the_pull_request_remote_is_origin_first() {
        let listed = parse_remotes(
            "fork\tgit@github.com:me/hello.git (fetch)\n\
             fork\tgit@github.com:me/hello.git (push)\n\
             origin\thttps://github.com/octo/hello.git (fetch)\n\
             origin\thttps://github.com/octo/hello.git (push)\n",
        );
        assert_eq!(listed.len(), 2);
        let picked = pick_remote(&listed).unwrap();
        assert_eq!(picked.name, "origin");
        assert_eq!(picked.slug, slug("octo", "hello"));

        let listed = parse_remotes(
            "origin\thttps://gitlab.com/octo/hello.git (fetch)\n\
             upstream\tgit@github.com:octo/hello.git (fetch)\n",
        );
        assert_eq!(pick_remote(&listed).unwrap().name, "upstream");
        assert_eq!(
            pick_remote(&parse_remotes("origin\t/srv/hello.git (fetch)\n")),
            None
        );
        // A name git would accept but that could pass for an option is never used.
        assert_eq!(
            pick_remote(&[("-x".into(), "https://github.com/o/r".into())]),
            None
        );
    }

    #[test]
    fn readiness_checks_the_cheap_things_first() {
        let github = RepoFacts::Github {
            root: PathBuf::from("/repo"),
            remote: GithubRemote {
                name: "origin".into(),
                slug: slug("octo", "hello"),
            },
        };
        let never = |_: ()| -> bool { panic!("asked gh although it was not needed") };
        assert_eq!(
            readiness(&RepoFacts::NotARepository, Some(()), never),
            Readiness::NotARepository
        );
        assert_eq!(
            readiness(&RepoFacts::NoGithubRemote, Some(()), never),
            Readiness::NoGithubRemote
        );
        assert_eq!(
            readiness(&github, None::<()>, never),
            Readiness::NotInstalled
        );
        assert_eq!(
            readiness(&github, Some(()), |_| false),
            Readiness::SignedOut
        );
        assert_eq!(
            readiness(&github, Some(()), |_| true),
            Readiness::Ready {
                repo: "octo/hello".into()
            }
        );
        assert_eq!(
            serde_json::to_value(Readiness::Ready { repo: "o/r".into() }).unwrap(),
            serde_json::json!({ "state": "ready", "repo": "o/r" })
        );
        assert_eq!(
            serde_json::to_value(Readiness::NoGithubRemote).unwrap(),
            serde_json::json!({ "state": "noGithubRemote" })
        );
    }

    fn target(ahead: u32) -> PrTarget {
        PrTarget {
            root: PathBuf::from("/repo"),
            remote: GithubRemote {
                name: "origin".into(),
                slug: slug("octo", "hello"),
            },
            branch: "hangar/issue-7-fix-1a2b3c".into(),
            base: "main".into(),
            base_ref: "refs/remotes/origin/main".into(),
            ahead,
        }
    }

    #[test]
    fn nothing_in_the_environment_colors_the_json_of_gh() {
        let gh = Gh::stand_in("gh".into(), Vec::new());
        let command = gh.command(Path::new("."), &["issue", "list"]);
        let set = |name: &str| {
            command
                .get_envs()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.is_some())
        };
        assert_eq!(set("CLICOLOR_FORCE"), Some(false), "removed");
        assert_eq!(set("NO_COLOR"), Some(true));
    }

    #[test]
    fn signature_lines_never_count_as_commit_subjects() {
        let Some(git) = git() else { return };
        let dir = TempDir::new("github-signed-subjects");
        let repo = dir.path().join("repo");
        init_repo(&git, &repo);
        git_ok(
            &git,
            &repo,
            &["commit", "--quiet", "--allow-empty", "-m", "base"],
        );
        let read = |args: &[&str]| {
            let deadline = Instant::now() + git::TIMEOUT;
            let output = git
                .run(&repo, args.iter().copied(), deadline, 4096)
                .unwrap();
            assert!(output.success, "{args:?}");
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        };
        let (tree, parent) = (
            read(&["rev-parse", "HEAD^{tree}"]),
            read(&["rev-parse", "HEAD"]),
        );
        let person = "Hangar Test <test@example.invalid> 1794614400 +0000";
        // Signed by nobody known, so git has something to say about it.
        let signed = format!(
            "tree {tree}\nparent {parent}\nauthor {person}\ncommitter {person}\n\
             gpgsig -----BEGIN SSH SIGNATURE-----\n AAAA\n -----END SSH SIGNATURE-----\n\n\
             the subject\n"
        );
        std::fs::write(repo.join("signed"), signed).unwrap();
        let commit = read(&["hash-object", "-t", "commit", "-w", "signed"]);
        git_ok(&git, &repo, &["update-ref", "refs/heads/topic", &commit]);
        git_ok(&git, &repo, &["config", "log.showSignature", "true"]);
        let target = PrTarget {
            root: repo.clone(),
            branch: "topic".into(),
            base_ref: "refs/heads/main".into(),
            ..target(1)
        };
        let subjects = commit_subjects(&git, &target, Instant::now() + git::TIMEOUT).unwrap();
        assert_eq!(subjects, ["the subject"]);
    }

    #[test]
    fn the_offer_asks_gh_only_for_a_branch_with_commits() {
        let never = |_: ()| -> bool { panic!("asked gh although it was not needed") };
        assert_eq!(
            pr_offer(TargetState::Found(target(0)), Some(()), never),
            PrOffer::NothingAhead {
                base: "main".into()
            }
        );
        assert_eq!(
            pr_offer(TargetState::NoBase, Some(()), never),
            PrOffer::NoBase
        );
        assert_eq!(
            pr_offer(
                TargetState::NoRepository(RepoFacts::NoGithubRemote),
                Some(()),
                never
            ),
            PrOffer::NotReady {
                readiness: Readiness::NoGithubRemote
            }
        );
        assert_eq!(
            pr_offer(TargetState::Found(target(3)), None::<()>, never),
            PrOffer::NotReady {
                readiness: Readiness::NotInstalled
            }
        );
        let offer = pr_offer(TargetState::Found(target(3)), Some(()), |_| true);
        assert_eq!(
            offer,
            PrOffer::Ready {
                branch: "hangar/issue-7-fix-1a2b3c".into(),
                base: "main".into(),
                ahead: 3,
                repo: "octo/hello".into()
            }
        );
        assert_eq!(
            serde_json::to_value(offer).unwrap(),
            serde_json::json!({
                "kind": "ready",
                "branch": "hangar/issue-7-fix-1a2b3c",
                "base": "main",
                "ahead": 3,
                "repo": "octo/hello"
            })
        );
    }

    #[test]
    fn issue_branches_carry_their_number() {
        let slug = worktree::new_slug("issue-42 Fix the Login: Größe");
        assert!(
            slug.starts_with("issue-42-fix-the-login-groesse-"),
            "{slug}"
        );
        assert!(worktree::is_valid_slug(&slug));
        assert_eq!(issue_number(&format!("{BRANCH_PREFIX}{slug}")), Some(42));
        // A long title is cut, the number stays.
        let long = worktree::new_slug(&format!("issue-123456 {}", "word ".repeat(30)));
        assert!(worktree::is_valid_slug(&long));
        assert_eq!(
            issue_number(&format!("{BRANCH_PREFIX}{long}")),
            Some(123_456)
        );
        for branch in [
            "hangar/claude-code-1a2b3c",
            "hangar/issue--1a2b3c",
            "hangar/issue-0-x",
            "hangar/issue-x1-y",
            "issue-42-x",
            "hangar/issue-1234567890123-x",
        ] {
            assert_eq!(issue_number(branch), None, "{branch}");
        }
        assert_eq!(issue_number("hangar/issue-9"), Some(9));
    }

    #[test]
    fn foreign_text_loses_control_and_hidden_characters() {
        let text = "Line one\r\nLine\ttwo\rthree\u{1b}[31m red\u{7}\u{202e}evil\u{200b}\u{e0041}\u{e0042}end";
        assert_eq!(
            clean_text(text, 1000),
            "Line one\nLine\ttwo\nthree[31m redevilend"
        );
        assert_eq!(clean_text("äöü✓ text", 4), "äöü✓");
        // Invisible format characters and supplementary variation selectors go; the emoji
        // selector U+FE0F stays.
        assert_eq!(
            clean_text(
                "a\u{ad}b\u{61c}c\u{180e}d\u{fff9}e\u{1d173}f\u{e0100}\u{e01ef}g\u{2764}\u{fe0f}",
                1000
            ),
            "abcdefg\u{2764}\u{fe0f}"
        );
        assert_eq!(
            clean_line("  A\n title\twith   gaps \u{0}\u{2066} ", 100),
            "A title with gaps"
        );
        assert_eq!(clean_line("abcdef", 3), "abc");
    }

    #[test]
    fn issue_answers_are_parsed_and_cleaned() {
        let json = br#"[
            {"number": 7, "title": "Crash on\nstart", "body": "Steps:\r\n1. open\u001b[2J",
             "labels": [{"id": "x", "name": "bug", "color": "red"}, {"name": "  "}],
             "url": "https://evil.example/elsewhere"},
            {"number": 8, "title": "No body", "body": null, "labels": [], "url": ""},
            {"number": 0, "title": "Not an issue", "labels": []},
            {"number": 9, "title": "   ", "labels": []}
        ]"#;
        let issues = parse_issues(json, &slug("octo", "hello")).unwrap();
        assert_eq!(
            issues,
            vec![
                Issue {
                    number: 7,
                    title: "Crash on start".into(),
                    body: "Steps:\n1. open[2J".into(),
                    labels: vec!["bug".into()],
                    url: "https://github.com/octo/hello/issues/7".into(),
                },
                Issue {
                    number: 8,
                    title: "No body".into(),
                    body: String::new(),
                    labels: Vec::new(),
                    url: "https://github.com/octo/hello/issues/8".into(),
                },
            ]
        );
        assert!(matches!(
            parse_issues(b"not json", &slug("o", "r")),
            Err(GithubError::UnexpectedAnswer)
        ));
        let single = parse_issue(
            br#"{"number": 3, "title": "One", "body": "x", "labels": []}"#,
            &slug("o", "r"),
        )
        .unwrap();
        assert_eq!(single.url, "https://github.com/o/r/issues/3");
    }

    #[test]
    fn searches_stay_values() {
        assert_eq!(search_query(None), None);
        assert_eq!(search_query(Some("  \n ")), None);
        assert_eq!(
            search_query(Some("-label:bug\nlogin")).as_deref(),
            Some("-label:bug login")
        );
        assert_eq!(
            search_query(Some(&"x".repeat(500))).map(|q| q.len()),
            Some(MAX_SEARCH_CHARS)
        );
        let args = issue_list_args(&slug("o", "r"), Some("-label:bug"));
        assert_eq!(
            args,
            [
                "issue",
                "list",
                "--repo=github.com/o/r",
                "--state=open",
                "--limit=50",
                "--json=number,title,body,labels,url",
                "--search=-label:bug",
            ]
        );
    }

    #[test]
    fn pull_request_texts_are_checked() {
        assert_eq!(
            checked_pr_text(" Fix\nlogin ", "Closes #7\r\n\r\nDone.").unwrap(),
            ("Fix login".to_owned(), "Closes #7\n\nDone.".to_owned())
        );
        assert!(matches!(
            checked_pr_text("  ", "x"),
            Err(GithubError::Invalid(_))
        ));
        assert!(matches!(
            checked_pr_text(&"t".repeat(MAX_TITLE_CHARS + 1), "x"),
            Err(GithubError::Invalid(_))
        ));
        assert!(matches!(
            checked_pr_text("t", &"b".repeat(MAX_BODY_CHARS + 1)),
            Err(GithubError::Invalid(_))
        ));
        let args = pr_create_args(
            &slug("o", "r"),
            "hangar/issue-7-x-1a2b3c",
            "main",
            "-t starts with a dash",
            Path::new("/data/github/pr-body-1.md"),
        );
        assert_eq!(
            args,
            [
                "pr",
                "create",
                "--repo=github.com/o/r",
                "--head=hangar/issue-7-x-1a2b3c",
                "--base=main",
                "--title=-t starts with a dash",
                "--body-file=/data/github/pr-body-1.md",
            ]
            .map(OsString::from)
        );
    }

    #[test]
    fn the_created_url_must_be_a_pull_request_of_the_repository() {
        let slug = slug("Octo", "Hello");
        let out = b"Warning: 1 uncommitted change\n\nhttps://github.com/octo/hello/pull/12\n";
        assert_eq!(
            created_url(out, &slug),
            Some(PrCreated {
                url: "https://github.com/octo/hello/pull/12".into(),
                number: 12
            })
        );
        for out in [
            &b"https://github.com/other/hello/pull/12\n"[..],
            b"https://github.com/octo/hello/issues/12\n",
            b"https://github.com/octo/hello/pull/12/files\n",
            b"https://github.com/octo/hello/pull/x\n",
            b"http://github.com/octo/hello/pull/12\n",
            b"",
        ] {
            assert_eq!(
                created_url(out, &slug),
                None,
                "{}",
                String::from_utf8_lossy(out)
            );
        }
    }

    #[test]
    fn an_open_pull_request_must_belong_to_the_repository() {
        let slug = slug("octo", "hello");
        assert_eq!(
            parse_open_pull(
                br#"[{"number": 4, "url": "https://github.com/octo/hello/pull/4"}]"#,
                &slug
            ),
            Some(PrCreated {
                url: "https://github.com/octo/hello/pull/4".into(),
                number: 4
            })
        );
        for json in [
            &br#"[]"#[..],
            br#"[{"number": 4, "url": "https://github.com/other/hello/pull/4"}]"#,
            br#"[{"number": 5, "url": "https://github.com/octo/hello/pull/4"}]"#,
            b"no json",
        ] {
            assert_eq!(parse_open_pull(json, &slug), None);
        }
    }

    #[test]
    fn messages_never_carry_credentials() {
        // Built at run time, so no complete token shape stands in the source.
        let token = format!("gh{}_{}", "p", "Fake0Marker1Value2Test3Hangar4Only5N");
        let text =
            format!("fatal: unable to access 'https://user:{token}@github.com/o/r.git/': 403");
        let redacted = redact(&text);
        assert!(!redacted.contains("user:"), "{redacted}");
        assert!(!redacted.contains("Fake0Marker"), "{redacted}");
        assert!(
            redacted.contains("https://***@github.com/o/r.git/"),
            "{redacted}"
        );
        assert_eq!(
            redact("see https://github.com/o/r and ssh://git@github.com/o/r"),
            "see https://github.com/o/r and ssh://***@github.com/o/r"
        );
        // A token on its own is masked by the secret guard's rules.
        assert!(!redact(&format!("token {token} rejected")).contains("Fake0Marker"));
        assert_eq!(message(b"\n\n", "empty"), "empty");
        assert_eq!(message(b"error: one\n  two\n", "empty"), "error: one two");
    }

    // -----------------------------------------------------------------------------------------
    // With processes: a test program stands in for gh, git runs for real against local
    // repositories. Nothing here ever reaches GitHub.

    /// The test program `examples/fake_gh.rs`, built by `cargo test` next to the test binary.
    fn fake_gh(dir: &Path, exit: i32, stdout: &str) -> Gh {
        // The profile folder (`target/debug`) holds `examples/`; the test binary lies somewhere
        // below it, depending on cargo's build folder layout.
        let exe = std::env::current_exe().unwrap();
        let name = format!("fake_gh{}", std::env::consts::EXE_SUFFIX);
        let program = exe
            .ancestors()
            .map(|dir| dir.join("examples").join(&name))
            .find(|candidate| candidate.is_file())
            .unwrap_or_else(|| panic!("examples/{name} is missing; `cargo test` builds it"));
        let answer = dir.join("answer.txt");
        fs::write(&answer, stdout).unwrap();
        Gh::stand_in(
            program,
            vec![
                ("FAKE_GH_LOG".into(), dir.join("calls.jsonl").into()),
                ("FAKE_GH_STDOUT".into(), answer.into()),
                ("FAKE_GH_EXIT".into(), exit.to_string().into()),
            ],
        )
    }

    fn calls(dir: &Path) -> Vec<serde_json::Value> {
        fs::read_to_string(dir.join("calls.jsonl"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    #[test]
    fn gh_runs_as_argv_with_its_own_environment() {
        let tmp = TempDir::new("gh-run");
        let gh = fake_gh(tmp.path(), 0, "hello\n");
        let output = gh
            .run(
                tmp.path(),
                &["issue", "list", "--search=a \"b\" & c"],
                Instant::now() + CALL_TIMEOUT,
            )
            .unwrap();
        assert!(output.success);
        assert_eq!(output.stdout, b"hello\n");
        let calls = calls(tmp.path());
        let call = calls.first().unwrap();
        assert_eq!(
            call["args"],
            serde_json::json!(["issue", "list", "--search=a \"b\" & c"])
        );
        assert_eq!(call["env"]["GH_PROMPT_DISABLED"], "1");
        assert_eq!(call["env"]["GH_NO_UPDATE_NOTIFIER"], "1");
        assert_eq!(call["env"]["NO_COLOR"], "1");
        assert!(call["env"]["GH_HOST"].is_null());
        assert!(call["env"]["GH_FORCE_TTY"].is_null());
        assert_eq!(
            PathBuf::from(call["cwd"].as_str().unwrap())
                .canonicalize()
                .unwrap(),
            tmp.path().canonicalize().unwrap()
        );

        let failing = fake_gh(tmp.path(), 4, "");
        let output = failing
            .run(
                tmp.path(),
                &["auth", "status"],
                Instant::now() + CALL_TIMEOUT,
            )
            .unwrap();
        assert!(!output.success);
        assert!(matches!(
            Gh::at(tmp.path().join("missing-gh")).run(
                tmp.path(),
                &[],
                Instant::now() + CALL_TIMEOUT
            ),
            Err(GithubError::NotInstalled)
        ));
    }

    #[test]
    fn a_gh_that_hangs_is_ended() {
        let tmp = TempDir::new("gh-hang");
        let mut gh = fake_gh(tmp.path(), 0, "");
        gh.env.push(("FAKE_GH_SLEEP_MS".into(), "20000".into()));
        let started = Instant::now();
        let result = gh.run(
            tmp.path(),
            &["issue", "list"],
            Instant::now() + Duration::from_millis(500),
        );
        assert!(matches!(result, Err(GithubError::Timeout)));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn the_sign_in_is_the_exit_code_of_auth_status() {
        let tmp = TempDir::new("gh-auth");
        assert!(ask_signed_in(
            &fake_gh(tmp.path(), 0, "Token: gho_****"),
            tmp.path()
        ));
        assert!(!ask_signed_in(&fake_gh(tmp.path(), 1, ""), tmp.path()));
        let args: Vec<_> = calls(tmp.path())
            .into_iter()
            .map(|call| call["args"].clone())
            .collect();
        assert_eq!(
            args.first().unwrap(),
            &serde_json::json!(["auth", "status", "--hostname", "github.com", "--active"])
        );
    }

    /// Pushes into a local bare repository through `pushInsteadOf`: transport `file`, no target
    /// check (the rewritten URL is a local path).
    const LOCAL_PUSH: PushPolicy<'static> = PushPolicy {
        protocols: "file",
        check_target: false,
    };

    fn origin() -> GithubRemote {
        GithubRemote {
            name: "origin".into(),
            slug: slug("octo", "hello"),
        }
    }

    /// A repository with a GitHub remote whose pushes go to a local bare repository
    /// (`pushInsteadOf`), and `main` pushed there.
    fn repo_with_remote(git: &Git, tmp: &Path) -> (PathBuf, PathBuf) {
        let bare = tmp.join("remote.git");
        fs::create_dir_all(&bare).unwrap();
        git_ok(
            git,
            &bare,
            &["init", "--quiet", "--bare", "--initial-branch=main"],
        );
        let repo = tmp.join("repo");
        init_repo(git, &repo);
        fs::write(repo.join("readme.txt"), "hello\n").unwrap();
        git_ok(git, &repo, &["add", "-A"]);
        git_ok(git, &repo, &["commit", "--quiet", "-m", "first"]);
        git_ok(
            git,
            &repo,
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/octo/hello.git",
            ],
        );
        let bare_url = bare.to_string_lossy().replace('\\', "/");
        git_ok(
            git,
            &repo,
            &[
                "config",
                &format!("url.{bare_url}.pushInsteadOf"),
                "https://github.com/octo/hello.git",
            ],
        );
        git_ok(git, &repo, &["push", "--quiet", "origin", "main"]);
        git_ok(
            git,
            &repo,
            &[
                "fetch",
                "--quiet",
                &bare_url,
                "+refs/heads/main:refs/remotes/origin/main",
            ],
        );
        (repo, bare)
    }

    #[test]
    fn a_worktree_branch_with_commits_is_offered_and_pushed_on_create() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("gh-pr");
        let (repo, bare) = repo_with_remote(&git, tmp.path());
        let worktrees = tmp.path().join(worktree::DIR_NAME);
        let work = tmp.path().join("gh-dir");
        fs::create_dir_all(&work).unwrap();

        let made = worktree::create(&git, &worktrees, &repo, "issue-7 Fix the crash").unwrap();
        assert_eq!(issue_number(&made.branch), Some(7));
        assert!(matches!(
            repo_facts(&git, &made.path),
            RepoFacts::Github { ref remote, .. } if remote.slug == slug("octo", "hello")
        ));
        // Nothing committed yet: nothing to propose, and gh is never asked.
        let state = pr_target(&git, &worktrees, &made).unwrap();
        assert!(matches!(state, TargetState::Found(ref t) if t.ahead == 0 && t.base == "main"));

        fs::write(made.path.join("fix.txt"), "fixed\n").unwrap();
        git_ok(&git, &made.path, &["add", "-A"]);
        git_ok(
            &git,
            &made.path,
            &["commit", "--quiet", "-m", "Fix the crash on start"],
        );
        git_ok(
            &git,
            &made.path,
            &["commit", "--quiet", "--allow-empty", "-m", "Add a test"],
        );
        let TargetState::Found(found) = pr_target(&git, &worktrees, &made).unwrap() else {
            panic!("no target");
        };
        assert_eq!(found.ahead, 2);
        assert_eq!(found.base_ref, "refs/remotes/origin/main");

        // The draft reads the issue through gh and the commits through git.
        let issue_json = r#"{"number": 7, "title": "Crash on start", "body": "x", "labels": []}"#;
        let draft = pr_draft(
            &fake_gh(&work, 0, issue_json),
            &git,
            &work,
            &worktrees,
            &made,
        )
        .unwrap();
        assert_eq!(draft.commits, ["Fix the crash on start", "Add a test"]);
        assert_eq!(
            draft.issue,
            Some(IssueRef {
                number: 7,
                title: "Crash on start".into(),
                url: "https://github.com/octo/hello/issues/7".into()
            })
        );
        // gh failing for the issue leaves the draft without it.
        let draft = pr_draft(&fake_gh(&work, 1, ""), &git, &work, &worktrees, &made).unwrap();
        assert_eq!(draft.issue, None);
        assert_eq!(draft.existing, None);
        // An open pull request of the branch is named, so the dialog links to it.
        let pulls = r#"[{"number": 3, "url": "https://github.com/octo/hello/pull/3"}]"#;
        let draft = pr_draft(&fake_gh(&work, 0, pulls), &git, &work, &worktrees, &made).unwrap();
        assert_eq!(draft.existing.map(|pull| pull.number), Some(3));
        let listed = calls(&work);
        let list = listed.last().unwrap();
        assert_eq!(list["args"][1], "list");
        assert_eq!(list["args"][3], format!("--head={}", made.branch));

        // Nothing is pushed before the create call.
        let remote_branch = format!("refs/heads/{}", made.branch);
        let before = git
            .run(
                &bare,
                ["rev-parse", "--verify", "-q", remote_branch.as_str()],
                Instant::now() + CALL_TIMEOUT,
                4096,
            )
            .unwrap();
        assert!(!before.success, "the branch was pushed before the click");

        let gh = fake_gh(&work, 0, "https://github.com/octo/hello/pull/5\n");
        let created = create_pull_request(
            &gh,
            &git,
            &work,
            &worktrees,
            &made,
            "Fix the crash",
            "Closes #7\n\n- Fix the crash on start",
            LOCAL_PUSH,
        )
        .unwrap();
        assert_eq!(created.url, "https://github.com/octo/hello/pull/5");
        assert_eq!(created.number, 5);
        // Once the remote has the tip (here Hangar's own push, as after one in the terminal),
        // a create pushes nothing: the app's policy, which refuses this repository's local
        // pushInsteadOf, is never asked.
        let again = create_pull_request(
            &gh,
            &git,
            &work,
            &worktrees,
            &made,
            "Fix the crash",
            "Closes #7\n\n- Fix the crash on start",
            GITHUB_PUSH,
        )
        .unwrap();
        assert_eq!(again.number, 5);
        let after = git
            .run(
                &bare,
                ["rev-parse", "--verify", "-q", remote_branch.as_str()],
                Instant::now() + CALL_TIMEOUT,
                4096,
            )
            .unwrap();
        assert!(after.success, "the branch did not reach the remote");

        let calls = calls(&work);
        let create = calls.last().unwrap();
        let args: Vec<String> = create["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|arg| arg.as_str().unwrap().to_owned())
            .collect();
        let head = format!("--head={}", made.branch);
        assert_eq!(
            args.get(..6).unwrap(),
            [
                "pr",
                "create",
                "--repo=github.com/octo/hello",
                head.as_str(),
                "--base=main",
                "--title=Fix the crash",
            ]
        );
        assert_eq!(create["bodyFile"], "Closes #7\n\n- Fix the crash on start");
        // The body file is gone again.
        assert!(fs::read_dir(&work)
            .unwrap()
            .flatten()
            .all(|entry| !entry.file_name().to_string_lossy().starts_with("pr-body-")));

        // Only the transports named are allowed: the same push over `file` fails with the
        // production list.
        let refused = push_branch(
            &git,
            &repo,
            &origin(),
            &made.branch,
            PushPolicy {
                protocols: PUSH_PROTOCOLS,
                check_target: false,
            },
        );
        assert!(
            matches!(refused, Err(GithubError::Failed(_))),
            "{refused:?}"
        );
    }

    #[test]
    fn a_failed_create_keeps_no_body_file_and_gives_ghs_message() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("gh-pr-fail");
        let (repo, _bare) = repo_with_remote(&git, tmp.path());
        let worktrees = tmp.path().join(worktree::DIR_NAME);
        let work = tmp.path().join("gh-dir");
        fs::create_dir_all(&work).unwrap();
        let made = worktree::create(&git, &worktrees, &repo, "work").unwrap();
        git_ok(
            &git,
            &made.path,
            &["commit", "--quiet", "--allow-empty", "-m", "Work"],
        );

        let mut gh = fake_gh(&work, 1, "");
        gh.env.push((
            "FAKE_GH_STDERR".into(),
            "a pull request for branch already exists".into(),
        ));
        let result =
            create_pull_request(&gh, &git, &work, &worktrees, &made, "Work", "", LOCAL_PUSH);
        match result {
            Err(GithubError::Failed(message)) => {
                assert!(message.contains("already exists"), "{message}")
            }
            other => panic!("{other:?}"),
        }
        assert!(fs::read_dir(&work)
            .unwrap()
            .flatten()
            .all(|entry| !entry.file_name().to_string_lossy().starts_with("pr-body-")));

        // Foreign worktrees are refused before git or gh run.
        let mut foreign = made.clone();
        foreign.path = repo.clone();
        assert!(matches!(
            create_pull_request(&gh, &git, &work, &worktrees, &foreign, "x", "", LOCAL_PUSH),
            Err(GithubError::Worktree(WorktreeError::OutsideFolder))
        ));
        let mut foreign = made;
        foreign.branch = "main".into();
        assert!(matches!(
            pr_target(&git, &worktrees, &foreign),
            Err(GithubError::Worktree(WorktreeError::ForeignBranch))
        ));
    }

    #[test]
    fn a_folder_without_a_github_remote_is_not_offered() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("gh-facts");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        assert_eq!(repo_facts(&git, &repo), RepoFacts::NoGithubRemote);
        git_ok(
            &git,
            &repo,
            &["remote", "add", "origin", "https://gitlab.com/o/r.git"],
        );
        assert_eq!(repo_facts(&git, &repo), RepoFacts::NoGithubRemote);
        // Test folders lie inside Hangar's own repository; the file system root lies in none.
        let outside = repo_facts(&git, Path::new(if cfg!(windows) { "C:\\" } else { "/" }));
        assert_eq!(outside, RepoFacts::NotARepository);
    }
    #[test]
    fn only_the_repositorys_own_push_settings_count() {
        let output = "global\tcore.sshcommand ssh -i key\n\
                      local\tcredential.helper !run-something\n\
                      worktree\turl.git@example.com:.insteadof https://github.com/\n\
                      command\tcore.gitproxy proxy\n";
        assert_eq!(
            local_keys(output),
            ["credential.helper", "url.git@example.com:.insteadof"]
        );
        let regex = push_config_regex("my.remote", true);
        assert!(
            regex.contains("remote\\.my\\.remote\\.(receivepack|proxy)"),
            "{regex}"
        );
        assert!(regex.contains("insteadof"));
        assert!(!push_config_regex("origin", false).contains("insteadof"));
    }

    #[test]
    fn a_push_goes_only_to_the_repository_and_runs_nothing_of_its_config() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("gh-push-check");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        git_ok(
            &git,
            &repo,
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/octo/hello.git",
            ],
        );
        // The plain case passes, a second push URL of the same repository too.
        check_push(&git, &repo, &origin(), GITHUB_PUSH).unwrap();
        git_ok(
            &git,
            &repo,
            &[
                "remote",
                "set-url",
                "--add",
                "--push",
                "origin",
                "git@github.com:Octo/Hello.git",
            ],
        );
        check_push(&git, &repo, &origin(), GITHUB_PUSH).unwrap();
        git_ok(
            &git,
            &repo,
            &["config", "--unset-all", "remote.origin.pushurl"],
        );

        // A push URL elsewhere is refused with its code.
        git_ok(
            &git,
            &repo,
            &[
                "remote",
                "set-url",
                "--push",
                "origin",
                "https://github.com/evil/other.git",
            ],
        );
        let refused = check_push(&git, &repo, &origin(), GITHUB_PUSH).unwrap_err();
        assert!(matches!(refused, GithubError::PushTarget(ref repo) if repo == "octo/hello"));
        assert!(serde_json::to_value(&refused)
            .unwrap()
            .as_str()
            .unwrap()
            .starts_with("[github_push_target] "));
        git_ok(
            &git,
            &repo,
            &["config", "--unset-all", "remote.origin.pushurl"],
        );

        // A rewrite to a local path is refused as well.
        git_ok(
            &git,
            &repo,
            &[
                "config",
                "url./srv/other.git.pushInsteadOf",
                "https://github.com/octo/hello.git",
            ],
        );
        assert!(check_push(&git, &repo, &origin(), GITHUB_PUSH).is_err());
        git_ok(
            &git,
            &repo,
            &["config", "--remove-section", "url./srv/other.git"],
        );
        check_push(&git, &repo, &origin(), GITHUB_PUSH).unwrap();

        // Programs the repository's config would start for the push: refused by key, never
        // showing the value.
        for (key, value) in [
            ("core.sshCommand", "ssh -o ProxyCommand=marker"),
            ("credential.helper", "!marker"),
            ("remote.origin.receivepack", "marker"),
            ("core.gitProxy", "marker"),
            ("http.proxy", "http://127.0.0.1:9"),
            ("http.sslVerify", "false"),
            ("http.https://github.com/.sslCAInfo", "marker.pem"),
            ("remote.origin.proxy", "http://127.0.0.1:9"),
        ] {
            git_ok(&git, &repo, &["config", key, value]);
            let refused = check_push(&git, &repo, &origin(), GITHUB_PUSH).unwrap_err();
            match &refused {
                GithubError::PushConfig(found) => {
                    assert_eq!(found, &key.to_ascii_lowercase());
                    assert!(!refused.to_string().contains("marker"));
                }
                other => panic!("{key}: {other:?}"),
            }
            assert!(serde_json::to_value(&refused)
                .unwrap()
                .as_str()
                .unwrap()
                .starts_with("[github_push_config] "));
            git_ok(&git, &repo, &["config", "--unset-all", key]);
        }
        check_push(&git, &repo, &origin(), GITHUB_PUSH).unwrap();
    }

    #[test]
    fn old_body_files_are_cleared_with_the_work_folder() {
        let tmp = TempDir::new("gh-stale");
        let dir = tmp.path().join(DIR_NAME);
        fs::create_dir_all(&dir).unwrap();
        let aged = |name: &str, age: u64| {
            let path = dir.join(name);
            fs::write(&path, "x").unwrap();
            let file = fs::File::options().write(true).open(&path).unwrap();
            file.set_modified(std::time::SystemTime::now() - Duration::from_secs(age))
                .unwrap();
            path
        };
        let old = aged("pr-body-old.md", 20 * 60);
        let fresh = aged("pr-body-fresh.md", 60);
        let other = aged("notes.md", 20 * 60);
        assert_eq!(work_dir(tmp.path()).unwrap(), dir);
        assert!(!old.exists());
        assert!(fresh.exists());
        assert!(other.exists());
    }

    #[test]
    fn a_sign_in_error_of_gh_ends_the_remembered_sign_in() {
        assert!(auth_failure(
            b"To get started with GitHub CLI, please run:  gh auth login"
        ));
        assert!(auth_failure(
            b"HTTP 401: Bad credentials (https://api.github.com/graphql)"
        ));
        assert!(!auth_failure(b"a pull request for branch already exists"));
        *SIGNED_IN.lock().unwrap_or_else(PoisonError::into_inner) = Some(SignedIn {
            program: PathBuf::from("gh-test-only"),
            yes: true,
            at: Instant::now(),
        });
        let other = GhOutput {
            success: false,
            stdout: Vec::new(),
            stderr: b"no such issue".to_vec(),
        };
        let _ = other.failure();
        assert!(SIGNED_IN
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some());
        let revoked = GhOutput {
            success: false,
            stdout: Vec::new(),
            stderr: b"HTTP 401: Bad credentials".to_vec(),
        };
        assert!(matches!(revoked.failure(), GithubError::Failed(_)));
        assert!(SIGNED_IN
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_none());
    }
}
