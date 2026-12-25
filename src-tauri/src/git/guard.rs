//! What a repository's own config names, read before git runs there.
//!
//! git follows `include.path` and every `includeIf.<condition>.path` while it reads the
//! repository's config, and it opens further paths the config names (`core.excludesFile`,
//! `core.attributesFile`, `core.worktree`, `mailmap.file`, `diff.orderFile`) and the object
//! folders listed in `objects/info/alternates`, and it opens the linked worktree folders that
//! `worktrees/<id>/gitdir` names. A cloned or copied repository controls all of them. On
//! Windows a path on a network share makes git hand the user's credentials to that host, and an
//! included file can name filter drivers and hooks that a condition only switches on later (an
//! `onbranch:` include matches once a worktree checks out another branch).
//!
//! Before any git call, this module reads every config file of the repository (and of every
//! repository git could find above the folder) without includes, follows each include target
//! itself whatever its condition, and refuses a path on another share or device. The filter
//! drivers and hook names found are the union over all those files, so they can be switched off
//! even where git would only read them under a condition. The files are parsed by git itself
//! (`git config --file <f> --no-includes`), started in a folder outside every repository, so the
//! parser is git's and the repository is never opened with includes. Results are cached per git
//! folder and checked against the size and modification time of every file read.
//!
//! Every git folder git could find is taken, also a folder git only accepts through its own
//! `is_git_directory` test (HEAD, then `objects` and `refs` in the folder `commondir` names), and
//! a `.git` file or `commondir` git would read but this cannot (too large, unreadable, a folder)
//! refuses the call instead of being skipped. Each file is looked up by a walk from the root that
//! follows only links to local drives ([`crate::no_links`]), so a folder in the middle of a path
//! linked to a share is refused before anything passes it.
//!
//! The check and the git call that follows are two steps: a config file rewritten in between,
//! or rewritten within the timestamp resolution with the same size, is read by git unchecked.
//! The cache compares only each file's own entry (and its target, when it is a link), so a folder
//! on the way to it that is replaced by a link afterwards is not noticed until the file itself
//! changes. Doing either needs write access to the repository's git folder, which already allows
//! far more.

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Instant, SystemTime};

use super::{
    gitdir_allowed, gitdir_target, is_remote, path_key, pointer_text, Git, GitError,
    MAX_POINTER_BYTES,
};
use crate::persist::read_limited;

/// The keys read from each file: includes, filter drivers, hooks named in the config, and paths
/// git opens on its own. Section and key names come lower case from git, subsections as written.
const GUARD_KEYS: &str = r"^(include\.path|includeif\..+\.path|filter\..+\.(clean|smudge|process)|hook\..+\.command|core\.(excludesfile|attributesfile|worktree)|mailmap\.file|diff\.orderfile|commit\.template)$";
/// git's own limit for nested includes.
const MAX_INCLUDE_DEPTH: usize = 10;
/// git's own limit for nested alternates: files at depth 0 to 5 are read (`link_alt_odb_entries`
/// returns above 5).
const MAX_ALTERNATES_DEPTH: usize = 5;
/// Alternate object folders per repository, over all levels; a repository with more is refused.
const MAX_ALTERNATES: usize = 256;
/// Linked worktree entries in a common git folder; a repository with more is refused.
const MAX_WORKTREES: usize = 256;
/// Config files per repository; a repository with more is refused.
const MAX_FILES: usize = 64;
const MAX_SMALL_FILE: usize = 64 * 1024;
const MAX_CONFIG_OUTPUT: usize = 1 << 20;
const CACHE_ENTRIES: usize = 256;
const MAX_LINK_HOPS: usize = 8;

/// Filter drivers and hook names configured in the repository's own config files and everything
/// they include, conditions ignored.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RepoConfig {
    pub filters: BTreeSet<String>,
    pub hooks: BTreeSet<String>,
}

impl RepoConfig {
    fn merge(&mut self, other: &RepoConfig) {
        self.filters.extend(other.filters.iter().cloned());
        self.hooks.extend(other.hooks.iter().cloned());
    }
}

/// Why git does not run; kept in the cache, so it must be cloneable (GitError is not).
#[derive(Debug, Clone, PartialEq, Eq)]
enum Refusal {
    Remote,
    Unsafe,
    Failed(String),
    /// Never cached: the next call tries again.
    Timeout,
}

impl From<Refusal> for GitError {
    fn from(refusal: Refusal) -> Self {
        match refusal {
            Refusal::Remote => GitError::RemoteGitDir,
            Refusal::Unsafe => GitError::UnsafeFilters,
            Refusal::Failed(message) => GitError::Failed(message),
            Refusal::Timeout => GitError::Timeout,
        }
    }
}

/// Size and modification time of a file, `None` while it does not exist.
type State = Option<(Option<SystemTime>, u64, bool)>;

/// The entry itself (a link is not followed) and, behind a link, the file it leads to. The
/// target is only looked at while the link is unchanged, so a link turned towards a share is
/// noticed before anything follows it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Stamp {
    path: PathBuf,
    entry: State,
    target: State,
}

fn state(meta: io::Result<fs::Metadata>) -> State {
    meta.ok().map(|meta| {
        (
            meta.modified().ok(),
            meta.len(),
            meta.file_type().is_symlink(),
        )
    })
}

fn stamp(path: &Path) -> Stamp {
    let entry = state(fs::symlink_metadata(path));
    let target = match entry {
        Some((_, _, true)) => state(fs::metadata(path)),
        _ => None,
    };
    Stamp {
        path: path.to_path_buf(),
        entry,
        target,
    }
}

