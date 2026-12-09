//! The skills area (ADR 0039): which agent skills (folders with a `SKILL.md`, the open Agent
//! Skills standard, agentskills.io) lie on this computer, in which folders, which programs read
//! them and which of those can switch one off. Contract:
//! docs/wiki/pages/syntheses/skills-area.md.
//!
//! - **Read only.** Scanning never writes. The switches are [`crate::skill_switch`], the groups
//!   [`crate::skill_groups`], the agents' tasks start as sessions ([`prompt_text`]).
//! - **Folders from the catalog.** Which program reads which folders is data
//!   (`skill_dirs` in `agent_catalog.toml`), not code.
//! - **Tolerant.** The frontmatter is read like a sub-agent's ([`crate::agent_defs::frontmatter`]):
//!   a file with a broken or missing frontmatter is still listed. Files are capped, links are not
//!   followed, one broken entry becomes a [`Problem`], never an error of the whole listing.
//! - **One entry per name.** The same skill in several folders is one [`Skill`] with all its
//!   [`Place`]s; differing texts are flagged ([`Skill::differs`]).
//! - **Not managed.** Folders starting with a dot (trash, built-ins) and Claude Code's `synced`
//!   folder are left out; plugin skills are shown, never switched.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::agent_catalog::{SkillDirs, SkillSwitch};
use crate::agent_defs::{self, Value};
use crate::instructions::{StartPrompt, StartPrompts};
use crate::no_links::{self, Links};
use crate::skill_switch::{self, Dirs, State};

/// Larger `SKILL.md` files are not read.
pub const MAX_FILE_BYTES: usize = 256 * 1024;
/// Skill folders read per skills folder; the rest is one [`ProblemKind::TooMany`].
pub const MAX_SKILLS: usize = 256;
/// Plugins whose skills are listed.
const MAX_PLUGINS: usize = 64;
/// Longest description handed to the window, in characters.
const MAX_DESCRIPTION_CHARS: usize = 1536;
/// Longest origin text handed to the window, in characters.
const MAX_ORIGIN_CHARS: usize = 200;
/// Largest `installed_plugins.json` and `.claude.json` read.
const MAX_PLUGINS_FILE_BYTES: usize = 4 * 1024 * 1024;
const MAX_USAGE_FILE_BYTES: usize = 64 * 1024 * 1024;
/// Usage entries kept.
const MAX_USAGE: usize = 4096;
/// Claude Code's folder for skills it syncs from its cloud; not Hangar's to manage.
const SYNCED: &str = "synced";

/// A program as the catalog describes its skills.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub program: String,
    pub dirs: SkillDirs,
    pub switch: Option<SkillSwitch>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    /// In the home folder: in every project.
    Global,
    /// In a project folder: in that project only.
    Project,
    /// Shipped by a Claude Code plugin; read only.
    Plugin,
}

/// The known skills folder a linked skill folder points into (`npx skills` links the folders of
/// the CLIs to one store).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    pub folder: Option<PathBuf>,
    pub dir: String,
}

/// One folder a skill lies in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub scope: Scope,
    /// The project folder, as the window named it; `None` otherwise.
    pub folder: Option<PathBuf>,
    /// The skills folder relative to the home or project folder (`.claude/skills`); for a plugin
    /// skill the plugin's name.
    pub dir: String,
    /// SHA-256 of the `SKILL.md` without a BOM and with LF line ends.
    pub fingerprint: String,
    /// The catalog programs that read this folder.
    pub readers: Vec<String>,
    /// The skill's folder here is a link into this other skills folder.
    pub link: Option<LinkTarget>,
}

/// What a skill's files say beyond its description.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Note {
    /// It has a `scripts` folder: it can run programs.
    Scripts,
    /// Its frontmatter sets `allowed-tools`.
    AllowedTools,
    /// Its frontmatter sets `hooks`.
    Hooks,
    /// No description in the frontmatter: no agent can tell when to use it.
    NoDescription,
    /// The frontmatter's `name` is not the folder's name: Claude Code keys its overrides by the
    /// name, Hangar by the folder, so no switch is offered until the two agree.
    NameMismatch,
    /// The organization's managed settings set this skill; they stand above the person's own.
    Managed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OriginKind {
    /// The frontmatter names a source (`source`, `repository` or `homepage`).
    Frontmatter,
    /// The skill's folder is a git checkout.
    Git,
    /// A Claude Code plugin ships it.
    Plugin,
}

/// Where a skill says it came from; Hangar keeps no record of its own yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    pub kind: OriginKind,
    pub detail: Option<String>,
}

/// The switch of one program for one skill.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Switch {
    pub program: String,
    pub state: State,
}

/// What Claude Code counted ([`usage`]); only these two numbers are taken from its file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub count: u64,
    /// Milliseconds since 1970; 0 when unknown.
    pub last_used_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    /// The folder's name; `plugin:skill` for a plugin's.
    pub name: String,
    pub description: String,
    pub places: Vec<Place>,
    /// Every program that reads one of the places, in catalog order.
    pub readers: Vec<String>,
    pub notes: Vec<Note>,
    /// The places hold different texts.
    pub differs: bool,
    /// Hangar may switch and change it; false for a plugin's.
    pub managed: bool,
    pub origin: Option<Origin>,
    /// One per reading program that has a switch.
    pub switches: Vec<Switch>,
    pub usage: Option<Usage>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProblemKind {
    TooLarge,
    NotText,
    /// A skill folder or its `SKILL.md` is a link; links are not followed.
    Link,
    Unreadable,
    /// The folder's name is no plain skill name.
    InvalidName,
    TooMany,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub scope: Scope,
    pub folder: Option<PathBuf>,
    pub dir: String,
    /// The entry in that folder.
    pub entry: String,
    pub problem: ProblemKind,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub skills: Vec<Skill>,
    pub problems: Vec<Problem>,
}

