//! What the settings sync reads from and writes to disk (ADR 0048): `profiles.toml` and the
//! person's own global sub-agent definitions. The window's settings do not pass here; they come
//! through the window. Everything a bundle names is checked again before it touches a file: the
//! id picks the file name, so only `agent:<valid name>` ever reaches `~/.claude/agents`, never a
//! name of Hangar's own crew, never a link, and a definition has to parse.

use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;

use crate::agent_defs;
use crate::bundled_agents::BUNDLED;
use crate::no_links;
use crate::profile;
use crate::settings_sync::{agent_id, Change, Current, Kind, MAX_PROFILES_BYTES, PROFILES_ID};

/// Runs a closure while `profiles.toml` may not be changed by Settings (the app's edit lock).
pub type WithLock = Arc<dyn Fn(&mut dyn FnMut()) + Send + Sync>;

#[derive(Debug, thiserror::Error)]
pub enum FilesError {
    #[error("{0}")]
    Io(String),
}

impl From<io::Error> for FilesError {
    fn from(error: io::Error) -> Self {
        Self::Io(error.to_string())
    }
}

impl From<agent_defs::DefError> for FilesError {
    fn from(error: agent_defs::DefError) -> Self {
        Self::Io(error.to_string())
    }
}

/// What a change did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Applied {
    pub profiles: bool,
    pub agents: u32,
    /// Ids that were not written or removed, for any reason. The sync keeps what it knew of
    /// them, so a refusal is neither undone nor sent as a change of this computer's.
    pub skipped: Vec<String>,
    /// Sub-agents left out because they set hooks, MCP servers or a permission mode.
    pub refused_agents: Vec<String>,
}

/// What is on this device now.
#[derive(Debug, Clone, Default)]
pub struct FilesRead {
    pub things: Vec<Current>,
    /// Ids of files that exist but could not be read or are not acceptable (a link, too large,
    /// not parseable). They are no things and no removals either.
    pub unreadable: BTreeSet<String>,
}

#[derive(Clone)]
pub struct Files {
    /// The folder of `profiles.toml`.
    pub config_dir: PathBuf,
    /// The home folder whose `.claude/agents` holds the definitions.
    pub home: PathBuf,
    pub lock: WithLock,
}

/// LF line ends, so one text has one hash on every system.
fn lf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

fn is_crew(name: &str) -> bool {
    BUNDLED.iter().any(|bundled| bundled.name == name)
}

/// A name a bundle may create a file for: valid, not Hangar's own crew, no Windows device name.
fn acceptable_name(name: &str) -> bool {
    agent_defs::valid_name(name) && !is_crew(name) && !agent_defs::is_device_name(name)
}

/// What a write step did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    Done,
    /// Nothing to do: already as wanted.
    Same,
    Skipped,
    Refused,
}

impl Files {
    /// The profiles file (unless it is still the template) and the own definitions, as they are
    /// now.
    pub fn read(&self) -> Result<FilesRead, FilesError> {
        let mut read = FilesRead::default();
        match self.read_profiles() {
            ProfilesRead::Text(text) => read.things.push(Current {
                id: PROFILES_ID.to_owned(),
                kind: Kind::Profiles,
                value: text,
            }),
            ProfilesRead::Unreadable => {
                read.unreadable.insert(PROFILES_ID.to_owned());
            }
            ProfilesRead::Nothing => {}
        }
        self.read_agents(&mut read)?;
        Ok(read)
    }