fn fresh(old: &Stamp) -> bool {
    let entry = state(fs::symlink_metadata(&old.path));
    if entry != old.entry {
        return false;
    }
    match entry {
        Some((_, _, true)) => state(fs::metadata(&old.path)) == old.target,
        _ => true,
    }
}

/// A link (symbolic link, junction) at `path` must not lead to another share or device, also
/// through further links; the metadata and reads that follow would go there.
pub(super) fn link_allowed(start: &Path, path: &Path) -> bool {
    // The walk from the root first: a link in the middle of the path that leads to a share would
    // take the lookups below there, before the text of any target was compared.
    if matches!(
        crate::no_links::metadata(path, crate::no_links::Links::FollowLocal),
        Err(crate::no_links::NoLinksError::Remote(_) | crate::no_links::NoLinksError::TooManyLinks)
    ) {
        return false;
    }
    let mut current = path.to_path_buf();
    for _ in 0..MAX_LINK_HOPS {
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                let Ok(target) = fs::read_link(&current) else {
                    return false;
                };
                let next = if target.is_absolute() || target.has_root() || is_remote(&target) {
                    target
                } else {
                    current.parent().unwrap_or(Path::new("")).join(target)
                };
                if !allowed(start, &next, false) {
                    return false;
                }
                current = next;
            }
            _ => return true,
        }
    }
    false
}

/// The metadata of `path` once every folder on the way to it was found to stay on this machine
/// ([`crate::no_links`]): a junction or symbolic link in the middle of the path (a folder in
/// `.git` linked to a share) would take the lookup itself off the machine. `Ok(None)` while
/// something on the way does not exist; git skips such a file as well. A file in place of a
/// folder on the way (`objects` as a plain file) is missing too: Unix reports ENOTDIR there,
/// Windows "path not found".
fn reach(path: &Path) -> Result<Option<fs::Metadata>, Refusal> {
    use crate::no_links::{metadata, Links, NoLinksError};
    match metadata(path, Links::FollowLocal) {
        Ok(meta) => Ok(Some(meta)),
        Err(NoLinksError::Unreadable { source, .. })
            if matches!(
                source.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(NoLinksError::Remote(_) | NoLinksError::TooManyLinks) => Err(Refusal::Remote),
        Err(_) => Err(Refusal::Unsafe),
    }
}

/// A `.git` file or `commondir`, read through links as git reads it, as [`pointer_text`] gives
/// it. `Ok(None)` while it does not exist. Anything git would read but this cannot check (no
/// regular file, unreadable, larger than [`MAX_POINTER_BYTES`], a line break inside) is refused,
/// never skipped: what it names stays unknown.
pub(super) fn read_pointer(start: &Path, path: &Path) -> Result<Option<String>, GitError> {
    use std::io::Read as _;
    // The walk first: a plain lookup of `path` would already pass a link on the way.
    let found = reach(path).map_err(|_| GitError::RemoteGitDir)?;
    if !link_allowed(start, path) {
        return Err(GitError::RemoteGitDir);
    }
    let Some(meta) = found else {
        return Ok(None);
    };
    if !meta.is_file() {
        return Err(GitError::RemoteGitDir);
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| {
            file.take(MAX_POINTER_BYTES as u64 + 1)
                .read_to_end(&mut bytes)
        })
        .map_err(|_| GitError::RemoteGitDir)?;
    if bytes.len() > MAX_POINTER_BYTES {
        return Err(GitError::RemoteGitDir);
    }
    pointer_text(&bytes).map(Some).ok_or(GitError::RemoteGitDir)
}

struct Entry {
    stamps: Vec<Stamp>,
    outcome: Result<RepoConfig, Refusal>,
}

static CACHE: LazyLock<Mutex<HashMap<String, Entry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// One git folder git may open from the start folder, with its common git folder.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Candidate {
    git_dir: PathBuf,
    common: PathBuf,
}

/// Checks the repository config for a git call in `cwd` and gives the filter drivers and hook
/// names it configures. A folder outside every repository gives an empty result.
pub(crate) fn check(git: &Git, cwd: &Path, deadline: Instant) -> Result<RepoConfig, GitError> {
    let mut starts = Vec::new();
    if let Ok(absolute) = std::path::absolute(cwd) {
        starts.push(absolute);
    }
    // git discovers from the resolved folder; a link may lead above another repository.
    if let Ok(real) = fs::canonicalize(cwd) {
        if !starts
            .iter()
            .any(|start| path_key(start) == path_key(&real))
        {
            starts.push(real);
        }
    }
    let mut total = RepoConfig::default();
    for start in &starts {
        for candidate in candidates(start)? {
            total.merge(&cached_scan(git, start, &candidate, deadline)?);
        }
    }
    Ok(total)
}