pub(crate) struct Root {
    pub(crate) scope: Scope,
    pub(crate) folder: Option<PathBuf>,
    pub(crate) dir: String,
    pub(crate) abs: PathBuf,
    pub(crate) readers: Vec<String>,
}

/// The folders to read: each global folder once, each project folder with each project dir.
pub(crate) fn roots(
    home: &Path,
    dirs: &Dirs,
    folders: &[PathBuf],
    sources: &[Source],
) -> Vec<Root> {
    let mut out = Vec::new();
    let mut add = |scope: Scope, folder: Option<&Path>, pick: fn(&SkillDirs) -> &[String]| {
        let mut listed: Vec<&String> = Vec::new();
        for source in sources {
            for dir in pick(&source.dirs) {
                if !listed.contains(&dir) {
                    listed.push(dir);
                }
            }
        }
        for dir in listed {
            let readers = sources
                .iter()
                .filter(|source| pick(&source.dirs).contains(dir))
                .map(|source| source.program.clone())
                .collect();
            out.push(Root {
                scope,
                folder: folder.map(Path::to_owned),
                dir: dir.clone(),
                abs: match folder {
                    Some(folder) => dir
                        .split('/')
                        .fold(folder.to_owned(), |path, part| path.join(part)),
                    None => dirs.global_dir(home, dir),
                },
                readers,
            });
        }
    };
    add(Scope::Global, None, |dirs| dirs.global.as_slice());
    for folder in agent_defs::project_folders(home, folders) {
        add(Scope::Project, Some(folder), |dirs| dirs.project.as_slice());
    }
    out
}

/// A skill folder's name: plain characters only ([`skill_switch::valid_skill_name`]).
pub(crate) fn plain(name: &str) -> bool {
    skill_switch::valid_skill_name(name)
}

/// What one skill folder holds, as far as the listing needs it.
pub(crate) struct Found {
    pub(crate) name: String,
    pub(crate) description: String,
    notes: Vec<Note>,
    fingerprint: String,
    origin: Option<Origin>,
    link: Option<LinkTarget>,
    /// The frontmatter does not say `user-invocable: false`: a person may call it as `/name`.
    pub(crate) invocable: bool,
    /// The frontmatter has an `argument-hint`: the call wants something typed after the name.
    pub(crate) takes_argument: bool,
}

pub(crate) fn text_of(fields: &BTreeMap<String, Value>, key: &str) -> Option<String> {
    match fields.get(key)? {
        Value::Text(text) => Some(text.trim().to_owned()).filter(|text| !text.is_empty()),
        Value::List(_) => None,
    }
}

/// SHA-256 hex of a skill's text, ignoring a BOM and the kind of line ends, so two copies that
/// differ only there count as the same.
pub fn fingerprint(text: &str) -> String {
    use sha2::{Digest as _, Sha256};
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut hasher = Sha256::new();
    for line in text.lines() {
        hasher.update(line.trim_end().as_bytes());
        hasher.update(b"\n");
    }
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(crate) fn cut(text: String, chars: usize) -> String {
    match text.char_indices().nth(chars) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text,
    }
}

/// `user-invocable: false` hides a skill from the `/` menu; anything else (or nothing) leaves it
/// callable.
pub(crate) fn invocable(fields: &BTreeMap<String, Value>) -> bool {
    !text_of(fields, "user-invocable").is_some_and(|value| value.eq_ignore_ascii_case("false"))
}

/// A source named in the frontmatter: a short single line.
fn frontmatter_origin(fields: &BTreeMap<String, Value>) -> Option<Origin> {
    ["source", "repository", "homepage"]
        .iter()
        .find_map(|key| text_of(fields, key))
        .filter(|text| !text.contains(['\n', '\r']) && !text.chars().any(char::is_control))
        .map(|text| Origin {
            kind: OriginKind::Frontmatter,
            detail: Some(cut(text, MAX_ORIGIN_CHARS)),
        })
}

/// Reads the `SKILL.md` of the folder `skill_dir` named `folder_name`.
fn read_skill(skill_dir: &Path, folder_name: &str) -> Result<Option<Found>, ProblemKind> {
    let file = skill_dir.join("SKILL.md");
    let Ok(meta) = fs::symlink_metadata(&file) else {
        // No SKILL.md: a folder that is no skill (or not yet).
        return Ok(None);
    };
    if no_links::is_reparse_point(&meta) {
        return Err(ProblemKind::Link);
    }
    if !meta.is_file() {
        return Ok(None);
    }
    let text = agent_defs::read_capped(&file).map_err(|problem| match problem {
        agent_defs::Problem::TooLarge => ProblemKind::TooLarge,
        agent_defs::Problem::NotText => ProblemKind::NotText,
        _ => ProblemKind::Unreadable,
    })?;
    let fields = agent_defs::frontmatter(&text).unwrap_or_default();
    let description = text_of(&fields, "description").map(|text| cut(text, MAX_DESCRIPTION_CHARS));
    let mut notes = BTreeSet::new();
    if fs::symlink_metadata(skill_dir.join("scripts")).is_ok_and(|meta| meta.is_dir()) {
        notes.insert(Note::Scripts);
    }
    if fields.contains_key("allowed-tools") {
        notes.insert(Note::AllowedTools);
    }
    if fields.contains_key("hooks") {
        notes.insert(Note::Hooks);
    }
    if description.is_none() {
        notes.insert(Note::NoDescription);
    }
    if text_of(&fields, "name").is_some_and(|name| name != folder_name) {
        notes.insert(Note::NameMismatch);
    }
    let origin = frontmatter_origin(&fields).or_else(|| {
        fs::symlink_metadata(skill_dir.join(".git"))
            .is_ok()
            .then_some(Origin {
                kind: OriginKind::Git,
                detail: None,
            })
    });
    Ok(Some(Found {
        name: folder_name.to_owned(),
        description: description.unwrap_or_default(),
        notes: notes.into_iter().collect(),
        fingerprint: fingerprint(&text),
        origin,
        link: None,
        invocable: invocable(&fields),
        takes_argument: fields.contains_key("argument-hint"),
    }))
}

