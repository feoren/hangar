//! The project's second brain (ADR 0040): a graph of a project folder whose
//! neurons are folders, files and Markdown notes, and whose synapses are the links between notes
//! (`[[wikilinks]]` and Markdown links) and the files git saw changed together. Folder to file
//! synapses follow from the paths, so the window derives them itself.
//!
//! The paths come from the file tree's index ([`FileTree::index`]): in a repository the files git
//! tracks or would track (ignored ones left out), elsewhere a bounded walk that never enters a
//! link. On top of that, fixed limits keep the graph small enough to lay out and draw in the
//! window: [`MAX_NODES`] neurons, [`MAX_DEPTH`] folder levels, well known build and dependency
//! folders left out ([`SKIPPED`]). Only notes are read, at most [`MAX_NOTES`] of them and
//! [`MAX_NOTE_BYTES`] each, never through a link or a reparse point (a cloud placeholder would be
//! downloaded); nothing of their content leaves this module except the links found in it, and a
//! link only becomes a synapse when it names a path of the graph.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::file_tree::{self, EntryKind, FileTreeError, IndexEntry, PathIndex};
use crate::git::{self, Git};

/// Neurons at most, folders included; beyond this files are left out and `truncated` set.
pub const MAX_NODES: usize = 1500;
/// Folder levels below the root; deeper paths are left out.
pub const MAX_DEPTH: usize = 12;
/// Notes read for links at most; the shallowest come first.
pub const MAX_NOTES: usize = 600;
/// Bytes read of one note; a longer note gives only the links in its first part.
pub const MAX_NOTE_BYTES: u64 = 256 * 1024;
/// Bytes read of all notes together.
const MAX_READ_BYTES: u64 = 24 * 1024 * 1024;
/// Links taken from one note.
const MAX_LINKS_PER_NOTE: usize = 64;
/// Characters of one link target; longer ones are no path of the graph anyway.
const MAX_TARGET_CHARS: usize = 512;
/// Note synapses at most.
pub const MAX_LINKS: usize = 3000;
/// Time for reading the notes; what is left unread then gives no synapses.
const NOTE_TIME: Duration = Duration::from_secs(4);
/// Commits whose files count as changed together.
const HISTORY_COMMITS: &str = "400";
/// A commit that changed more files says little about which belong together (a rename, a
/// formatter run); it is left out.
const MAX_FILES_PER_COMMIT: usize = 24;
/// Two files form a synapse once they changed together in this many commits.
pub const MIN_TOGETHER: u32 = 2;
/// Synapses of files changed together at most, the strongest first.
pub const MAX_TOGETHER: usize = 400;
/// Output of the history call: about 60 bytes per path, 400 commits of up to 24 files fit.
const MAX_LOG_BYTES: usize = 4 * 1024 * 1024;
/// Time for the history call.
const LOG_TIME: Duration = Duration::from_secs(5);

/// Why a folder gets no brain, in words for the window.
#[derive(Debug, thiserror::Error)]
pub enum BrainError {
    #[error("Not a folder on this computer")]
    NotLocal,
    #[error("Not a folder of your sessions, favorites or recent places")]
    UnknownFolder,
    #[error("A whole drive or the home folder is too large for a brain")]
    TooWide,
    #[error("The brain of this folder is still being read")]
    Busy,
    #[error(transparent)]
    Tree(#[from] FileTreeError),
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error("The folder did not answer in time")]
    TimedOut,
}

impl Serialize for BrainError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// A folder the window names for a brain: absolute, on this computer (never a share, a device
/// or a link that leads off the local drives), and neither a drive's root nor the home folder,
/// which would only fill the limits with unrelated files. The command passes only folders the
/// backend knows (sessions, favorites, recent places); only the main window holds it.
pub fn check_folder(path: &Path) -> Result<PathBuf, BrainError> {
    if crate::no_links::folder_place(path) != crate::no_links::FolderPlace::Local {
        return Err(BrainError::NotLocal);
    }
    let real = fs::canonicalize(path).map_err(|_| BrainError::NotLocal)?;
    if real.parent().is_none() {
        return Err(BrainError::TooWide);
    }
    let home = dirs::home_dir().and_then(|home| fs::canonicalize(home).ok());
    if home.is_some_and(|home| home == real) {
        return Err(BrainError::TooWide);
    }
    Ok(path.to_path_buf())
}

/// Folders whose brain is being read; a second request for the same folder waits for nothing
/// and gets [`BrainError::Busy`], so a slow folder never piles up threads.
static IN_FLIGHT: std::sync::LazyLock<std::sync::Mutex<HashSet<PathBuf>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(HashSet::new()));

/// Holds a folder in [`IN_FLIGHT`] until dropped.
pub struct Flight(PathBuf);

impl Flight {
    pub fn claim(folder: &Path) -> Result<Self, BrainError> {
        let key = fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
        if !crate::lock(&IN_FLIGHT).insert(key.clone()) {
            return Err(BrainError::Busy);
        }
        Ok(Self(key))
    }
}

impl Drop for Flight {
    fn drop(&mut self) {
        crate::lock(&IN_FLIGHT).remove(&self.0);
    }
}