    fn read_profiles(&self) -> ProfilesRead {
        let path = self.config_dir.join(profile::FILE_NAME);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            return ProfilesRead::Nothing;
        };
        if !meta.is_file()
            || no_links::is_reparse_point(&meta)
            || usize::try_from(meta.len()).map_or(true, |len| len > MAX_PROFILES_BYTES)
        {
            return ProfilesRead::Unreadable;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            return ProfilesRead::Unreadable;
        };
        let text = lf(&text);
        // The template a first start writes is no setup of the person's own. A broken file is
        // kept out of the bundle (it would only break the other computers) but is not a removal.
        if text.trim() == lf(profile::DEFAULT_PROFILES).trim() {
            return ProfilesRead::Nothing;
        }
        if profile::parse(&text).is_err() {
            return ProfilesRead::Unreadable;
        }
        ProfilesRead::Text(text)
    }

    fn read_agents(&self, read: &mut FilesRead) -> Result<(), FilesError> {
        let dir = agent_defs::agents_dir(&self.home);
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        let mut names: Vec<String> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter_map(|file| file.strip_suffix(".md").map(str::to_owned))
            .filter(|name| acceptable_name(name))
            .collect();
        // By name, so that the same definitions are over the limit on every run.
        names.sort();
        let mut things = Vec::new();
        for (index, name) in names.iter().enumerate() {
            let id = agent_id(name);
            // Beyond the limit a definition is there but not taken: never read as removed.
            let text = if index < agent_defs::MAX_FILES {
                read_agent_file(&dir.join(format!("{name}.md")), name)
            } else {
                None
            };
            match text {
                Some(text) => things.push(Current {
                    id,
                    kind: Kind::Agent,
                    value: text,
                }),
                None => {
                    read.unreadable.insert(id);
                }
            }
        }
        read.things.extend(things);
        Ok(())
    }

    /// Writes the profile and agent changes (settings are the window's). A text that does not
    /// pass its check is skipped, not an error. `read` is what [`Files::read`] reported before the
    /// changes were planned: a file that differs from it now was edited meanwhile and is left
    /// alone (skipped), so a change made here between reading and writing is never lost.
    pub fn apply(&self, changes: &[Change], read: &[Current]) -> Result<Applied, FilesError> {
        let held = |id: &str| {
            read.iter()
                .find(|thing| thing.id == id)
                .map(|thing| thing.value.as_str())
        };
        let mut applied = Applied::default();
        let mut failure: Option<FilesError> = None;
        for change in changes {
            let expected = held(&change.id);
            let result = match change.kind {
                Kind::Setting => Ok(Step::Same),
                Kind::Profiles => self.apply_profiles(change.value.as_deref(), expected),
                Kind::Agent => self.apply_agent(&change.id, change.value.as_deref(), expected),
            };
            match result {
                Ok(Step::Done) if change.kind == Kind::Agent => applied.agents += 1,
                Ok(Step::Done) => applied.profiles = true,
                Ok(Step::Same) => {}
                Ok(Step::Skipped) => applied.skipped.push(change.id.clone()),
                Ok(Step::Refused) => {
                    applied.skipped.push(change.id.clone());
                    if let Some(name) = change.id.strip_prefix("agent:") {
                        applied.refused_agents.push(name.to_owned());
                    }
                }
                Err(error) => {
                    applied.skipped.push(change.id.clone());
                    failure = failure.or(Some(error));
                }
            }
        }
        failure.map_or(Ok(applied), Err)
    }

    /// Writes a `profiles.toml` the person confirmed. `expected` is what this computer's file
    /// held when the text was offered: a file edited since is left alone (`false`).
    pub fn apply_confirmed_profiles(
        &self,
        text: &str,
        expected: Option<&str>,
    ) -> Result<bool, FilesError> {
        Ok(self.apply_profiles(Some(text), expected)? == Step::Done)
    }

    /// The text of `profiles.toml` as [`Files::read`] would report it.
    pub fn current_profiles(&self) -> Option<String> {
        match self.read_profiles() {
            ProfilesRead::Text(text) => Some(text),
            _ => None,
        }
    }

    /// `expected` is the file as it was read (`None`: the template or no file); it is compared
    /// again inside the edit lock, right before the write.
    fn apply_profiles(
        &self,
        value: Option<&str>,
        expected: Option<&str>,
    ) -> Result<Step, FilesError> {
        // A deletion on another computer returns this one to the template, never removes the
        // file: a missing profiles.toml would be written again at the next start anyway.
        let text = match value {
            Some(text) => {
                if text.len() > MAX_PROFILES_BYTES || profile::parse(text).is_err() {
                    return Ok(Step::Skipped);
                }
                text.to_owned()
            }
            None => profile::DEFAULT_PROFILES.to_owned(),
        };
        let path = self.config_dir.join(profile::FILE_NAME);
        let mut outcome: Result<Step, FilesError> = Ok(Step::Same);
        (self.lock)(&mut || {
            outcome = (|| {
                // A file that does not parse is neither "the template" nor "unchanged": whatever
                // it is, it is the person's to mend, never replaced here.
                let now = match self.read_profiles() {
                    ProfilesRead::Text(text) => Some(text),
                    ProfilesRead::Nothing => None,
                    ProfilesRead::Unreadable => return Ok(Step::Skipped),
                };
                if now.as_deref() != expected {
                    return Ok(Step::Skipped);
                }
                if let Ok(meta) = fs::symlink_metadata(&path) {
                    if !meta.is_file() || no_links::is_reparse_point(&meta) {
                        return Ok(Step::Skipped);
                    }
                    if fs::read_to_string(&path).is_ok_and(|held| lf(&held) == lf(&text)) {
                        return Ok(Step::Same);
                    }
                } else {
                    fs::create_dir_all(&self.config_dir)?;
                }
                crate::persist::write_atomic(&path, text.as_bytes())?;
                Ok(Step::Done)
            })();
        });
        outcome
    }

    fn apply_agent(
        &self,
        id: &str,
        value: Option<&str>,
        expected: Option<&str>,
    ) -> Result<Step, FilesError> {
        let Some(name) = id.strip_prefix("agent:") else {
            return Ok(Step::Skipped);
        };
        if !acceptable_name(name) {
            return Ok(Step::Skipped);
        }
        // Nothing is written to, or removed from, a folder that lies off this machine, whether or
        // not the file is there already.
        let dir = agent_defs::agents_dir(&self.home);
        if no_links::is_network_or_device(&dir) {
            return Ok(Step::Skipped);
        }
        let path = dir.join(format!("{name}.md"));
        let existing = fs::symlink_metadata(&path).ok();
        if let Some(meta) = &existing {
            if !meta.is_file() || no_links::is_reparse_point(meta) {
                return Ok(Step::Skipped);
            }
        }
        // Edited, created or broken since it was read: not this run's to replace or remove.
        if existing.is_some() != expected.is_some()
            || (existing.is_some() && read_agent_file(&path, name).as_deref() != expected)
        {
            return Ok(Step::Skipped);
        }
        let Some(text) = value else {
            return if existing.is_some() {
                fs::remove_file(&path)?;
                Ok(Step::Done)
            } else {
                Ok(Step::Same)
            };
        };
        if text.len() > agent_defs::MAX_FILE_BYTES {
            return Ok(Step::Skipped);
        }
        // The file name is the name Claude Code lists the definition under, so the two must agree.
        let Ok(parsed) = agent_defs::parse_def(text) else {
            return Ok(Step::Skipped);
        };
        if parsed.name != name {
            return Ok(Step::Skipped);
        }
        // Hooks, MCP servers and a permission mode run things or lift limits: they are never
        // taken over from another computer. Not "the fields we know are bad" but "only the
        // fields we know are harmless": YAML has more spellings of a key than the reader here
        // understands (quoted, `? key`, merge keys, flow mappings), and Claude Code's reader may
        // understand one that this one does not.
        if !parsed.extras.is_empty() || !frontmatter_allowed(text) {
            return Ok(Step::Refused);
        }
        let bytes = agent_defs::file_bytes(text);
        if existing.is_some() {
            crate::persist::write_atomic(&path, &bytes)?;
            return Ok(Step::Done);
        }
        let dir = agent_defs::global_dir(&self.home)?;
        Ok(if agent_defs::write_exact(&dir, name, &bytes)? {
            Step::Done
        } else {
            Step::Skipped
        })
    }
}