/// A skills folder of the catalog as it really lies, for the links that may be followed.
pub(crate) struct Known {
    canonical: PathBuf,
    target: LinkTarget,
}

/// The skills folders of `roots` as they really lie, for the links that may be followed.
pub(crate) fn known_of(roots: &[Root]) -> Vec<Known> {
    roots
        .iter()
        .filter(|root| !no_links::is_network_or_device(&root.abs))
        // `canonicalize` looks the folder up: a link on the way to a share would already hand
        // the user's credentials to its host, so the walk that follows local links only comes first.
        .filter(|root| matches!(no_links::reach(&root.abs), no_links::Reach::Present(_)))
        .filter_map(|root| {
            Some(Known {
                canonical: fs::canonicalize(&root.abs).ok()?,
                target: LinkTarget {
                    folder: root.folder.clone(),
                    dir: root.dir.clone(),
                },
            })
        })
        .collect()
}

/// A skill folder that is a link, read through it when it points at a skill folder directly
/// inside one of the `known` skills folders; anything else is not followed.
fn follow_known(path: &Path, name: &str, known: &[Known]) -> Option<Found> {
    // Before `canonicalize` looks the link up: one that leads to a share is not followed.
    if !matches!(no_links::reach(path), no_links::Reach::Present(_)) {
        return None;
    }
    let target = fs::canonicalize(path).ok()?;
    if no_links::is_network_or_device(&target) {
        return None;
    }
    let parent = target.parent()?;
    let home = known.iter().find(|entry| entry.canonical == parent)?;
    if !fs::symlink_metadata(&target).ok()?.is_dir() {
        return None;
    }
    let mut found = read_skill(&target, name).ok()??;
    if !plain(&found.name) {
        return None;
    }
    found.link = Some(home.target.clone());
    Some(found)
}

/// Reads one skills folder: its skill folders in name order, problems appended to `problems`.
pub(crate) fn scan_dir(
    abs: &Path,
    known: &[Known],
    mut problem: impl FnMut(String, ProblemKind),
) -> Vec<Found> {
    if no_links::is_network_or_device(abs) {
        return Vec::new();
    }
    let is_dir = no_links::metadata(abs, Links::FollowLocal).is_ok_and(|meta| meta.is_dir());
    let Some(entries) = is_dir.then(|| fs::read_dir(abs).ok()).flatten() else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.') && name != SYNCED)
        .collect();
    names.sort();
    if names.len() > MAX_SKILLS {
        problem(names[MAX_SKILLS].clone(), ProblemKind::TooMany);
        names.truncate(MAX_SKILLS);
    }
    let mut found = Vec::new();
    for name in names {
        let path = abs.join(&name);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            problem(name, ProblemKind::Unreadable);
            continue;
        };
        if no_links::is_reparse_point(&meta) {
            match follow_known(&path, &name, known) {
                Some(skill) => found.push(skill),
                None => problem(name, ProblemKind::Link),
            }
            continue;
        }
        if !meta.is_dir() {
            continue;
        }
        match read_skill(&path, &name) {
            Ok(None) => {}
            Err(kind) => problem(name, kind),
            Ok(Some(skill)) if !plain(&skill.name) => problem(name, ProblemKind::InvalidName),
            Ok(Some(skill)) => found.push(skill),
        }
    }
    found
}

#[derive(Deserialize)]
struct PluginsFile {
    #[serde(default)]
    plugins: BTreeMap<String, Vec<PluginInstall>>,
}

#[derive(Deserialize)]
struct PluginInstall {
    #[serde(rename = "installPath")]
    install_path: Option<String>,
    #[serde(rename = "lastUpdated")]
    last_updated: Option<String>,
}

/// The skills of the installed Claude Code plugins: for each plugin the newest install whose
/// folder lies below Claude Code's `plugins` folder, its `skills/<name>/SKILL.md`. Read only.
/// `installed_plugins.json` is Claude Code's own file, its layout read from a 2.1.x install.
pub(crate) fn plugin_skills(dirs: &Dirs) -> Vec<(String, Found)> {
    let plugins_dir = dirs.claude_dir().join("plugins");
    let file = plugins_dir.join("installed_plugins.json");
    let Ok(Some(bytes)) = crate::persist::read_limited(&file, MAX_PLUGINS_FILE_BYTES) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_slice::<PluginsFile>(&bytes) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (key, installs) in parsed.plugins.iter().take(MAX_PLUGINS) {
        let plugin = key.split('@').next().unwrap_or(key);
        if !plain(plugin) {
            continue;
        }
        let newest = installs
            .iter()
            .filter_map(|install| {
                let path = PathBuf::from(install.install_path.as_deref()?);
                let inside = path.is_absolute()
                    && path.starts_with(&plugins_dir)
                    && !path
                        .components()
                        .any(|part| matches!(part, std::path::Component::ParentDir));
                (inside && path.join("skills").is_dir())
                    .then_some((install.last_updated.clone().unwrap_or_default(), path))
            })
            .max();
        let Some((_, path)) = newest else { continue };
        for skill in scan_dir(&path.join("skills"), &[], |_, _| {}) {
            out.push((plugin.to_owned(), skill));
        }
    }
    out
}