/// Folders that hold builds, dependencies or caches, not the project's own thinking. In a
/// repository git usually ignores them already; outside one the walk would list them.
pub const SKIPPED: &[&str] = &[
    ".cache",
    ".git",
    ".gradle",
    ".idea",
    ".next",
    ".nuxt",
    ".turbo",
    ".venv",
    ".vs",
    "__pycache__",
    "node_modules",
    "target",
    "venv",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Dir,
    File,
    /// A Markdown file (`.md`, `.markdown`), read for its links.
    Note,
}

/// One neuron: a `/` separated path below the root as the file tree names it; the root is `""`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrainNode {
    pub path: String,
    pub kind: NodeKind,
    /// When the file last changed, in seconds since the Unix epoch: the newest commit that
    /// touched it inside a repository (see [`HISTORY_COMMITS`]; a file the history does not
    /// reach has none), the modification time elsewhere. Folders have none. The shape of the
    /// double helix orders the neurons by it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SynapseKind {
    /// A note links to another note or file.
    Link,
    /// git saw both files changed in the same commits.
    Together,
}

/// One synapse between two neurons (indices into `nodes`, `from < to`); `weight` counts the
/// links or the shared commits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Synapse {
    pub from: u32,
    pub to: u32,
    pub kind: SynapseKind,
    pub weight: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrainGraph {
    /// The session's folder, resolved, without a `\\?\` prefix (as the file tree names it).
    pub root: String,
    /// Top level of the repository that holds `root`, in the same form; `None` outside one. The
    /// window maps the claims' repository relative paths onto the neurons with it.
    pub repo_root: Option<String>,
    /// The root first, every folder before what it holds.
    pub nodes: Vec<BrainNode>,
    pub synapses: Vec<Synapse>,
    /// Some paths, notes or synapses were left out by a limit.
    pub truncated: bool,
}

/// Builds the graph of `root` from its file tree `index`. `git` adds the repository root and
/// the synapses of files changed together; without it the notes' links still connect.
pub fn build(root: &Path, index: PathIndex, git: Option<&Git>) -> BrainGraph {
    let (mut nodes, mut truncated) = select(&index.entries);
    truncated |= index.truncated;
    let lookup = Lookup::new(&nodes);
    let (mut synapses, cut) = note_synapses(root, &nodes, &lookup, Instant::now() + NOTE_TIME);
    truncated |= cut;
    let top = git.and_then(|git| repo_top(git, root));
    let mut dated = false;
    if let (Some(git), Some(_)) = (git, top.as_ref()) {
        if let Some(log) = history(git, root) {
            synapses.extend(together_synapses(&log, &lookup));
            dated = apply_commit_times(&mut nodes, &log, &lookup);
        }
    }
    if !dated {
        apply_modified_times(root, &mut nodes);
    }
    BrainGraph {
        root: file_tree::display_path(&fs::canonicalize(root).unwrap_or_else(|_| root.into())),
        repo_root: top.as_deref().map(file_tree::display_path),
        nodes,
        synapses,
        truncated,
    }
}