/// Every git folder git could open from `start` on its way up: a `.git` folder, the target of a
/// `.git` file, and every folder that passes git's own test for a git folder (a bare or
/// embedded repository). git stops at the first valid one; all of them are taken here, so a
/// folder git would skip as invalid cannot hide the one above it. Whatever git would read on the
/// way but this cannot check is refused, never skipped.
fn candidates(start: &Path) -> Result<Vec<Candidate>, GitError> {
    let mut found = Vec::new();
    for dir in start.ancestors() {
        let dot_git = dir.join(".git");
        if !link_allowed(start, &dot_git) {
            return Err(GitError::RemoteGitDir);
        }
        let named = match fs::metadata(&dot_git) {
            Ok(meta) if meta.is_dir() => Some(dot_git),
            Ok(meta) if meta.is_file() => read_pointer(start, &dot_git)?
                .as_deref()
                .and_then(gitdir_target)
                .map(|target| dir.join(target)),
            _ => None,
        };
        if let Some(git_dir) = named {
            found.push(candidate(start, git_dir)?);
        }
        // git's `is_git_directory` on the folder itself: a HEAD entry, then `objects` and `refs`
        // in the common folder `commondir` names. Windows ignores `X_OK`, so plain files named
        // `objects` and `refs` pass there; any entry counts here.
        let head = dir.join("HEAD");
        if !link_allowed(start, &head) {
            return Err(GitError::RemoteGitDir);
        }
        if fs::symlink_metadata(&head).is_ok() {
            let candidate = candidate(start, dir.to_path_buf())?;
            if entry_exists(&candidate.common.join("objects"))?
                && entry_exists(&candidate.common.join("refs"))?
            {
                found.push(candidate);
            }
        }
    }
    Ok(found)
}

/// A git folder and the common folder its `commondir` names (itself without one), both checked
/// to stay off other shares and devices, with the entries git looks at in them.
fn candidate(start: &Path, git_dir: PathBuf) -> Result<Candidate, GitError> {
    // The text first, then the walk, and only then plain lookups below the folder.
    if !allowed(start, &git_dir, false) {
        return Err(GitError::RemoteGitDir);
    }
    entry_exists(&git_dir)?;
    if !link_allowed(start, &git_dir) || !link_allowed(start, &git_dir.join("HEAD")) {
        return Err(GitError::RemoteGitDir);
    }
    let common = match read_pointer(start, &git_dir.join("commondir"))? {
        Some(text) if !text.trim().is_empty() => git_dir.join(text.trim()),
        _ => git_dir.clone(),
    };
    if !allowed(start, &common, false) {
        return Err(GitError::RemoteGitDir);
    }
    entry_exists(&common)?;
    let entries_allowed = ["objects", "refs"]
        .iter()
        .all(|name| link_allowed(start, &common.join(name)));
    if !link_allowed(start, &common) || !entries_allowed {
        return Err(GitError::RemoteGitDir);
    }
    Ok(Candidate { git_dir, common })
}

/// Whether git's `access()` would find an entry at `path` (through local links only).
fn entry_exists(path: &Path) -> Result<bool, GitError> {
    match reach(path) {
        Ok(found) => Ok(found.is_some()),
        Err(_) => Err(GitError::RemoteGitDir),
    }
}

/// Whether git may open `target` for a call in `start` ([`gitdir_allowed`]). Separators are
/// normalized first, and on Windows a `\??\` NT path counts as remote unless it names a drive.
/// A path below the user's home (`~`) may also lie on the home's own share.
fn allowed(start: &Path, target: &Path, from_home: bool) -> bool {
    let text = target.to_string_lossy();
    let normalized = if cfg!(windows) {
        text.replace('/', "\\")
    } else {
        text.into_owned()
    };
    if cfg!(windows) {
        if let Some(rest) = normalized.strip_prefix(r"\??\") {
            let drive = rest.as_bytes();
            let is_drive = drive.len() >= 2 && drive[0].is_ascii_alphabetic() && drive[1] == b':';
            if !is_drive {
                return false;
            }
        }
    }
    let target = Path::new(&normalized);
    if gitdir_allowed(start, target) {
        return true;
    }
    from_home && home().is_some_and(|home| gitdir_allowed(&home, target))
}

/// The home folder git expands `~` to: HOME, on Windows USERPROFILE when HOME is not set.
fn home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .or_else(|| {
            cfg!(windows)
                .then(|| std::env::var_os("USERPROFILE"))
                .flatten()
        })
        .map(PathBuf::from)
}

fn cache_key(start: &Path, candidate: &Candidate) -> String {
    // The share rule depends on where the call starts, so the start's share is part of the key.
    let share = if is_remote(start) {
        start
            .components()
            .next()
            .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
            .unwrap_or_default()
    } else {
        String::new()
    };
    // The common folder is part of the key too: `commondir` is read anew on every call, and a
    // changed one must not reuse the result of the config files read for the old one.
    format!(
        "{share}|{}|{}",
        path_key(&candidate.git_dir),
        path_key(&candidate.common)
    )
}

fn cached_scan(
    git: &Git,
    start: &Path,
    candidate: &Candidate,
    deadline: Instant,
) -> Result<RepoConfig, GitError> {
    let key = cache_key(start, candidate);
    {
        let cache = crate::lock(&CACHE);
        if let Some(entry) = cache.get(&key) {
            if entry.stamps.iter().all(fresh) {
                return entry.outcome.clone().map_err(GitError::from);
            }
        }
    }
    // Scanned without the lock: it starts git, and another thread may scan the same folder at
    // the same time, which only costs the duplicate work.
    let mut stamps = Vec::new();
    let outcome = scan(git, start, candidate, deadline, &mut stamps);
    if outcome != Err(Refusal::Timeout) {
        let mut cache = crate::lock(&CACHE);
        if cache.len() >= CACHE_ENTRIES {
            cache.clear();
        }
        cache.insert(
            key,
            Entry {
                stamps,
                outcome: outcome.clone(),
            },
        );
    }
    outcome.map_err(GitError::from)
}