#[derive(Deserialize)]
struct UsageFile {
    #[serde(default, rename = "skillUsage")]
    skill_usage: Option<BTreeMap<String, serde_json::Value>>,
}

/// What Claude Code counted per skill, from `skillUsage` in `~/.claude.json`: `usageCount` and
/// `lastUsedAt` and nothing else of that file, which also holds account data. The key is
/// undocumented and may change; a missing, large or unexpected file gives no usage.
pub fn usage(dirs: &Dirs) -> BTreeMap<String, Usage> {
    let Ok(Some(bytes)) = crate::persist::read_limited(dirs.claude_json(), MAX_USAGE_FILE_BYTES)
    else {
        return BTreeMap::new();
    };
    let Ok(UsageFile {
        skill_usage: Some(map),
    }) = serde_json::from_slice::<UsageFile>(&bytes)
    else {
        return BTreeMap::new();
    };
    map.into_iter()
        .take(MAX_USAGE)
        .filter_map(|(name, entry)| {
            let count = entry.get("usageCount")?.as_u64()?;
            let last_used_at = entry
                .get("lastUsedAt")
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(0);
            Some((
                name,
                Usage {
                    count,
                    last_used_at,
                },
            ))
        })
        .collect()
}

/// Every skill on this computer: the global folders, those of the named project folders (at most
/// [`agent_defs::MAX_FOLDERS`], absolute) and the plugins'.
pub fn library(home: &Path, dirs: &Dirs, folders: &[PathBuf], sources: &[Source]) -> Library {
    let mut out = Library::default();
    let mut by_name: BTreeMap<String, Skill> = BTreeMap::new();
    let mut add = |name: String, found: Found, place: Place, managed: bool| {
        let skill = by_name.entry(name.clone()).or_insert_with(|| Skill {
            name,
            description: found.description.clone(),
            places: Vec::new(),
            readers: Vec::new(),
            notes: Vec::new(),
            differs: false,
            managed,
            origin: None,
            switches: Vec::new(),
            usage: None,
        });
        if skill.description.is_empty() {
            skill.description = found.description;
        }
        skill.notes = skill
            .notes
            .iter()
            .chain(&found.notes)
            .copied()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if skill.origin.is_none() {
            skill.origin = found.origin;
        }
        skill.places.push(place);
    };
    let all_roots = roots(home, dirs, folders, sources);
    let known = known_of(&all_roots);
    for root in &all_roots {
        let found = scan_dir(&root.abs, &known, |entry, problem| {
            out.problems.push(Problem {
                scope: root.scope,
                folder: root.folder.clone(),
                dir: root.dir.clone(),
                entry,
                problem,
            });
        });
        for skill in found {
            let place = Place {
                scope: root.scope,
                folder: root.folder.clone(),
                dir: root.dir.clone(),
                fingerprint: skill.fingerprint.clone(),
                readers: root.readers.clone(),
                link: skill.link.clone(),
            };
            add(skill.name.clone(), skill, place, true);
        }
    }
    for (plugin, skill) in plugin_skills(dirs) {
        let place = Place {
            scope: Scope::Plugin,
            folder: None,
            dir: plugin.clone(),
            fingerprint: skill.fingerprint.clone(),
            readers: sources
                .iter()
                .filter(|source| source.switch == Some(SkillSwitch::ClaudeOverrides))
                .map(|source| source.program.clone())
                .collect(),
            link: None,
        };
        let mut skill = skill;
        skill.origin = Some(Origin {
            kind: OriginKind::Plugin,
            detail: Some(plugin.clone()),
        });
        add(format!("{plugin}:{}", skill.name), skill, place, false);
    }

    let claude = skill_switch::claude_states(dirs);
    let codex = skill_switch::codex_disabled(dirs);
    let org = skill_switch::managed_overrides(dirs);
    let used = usage(dirs);
    let order: Vec<&str> = sources
        .iter()
        .map(|source| source.program.as_str())
        .collect();
    for skill in by_name.values_mut() {
        let readers: HashSet<&String> = skill
            .places
            .iter()
            .flat_map(|place| &place.readers)
            .collect();
        skill.readers = order
            .iter()
            .filter(|program| readers.iter().any(|reader| reader.as_str() == **program))
            .map(|program| (*program).to_owned())
            .collect();
        let fingerprints: HashSet<&String> = skill
            .places
            .iter()
            .map(|place| &place.fingerprint)
            .collect();
        skill.differs = fingerprints.len() > 1;
        let by_org = org.contains(&skill.name);
        if by_org && !skill.notes.contains(&Note::Managed) {
            skill.notes.push(Note::Managed);
        }
        // Claude Code keys its overrides by the name in the frontmatter, Hangar by the folder:
        // with the two apart a switch could land on another skill, so there is none.
        if skill.managed && !skill.notes.contains(&Note::NameMismatch) {
            skill.switches = skill
                .readers
                .iter()
                .filter_map(|program| {
                    let switch = sources
                        .iter()
                        .find(|source| &source.program == program)?
                        .switch?;
                    if by_org && switch == SkillSwitch::ClaudeOverrides {
                        return None;
                    }
                    let state = match switch {
                        SkillSwitch::ClaudeOverrides => {
                            claude.get(&skill.name).copied().unwrap_or(State::On)
                        }
                        SkillSwitch::CodexConfig => {
                            if codex.contains(&skill.name) {
                                State::Off
                            } else {
                                State::On
                            }
                        }
                    };
                    Some(Switch {
                        program: program.clone(),
                        state,
                    })
                })
                .collect();
        }
        skill.usage = used.get(&skill.name).copied();
    }
    out.skills = by_name.into_values().collect();
    out
}