/// Whether `path` names a Markdown note by its extension.
pub fn is_note(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

/// The neurons from the index: notes first, then the other files, each by depth and in natural
/// order, every file with the folders on its way; links, deep paths and [`SKIPPED`] folders are
/// left out. Returns the neurons and whether some were left out for [`MAX_NODES`].
pub fn select(entries: &[IndexEntry]) -> (Vec<BrainNode>, bool) {
    select_limited(entries, MAX_NODES)
}

fn select_limited(entries: &[IndexEntry], limit: usize) -> (Vec<BrainNode>, bool) {
    let mut files: Vec<(&str, usize, bool)> = entries
        .iter()
        .filter(|entry| entry.kind == EntryKind::File)
        .filter_map(|entry| {
            let depth = entry.path.split('/').count();
            let skipped = entry
                .path
                .split('/')
                .any(|part| SKIPPED.iter().any(|skip| part.eq_ignore_ascii_case(skip)));
            (depth <= MAX_DEPTH && !skipped && !entry.path.is_empty())
                .then(|| (entry.path.as_str(), depth, is_note(&entry.path)))
        })
        .collect();
    files.sort_by(|a, b| {
        b.2.cmp(&a.2)
            .then(a.1.cmp(&b.1))
            .then_with(|| file_tree::natural_cmp(a.0, b.0))
    });
    let mut nodes = vec![BrainNode {
        path: String::new(),
        kind: NodeKind::Dir,
        time: None,
    }];
    let mut folders: HashSet<String> = HashSet::new();
    let mut truncated = false;
    for (path, _, note) in files {
        let missing: Vec<&str> = path
            .match_indices('/')
            .map(|(at, _)| &path[..at])
            .filter(|folder| !folders.contains(*folder))
            .collect();
        if nodes.len() + missing.len() + 1 > limit {
            truncated = true;
            continue;
        }
        for folder in missing {
            folders.insert(folder.to_owned());
            nodes.push(BrainNode {
                path: folder.to_owned(),
                kind: NodeKind::Dir,
                time: None,
            });
        }
        nodes.push(BrainNode {
            path: path.to_owned(),
            kind: if note { NodeKind::Note } else { NodeKind::File },
            time: None,
        });
    }
    // Folders before what they hold, then by path: the window lays them out in this order.
    let root = nodes.remove(0);
    nodes.sort_by(|a, b| {
        a.path
            .split('/')
            .count()
            .cmp(&b.path.split('/').count())
            .then_with(|| file_tree::natural_cmp(&a.path, &b.path))
    });
    nodes.insert(0, root);
    (nodes, truncated)
}

/// Finds neurons by path, by path without case, and notes by their name without extension.
pub struct Lookup {
    exact: HashMap<String, usize>,
    folded: HashMap<String, usize>,
    stems: HashMap<String, Vec<usize>>,
    names: HashMap<String, Vec<usize>>,
}

impl Lookup {
    pub fn new(nodes: &[BrainNode]) -> Self {
        let mut lookup = Self {
            exact: HashMap::new(),
            folded: HashMap::new(),
            stems: HashMap::new(),
            names: HashMap::new(),
        };
        for (index, node) in nodes.iter().enumerate() {
            if node.path.is_empty() {
                continue;
            }
            lookup.exact.insert(node.path.clone(), index);
            lookup
                .folded
                .entry(node.path.to_lowercase())
                .or_insert(index);
            if node.kind == NodeKind::Dir {
                continue;
            }
            let name = node.path.rsplit('/').next().unwrap_or(&node.path);
            lookup
                .names
                .entry(name.to_lowercase())
                .or_default()
                .push(index);
            if node.kind == NodeKind::Note {
                let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
                lookup
                    .stems
                    .entry(stem.to_lowercase())
                    .or_default()
                    .push(index);
            }
        }
        lookup
    }

    /// A neuron by its path, exactly or else without case (Windows and macOS links often differ
    /// in case from the file).
    fn path(&self, path: &str) -> Option<usize> {
        self.exact
            .get(path)
            .or_else(|| self.folded.get(&path.to_lowercase()))
            .copied()
    }

    /// A file neuron by its path, or the note the path names without its extension, also next to
    /// a folder of that name.
    fn file(&self, path: &str, nodes: &[BrainNode]) -> Option<usize> {
        let file = |path: &str| {
            self.path(path)
                .filter(|found| nodes[*found].kind != NodeKind::Dir)
        };
        file(path).or_else(|| file(&format!("{path}.md")))
    }
}

/// A link target as written in a note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawLink {
    /// `[[name]]`, `[[folder/name|alias]]`, `![[name#heading]]`: the part before `|` and `#`.
    Wiki(String),
    /// `[text](path)`, `![alt](path)`, `[label]: path`: the path before `#` and `?`.
    Path(String),
}

/// The links of a note's text, at most [`MAX_LINKS_PER_NOTE`]; code (fenced blocks, inline
/// spans) and web addresses are left out.
pub fn note_links(text: &str) -> Vec<RawLink> {
    let mut links = Vec::new();
    let mut fence: Option<&str> = None;
    for line in text.lines() {
        let trimmed = line.trim_start();
        let marker = if trimmed.starts_with("```") {
            Some("```")
        } else if trimmed.starts_with("~~~") {
            Some("~~~")
        } else {
            None
        };
        if let Some(marker) = marker {
            match fence {
                Some(open) if open == marker => fence = None,
                None => fence = Some(marker),
                Some(_) => {}
            }
            continue;
        }
        if fence.is_some() {
            continue;
        }
        if let Some(target) = reference_target(trimmed) {
            push_path(&mut links, target);
        }
        for part in outside_code(line) {
            line_links(part, &mut links);
        }
        if links.len() >= MAX_LINKS_PER_NOTE {
            links.truncate(MAX_LINKS_PER_NOTE);
            break;
        }
    }
    links
}

/// The parts of a line outside inline code spans (`` `x` ``).
fn outside_code(line: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut rest = line;
    while let Some(start) = rest.find('`') {
        parts.push(&rest[..start]);
        let ticks = rest[start..].chars().take_while(|c| *c == '`').count();
        let fence = &rest[start..start + ticks];
        let after = &rest[start + ticks..];
        match after.find(fence) {
            Some(end) => rest = &after[end + ticks..],
            None => {
                rest = after;
                break;
            }
        }
    }
    parts.push(rest);
    parts
}

/// `[label]: target "title"` at the start of a line.
fn reference_target(line: &str) -> Option<&str> {
    let rest = line.strip_prefix('[')?;
    let close = rest.find("]:")?;
    if close == 0 || rest[..close].contains('[') {
        return None;
    }
    let target = rest[close + 2..].trim_start();
    let target = target.split_whitespace().next()?;
    Some(target.trim_start_matches('<').trim_end_matches('>'))
}

fn line_links(line: &str, links: &mut Vec<RawLink>) {
    let mut rest = line;
    while !rest.is_empty() {
        let wiki = rest.find("[[");
        let markdown = rest.find("](");
        match (wiki, markdown) {
            (Some(at), other) if other.is_none_or(|m| at < m) => {
                let after = &rest[at + 2..];
                let Some(end) = after.find("]]") else { return };
                let inner = &after[..end];
                let target = inner.split(['|', '#']).next().unwrap_or("").trim();
                if !target.is_empty() && target.chars().count() <= MAX_TARGET_CHARS {
                    links.push(RawLink::Wiki(target.to_owned()));
                }
                rest = &after[end + 2..];
            }
            (_, Some(at)) => {
                let after = &rest[at + 2..];
                let (target, consumed) = if let Some(angled) = after.strip_prefix('<') {
                    match angled.find('>') {
                        Some(end) => (&angled[..end], end + 2),
                        None => return,
                    }
                } else {
                    let end = after
                        .find(|c: char| c == ')' || c.is_whitespace())
                        .unwrap_or(after.len());
                    (&after[..end], end)
                };
                push_path(links, target);
                rest = &after[consumed.min(after.len())..];
            }
            _ => return,
        }
    }
}