/// Frontmatter keys a definition from another computer may set.
const ALLOWED_KEYS: [&str; 7] = [
    "name",
    "description",
    "tools",
    "disallowedTools",
    "model",
    "color",
    "maxTurns",
];

/// Whether every top-level line of the frontmatter is a bare allowed key (`key: value`), a
/// comment or blank; indented lines belong to the key above. Any other line, anything that is not
/// a plain line break, and any control character refuses the text.
pub(crate) fn frontmatter_allowed(text: &str) -> bool {
    let text = lf(text);
    let mut lines = text.split('\n');
    if lines.next() != Some("---") {
        return false;
    }
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    for line in lines {
        if line.trim_end() == "---" {
            return true;
        }
        // A lone CR, NEL or a Unicode line break would split a line for a YAML reader that this
        // check does not split.
        if line
            .chars()
            .any(|c| (c.is_control() && c != '\t') || matches!(c, '\u{2028}' | '\u{2029}'))
        {
            return false;
        }
        // A tab never indents in YAML; readers differ on what it means at the start of a line.
        if line.starts_with('\t') {
            return false;
        }
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with(' ') {
            // Belongs to the key above; with no key above it belongs to nothing.
            if seen.is_empty() {
                return false;
            }
            continue;
        }
        let Some((key, rest)) = line.split_once(':') else {
            return false;
        };
        if !ALLOWED_KEYS.contains(&key)
            || !(rest.is_empty() || rest.starts_with([' ', '\t']))
            || !seen.insert(key)
        {
            return false;
        }
    }
    // No closing line: not a definition.
    false
}