// ---------------------------------------------------------------------------------------------
// The agents' tasks

/// What the window names for a task started as an agent session.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRef {
    /// The skill the task is about; none for a new skill.
    pub name: Option<String>,
    /// The skills folder the skill lies in, as in the listing (`.claude/skills`).
    pub dir: Option<String>,
    /// The folder is below the project folder the session starts in, not the home folder.
    #[serde(default)]
    pub project: bool,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TaskError {
    #[error("The program has no skills folder")]
    NoFolder,
    #[error("The skill name is not valid")]
    InvalidName,
    #[error("Not a skills folder of any known program")]
    UnknownFolder,
    #[error("Skill prompts are missing from the agent catalog")]
    NoPrompts,
}

/// The first prompt of a skill task, filled from checked values only: the skill's name passes
/// [`skill_switch::valid_skill_name`], the folder is one a catalog program lists (`known`) or,
/// for a new skill, the first folder of the program that starts.
pub fn prompt_text(
    prompts: Option<&StartPrompts>,
    prompt: StartPrompt,
    skill: Option<&SkillRef>,
    program: Option<&SkillDirs>,
    known: &[&SkillDirs],
) -> Result<String, TaskError> {
    let prompts = prompts.ok_or(TaskError::NoPrompts)?;
    let project = skill.is_some_and(|skill| skill.project);
    let list = |dirs: &SkillDirs| {
        if project {
            dirs.project.clone()
        } else {
            dirs.global.clone()
        }
    };
    let shown = |dir: &str| {
        if project {
            dir.to_owned()
        } else {
            format!("~/{dir}")
        }
    };
    match prompt {
        StartPrompt::SkillCreate => {
            let dir = program
                .and_then(|dirs| list(dirs).into_iter().next())
                .ok_or(TaskError::NoFolder)?;
            Ok(prompts.filled(prompt, "", &shown(&dir)))
        }
        StartPrompt::SkillRevise | StartPrompt::SkillUpdate => {
            let skill = skill.ok_or(TaskError::InvalidName)?;
            let name = skill.name.as_deref().ok_or(TaskError::InvalidName)?;
            if !plain(name) {
                return Err(TaskError::InvalidName);
            }
            let dir = skill.dir.as_deref().ok_or(TaskError::UnknownFolder)?;
            if !known
                .iter()
                .any(|dirs| list(dirs).iter().any(|entry| entry == dir))
            {
                return Err(TaskError::UnknownFolder);
            }
            Ok(prompts.filled(prompt, name, &shown(dir)))
        }
        StartPrompt::Worktree => Err(TaskError::NoPrompts),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn sources() -> Vec<Source> {
        let dirs = |global: &[&str], project: &[&str]| SkillDirs {
            global: global.iter().map(|s| (*s).to_owned()).collect(),
            project: project.iter().map(|s| (*s).to_owned()).collect(),
        };
        vec![
            Source {
                program: "claude".into(),
                dirs: dirs(&[".claude/skills"], &[".claude/skills"]),
                switch: Some(SkillSwitch::ClaudeOverrides),
            },
            Source {
                program: "codex".into(),
                dirs: dirs(&[".agents/skills"], &[".agents/skills"]),
                switch: Some(SkillSwitch::CodexConfig),
            },
            Source {
                program: "opencode".into(),
                dirs: dirs(
                    &[
                        ".config/opencode/skills",
                        ".claude/skills",
                        ".agents/skills",
                    ],
                    &[".claude/skills"],
                ),
                switch: None,
            },
        ]
    }

    fn skill(base: &Path, dir: &str, name: &str, text: &str) {
        let folder = dir
            .split('/')
            .fold(base.to_owned(), |p, part| p.join(part))
            .join(name);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("SKILL.md"), text).unwrap();
    }

    const PDF: &str = "---\nname: pdf-tools\ndescription: Fill and read PDFs: forms, tables\nallowed-tools: Bash(python:*)\n---\nBody\n";

    #[test]
    fn one_entry_per_name_with_every_place_and_reader() {
        let home = TempDir::new("skills-scan");
        skill(home.path(), ".claude/skills", "pdf-tools", PDF);
        skill(
            home.path(),
            ".agents/skills",
            "pdf-tools",
            &PDF.replace('\n', "\r\n"),
        );
        skill(
            home.path(),
            ".agents/skills",
            "only-agents",
            "---\nname: only-agents\ndescription: x\n---\n",
        );
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let names: Vec<&str> = library.skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["only-agents", "pdf-tools"]);
        let pdf = &library.skills[1];
        assert_eq!(pdf.places.len(), 2);
        assert_eq!(pdf.readers, ["claude", "codex", "opencode"]);
        // The same text with other line ends is no difference.
        assert!(!pdf.differs);
        assert_eq!(pdf.description, "Fill and read PDFs: forms, tables");
        assert_eq!(pdf.notes, [Note::AllowedTools]);
        let programs: Vec<&str> = pdf.switches.iter().map(|s| s.program.as_str()).collect();
        assert_eq!(programs, ["claude", "codex"]);
        let only = &library.skills[0];
        assert_eq!(only.readers, ["codex", "opencode"]);
        assert_eq!(only.switches.len(), 1);
    }

    #[test]
    fn copies_that_differ_are_flagged() {
        let home = TempDir::new("skills-differ");
        skill(
            home.path(),
            ".claude/skills",
            "a",
            "---\nname: a\ndescription: one\n---\n",
        );
        skill(
            home.path(),
            ".agents/skills",
            "a",
            "---\nname: a\ndescription: two\n---\n",
        );
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        assert!(library.skills[0].differs);
    }

    #[test]
    fn dot_folders_synced_files_and_folders_without_skill_md_are_left_out() {
        let home = TempDir::new("skills-hidden");
        let base = home.path().join(".claude").join("skills");
        skill(
            home.path(),
            ".claude/skills/.trash",
            "old",
            "---\nname: old\ndescription: x\n---\n",
        );
        skill(
            home.path(),
            ".claude/skills/synced",
            "cloud",
            "---\nname: cloud\ndescription: x\n---\n",
        );
        fs::create_dir_all(base.join("empty-folder")).unwrap();
        fs::write(base.join("README.md"), "x").unwrap();
        skill(
            home.path(),
            ".claude/skills",
            "real",
            "---\nname: real\ndescription: x\n---\n",
        );
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let names: Vec<&str> = library.skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["real"]);
        assert!(library.problems.is_empty());
    }

    #[test]
    fn a_broken_frontmatter_is_tolerated_and_a_broken_file_is_a_problem() {
        let home = TempDir::new("skills-broken");
        skill(
            home.path(),
            ".claude/skills",
            "plain",
            "No frontmatter at all.\n",
        );
        skill(
            home.path(),
            ".claude/skills",
            "colon",
            "---\nname: other\ndescription: Backend: logic, APIs\nhooks:\n  Stop: x\n---\n",
        );
        skill(
            home.path(),
            ".claude/skills",
            "Bad Name",
            "---\ndescription: x\n---\n",
        );
        skill(
            home.path(),
            ".claude/skills",
            "big",
            &"x".repeat(MAX_FILE_BYTES + 1),
        );
        let folder = home.path().join(".claude").join("skills").join("binary");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("SKILL.md"), [0xff, 0xfe, 0x00]).unwrap();
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let plain = library.skills.iter().find(|s| s.name == "plain").unwrap();
        assert_eq!(plain.notes, [Note::NoDescription]);
        let colon = library.skills.iter().find(|s| s.name == "colon").unwrap();
        assert_eq!(colon.description, "Backend: logic, APIs");
        assert_eq!(colon.notes, [Note::Hooks, Note::NameMismatch]);
        let mut problems: Vec<(String, ProblemKind)> = library
            .problems
            .iter()
            .map(|p| (p.entry.clone(), p.problem))
            .collect();
        problems.sort();
        assert_eq!(
            problems,
            [
                ("Bad Name".to_owned(), ProblemKind::InvalidName),
                ("big".to_owned(), ProblemKind::TooLarge),
                ("binary".to_owned(), ProblemKind::NotText),
            ]
        );
    }

    #[test]
    fn scripts_and_a_git_checkout_show_as_notes_and_origin() {
        let home = TempDir::new("skills-notes");
        skill(
            home.path(),
            ".claude/skills",
            "runner",
            "---\nname: runner\ndescription: x\n---\n",
        );
        let dir = home.path().join(".claude").join("skills").join("runner");
        fs::create_dir_all(dir.join("scripts")).unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        skill(
            home.path(),
            ".claude/skills",
            "sourced",
            "---\nname: sourced\ndescription: x\nsource: https://example.test/skills\n---\n",
        );
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let runner = library.skills.iter().find(|s| s.name == "runner").unwrap();
        assert_eq!(runner.notes, [Note::Scripts]);
        assert_eq!(
            runner.origin.as_ref().map(|o| o.kind),
            Some(OriginKind::Git)
        );
        let sourced = library.skills.iter().find(|s| s.name == "sourced").unwrap();
        assert_eq!(
            sourced.origin,
            Some(Origin {
                kind: OriginKind::Frontmatter,
                detail: Some("https://example.test/skills".into())
            })
        );
    }

    #[test]
    fn project_folders_are_read_below_their_own_dirs_only() {
        let home = TempDir::new("skills-home");
        let project = TempDir::new("skills-project");
        skill(
            project.path(),
            ".claude/skills",
            "local",
            "---\nname: local\ndescription: x\n---\n",
        );
        skill(
            project.path(),
            ".agents/skills",
            "elsewhere",
            "---\nname: elsewhere\ndescription: x\n---\n",
        );
        let folders = [project.path().to_owned(), PathBuf::from("relative")];
        let library = library(home.path(), &Dirs::under(home.path()), &folders, &sources());
        let names: Vec<&str> = library.skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["elsewhere", "local"]);
        let local = &library.skills[1];
        assert_eq!(local.places[0].scope, Scope::Project);
        assert_eq!(local.places[0].folder.as_deref(), Some(project.path()));
        assert_eq!(local.readers, ["claude", "opencode"]);
    }

    #[test]
    fn plugin_skills_are_shown_and_not_switchable() {
        let home = TempDir::new("skills-plugin");
        let install = home
            .path()
            .join(".claude")
            .join("plugins")
            .join("cache")
            .join("market")
            .join("kit")
            .join("1.0.0");
        skill(
            &install,
            "skills",
            "helper",
            "---\nname: helper\ndescription: Plugin helper\n---\n",
        );
        let outside = TempDir::new("skills-outside");
        skill(
            outside.path(),
            "skills",
            "stolen",
            "---\nname: stolen\ndescription: x\n---\n",
        );
        let json = serde_json::json!({
            "version": 2,
            "plugins": {
                "kit@market": [{"installPath": install, "lastUpdated": "2026-01-01"}],
                "evil@market": [{"installPath": outside.path()}]
            }
        });
        let file = home
            .path()
            .join(".claude")
            .join("plugins")
            .join("installed_plugins.json");
        fs::write(file, json.to_string()).unwrap();
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let names: Vec<&str> = library.skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["kit:helper"]);
        let helper = &library.skills[0];
        assert!(!helper.managed && helper.switches.is_empty());
        assert_eq!(
            helper.origin.as_ref().map(|o| o.kind),
            Some(OriginKind::Plugin)
        );
    }

    #[test]
    fn usage_takes_only_the_counts_and_the_switch_state_shows() {
        let home = TempDir::new("skills-usage");
        skill(
            home.path(),
            ".claude/skills",
            "used",
            "---\nname: used\ndescription: x\n---\n",
        );
        fs::write(
            home.path().join(".claude.json"),
            serde_json::json!({
                "oauthAccount": {"emailAddress": "someone@example.test"},
                "skillUsage": {
                    "used": {"usageCount": 7, "lastUsedAt": 1_700_000_000_000_u64, "extra": "x"},
                    "odd": {"usageCount": "many"}
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            home.path().join(".claude").join("settings.json"),
            "{\"skillOverrides\": {\"used\": \"off\"}}",
        )
        .unwrap();
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let used = &library.skills[0];
        assert_eq!(
            used.usage,
            Some(Usage {
                count: 7,
                last_used_at: 1_700_000_000_000
            })
        );
        assert_eq!(used.switches[0].state, State::Off);
        // A usage entry without a skill on disk is not invented into the list.
        assert_eq!(library.skills.len(), 1);
    }

    #[test]
    fn a_missing_or_broken_usage_file_gives_nothing() {
        let home = TempDir::new("skills-nousage");
        assert!(usage(&Dirs::under(home.path())).is_empty());
        fs::write(home.path().join(".claude.json"), "{broken").unwrap();
        assert!(usage(&Dirs::under(home.path())).is_empty());
        fs::write(home.path().join(".claude.json"), "{\"skillUsage\": null}").unwrap();
        assert!(usage(&Dirs::under(home.path())).is_empty());
    }

    /// A link from `link` to `target`: a symlink, on Windows a junction (no privilege needed).
    fn make_link(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            let status = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        }
    }

    #[test]
    fn a_link_into_a_known_skills_folder_is_followed_and_any_other_is_a_problem() {
        let home = TempDir::new("skills-link");
        let outside = TempDir::new("skills-link-outside");
        let text = "---\nname: shared\ndescription: x\n---\n";
        skill(home.path(), ".agents/skills", "shared", text);
        // Another known folder links to it, as `npx skills` leaves them.
        let claude = home.path().join(".claude").join("skills");
        fs::create_dir_all(&claude).unwrap();
        make_link(
            &home.path().join(".agents").join("skills").join("shared"),
            &claude.join("shared"),
        );
        // Outside every known folder; and inside one, but not directly.
        skill(
            outside.path(),
            "x",
            "stolen",
            "---\nname: stolen\ndescription: x\n---\n",
        );
        make_link(
            &outside.path().join("x").join("stolen"),
            &claude.join("stolen"),
        );
        skill(
            home.path(),
            ".agents/skills/nested",
            "deep",
            "---\nname: deep\ndescription: x\n---\n",
        );
        make_link(
            &home
                .path()
                .join(".agents")
                .join("skills")
                .join("nested")
                .join("deep"),
            &claude.join("deep"),
        );
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let names: Vec<&str> = library.skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["shared"]);
        let shared = &library.skills[0];
        assert_eq!(shared.places.len(), 2);
        assert!(!shared.differs);
        let linked = shared
            .places
            .iter()
            .find(|place| place.link.is_some())
            .unwrap();
        assert_eq!(linked.dir, ".claude/skills");
        assert_eq!(
            linked.link,
            Some(LinkTarget {
                folder: None,
                dir: ".agents/skills".into()
            })
        );
        let mut problems: Vec<&str> = library.problems.iter().map(|p| p.entry.as_str()).collect();
        problems.sort_unstable();
        assert_eq!(problems, ["deep", "stolen"]);
        assert!(library
            .problems
            .iter()
            .all(|p| p.problem == ProblemKind::Link));
    }

    /// A skills folder that is a link to a share is looked up by `canonicalize` only after the
    /// walk found no link leaving the machine; one that does is no known folder and no skill.
    #[test]
    fn links_off_this_machine_are_not_resolved() {
        let home = TempDir::new("skills-remote");
        let text = "---\nname: shared\ndescription: x\n---\n";
        skill(home.path(), ".agents/skills", "shared", text);
        let claude = home.path().join(".claude").join("skills");
        fs::create_dir_all(&claude).unwrap();
        let link = claude.join("shared");
        make_link(
            &home.path().join(".agents").join("skills").join("shared"),
            &link,
        );
        no_links::tests::pretend_remote(&link);
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let problems: Vec<(&str, ProblemKind)> = library
            .problems
            .iter()
            .map(|p| (p.entry.as_str(), p.problem))
            .collect();
        assert_eq!(problems, [("shared", ProblemKind::Link)]);

        let folder = TempDir::new("skills-remote-root");
        fs::create_dir_all(folder.path().join(".claude").join("skills")).unwrap();
        let root = |abs: PathBuf| Root {
            scope: Scope::Global,
            folder: None,
            dir: ".claude/skills".into(),
            abs,
            readers: Vec::new(),
        };
        let abs = folder.path().join(".claude").join("skills");
        assert_eq!(known_of(&[root(abs.clone())]).len(), 1);
        no_links::tests::pretend_remote(&folder.path().join(".claude"));
        assert!(known_of(&[root(abs)]).is_empty());
    }

    #[test]
    fn a_skill_whose_name_differs_from_its_folder_gets_no_switch() {
        let home = TempDir::new("skills-mismatch");
        skill(
            home.path(),
            ".claude/skills",
            "folder-name",
            "---\nname: other-name\ndescription: x\n---\n",
        );
        skill(
            home.path(),
            ".claude/skills",
            "fine",
            "---\nname: fine\ndescription: x\n---\n",
        );
        let library = library(home.path(), &Dirs::under(home.path()), &[], &sources());
        let odd = library
            .skills
            .iter()
            .find(|s| s.name == "folder-name")
            .unwrap();
        assert!(odd.notes.contains(&Note::NameMismatch));
        assert!(odd.switches.is_empty());
        let fine = library.skills.iter().find(|s| s.name == "fine").unwrap();
        assert_eq!(fine.switches.len(), 1);
    }

    #[test]
    fn a_skill_the_organization_sets_has_no_claude_switch_but_keeps_codex_s() {
        let home = TempDir::new("skills-org");
        let managed = TempDir::new("skills-org-dir");
        fs::write(
            managed.path().join("managed-settings.json"),
            "{\"skillOverrides\": {\"policy\": \"off\"}}",
        )
        .unwrap();
        let text = "---\nname: policy\ndescription: x\n---\n";
        skill(home.path(), ".claude/skills", "policy", text);
        skill(home.path(), ".agents/skills", "policy", text);
        skill(
            home.path(),
            ".claude/skills",
            "free",
            "---\nname: free\ndescription: x\n---\n",
        );
        let dirs = Dirs::under(home.path()).with_managed(managed.path().to_owned());
        let library = library(home.path(), &dirs, &[], &sources());
        let policy = library.skills.iter().find(|s| s.name == "policy").unwrap();
        assert!(policy.notes.contains(&Note::Managed));
        let programs: Vec<&str> = policy.switches.iter().map(|s| s.program.as_str()).collect();
        assert_eq!(programs, ["codex"]);
        let free = library.skills.iter().find(|s| s.name == "free").unwrap();
        assert!(!free.notes.contains(&Note::Managed) && free.switches.len() == 1);
    }

    #[test]
    fn the_environment_folders_are_scanned_and_read() {
        let home = TempDir::new("skills-env");
        let moved = home.path().join("my-claude");
        let codex = home.path().join("my-codex");
        skill(
            &moved,
            "skills",
            "in-claude",
            "---\nname: in-claude\ndescription: x\n---\n",
        );
        skill(
            &codex,
            "skills",
            "in-codex",
            "---\nname: in-codex\ndescription: x\n---\n",
        );
        // Not below the moved folders: not read.
        skill(
            home.path(),
            ".claude/skills",
            "stale",
            "---\nname: stale\ndescription: x\n---\n",
        );
        fs::write(
            moved.join(".claude.json"),
            "{\"skillUsage\": {\"in-claude\": {\"usageCount\": 2, \"lastUsedAt\": 5}}}",
        )
        .unwrap();
        let dirs = Dirs::resolve(
            home.path(),
            Some(moved.to_string_lossy().into_owned()),
            Some(codex.to_string_lossy().into_owned()),
            None,
        );
        let mut sources = sources();
        sources[1].dirs.global.push(".codex/skills".into());
        let library = library(home.path(), &dirs, &[], &sources);
        let names: Vec<&str> = library.skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["in-claude", "in-codex"]);
        assert_eq!(library.skills[0].usage.map(|u| u.count), Some(2));
    }

    fn prompts() -> StartPrompts {
        StartPrompts {
            worktree: "w".into(),
            skill_create: "Create in {dir}.".into(),
            skill_revise: "Revise {skill} in {dir}.".into(),
            skill_update: "Update {skill} in {dir}.".into(),
        }
    }

    #[test]
    fn task_prompts_use_checked_values_only() {
        let sources = sources();
        let claude = &sources[0].dirs;
        let known: Vec<&SkillDirs> = sources.iter().map(|s| &s.dirs).collect();
        let prompts = prompts();
        let global = SkillRef {
            name: None,
            dir: None,
            project: false,
        };
        assert_eq!(
            prompt_text(
                Some(&prompts),
                StartPrompt::SkillCreate,
                Some(&global),
                Some(claude),
                &known
            )
            .unwrap(),
            "Create in ~/.claude/skills."
        );
        let project = SkillRef {
            project: true,
            ..global.clone()
        };
        assert_eq!(
            prompt_text(
                Some(&prompts),
                StartPrompt::SkillCreate,
                Some(&project),
                Some(claude),
                &known
            )
            .unwrap(),
            "Create in .claude/skills."
        );
        let revise = SkillRef {
            name: Some("pdf-tools".into()),
            dir: Some(".agents/skills".into()),
            project: false,
        };
        assert_eq!(
            prompt_text(
                Some(&prompts),
                StartPrompt::SkillRevise,
                Some(&revise),
                Some(claude),
                &known
            )
            .unwrap(),
            "Revise pdf-tools in ~/.agents/skills."
        );
        let bad_name = SkillRef {
            name: Some("x; rm".into()),
            ..revise.clone()
        };
        assert_eq!(
            prompt_text(
                Some(&prompts),
                StartPrompt::SkillUpdate,
                Some(&bad_name),
                Some(claude),
                &known
            ),
            Err(TaskError::InvalidName)
        );
        for dir in ["../etc", "/etc", ".claude/skills/../x", "other"] {
            let bad = SkillRef {
                dir: Some(dir.into()),
                ..revise.clone()
            };
            assert_eq!(
                prompt_text(
                    Some(&prompts),
                    StartPrompt::SkillRevise,
                    Some(&bad),
                    Some(claude),
                    &known
                ),
                Err(TaskError::UnknownFolder),
                "{dir}"
            );
        }
        assert_eq!(
            prompt_text(Some(&prompts), StartPrompt::SkillCreate, None, None, &known),
            Err(TaskError::NoFolder)
        );
        assert_eq!(
            prompt_text(None, StartPrompt::SkillCreate, None, Some(claude), &known),
            Err(TaskError::NoPrompts)
        );
    }
}