fn scan(
    git: &Git,
    start: &Path,
    candidate: &Candidate,
    deadline: Instant,
    stamps: &mut Vec<Stamp>,
) -> Result<RepoConfig, Refusal> {
    let mut budget = MAX_ALTERNATES;
    check_alternates(
        start,
        &candidate.common.join("objects"),
        0,
        &mut budget,
        stamps,
    )?;
    check_worktrees(start, &candidate.common, stamps)?;

    let mut config = RepoConfig::default();
    let mut queue = vec![(candidate.common.join("config"), 0usize)];
    let worktree_config = candidate.git_dir.join("config.worktree");
    queue.push((worktree_config, 0));
    let mut read = 0usize;
    while let Some((file, depth)) = queue.pop() {
        // The walk first: the plain lookups of `link_allowed` and `stamp` would pass a link on
        // the way.
        let found = reach(&file)?;
        if !link_allowed(start, &file) {
            return Err(Refusal::Remote);
        }
        stamps.push(stamp(&file));
        let Some(meta) = found else {
            // git skips a missing config or include file as well.
            continue;
        };
        // A folder, FIFO or device: git would fail or block on it, and nothing could be checked.
        if !meta.is_file() {
            return Err(Refusal::Unsafe);
        }
        read += 1;
        if read > MAX_FILES {
            return Err(Refusal::Unsafe);
        }
        let records = read_keys(git, &file, deadline)?;
        let base = file.parent().unwrap_or(Path::new(""));
        for (key, value) in parse_records(&records)? {
            if key == "include.path" || (key.starts_with("includeif.") && key.ends_with(".path")) {
                let Some(value) = value else { continue };
                let (target, from_home) = expand(&value, base)?;
                if !allowed(start, &target, from_home) {
                    return Err(Refusal::Remote);
                }
                if depth + 1 > MAX_INCLUDE_DEPTH {
                    return Err(Refusal::Unsafe);
                }
                queue.push((target, depth + 1));
            } else if let Some(rest) = key.strip_prefix("filter.") {
                config.filters.insert(subsection(rest)?);
            } else if let Some(rest) = key.strip_prefix("hook.") {
                config.hooks.insert(subsection(rest)?);
            } else if let Some(value) = value {
                // A path git opens: an exclude, attributes, mailmap or order file, a commit template, the work
                // tree.
                let (target, from_home) = expand(&value, base)?;
                if !allowed(start, &target, from_home) {
                    return Err(Refusal::Remote);
                }
            }
        }
    }
    Ok(config)
}

/// The name between the section and the last key: `<name>.clean` gives `<name>`. A name that
/// `-c` could not pass back (it splits at the first `=`) is refused.
fn subsection(rest: &str) -> Result<String, Refusal> {
    let (name, _key) = rest.rsplit_once('.').ok_or(Refusal::Unsafe)?;
    if name.is_empty() || name.contains(['=', '\n', '\0']) {
        return Err(Refusal::Unsafe);
    }
    Ok(name.to_owned())
}

/// A config path as git expands it: `~/` is the home folder, a relative path is relative to the
/// folder of the file that names it. `~user/` and `%(prefix)/` are not resolved here; such a
/// path is refused rather than left unchecked. The flag tells that the path came from `~`.
fn expand(value: &str, base: &Path) -> Result<(PathBuf, bool), Refusal> {
    if value.starts_with("%(prefix)") {
        return Err(Refusal::Unsafe);
    }
    if let Some(rest) = value.strip_prefix('~') {
        let rest = match rest.chars().next() {
            None => "",
            Some('/') | Some('\\') => &rest[1..],
            Some(_) => return Err(Refusal::Unsafe),
        };
        let home = home().ok_or(Refusal::Unsafe)?;
        return Ok((home.join(rest), true));
    }
    let path = Path::new(value);
    if path.is_absolute() || path.has_root() || is_remote(path) {
        Ok((path.to_path_buf(), false))
    } else {
        Ok((base.join(path), false))
    }
}

/// `key\nvalue\0` records of `git config -z`; a key without value (a bare `key` line) has no
/// newline.
fn parse_records(output: &[u8]) -> Result<Vec<(String, Option<String>)>, Refusal> {
    let mut records = Vec::new();
    for record in output.split(|b| *b == 0).filter(|r| !r.is_empty()) {
        let mut parts = record.splitn(2, |b| *b == b'\n');
        let key = parts.next().unwrap_or_default();
        let key = std::str::from_utf8(key).map_err(|_| Refusal::Unsafe)?;
        let value = parts
            .next()
            .map(|value| String::from_utf8_lossy(value).into_owned());
        records.push((key.to_owned(), value));
    }
    Ok(records)
}

/// `git config --file <file> --no-includes -z --get-regexp <GUARD_KEYS>`, started in a folder
/// outside every repository. In a repository's folder git reads that repository's config with
/// its includes at startup, even for `--file` (measured with git 2.56).
fn read_keys(git: &Git, file: &Path, deadline: Instant) -> Result<Vec<u8>, Refusal> {
    let neutral = git
        .program
        .parent()
        .filter(|dir| dir.is_absolute() && dir.is_dir())
        .ok_or(Refusal::Unsafe)?;
    let mut command = git.command(
        neutral,
        [
            std::ffi::OsStr::new("config"),
            std::ffi::OsStr::new("--no-includes"),
            std::ffi::OsStr::new("-z"),
            std::ffi::OsStr::new("--file"),
            file.as_os_str(),
            std::ffi::OsStr::new("--get-regexp"),
            std::ffi::OsStr::new(GUARD_KEYS),
        ],
        false,
    );
    // git looks for a repository in the start folder only, never above it.
    command.env(
        "GIT_CEILING_DIRECTORIES",
        neutral.parent().unwrap_or(neutral),
    );
    let output = match git.execute(command, None, deadline, MAX_CONFIG_OUTPUT) {
        Ok(output) => output,
        Err(GitError::Timeout) => return Err(Refusal::Timeout),
        Err(error) => return Err(Refusal::Failed(error.to_string())),
    };
    if output.truncated {
        return Err(Refusal::Unsafe);
    }
    if output.success {
        return Ok(output.stdout);
    }
    match output.code {
        // No such key.
        Some(1) => Ok(Vec::new()),
        _ => Err(Refusal::Failed(super::message(&output.stderr))),
    }
}