enum ProfilesRead {
    Text(String),
    Nothing,
    Unreadable,
}

/// The text of one own definition, or `None` when the file is not one the sync may take: not a
/// plain file, too large, unreadable, not a definition, or named differently inside.
fn read_agent_file(path: &std::path::Path, name: &str) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file()
        || no_links::is_reparse_point(&meta)
        || usize::try_from(meta.len()).map_or(true, |len| len > agent_defs::MAX_FILE_BYTES)
    {
        return None;
    }
    let text = lf(&fs::read_to_string(path).ok()?);
    let parsed = agent_defs::parse_def(&text).ok()?;
    (parsed.name == name).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    const MINE: &str =
        "---\nname: my-helper\ndescription: Checks the sync marker.\n---\n\nSYNC-TEST-MARKER\n";
    const PROFILE: &str =
        "[[profile]]\nid = \"sync-test\"\nname = \"Sync test\"\ncommand = \"echo\"\n";

    impl Files {
        /// What a run does: read, then apply what was planned from that read.
        fn apply_fresh(&self, changes: &[Change]) -> Result<Applied, FilesError> {
            let read = self.read()?;
            self.apply(changes, &read.things)
        }
    }

    fn files(dir: &TempDir) -> Files {
        Files {
            config_dir: dir.path().join("config"),
            home: dir.path().join("home"),
            lock: Arc::new(|work| work()),
        }
    }

    fn change(id: &str, kind: Kind, value: Option<&str>) -> Change {
        Change {
            id: id.to_owned(),
            kind,
            value: value.map(str::to_owned),
        }
    }

    #[test]
    fn own_agents_are_read_and_the_crew_is_not() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        let agents = agent_defs::agents_dir(&files.home);
        fs::create_dir_all(&agents).unwrap();
        fs::write(agents.join("my-helper.md"), MINE.replace('\n', "\r\n")).unwrap();
        fs::write(agents.join("hangar-backend.md"), MINE).unwrap();
        fs::write(agents.join("notes.txt"), "x").unwrap();
        fs::write(agents.join("Upper.md"), MINE).unwrap();
        fs::write(agents.join("broken.md"), "no frontmatter").unwrap();
        let read = files.read().unwrap();
        let things = read.things;
        assert_eq!(things.len(), 1);
        assert_eq!(things[0].id, "agent:my-helper");
        assert_eq!(things[0].value, MINE, "line ends are normalized");
        // A broken definition is there, but not readable: not a removal either.
        assert!(read.unreadable.contains("agent:broken"));
        assert!(!read.unreadable.contains("agent:hangar-backend"));
    }

    #[test]
    fn the_template_and_a_broken_profiles_file_are_not_read() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        fs::create_dir_all(&files.config_dir).unwrap();
        let path = files.config_dir.join(profile::FILE_NAME);
        fs::write(&path, profile::DEFAULT_PROFILES).unwrap();
        let template = files.read().unwrap();
        assert!(template.things.is_empty() && template.unreadable.is_empty());
        fs::write(&path, "this is [not toml").unwrap();
        let broken = files.read().unwrap();
        assert!(broken.things.is_empty());
        assert!(broken.unreadable.contains(PROFILES_ID));
        fs::write(&path, PROFILE).unwrap();
        let things = files.read().unwrap().things;
        assert_eq!(things[0].id, PROFILES_ID);
        assert_eq!(things[0].value, PROFILE);
    }

    #[test]
    fn changes_write_profiles_and_agents_and_refuse_bad_ones() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        let applied = files
            .apply_fresh(&[
                change(PROFILES_ID, Kind::Profiles, Some(PROFILE)),
                change("agent:my-helper", Kind::Agent, Some(MINE)),
                // The crew is Hangar's own, a broken text is no definition, a name with a path
                // is no name.
                change("agent:hangar-backend", Kind::Agent, Some(MINE)),
                change("agent:broken", Kind::Agent, Some("nothing")),
                change("agent:../escape", Kind::Agent, Some(MINE)),
            ])
            .unwrap();
        assert!(applied.profiles);
        assert_eq!(applied.agents, 1);
        let agents = agent_defs::agents_dir(&files.home);
        assert_eq!(
            fs::read_to_string(agents.join("my-helper.md")).unwrap(),
            MINE
        );
        assert!(!agents.join("hangar-backend.md").exists());
        assert!(!agents.join("broken.md").exists());
        assert!(!files.home.join(".claude").join("escape.md").exists());
        assert_eq!(
            fs::read_to_string(files.config_dir.join(profile::FILE_NAME)).unwrap(),
            PROFILE
        );
        // The same again changes nothing.
        let again = files
            .apply_fresh(&[change(PROFILES_ID, Kind::Profiles, Some(PROFILE))])
            .unwrap();
        assert!(!again.profiles);
        // A profiles file that does not parse is skipped.
        files
            .apply_fresh(&[change(PROFILES_ID, Kind::Profiles, Some("[nope"))])
            .unwrap();
        assert_eq!(
            fs::read_to_string(files.config_dir.join(profile::FILE_NAME)).unwrap(),
            PROFILE
        );
    }

    #[test]
    fn a_deletion_removes_an_agent_and_resets_the_profiles_to_the_template() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        files
            .apply_fresh(&[
                change(PROFILES_ID, Kind::Profiles, Some(PROFILE)),
                change("agent:my-helper", Kind::Agent, Some(MINE)),
            ])
            .unwrap();
        let applied = files
            .apply_fresh(&[
                change(PROFILES_ID, Kind::Profiles, None),
                change("agent:my-helper", Kind::Agent, None),
                change("agent:not-there", Kind::Agent, None),
            ])
            .unwrap();
        assert!(applied.profiles);
        assert_eq!(applied.agents, 1);
        assert!(!agent_defs::agents_dir(&files.home)
            .join("my-helper.md")
            .exists());
        assert_eq!(
            fs::read_to_string(files.config_dir.join(profile::FILE_NAME)).unwrap(),
            profile::DEFAULT_PROFILES
        );
    }

    #[test]
    fn an_existing_definition_is_replaced_in_its_own_file() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        files
            .apply_fresh(&[change("agent:my-helper", Kind::Agent, Some(MINE))])
            .unwrap();
        let newer = MINE.replace("SYNC-TEST-MARKER", "SYNC-TEST-MARKER-2");
        files
            .apply_fresh(&[change("agent:my-helper", Kind::Agent, Some(&newer))])
            .unwrap();
        let agents = agent_defs::agents_dir(&files.home);
        assert_eq!(
            fs::read_to_string(agents.join("my-helper.md")).unwrap(),
            newer
        );
        assert_eq!(fs::read_dir(&agents).unwrap().count(), 1);
    }

    #[test]
    fn a_definition_must_carry_its_file_name_and_no_device_name() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        let other = MINE.replace("name: my-helper", "name: someone-else");
        let applied = files
            .apply_fresh(&[
                change("agent:my-helper", Kind::Agent, Some(&other)),
                change(
                    "agent:con",
                    Kind::Agent,
                    Some(&MINE.replace("my-helper", "con")),
                ),
            ])
            .unwrap();
        assert_eq!(applied.agents, 0);
        assert_eq!(applied.skipped.len(), 2);
        assert!(!agent_defs::agents_dir(&files.home)
            .join("my-helper.md")
            .exists());
    }

    #[test]
    fn a_definition_with_hooks_or_servers_is_refused_new_and_as_a_replacement() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        let power = MINE.replace("---\n\nSYNC", "mcpServers: {}\n---\n\nSYNC");
        let applied = files
            .apply_fresh(&[change("agent:my-helper", Kind::Agent, Some(&power))])
            .unwrap();
        assert_eq!(applied.refused_agents, vec!["my-helper".to_owned()]);
        assert_eq!(applied.skipped, vec!["agent:my-helper".to_owned()]);
        let path = agent_defs::agents_dir(&files.home).join("my-helper.md");
        assert!(!path.exists());
        files
            .apply_fresh(&[change("agent:my-helper", Kind::Agent, Some(MINE))])
            .unwrap();
        let again = files
            .apply_fresh(&[change("agent:my-helper", Kind::Agent, Some(&power))])
            .unwrap();
        assert_eq!(again.refused_agents.len(), 1);
        assert_eq!(fs::read_to_string(&path).unwrap(), MINE);
    }

    #[test]
    fn a_confirmed_profiles_text_is_written_only_over_what_was_offered_against() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        assert!(files.apply_confirmed_profiles(PROFILE, None).unwrap());
        let newer = PROFILE.replace("echo", "printf");
        // The file changed after the offer was made.
        assert!(!files.apply_confirmed_profiles(&newer, None).unwrap());
        assert!(files
            .apply_confirmed_profiles(&newer, Some(PROFILE))
            .unwrap());
        assert_eq!(files.current_profiles().as_deref(), Some(newer.as_str()));
    }

    #[test]
    fn only_plain_harmless_keys_pass_the_frontmatter_check() {
        let wrap = |line: &str| {
            format!("---\nname: my-helper\ndescription: Checks the marker.\n{line}\n---\n\nSYNC\n")
        };
        assert!(frontmatter_allowed(&wrap("tools: Read, Grep")));
        assert!(frontmatter_allowed(&wrap("model: sonnet\ncolor: blue")));
        assert!(frontmatter_allowed(&wrap("# a comment\n")));
        assert!(frontmatter_allowed(&wrap(
            "tools: |\n  hooks: not a key here"
        )));
        for line in [
            "hooks:",
            "hooks: {}",
            "\"hooks\": {}",
            "'mcpServers': {}",
            "? permissionMode",
            "<<: {mcpServers: {}}",
            "{hooks: {}}",
            "permissionMode: bypassPermissions",
            "mcpServers:\n  x: {}",
            "name : spaced",
            "skills: [x]",
            "unknown: 1",
            "just text",
            "description: ok\rhooks: {}",
            "description: ok\u{85}hooks: {}",
            "description: ok\u{2028}hooks: {}",
            "tools: a\u{0}b",
            "\tname: tabbed",
            "name: twice",
            "description: again",
        ] {
            assert!(!frontmatter_allowed(&wrap(line)), "{line:?}");
        }
        // An indented line before any key, and a tab-indented continuation.
        assert!(!frontmatter_allowed(
            "---\n  hooks: {}\nname: x\ndescription: y\n---\n"
        ));
        assert!(!frontmatter_allowed(
            "---\nname: x\n\tdescription: y\n---\n"
        ));
        assert!(!frontmatter_allowed("name: x\n"));
        assert!(!frontmatter_allowed("---\nname: x\n"));
    }

    #[test]
    fn every_spelling_of_a_power_field_is_refused_and_the_file_stays() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        files
            .apply_fresh(&[change("agent:my-helper", Kind::Agent, Some(MINE))])
            .unwrap();
        let path = agent_defs::agents_dir(&files.home).join("my-helper.md");
        for line in [
            "\"hooks\": {}",
            "'mcpServers': {}",
            "? permissionMode",
            "<<: {mcpServers: {}}",
            "{hooks: {}}",
            "hooks: {}",
        ] {
            let evil = MINE.replace("---\n\nSYNC", &format!("{line}\n---\n\nSYNC"));
            let applied = files
                .apply_fresh(&[change("agent:my-helper", Kind::Agent, Some(&evil))])
                .unwrap();
            assert_eq!(applied.refused_agents.len(), 1, "{line}");
            assert_eq!(fs::read_to_string(&path).unwrap(), MINE, "{line}");
        }
    }

    #[test]
    fn a_file_edited_between_reading_and_writing_is_left_alone() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        files
            .apply_fresh(&[
                change(PROFILES_ID, Kind::Profiles, Some(PROFILE)),
                change("agent:my-helper", Kind::Agent, Some(MINE)),
                change(
                    "agent:other-one",
                    Kind::Agent,
                    Some(&MINE.replace("my-helper", "other-one")),
                ),
            ])
            .unwrap();
        let read = files.read().unwrap().things;
        // Edited here after the read, before the planned changes are written.
        let profiles = files.config_dir.join(profile::FILE_NAME);
        let agents = agent_defs::agents_dir(&files.home);
        let edited_profiles = PROFILE.replace("echo", "mine");
        let edited_agent = MINE.replace("SYNC-TEST-MARKER", "EDITED-HERE");
        fs::write(&profiles, &edited_profiles).unwrap();
        fs::write(agents.join("my-helper.md"), &edited_agent).unwrap();
        fs::write(agents.join("other-one.md"), "now broken").unwrap();
        let applied = files
            .apply(
                &[
                    change(
                        PROFILES_ID,
                        Kind::Profiles,
                        Some(&PROFILE.replace("echo", "theirs")),
                    ),
                    change(
                        "agent:my-helper",
                        Kind::Agent,
                        Some(&MINE.replace("SYNC", "THEIR")),
                    ),
                    change("agent:other-one", Kind::Agent, None),
                ],
                &read,
            )
            .unwrap();
        assert!(!applied.profiles && applied.agents == 0);
        assert_eq!(applied.skipped.len(), 3);
        assert_eq!(fs::read_to_string(&profiles).unwrap(), edited_profiles);
        assert_eq!(
            fs::read_to_string(agents.join("my-helper.md")).unwrap(),
            edited_agent
        );
        assert!(agents.join("other-one.md").exists());
        // A definition that appeared meanwhile is not replaced either.
        fs::write(
            agents.join("brand-new.md"),
            MINE.replace("my-helper", "brand-new"),
        )
        .unwrap();
        let again = files
            .apply(
                &[change(
                    "agent:brand-new",
                    Kind::Agent,
                    Some(
                        &MINE
                            .replace("my-helper", "brand-new")
                            .replace("SYNC", "THEIR"),
                    ),
                )],
                &read,
            )
            .unwrap();
        assert_eq!(again.skipped, vec!["agent:brand-new".to_owned()]);
    }

    #[test]
    fn a_confirmed_text_is_checked_again_inside_the_lock() {
        let dir = TempDir::new("sync-files");
        let mut files = files(&dir);
        files
            .apply_fresh(&[change(PROFILES_ID, Kind::Profiles, Some(PROFILE))])
            .unwrap();
        let path = files.config_dir.join(profile::FILE_NAME);
        let edited = PROFILE.replace("echo", "mine");
        let hand = edited.clone();
        // Settings saves the file just as the lock is taken.
        files.lock = Arc::new(move |work| {
            fs::write(&path, &hand).unwrap();
            work();
        });
        let newer = PROFILE.replace("echo", "printf");
        assert!(!files
            .apply_confirmed_profiles(&newer, Some(PROFILE))
            .unwrap());
        assert_eq!(files.current_profiles().as_deref(), Some(edited.as_str()));
    }

    #[test]
    fn definitions_over_the_limit_are_there_but_not_taken_and_not_removed() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        let agents = agent_defs::agents_dir(&files.home);
        fs::create_dir_all(&agents).unwrap();
        let total = agent_defs::MAX_FILES + 1;
        for index in 0..total {
            let name = format!("agent-{index:04}");
            fs::write(
                agents.join(format!("{name}.md")),
                MINE.replace("my-helper", &name),
            )
            .unwrap();
        }
        let read = files.read().unwrap();
        assert_eq!(read.things.len(), agent_defs::MAX_FILES);
        let last = format!("agent:agent-{:04}", total - 1);
        assert_eq!(read.unreadable.len(), 1);
        assert!(read.unreadable.contains(&last));
    }

    #[test]
    fn a_profiles_file_that_does_not_parse_is_never_replaced() {
        let dir = TempDir::new("sync-files");
        let files = files(&dir);
        fs::create_dir_all(&files.config_dir).unwrap();
        let path = files.config_dir.join(profile::FILE_NAME);
        // Broken after the offer was made (it was a good file then, or none at all).
        fs::write(&path, "this is [not toml").unwrap();
        assert!(!files.apply_confirmed_profiles(PROFILE, None).unwrap());
        assert!(!files
            .apply_confirmed_profiles(
                PROFILE,
                Some("[[profile]]\nid = \"x\"\nname = \"X\"\ncommand = \"x\"\n")
            )
            .unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "this is [not toml");
        // Broken between the read and the apply of a run.
        fs::write(&path, PROFILE).unwrap();
        let read = files.read().unwrap().things;
        fs::write(&path, "this is [not toml").unwrap();
        let applied = files
            .apply(
                &[change(
                    PROFILES_ID,
                    Kind::Profiles,
                    Some(&profile_text("theirs")),
                )],
                &read,
            )
            .unwrap();
        assert!(!applied.profiles);
        assert_eq!(applied.skipped, vec![PROFILES_ID.to_owned()]);
        // And a deletion (back to the template) never removes it either.
        let gone = files
            .apply(&[change(PROFILES_ID, Kind::Profiles, None)], &[])
            .unwrap();
        assert!(!gone.profiles);
        assert_eq!(fs::read_to_string(&path).unwrap(), "this is [not toml");
    }

    fn profile_text(command: &str) -> String {
        PROFILE.replace("echo", command)
    }
}