fn push_path(links: &mut Vec<RawLink>, target: &str) {
    let target = target.split(['#', '?']).next().unwrap_or("").trim();
    if target.is_empty()
        || target.contains("://")
        || target.chars().count() > MAX_TARGET_CHARS
        || target
            .split_once(':')
            .is_some_and(|(scheme, _)| scheme.len() > 1 && !scheme.contains('/'))
    {
        return;
    }
    links.push(RawLink::Path(percent_decoded(target)));
}

/// `%20` and friends as the characters they stand for; a broken escape keeps the text as is.
pub fn percent_decoded(text: &str) -> String {
    if !text.contains('%') {
        return text.to_owned();
    }
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' && at + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[at + 1..at + 3]).ok();
            if let Some(value) = hex.and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                out.push(value);
                at += 3;
                continue;
            }
        }
        out.push(bytes[at]);
        at += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

/// `target` read from the folder `base` (both `/` separated below the root): `.` and `..`
/// resolved, a leading `/` counting from the root, `\` as a separator. `None` when it climbs
/// above the root.
pub fn joined(base: &str, target: &str) -> Option<String> {
    let target = target.replace('\\', "/");
    let mut parts: Vec<&str> = if target.starts_with('/') || base.is_empty() {
        Vec::new()
    } else {
        base.split('/').collect()
    };
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// The neuron a link of the note `from` names, if it is part of the graph. A wiki link with a
/// folder counts from the root, a bare name finds a note by its name (the one in the same folder
/// first, else the one with the shortest path) or a file by its full name; a path link counts
/// from the note's folder.
pub fn resolve(from: &str, link: &RawLink, nodes: &[BrainNode], lookup: &Lookup) -> Option<usize> {
    let folder = from.rsplit_once('/').map_or("", |(folder, _)| folder);
    match link {
        RawLink::Path(target) => lookup.file(&joined(folder, target)?, nodes),
        RawLink::Wiki(target) if target.contains('/') => lookup.file(&joined("", target)?, nodes),
        RawLink::Wiki(target) => {
            let key = target.to_lowercase();
            let candidates = lookup
                .stems
                .get(&key)
                .or_else(|| lookup.stems.get(key.trim_end_matches(".md")))
                .or_else(|| lookup.names.get(&key))?;
            candidates.iter().copied().min_by_key(|index| {
                let path = &nodes[*index].path;
                let near = path.rsplit_once('/').map_or("", |(f, _)| f) == folder;
                (!near, path.len(), path.clone())
            })
        }
    }
}

/// Reads the notes (the shallowest first) and turns their links into synapses, each pair once
/// with the number of links as its weight. Returns the synapses and whether a limit cut them.
fn note_synapses(
    root: &Path,
    nodes: &[BrainNode],
    lookup: &Lookup,
    deadline: Instant,
) -> (Vec<Synapse>, bool) {
    let mut weights: HashMap<(u32, u32), u32> = HashMap::new();
    let mut truncated = false;
    let mut budget = MAX_READ_BYTES;
    let mut read = 0usize;
    for (index, node) in nodes.iter().enumerate() {
        if node.kind != NodeKind::Note {
            continue;
        }
        if read >= MAX_NOTES || budget == 0 || Instant::now() >= deadline {
            truncated = true;
            break;
        }
        read += 1;
        let Some(text) = read_note(root, &node.path, budget.min(MAX_NOTE_BYTES)) else {
            continue;
        };
        budget = budget.saturating_sub(text.len() as u64);
        for link in note_links(&text) {
            let Some(target) = resolve(&node.path, &link, nodes, lookup) else {
                continue;
            };
            if target == index {
                continue;
            }
            let (Ok(a), Ok(b)) = (u32::try_from(index), u32::try_from(target)) else {
                continue;
            };
            let key = (a.min(b), a.max(b));
            if weights.len() >= MAX_LINKS && !weights.contains_key(&key) {
                truncated = true;
                continue;
            }
            *weights.entry(key).or_insert(0) += 1;
        }
    }
    let mut synapses: Vec<Synapse> = weights
        .into_iter()
        .map(|((from, to), weight)| Synapse {
            from,
            to,
            kind: SynapseKind::Link,
            weight,
        })
        .collect();
    synapses.sort_by_key(|synapse| (synapse.from, synapse.to));
    (synapses, truncated)
}

/// The first `limit` bytes of a note as text, or `None` when it is no plain file any more (a
/// link or reparse point swapped in, a cloud placeholder that reading would download) or cannot
/// be read.
fn read_note(root: &Path, relative: &str, limit: u64) -> Option<String> {
    let mut path: PathBuf = root.to_path_buf();
    path.extend(relative.split('/'));
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || crate::no_links::is_reparse_point(&meta) {
        return None;
    }
    let file = crate::persist::open_regular(&path).ok()?;
    let mut bytes = Vec::new();
    file.take(limit).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The repository's top level for `root`, resolved; `None` outside one or when git refuses.
fn repo_top(git: &Git, root: &Path) -> Option<PathBuf> {
    git::check_git_links(root).ok()?;
    git::toplevel(git, root, Instant::now() + git::TIMEOUT)
        .ok()
        .flatten()
        .and_then(|top| fs::canonicalize(top).ok())
}

/// One commit of the history: when it was made and the files it changed, relative to the root.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Commit {
    /// Seconds since the Unix epoch; `None` when git printed none.
    pub time: Option<u64>,
    pub files: Vec<String>,
}

/// The newest commits below `root`, `None` when git fails.
fn history(git: &Git, root: &Path) -> Option<Vec<Commit>> {
    let output = git
        .run(
            root,
            [
                "log",
                "--no-merges",
                "--no-renames",
                "--no-show-signature",
                "--no-notes",
                "--no-decorate",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--relative",
                "--name-only",
                "-z",
                "--format=%x01%ct",
                "-n",
                HISTORY_COMMITS,
            ],
            Instant::now() + LOG_TIME,
            MAX_LOG_BYTES,
        )
        .ok()?;
    if !output.usable() {
        return None;
    }
    Some(parse_history(&output.stdout, output.truncated))
}

/// `git log -z --name-only --format=%x01%ct`: each commit starts with a record `\x01` and the
/// commit time, the first path after it carries the newline git puts after the header. A cut
/// output drops its last, possibly partial commit.
pub fn parse_history(output: &[u8], truncated: bool) -> Vec<Commit> {
    let mut commits: Vec<Commit> = Vec::new();
    for record in output.split(|b| *b == 0) {
        if let Some(header) = record.strip_prefix(b"\x01") {
            let time = std::str::from_utf8(header)
                .ok()
                .and_then(|text| text.trim().parse().ok());
            commits.push(Commit {
                time,
                files: Vec::new(),
            });
            continue;
        }
        let record = record.strip_prefix(b"\n").unwrap_or(record);
        if record.is_empty() {
            continue;
        }
        let (Some(commit), Ok(path)) = (commits.last_mut(), std::str::from_utf8(record)) else {
            continue;
        };
        commit.files.push(path.to_owned());
    }
    if truncated {
        commits.pop();
    }
    commits
}

/// Synapses between files that changed together in at least [`MIN_TOGETHER`] commits, the
/// strongest [`MAX_TOGETHER`]; commits with more than [`MAX_FILES_PER_COMMIT`] files and files
/// outside the graph are left out.
pub fn together_synapses(commits: &[Commit], lookup: &Lookup) -> Vec<Synapse> {
    let mut counts: HashMap<(u32, u32), u32> = HashMap::new();
    for commit in commits {
        if commit.files.len() > MAX_FILES_PER_COMMIT {
            continue;
        }
        let mut files: Vec<u32> = commit
            .files
            .iter()
            .filter_map(|path| lookup.exact.get(path.as_str()))
            .filter_map(|index| u32::try_from(*index).ok())
            .collect();
        files.sort_unstable();
        files.dedup();
        for (at, a) in files.iter().enumerate() {
            for b in &files[at + 1..] {
                *counts.entry((*a, *b)).or_insert(0) += 1;
            }
        }
    }
    let mut synapses: Vec<Synapse> = counts
        .into_iter()
        .filter(|(_, count)| *count >= MIN_TOGETHER)
        .map(|((from, to), weight)| Synapse {
            from,
            to,
            kind: SynapseKind::Together,
            weight,
        })
        .collect();
    synapses.sort_by(|a, b| {
        b.weight
            .cmp(&a.weight)
            .then(a.from.cmp(&b.from))
            .then(a.to.cmp(&b.to))
    });
    synapses.truncate(MAX_TOGETHER);
    synapses
}

/// Gives each file the time of the newest commit that changed it; returns whether any file got
/// one. A file the history does not reach keeps none (the helix puts it at the bottom).
pub fn apply_commit_times(nodes: &mut [BrainNode], commits: &[Commit], lookup: &Lookup) -> bool {
    let mut any = false;
    for commit in commits {
        let Some(time) = commit.time else { continue };
        for path in &commit.files {
            let Some(index) = lookup.exact.get(path.as_str()) else {
                continue;
            };
            let node = &mut nodes[*index];
            if node.kind != NodeKind::Dir && node.time.is_none_or(|known| known < time) {
                node.time = Some(time);
                any = true;
            }
        }
    }
    any
}

/// Gives each file its modification time, for a folder outside a repository. Reads the entry
/// itself, never what a link leads to, and no content, so a cloud placeholder is not downloaded.
pub fn apply_modified_times(root: &Path, nodes: &mut [BrainNode]) {
    for node in nodes.iter_mut().filter(|node| node.kind != NodeKind::Dir) {
        let Ok(meta) = fs::symlink_metadata(root.join(&node.path)) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        node.time = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_secs());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::file_tree::FileTree;
    use crate::git::tests::{git, git_ok, init_repo};
    use crate::test_support::TempDir;

    fn entry(path: &str, kind: EntryKind) -> IndexEntry {
        IndexEntry {
            path: path.to_owned(),
            kind,
        }
    }

    fn paths(nodes: &[BrainNode]) -> Vec<(&str, NodeKind)> {
        nodes
            .iter()
            .map(|node| (node.path.as_str(), node.kind))
            .collect()
    }

    #[test]
    fn select_puts_folders_before_their_files_and_skips_builds_and_links() {
        let entries = [
            entry("src", EntryKind::Dir),
            entry("src/main.rs", EntryKind::File),
            entry("docs/guide.md", EntryKind::File),
            entry("node_modules/x/index.js", EntryKind::File),
            entry("app/Target/out.bin", EntryKind::File),
            entry("link", EntryKind::Symlink),
            entry("README.md", EntryKind::File),
        ];
        let (nodes, truncated) = select(&entries);
        assert!(!truncated);
        assert_eq!(
            paths(&nodes),
            [
                ("", NodeKind::Dir),
                ("docs", NodeKind::Dir),
                ("README.md", NodeKind::Note),
                ("src", NodeKind::Dir),
                ("docs/guide.md", NodeKind::Note),
                ("src/main.rs", NodeKind::File),
            ]
        );
    }

    #[test]
    fn select_keeps_notes_and_shallow_files_when_the_limit_cuts() {
        let entries = [
            entry("a/b/c/deep.rs", EntryKind::File),
            entry("top.rs", EntryKind::File),
            entry("x/y/note.md", EntryKind::File),
        ];
        // Root, x, x/y, the note and top.rs fit; the deep file would need three more.
        let (nodes, truncated) = select_limited(&entries, 5);
        assert!(truncated);
        assert_eq!(
            paths(&nodes),
            [
                ("", NodeKind::Dir),
                ("top.rs", NodeKind::File),
                ("x", NodeKind::Dir),
                ("x/y", NodeKind::Dir),
                ("x/y/note.md", NodeKind::Note),
            ]
        );
    }

    #[test]
    fn select_leaves_out_paths_deeper_than_the_limit() {
        let deep = (0..=MAX_DEPTH)
            .map(|level| format!("d{level}"))
            .collect::<Vec<_>>()
            .join("/");
        let entries = [entry(&format!("{deep}.rs"), EntryKind::File)];
        let (nodes, _) = select(&entries);
        assert_eq!(nodes.len(), 1);
    }

    #[test]
    fn note_links_find_wiki_markdown_and_reference_links_outside_code() {
        let text = "See [[Plan]] and [[ideas/Later|later]] or ![[Diagram#part]].\n\
                    A [guide](docs/guide.md#start), an image ![x](img/a%20b.png) and \
                    [web](https://example.invalid/x.md) and [mail](mailto:a@b.invalid).\n\
                    Inline `[[NotThis]]` stays out, [angled](<my file.md>) counts.\n\
                    ```\n[[Fenced]] [no](fenced.md)\n```\n\
                    [ref]: ../up.md \"Title\"\n";
        assert_eq!(
            note_links(text),
            [
                RawLink::Wiki("Plan".into()),
                RawLink::Wiki("ideas/Later".into()),
                RawLink::Wiki("Diagram".into()),
                RawLink::Path("docs/guide.md".into()),
                RawLink::Path("img/a b.png".into()),
                RawLink::Path("my file.md".into()),
                RawLink::Path("../up.md".into()),
            ]
        );
    }

    #[test]
    fn note_links_stop_at_the_limit_per_note() {
        let text = "[[a]] ".repeat(MAX_LINKS_PER_NOTE + 10);
        assert_eq!(note_links(&text).len(), MAX_LINKS_PER_NOTE);
    }

    #[test]
    fn joined_resolves_dots_and_never_climbs_above_the_root() {
        assert_eq!(joined("docs", "guide.md").as_deref(), Some("docs/guide.md"));
        assert_eq!(joined("docs/a", "../b.md").as_deref(), Some("docs/b.md"));
        assert_eq!(joined("docs", "/src/x.rs").as_deref(), Some("src/x.rs"));
        assert_eq!(
            joined("docs", ".\\win\\x.md").as_deref(),
            Some("docs/win/x.md")
        );
        assert_eq!(joined("docs", "../../outside.md"), None);
        assert_eq!(joined("", ".."), None);
    }

    #[test]
    fn percent_decoded_keeps_broken_escapes() {
        assert_eq!(percent_decoded("a%20b"), "a b");
        assert_eq!(percent_decoded("100%"), "100%");
        assert_eq!(percent_decoded("%zz"), "%zz");
    }

    #[test]
    fn resolve_finds_notes_by_name_path_and_case() {
        let entries = [
            entry("README.md", EntryKind::File),
            entry("docs/Plan.md", EntryKind::File),
            entry("ideas/Plan.md", EntryKind::File),
            entry("ideas/Later.md", EntryKind::File),
            entry("src/main.rs", EntryKind::File),
            entry("guide.md", EntryKind::File),
            entry("guide/part.md", EntryKind::File),
        ];
        let (nodes, _) = select(&entries);
        let lookup = Lookup::new(&nodes);
        let find = |from: &str, link: RawLink| {
            resolve(from, &link, &nodes, &lookup).map(|index| nodes[index].path.as_str())
        };
        // The note in the same folder wins, else the shortest path.
        assert_eq!(
            find("ideas/Later.md", RawLink::Wiki("plan".into())),
            Some("ideas/Plan.md")
        );
        assert_eq!(
            find("README.md", RawLink::Wiki("Plan".into())),
            Some("docs/Plan.md")
        );
        assert_eq!(
            find("README.md", RawLink::Wiki("ideas/Later".into())),
            Some("ideas/Later.md")
        );
        assert_eq!(
            find("README.md", RawLink::Wiki("main.rs".into())),
            Some("src/main.rs")
        );
        assert_eq!(
            find("docs/Plan.md", RawLink::Path("../SRC/Main.rs".into())),
            Some("src/main.rs")
        );
        assert_eq!(
            find("docs/Plan.md", RawLink::Path("../ideas/Later".into())),
            Some("ideas/Later.md")
        );
        // A folder of the same name does not hide the note.
        assert_eq!(
            find("README.md", RawLink::Path("guide".into())),
            Some("guide.md")
        );
        // Folders and paths outside the graph give no synapse.
        assert_eq!(find("README.md", RawLink::Path("src".into())), None);
        assert_eq!(find("README.md", RawLink::Wiki("Missing".into())), None);
    }

    #[test]
    fn parse_history_splits_commits_and_drops_a_cut_one() {
        let output = b"\x011700000300\0\na.rs\0b.rs\0\x01\0\0\x011700000100\0\nc.rs\0d";
        let commit = |time: Option<u64>, files: &[&str]| Commit {
            time,
            files: files.iter().map(|file| (*file).to_owned()).collect(),
        };
        assert_eq!(
            parse_history(output, false),
            [
                commit(Some(1_700_000_300), &["a.rs", "b.rs"]),
                commit(None, &[]),
                commit(Some(1_700_000_100), &["c.rs", "d"]),
            ]
        );
        assert_eq!(parse_history(output, true).len(), 2);
    }

    #[test]
    fn together_synapses_need_two_commits_and_skip_large_ones() {
        let entries = [
            entry("a.rs", EntryKind::File),
            entry("b.rs", EntryKind::File),
            entry("c.rs", EntryKind::File),
        ];
        let (nodes, _) = select(&entries);
        let lookup = Lookup::new(&nodes);
        let index = |path: &str| u32::try_from(lookup.exact[path]).unwrap();
        let commit = |paths: &[&str]| Commit {
            time: None,
            files: paths.iter().map(|p| (*p).to_owned()).collect(),
        };
        let mut large = commit(&["a.rs", "c.rs"]);
        large
            .files
            .extend((0..MAX_FILES_PER_COMMIT).map(|n| format!("gone{n}.rs")));
        let commits = [
            commit(&["a.rs", "b.rs"]),
            commit(&["b.rs", "a.rs", "outside.rs"]),
            commit(&["a.rs", "c.rs"]),
            large,
        ];
        let synapses = together_synapses(&commits, &lookup);
        assert_eq!(
            synapses,
            [Synapse {
                from: index("a.rs").min(index("b.rs")),
                to: index("a.rs").max(index("b.rs")),
                kind: SynapseKind::Together,
                weight: 2,
            }]
        );
    }

    #[test]
    fn build_links_notes_without_reading_through_links() {
        let dir = TempDir::new("brain-build");
        let root = dir.path();
        fs::create_dir_all(root.join("notes")).unwrap();
        fs::write(
            root.join("README.md"),
            "Start at [[Plan]] and [code](src/lib.rs).",
        )
        .unwrap();
        fs::write(
            root.join("notes/Plan.md"),
            "Back to [the start](../README.md).",
        )
        .unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/lib.rs"), "// [[Plan]] is no note link here").unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join("node_modules/pkg/readme.md"), "[[Plan]]").unwrap();
        let index = FileTree::default().index(root, None).unwrap();
        let graph = build(root, index, None);
        assert_eq!(graph.repo_root, None);
        assert!(graph
            .nodes
            .iter()
            .all(|node| !node.path.starts_with("node_modules")));
        // `from < to` by index; the pairs are compared by name, in alphabetical order.
        let mut found: Vec<(&str, &str, SynapseKind, u32)> = graph
            .synapses
            .iter()
            .map(|synapse| {
                let a = graph.nodes[synapse.from as usize].path.as_str();
                let b = graph.nodes[synapse.to as usize].path.as_str();
                (a.min(b), a.max(b), synapse.kind, synapse.weight)
            })
            .collect();
        found.sort();
        assert_eq!(
            found,
            [
                ("README.md", "notes/Plan.md", SynapseKind::Link, 2),
                ("README.md", "src/lib.rs", SynapseKind::Link, 1),
            ]
        );
    }

    #[test]
    fn check_folder_takes_local_folders_only() {
        let dir = TempDir::new("brain-check");
        fs::write(dir.path().join("file.txt"), "x").unwrap();
        assert!(check_folder(dir.path()).is_ok());
        assert!(matches!(
            check_folder(&dir.path().join("file.txt")),
            Err(BrainError::NotLocal)
        ));
        assert!(matches!(
            check_folder(&dir.path().join("missing")),
            Err(BrainError::NotLocal)
        ));
        assert!(matches!(
            check_folder(Path::new("relative/folder")),
            Err(BrainError::NotLocal)
        ));
        let root = dir.path().ancestors().last().unwrap();
        assert!(matches!(check_folder(root), Err(BrainError::TooWide)));
        if let Some(home) = dirs::home_dir() {
            assert!(matches!(check_folder(&home), Err(BrainError::TooWide)));
        }
    }

    /// The window asks again once on exactly these words (`BUSY_MESSAGE` in src/brainLoad.ts);
    /// changing them here without changing them there would end the retry.
    #[test]
    fn busy_keeps_the_words_the_window_retries_on() {
        assert_eq!(
            serde_json::to_value(BrainError::Busy).unwrap(),
            serde_json::json!("The brain of this folder is still being read")
        );
    }

    #[test]
    fn a_folder_is_read_once_at_a_time() {
        let dir = TempDir::new("brain-flight");
        let first = Flight::claim(dir.path()).unwrap();
        assert!(matches!(Flight::claim(dir.path()), Err(BrainError::Busy)));
        drop(first);
        assert!(Flight::claim(dir.path()).is_ok());
    }

    #[test]
    fn read_note_stops_at_the_limit_and_refuses_folders() {
        let dir = TempDir::new("brain-read");
        fs::write(dir.path().join("long.md"), "x".repeat(100)).unwrap();
        fs::create_dir_all(dir.path().join("folder.md")).unwrap();
        assert_eq!(read_note(dir.path(), "long.md", 10).unwrap().len(), 10);
        assert_eq!(read_note(dir.path(), "folder.md", 10), None);
        assert_eq!(read_note(dir.path(), "missing.md", 10), None);
    }

    #[test]
    fn build_in_a_repository_adds_files_changed_together() {
        let Some(git) = git() else { return };
        let dir = TempDir::new("brain-git");
        let root = dir.path();
        init_repo(&git, root);
        fs::write(root.join(".gitignore"), "ignored/\n").unwrap();
        fs::create_dir_all(root.join("ignored")).unwrap();
        fs::write(root.join("ignored/x.rs"), "x").unwrap();
        for round in 0..2 {
            fs::write(root.join("a.rs"), format!("{round}")).unwrap();
            fs::write(root.join("b.rs"), format!("{round}")).unwrap();
            git_ok(&git, root, &["add", "."]);
            git_ok(&git, root, &["commit", "--quiet", "-m", "pair"]);
        }
        fs::write(root.join("c.rs"), "alone").unwrap();
        git_ok(&git, root, &["add", "."]);
        git_ok(&git, root, &["commit", "--quiet", "-m", "alone"]);
        let index = FileTree::default().index(root, Some(&git)).unwrap();
        let graph = build(root, index, Some(&git));
        assert!(graph.repo_root.is_some());
        assert!(graph
            .nodes
            .iter()
            .all(|node| !node.path.starts_with("ignored")));
        let together: Vec<(&str, &str)> = graph
            .synapses
            .iter()
            .filter(|synapse| synapse.kind == SynapseKind::Together)
            .map(|synapse| {
                (
                    graph.nodes[synapse.from as usize].path.as_str(),
                    graph.nodes[synapse.to as usize].path.as_str(),
                )
            })
            .collect();
        assert_eq!(together.len(), 1);
        let (a, b) = together[0];
        assert_eq!((a.min(b), a.max(b)), ("a.rs", "b.rs"));
        // Files of a repository carry their newest commit's time, folders none.
        let time = |path: &str| graph.nodes.iter().find(|n| n.path == path).unwrap().time;
        assert!(time("a.rs").is_some());
        assert!(time("c.rs") >= time("a.rs"));
        assert_eq!(time(""), None);
    }

    #[test]
    fn commit_times_take_the_newest_commit_and_leave_unreached_files_without() {
        let entries = [
            entry("a.rs", EntryKind::File),
            entry("src/b.rs", EntryKind::File),
            entry("old.rs", EntryKind::File),
        ];
        let (mut nodes, _) = select(&entries);
        let lookup = Lookup::new(&nodes);
        let commit = |time: Option<u64>, files: &[&str]| Commit {
            time,
            files: files.iter().map(|file| (*file).to_owned()).collect(),
        };
        let commits = [
            commit(Some(300), &["a.rs", "gone.rs", "src"]),
            commit(None, &["src/b.rs"]),
            commit(Some(100), &["a.rs", "src/b.rs"]),
        ];
        assert!(apply_commit_times(&mut nodes, &commits, &lookup));
        let time = |path: &str| nodes.iter().find(|n| n.path == path).unwrap().time;
        assert_eq!(time("a.rs"), Some(300));
        assert_eq!(time("src/b.rs"), Some(100));
        assert_eq!(time("old.rs"), None);
        assert_eq!(time("src"), None);
        assert!(!apply_commit_times(&mut nodes, &[], &lookup));
    }

    #[test]
    fn outside_a_repository_files_carry_their_modification_time() {
        let dir = TempDir::new("brain-times");
        let root = dir.path();
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("sub/a.txt"), "x").unwrap();
        let index = FileTree::default().index(root, None).unwrap();
        let graph = build(root, index, None);
        let time = |path: &str| graph.nodes.iter().find(|n| n.path == path).unwrap().time;
        assert!(time("sub/a.txt").is_some_and(|seconds| seconds > 1_000_000_000));
        assert_eq!(time("sub"), None);
        let json = serde_json::to_value(&graph.nodes[0]).unwrap();
        assert!(json.get("time").is_none());
    }
}