/// `objects/info/alternates` of an object folder: every listed folder must stay off other
/// shares and devices, also the ones their own alternates list. git reads these files from depth
/// 0 (the repository's own) to [`MAX_ALTERNATES_DEPTH`] and opens every folder they list; the
/// file one level deeper is opened too, but what it lists is ignored.
fn check_alternates(
    start: &Path,
    objects: &Path,
    depth: usize,
    budget: &mut usize,
    stamps: &mut Vec<Stamp>,
) -> Result<(), Refusal> {
    let file = objects.join("info").join("alternates");
    let found = reach(&file)?;
    if !link_allowed(start, &file) || !link_allowed(start, objects) {
        return Err(Refusal::Remote);
    }
    stamps.push(stamp(&file));
    let content = match found {
        None => return Ok(()),
        Some(meta) if !meta.is_file() => return Err(Refusal::Unsafe),
        Some(_) if depth > MAX_ALTERNATES_DEPTH => return Ok(()),
        Some(_) => match read_limited(&file, MAX_SMALL_FILE) {
            Ok(Some(content)) => content,
            _ => return Err(Refusal::Unsafe),
        },
    };
    let text = String::from_utf8_lossy(&content);
    for line in text.lines().map(|line| line.trim_end_matches('\r')) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let entry = if line.starts_with('"') {
            unquote(line).ok_or(Refusal::Unsafe)?
        } else {
            line.to_owned()
        };
        let path = Path::new(&entry);
        let target = if path.is_absolute() || path.has_root() || is_remote(path) {
            path.to_path_buf()
        } else {
            objects.join(path)
        };
        if !allowed(start, &target, false) {
            return Err(Refusal::Remote);
        }
        // Each level may list many folders; without a bound the walk grows with their power.
        *budget = budget.checked_sub(1).ok_or(Refusal::Unsafe)?;
        check_alternates(start, &target, depth + 1, budget, stamps)?;
    }
    Ok(())
}

/// The back-links of linked worktrees: git reads `worktrees/<id>/gitdir` of the common folder for
/// every entry there (`get_worktrees`) and opens the folder it names on `worktree list`, `add`,
/// `remove` and on a commit (measured with git 2.56). A relative target is relative to
/// `worktrees/<id>`. Each target must stay off other shares and devices. The `worktrees` folder
/// is stamped, so an added or removed entry is noticed, and so is each `gitdir` file, also a
/// missing one that appears later.
fn check_worktrees(start: &Path, common: &Path, stamps: &mut Vec<Stamp>) -> Result<(), Refusal> {
    let folder = common.join("worktrees");
    let found = reach(&folder)?;
    if !link_allowed(start, &folder) {
        return Err(Refusal::Remote);
    }
    stamps.push(stamp(&folder));
    match found {
        None => return Ok(()),
        // git's `opendir` fails on anything else and it lists no linked worktree.
        Some(meta) if !meta.is_dir() => return Ok(()),
        Some(_) => {}
    }
    let entries = fs::read_dir(&folder).map_err(|_| Refusal::Unsafe)?;
    let mut count = 0usize;
    for entry in entries {
        let entry = entry.map_err(|_| Refusal::Unsafe)?;
        count += 1;
        if count > MAX_WORKTREES {
            return Err(Refusal::Unsafe);
        }
        let id = folder.join(entry.file_name());
        // The walk first: the plain lookups of `link_allowed` and `stamp` would pass a link on
        // the way.
        reach(&id)?;
        if !link_allowed(start, &id) || !link_allowed(start, &id.join("HEAD")) {
            return Err(Refusal::Remote);
        }
        let gitdir = id.join("gitdir");
        let text = read_pointer(start, &gitdir).map_err(|_| Refusal::Remote)?;
        stamps.push(stamp(&gitdir));
        // git trims trailing whitespace and skips an empty file.
        let Some(text) = text.as_deref().map(str::trim_end).filter(|t| !t.is_empty()) else {
            continue;
        };
        let path = Path::new(text);
        let target = if path.is_absolute() || path.has_root() || is_remote(path) {
            path.to_path_buf()
        } else {
            id.join(path)
        };
        if !allowed(start, &target, false) {
            return Err(Refusal::Remote);
        }
        // git resolves the target (`strbuf_realpath_forgiving`) and opens it, so a folder linked
        // to a share on the way would be contacted although the text names a local path.
        reach(&target)?;
    }
    Ok(())
}

/// A C-style quoted line as git writes it for alternates: `\\`, `\"`, `\a\b\f\n\r\t\v` and three
/// octal digits.
fn unquote(line: &str) -> Option<String> {
    let inner = line.strip_prefix('"')?.strip_suffix('"')?;
    let mut bytes = Vec::new();
    let mut chars = inner.bytes();
    while let Some(b) = chars.next() {
        if b != b'\\' {
            bytes.push(b);
            continue;
        }
        let escaped = chars.next()?;
        let value = match escaped {
            b'\\' | b'"' => escaped,
            b'a' => 7,
            b'b' => 8,
            b'f' => 12,
            b'n' => b'\n',
            b'r' => b'\r',
            b't' => b'\t',
            b'v' => 11,
            b'0'..=b'3' => {
                let d2 = chars.next()?;
                let d3 = chars.next()?;
                if !(b'0'..=b'7').contains(&d2) || !(b'0'..=b'7').contains(&d3) {
                    return None;
                }
                (escaped - b'0') * 64 + (d2 - b'0') * 8 + (d3 - b'0')
            }
            _ => return None,
        };
        bytes.push(value);
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::git;
    use crate::test_support::TempDir;

    #[test]
    fn a_link_on_the_way_that_leads_off_this_machine_is_not_allowed() {
        let tmp = TempDir::new("guard-remote-links");
        let repo = tmp.path().join("repo");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();
        assert!(link_allowed(&repo, &repo.join(".git")));
        assert!(link_allowed(&repo, &repo.join(".git").join("HEAD")));
        crate::no_links::tests::pretend_remote(&repo.join(".git").join("HEAD"));
        assert!(link_allowed(&repo, &repo.join(".git")));
        assert!(!link_allowed(&repo, &repo.join(".git").join("HEAD")));
        crate::no_links::tests::pretend_remote(&repo.join(".git"));
        assert!(!link_allowed(&repo, &repo.join(".git")));
        assert!(!link_allowed(&repo, &repo.join(".git").join("objects")));
        assert!(matches!(
            crate::git::check_git_links(&repo),
            Err(GitError::RemoteGitDir)
        ));
    }

    #[test]
    fn quoted_alternates() {
        assert_eq!(unquote(r#""a\\b\"c""#).as_deref(), Some(r#"a\b"c"#));
        assert_eq!(unquote(r#""\134\134host""#).as_deref(), Some(r"\\host"));
        assert_eq!(unquote(r#""bad\q""#), None);
        assert_eq!(unquote("no quotes"), None);
    }

    #[test]
    fn config_paths_expand_like_git() {
        let base = Path::new("/repo/.git");
        assert_eq!(
            expand("other.cfg", base).unwrap(),
            (base.join("other.cfg"), false)
        );
        assert!(matches!(expand("~alice/x", base), Err(Refusal::Unsafe)));
        assert!(matches!(
            expand("%(prefix)/etc/x", base),
            Err(Refusal::Unsafe)
        ));
        if let Some(home) = home() {
            assert_eq!(expand("~/x.cfg", base).unwrap(), (home.join("x.cfg"), true));
        }
    }

    #[test]
    fn names_must_survive_the_command_line() {
        assert_eq!(subsection("lfs.clean").unwrap(), "lfs");
        assert_eq!(subsection("with.dots.smudge").unwrap(), "with.dots");
        assert!(subsection("a=b.clean").is_err());
        assert!(subsection(".clean").is_err());
        assert!(subsection("clean").is_err());
    }

    /// A `commondir` turned towards another repository must not reuse the result read for the
    /// old one: the cache key holds the common folder.
    #[test]
    fn a_changed_commondir_is_scanned_again() {
        use crate::git::tests::{append, init_repo};
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-commondir");
        let plain = tmp.path().join("plain");
        let filtered = tmp.path().join("filtered");
        init_repo(&git, &plain);
        init_repo(&git, &filtered);
        append(
            &filtered.join(".git").join("config"),
            "[filter \"marker\"]\n\tclean = marker-clean\n",
        );
        let git_dir = tmp.path().join("linked-git");
        fs::create_dir_all(&git_dir).unwrap();
        fs::write(git_dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        let work = tmp.path().join("work");
        fs::create_dir_all(&work).unwrap();
        fs::write(
            work.join(".git"),
            format!("gitdir: {}\n", git_dir.display()),
        )
        .unwrap();
        let deadline = Instant::now() + crate::git::TIMEOUT;

        fs::write(
            git_dir.join("commondir"),
            format!("{}\n", plain.join(".git").display()),
        )
        .unwrap();
        assert!(check(&git, &work, deadline).unwrap().filters.is_empty());
        fs::write(
            git_dir.join("commondir"),
            format!("{}\n", filtered.join(".git").display()),
        )
        .unwrap();
        assert!(check(&git, &work, deadline)
            .unwrap()
            .filters
            .contains("marker"));
    }

    /// Writes `content`, creating the folders above it.
    fn put(path: &Path, content: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    /// A folder whose lookup would leave this machine, as a path for a config or pointer file to
    /// name. On Windows a share by its text. Unix has no share paths (`//host/x` is a local path
    /// there), so a link in `tmp` to `//192.0.2.1/share` stands in for one: the walk refuses it
    /// ([`crate::no_links`]), and creating it never touches the target.
    fn off_machine(tmp: &Path) -> String {
        #[cfg(windows)]
        {
            let _ = tmp;
            "//192.0.2.1/share".to_owned()
        }
        #[cfg(unix)]
        {
            let link = tmp.join("off-machine");
            if fs::symlink_metadata(&link).is_err() {
                std::os::unix::fs::symlink("//192.0.2.1/share", &link).unwrap();
            }
            link.to_string_lossy().into_owned()
        }
    }

    /// Config text whose include names a file off this machine ([`off_machine`]). Only its text
    /// is ever looked at, and on Unix the link that leads there.
    fn share_include(tmp: &Path) -> String {
        format!(
            "[core]\n\tbare = true\n[include]\n\tpath = \"{}/x\"\n",
            off_machine(tmp)
        )
    }

    fn deadline() -> Instant {
        Instant::now() + crate::git::TIMEOUT
    }

    fn refused(git: &Git, start: &Path) -> bool {
        matches!(check(git, start, deadline()), Err(GitError::RemoteGitDir))
    }

    /// A git folder of its own: HEAD, `objects`, `refs` and a config that includes a file off
    /// this machine.
    fn share_repo(tmp: &Path, dir: &Path) {
        put(&dir.join("HEAD"), b"ref: refs/heads/main\n");
        put(&dir.join("config"), share_include(tmp).as_bytes());
        fs::create_dir_all(dir.join("objects")).unwrap();
        fs::create_dir_all(dir.join("refs")).unwrap();
    }

    /// A file where a folder should be on the way (`objects` as a plain file) is missing, as
    /// git sees it, not a refusal: Unix reports ENOTDIR for the path below it.
    #[test]
    fn a_file_in_place_of_a_folder_is_missing() {
        let tmp = TempDir::new("git-guard-file-as-folder");
        let objects = tmp.path().join("objects");
        put(&objects, b"");
        assert!(matches!(
            reach(&objects.join("info").join("alternates")),
            Ok(None)
        ));
    }

    /// git takes a folder with HEAD whose `commondir` names a folder with `objects` and `refs`
    /// as a git folder, even without either of its own (git clone can create it).
    #[test]
    fn embedded_git_folder_found_through_commondir_is_checked() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-embedded-commondir");
        let common = tmp.path().join("c");
        share_repo(tmp.path(), &common);
        fs::remove_file(common.join("HEAD")).unwrap();
        let x = tmp.path().join("x");
        put(&x.join("HEAD"), b"ref: refs/heads/main\n");
        put(&x.join("commondir"), b"../c\n");
        let start = x.join("sub");
        fs::create_dir_all(&start).unwrap();
        assert!(refused(&git, &start));
    }

    /// On Windows git checks `objects` and `refs` with `access(X_OK)`, which plain files pass.
    #[test]
    fn embedded_bare_repository_with_plain_files_is_checked() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-embedded-files");
        let y = tmp.path().join("y");
        put(&y.join("HEAD"), b"ref: refs/heads/main\n");
        put(&y.join("config"), share_include(tmp.path()).as_bytes());
        put(&y.join("objects"), b"");
        put(&y.join("refs"), b"");
        let start = y.join("sub");
        fs::create_dir_all(&start).unwrap();
        assert!(refused(&git, &start));
    }

    /// git reads a `.git` file up to 1 MiB and drops only the line breaks at its end.
    #[test]
    fn padded_or_oversized_git_files_are_not_skipped() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-padded-gitfile");
        share_repo(tmp.path(), &tmp.path().join("real.git"));
        let padded = |target: &str, pad: usize| {
            let mut content = format!("gitdir: {target}").into_bytes();
            content.extend(std::iter::repeat_n(b'\n', pad));
            content
        };
        let w = tmp.path().join("w");
        put(&w.join(".git"), &padded("../real.git", 5000));
        assert!(refused(&git, &w));

        let to_share = tmp.path().join("to-share");
        let target = format!("{}/x", off_machine(tmp.path()));
        put(&to_share.join(".git"), &padded(&target, 5000));
        assert!(refused(&git, &to_share));
        assert!(matches!(
            crate::git::check_git_links(&to_share),
            Err(GitError::RemoteGitDir)
        ));

        // Larger than git reads: refused rather than skipped.
        let clean = tmp.path().join("clean.git");
        put(&clean.join("HEAD"), b"ref: refs/heads/main\n");
        let huge = tmp.path().join("huge");
        put(&huge.join(".git"), &padded("../clean.git", 1 << 20));
        assert!(refused(&git, &huge));
        assert!(matches!(
            crate::git::check_git_links(&huge),
            Err(GitError::RemoteGitDir)
        ));
    }

    /// git reads `commondir` whole and drops only the line breaks at its end.
    #[test]
    fn padded_or_irregular_commondir_is_not_skipped() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-padded-commondir");
        share_repo(tmp.path(), &tmp.path().join("evil"));
        let linked = tmp.path().join("linked-git");
        put(&linked.join("HEAD"), b"ref: refs/heads/main\n");
        let mut commondir = b"../evil".to_vec();
        commondir.extend(std::iter::repeat_n(b'\n', 5000));
        put(&linked.join("commondir"), &commondir);
        let w = tmp.path().join("w");
        put(&w.join(".git"), b"gitdir: ../linked-git\n");
        assert!(refused(&git, &w));

        let mut to_share = format!("{}/.git", off_machine(tmp.path())).into_bytes();
        to_share.extend(std::iter::repeat_n(b'\n', 5000));
        put(&linked.join("commondir"), &to_share);
        assert!(refused(&git, &w));
        // `check_git_links` compares the text only; on Unix the path is local by its text and
        // only the walk of the guard above finds the link off the machine.
        #[cfg(windows)]
        assert!(matches!(
            crate::git::check_git_links(&w),
            Err(GitError::RemoteGitDir)
        ));

        // A folder where `commondir` should be: git cannot read it and stops.
        fs::remove_file(linked.join("commondir")).unwrap();
        fs::create_dir_all(linked.join("commondir")).unwrap();
        assert!(refused(&git, &w));
        assert!(matches!(
            crate::git::check_git_links(&w),
            Err(GitError::RemoteGitDir)
        ));
    }

    /// git reads `objects/info/alternates` down to nesting depth 5; an entry of the file at
    /// depth 5 is still opened.
    #[test]
    fn alternates_are_followed_as_deep_as_git_goes() {
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-alternates-depth");
        let repo = tmp.path().join("r");
        put(&repo.join(".git").join("HEAD"), b"ref: refs/heads/main\n");
        put(
            &repo.join(".git").join("config"),
            b"[core]\n\tbare = false\n",
        );
        fs::create_dir_all(repo.join(".git").join("refs")).unwrap();
        let alternates = |objects: &Path, entry: &str| {
            put(
                &objects.join("info").join("alternates"),
                format!("{entry}\n").as_bytes(),
            );
        };
        let mut objects = repo.join(".git").join("objects");
        for level in 1..=5 {
            let next = tmp.path().join(format!("a{level}")).join("objects");
            alternates(&objects, &next.to_string_lossy());
            objects = next;
        }
        alternates(&objects, &format!("{}/objects", off_machine(tmp.path())));
        assert!(refused(&git, &repo));
    }

    /// An include whose path passes a folder linked to a share is refused by the walk, before
    /// any lookup passes the link. Creating the link never touches its target.
    #[test]
    fn include_through_a_linked_folder_is_refused() {
        use crate::git::tests::{append, init_repo};
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-linked-folder");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        let link = repo.join(".git").join("linked");
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(r"\\192.0.2.1\share", &link);
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink("//192.0.2.1/share", &link);
        if let Err(error) = made {
            eprintln!("symbolic link not possible here, case skipped: {error}");
            return;
        }
        append(
            &repo.join(".git").join("config"),
            "[include]\n\tpath = linked/x.cfg\n",
        );
        let started = Instant::now();
        assert!(refused(&git, &repo));
        // An SMB attempt to the unroutable address would take about 21 s.
        assert!(started.elapsed() < std::time::Duration::from_secs(15));
    }

    /// More linked worktree entries than checked: refused rather than partly checked.
    #[test]
    fn too_many_worktree_entries_are_refused() {
        use crate::git::tests::init_repo;
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-worktrees-cap");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        let worktrees = repo.join(".git").join("worktrees");
        for id in 0..MAX_WORKTREES {
            put(
                &worktrees.join(format!("w{id}")).join("gitdir"),
                b"../../../w/.git\n",
            );
        }
        assert!(check(&git, &repo, deadline()).is_ok());
        put(
            &worktrees.join("extra").join("gitdir"),
            b"../../../w/.git\n",
        );
        assert!(matches!(
            check(&git, &repo, deadline()),
            Err(GitError::UnsafeFilters)
        ));
    }

    /// A worktree back-link whose path passes a folder linked to a share: git resolves a
    /// relative target with `strbuf_realpath_forgiving` and opens it, so the walk refuses it.
    #[test]
    fn worktree_back_link_through_a_linked_folder_is_refused() {
        use crate::git::tests::init_repo;
        let Some(git) = git() else { return };
        let tmp = TempDir::new("git-guard-worktree-linked");
        let repo = tmp.path().join("repo");
        init_repo(&git, &repo);
        let link = repo.join("linked");
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(r"\\192.0.2.1\share", &link);
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink("//192.0.2.1/share", &link);
        if let Err(error) = made {
            eprintln!("symbolic link not possible here, case skipped: {error}");
            return;
        }
        let entry = repo.join(".git").join("worktrees").join("x");
        put(&entry.join("HEAD"), b"ref: refs/heads/main\n");
        put(&entry.join("gitdir"), b"../../../linked/x/.git\n");
        let started = Instant::now();
        assert!(refused(&git, &repo));
        // An SMB attempt to the unroutable address would take about 21 s.
        assert!(started.elapsed() < std::time::Duration::from_secs(15));
    }

    #[test]
    fn pointer_files_read_like_git() {
        use crate::git::pointer_text;
        assert_eq!(
            pointer_text(b"gitdir: ../x\r\n\n\n").as_deref(),
            Some("gitdir: ../x")
        );
        assert_eq!(pointer_text(b"../..").as_deref(), Some("../.."));
        assert_eq!(pointer_text(b"\n\n").as_deref(), Some(""));
        // Something left after a line break, a NUL or no UTF-8: refused, not guessed.
        assert_eq!(pointer_text(b"gitdir: a\ngitdir: b\n"), None);
        assert_eq!(pointer_text(b"gitdir: //192.0.2.1/share\0x"), None);
        assert_eq!(pointer_text(b"gitdir: \xff"), None);
    }

    #[cfg(windows)]
    #[test]
    fn remote_targets_in_every_spelling() {
        let start = Path::new(r"C:\repo");
        for remote in [
            r"\\192.0.2.1\share\x",
            r"//192.0.2.1/share/x",
            r"/\192.0.2.1\share\x",
            r"\\?\UNC\192.0.2.1\share\x",
            r"\??\UNC\192.0.2.1\share\x",
            r"\\.\pipe\x",
        ] {
            assert!(!allowed(start, Path::new(remote), false), "{remote}");
        }
        for local in [r"C:\x\y.cfg", r"\x.cfg", r"..\x.cfg", r"\??\C:\x"] {
            assert!(allowed(start, Path::new(local), false), "{local}");
        }
    }
}
