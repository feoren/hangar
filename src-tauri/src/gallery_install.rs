//! Taking a gallery entry onto this computer (ADR 0049): a new sub-agent file, a new skill
//! folder, or a new profile. Nothing is ever
//! replaced, nothing is started, and every text was checked by [`crate::gallery`] first.
//!
//! A taken profile is noted as "not started yet" under its final id before it appears in
//! `profiles.toml` ([`add_profile`]), and as long as the note cannot be written or read, nothing
//! is added and nothing is released: Hangar asks a profile's program for its version and icon
//! without the person's start, and a profile from the gallery must not get there.
//!
//! Which entries were taken is kept in `gallery-installed.json` in the config folder, not in the
//! files: the file stays byte for byte what the person read, and the programs that read it never
//! meet a field they do not know.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::agent_defs::{self, DefError};
use crate::gallery::{Detail, GalleryError, Kind};
use crate::no_links::{self, Links};
use crate::profile;
use crate::profile_edit::{self, EditError, Edited};
use crate::skill_switch::Dirs;

pub const RECORD_FILE: &str = "gallery-installed.json";
/// Room for [`MAX_RECORDED`] entries of the longest names; a bigger file is not read.
const MAX_RECORD_BYTES: usize = 1024 * 1024;
const MAX_RECORDED: usize = 2000;

/// Serializes the read-modify-write of the record inside this process.
static RECORD_LOCK: Mutex<()> = Mutex::new(());

/// What was taken: the entry's id and version and what it became here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    pub id: String,
    pub kind: Kind,
    pub version: u32,
    /// The agent's or skill's name, or the profile's id.
    pub name: String,
    /// A profile counts as started once the person started it themselves; until then Hangar asks
    /// it nothing (no version or icon query). Always true for sub-agents and skills.
    #[serde(default = "started_by_default")]
    pub started: bool,
}

fn started_by_default() -> bool {
    true
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Record {
    entries: BTreeMap<String, Installed>,
}

/// The record; a missing file is an empty one, a file that cannot be read is an error.
fn read_record(dir: &Path) -> Result<Record, GalleryError> {
    let path = dir.join(RECORD_FILE);
    let damaged = || GalleryError::RecordDamaged(path.display().to_string());
    match crate::persist::read_regular_capped(&path, MAX_RECORD_BYTES) {
        Ok(Some(bytes)) => serde_json::from_slice(&bytes).map_err(|_| damaged()),
        Ok(None) => Err(damaged()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Record::default()),
        Err(_) => Err(damaged()),
    }
}

fn write_record(dir: &Path, record: &Record) -> Result<(), GalleryError> {
    let bytes =
        serde_json::to_vec_pretty(record).map_err(|error| GalleryError::Io(error.to_string()))?;
    // Never write what could not be read again.
    if bytes.len() > MAX_RECORD_BYTES {
        return Err(GalleryError::RecordFull);
    }
    let path = dir.join(RECORD_FILE);
    crate::persist::write_atomic(&path, &bytes)
        .map_err(|error| GalleryError::Io(format!("{}: {error}", path.display())))
}

/// The entries taken so far, by id.
pub fn installed(dir: &Path) -> Result<Vec<Installed>, GalleryError> {
    let _guard = crate::lock(&RECORD_LOCK);
    Ok(read_record(dir)?.entries.into_values().collect())
}

/// The profiles Hangar asks nothing (no version or icon query), because the person has not
/// started them yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Held {
    /// These profile ids, folded ([`profile::fold_id`]).
    Only(Vec<String>),
    /// The record is there but cannot be read: any profile that is not Hangar's own could be one
    /// nobody started.
    Unknown,
}

impl Held {
    pub fn holds(&self, profile_id: &str) -> bool {
        match self {
            Self::Only(ids) => ids.contains(&profile::fold_id(profile_id)),
            // A taken profile never gets an id of the catalog (`profile_edit::add_new`).
            Self::Unknown => !crate::agent_catalog::builtin()
                .is_ok_and(|agents| agents.iter().any(|agent| agent.id == profile_id)),
        }
    }
}

/// The taken profiles the person has not started yet.
pub fn unstarted_profiles(dir: &Path) -> Held {
    let _guard = crate::lock(&RECORD_LOCK);
    match read_record(dir) {
        Ok(record) => Held::Only(
            record
                .entries
                .into_values()
                .filter(|entry| entry.kind == Kind::Profile && !entry.started)
                .map(|entry| profile::fold_id(&entry.name))
                .collect(),
        ),
        Err(error) => {
            eprintln!("hangar: {error}");
            Held::Unknown
        }
    }
}

/// `items` without those whose id (by `id_of`) is held; the version and icon queries use it to
/// leave profiles alone that no one has started yet.
pub fn without_held<T: Clone>(items: &[T], id_of: impl Fn(&T) -> &str, held: &Held) -> Vec<T> {
    items
        .iter()
        .filter(|item| !held.holds(id_of(item)))
        .cloned()
        .collect()
}

/// Marks the taken profile `profile_id` as started by the person; other ids change nothing. When
/// that cannot be written, the profile stays held.
pub fn mark_started(dir: &Path, profile_id: &str) {
    let _guard = crate::lock(&RECORD_LOCK);
    // A damaged record is reported by the queries and when something is taken.
    let Ok(mut record) = read_record(dir) else {
        return;
    };
    let wanted = profile::fold_id(profile_id);
    let mut changed = false;
    for entry in record.entries.values_mut() {
        if entry.kind == Kind::Profile && !entry.started && profile::fold_id(&entry.name) == wanted
        {
            entry.started = true;
            changed = true;
        }
    }
    if changed {
        if let Err(error) = write_record(dir, &record) {
            eprintln!("hangar: gallery record not written: {error}");
        }
    }
}

/// Remembers that `entry` was taken (a later version replaces the note, never a file) and returns
/// the note it replaced. A full or unreadable record is an error and stays as it is.
pub fn note(dir: &Path, entry: Installed) -> Result<Option<Installed>, GalleryError> {
    let _guard = crate::lock(&RECORD_LOCK);
    let mut record = read_record(dir)?;
    if record.entries.len() >= MAX_RECORDED && !record.entries.contains_key(&entry.id) {
        return Err(GalleryError::RecordFull);
    }
    let previous = record.entries.insert(entry.id.clone(), entry);
    write_record(dir, &record)?;
    Ok(previous)
}

/// Takes back [`note`] after the profile could not be written; best effort, since a note without
/// its profile holds back nothing that exists.
fn take_back(dir: &Path, entry_id: &str, previous: Option<Installed>) {
    let _guard = crate::lock(&RECORD_LOCK);
    let Ok(mut record) = read_record(dir) else {
        return;
    };
    match previous {
        Some(previous) => record.entries.insert(entry_id.to_owned(), previous),
        None => record.entries.remove(entry_id),
    };
    if let Err(error) = write_record(dir, &record) {
        eprintln!("hangar: gallery record not written: {error}");
    }
}

/// `source` (the text of `profiles.toml`) with the gallery profile `table` added, and the note
/// for it already written under the id it gets. The caller writes the text afterwards: in this
/// order no reader of `profiles.toml` ever meets a taken profile that is not held.
fn noted_addition(
    record_dir: &Path,
    source: &str,
    table: &str,
    entry: &Installed,
    known_ids: &[String],
    occupied: &dyn Fn(&str) -> bool,
) -> Result<(Edited, String, Option<Installed>), GalleryError> {
    // Read under the caller's edit lock, so the same entry taken twice at once is seen here.
    let before = installed(record_dir)?
        .into_iter()
        .find(|item| item.id == entry.id && item.kind == Kind::Profile)
        .map(|item| item.name);
    let (edited, id) = profile_edit::add_new(source, table, known_ids, occupied, before.as_deref())
        .map_err(|error| match error {
            // The same entry taken twice is not a second profile: the person removes the first.
            EditError::AlreadyTaken(id) => GalleryError::Exists(id),
            other => GalleryError::Io(other.to_string()),
        })?;
    let previous = note(
        record_dir,
        Installed {
            name: id.clone(),
            started: false,
            ..entry.clone()
        },
    )?;
    Ok((edited, id, previous))
}

/// Adds the gallery profile `table` (checked by [`crate::gallery`]) to `profiles.toml` in
/// `profiles_dir` as a new one and answers the id it got; `entry` is what to remember, its name
/// and flag are set here. Nothing is added when the note cannot be written. The caller holds the
/// edit lock of `profiles.toml`.
pub fn add_profile(
    record_dir: &Path,
    profiles_dir: &Path,
    table: &str,
    entry: &Installed,
    known_ids: &[String],
    occupied: &dyn Fn(&str) -> bool,
) -> Result<String, GalleryError> {
    let mut refused = None;
    let mut noted = None;
    let written = profile_edit::edit_file(profiles_dir, |source| {
        match noted_addition(record_dir, source, table, entry, known_ids, occupied) {
            Ok((edited, id, previous)) => {
                noted = Some((id, previous));
                Ok(edited)
            }
            Err(error) => {
                let text = error.to_string();
                refused = Some(error);
                Err(EditError::Task(text))
            }
        }
    });
    match (written, noted) {
        (Ok(_), Some((id, _))) => Ok(id),
        (Ok(_), None) => Err(GalleryError::NotFound),
        (Err(error), noted) => {
            if let Some((_, previous)) = noted {
                take_back(record_dir, &entry.id, previous);
            }
            Err(refused.unwrap_or_else(|| GalleryError::Io(error.to_string())))
        }
    }
}

fn def_error(error: DefError) -> GalleryError {
    match error {
        DefError::Exists(name) => GalleryError::Exists(name),
        DefError::Reserved(name) => {
            GalleryError::Content(crate::gallery::ContentProblem::Reserved(name))
        }
        DefError::TooLarge(_) => GalleryError::Content(crate::gallery::ContentProblem::TooLarge),
        DefError::Invalid(_) => GalleryError::Content(crate::gallery::ContentProblem::Shape),
        other => GalleryError::Io(other.to_string()),
    }
}

/// Takes a sub-agent: `<name>.md` in `~/.claude/agents`, as a new file. A definition of that name
/// stops it (two agents of one name would be ambiguous); a file that only holds the name stays and
/// the new one takes the next free file name.
pub fn install_subagent(home: &Path, detail: &Detail) -> Result<String, GalleryError> {
    let def = agent_defs::create(home, &detail.content, false).map_err(def_error)?;
    Ok(def.name)
}

/// The global skills folder of Claude Code, created if missing; refused off this machine or
/// through a link.
fn skills_dir(home: &Path, dirs: &Dirs) -> Result<PathBuf, GalleryError> {
    let dir = dirs.global_dir(home, ".claude/skills");
    let io_error =
        |error: &dyn std::fmt::Display| GalleryError::Io(format!("{}: {error}", dir.display()));
    if no_links::is_network_or_device(&dir) {
        return Err(GalleryError::Io(format!(
            "{} lies off this machine",
            dir.display()
        )));
    }
    fs::create_dir_all(&dir).map_err(|error| io_error(&error))?;
    match no_links::metadata(&dir, Links::FollowLocal) {
        Ok(meta) if meta.is_dir() => Ok(dir),
        Ok(_) => Err(GalleryError::Io(format!(
            "{} is not a folder",
            dir.display()
        ))),
        Err(error) => Err(io_error(&error)),
    }
}

/// Takes a skill: a new folder `<name>` with its `SKILL.md` in Claude Code's global skills
/// folder. A folder of that name, in any letter case, stops it.
pub fn install_skill(home: &Path, dirs: &Dirs, detail: &Detail) -> Result<String, GalleryError> {
    let crate::gallery::Review::Skill { name, .. } = &detail.review else {
        return Err(GalleryError::Content(crate::gallery::ContentProblem::Shape));
    };
    let dir = skills_dir(home, dirs)?;
    let taken = fs::read_dir(&dir)
        .map_err(|error| GalleryError::Io(error.to_string()))?
        .filter_map(Result::ok)
        .any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(name)
        });
    if taken {
        return Err(GalleryError::Exists(name.clone()));
    }
    let folder = dir.join(name);
    match fs::create_dir(&folder) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            return Err(GalleryError::Exists(name.clone()));
        }
        Err(error) => return Err(GalleryError::Io(error.to_string())),
    }
    let bytes = agent_defs::file_bytes(&detail.content);
    if let Err(error) = crate::persist::write_atomic_new(&folder.join("SKILL.md"), &bytes) {
        let _ = fs::remove_dir(&folder);
        return Err(if error.kind() == io::ErrorKind::AlreadyExists {
            GalleryError::Exists(name.clone())
        } else {
            GalleryError::Io(error.to_string())
        });
    }
    Ok(name.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gallery::{check_content, sha256_hex, Summary};
    use crate::test_support::TempDir;

    fn detail(kind: Kind, content: &str) -> Detail {
        Detail {
            summary: Summary {
                id: "abc123def456".to_owned(),
                kind,
                name: "Demo".to_owned(),
                summary: String::new(),
                tags: Vec::new(),
                author_name: String::new(),
                language: "en".to_owned(),
                version: 1,
                downloads: 0,
                license: "MIT-0".to_owned(),
                created_at: String::new(),
                updated_at: String::new(),
            },
            description: String::new(),
            content: content.to_owned(),
            sha256: sha256_hex(content),
            review: check_content(kind, content).unwrap(),
        }
    }

    const AGENT: &str = "---\nname: demo-agent\ndescription: Reads code\n---\nBe careful.\n";
    const SKILL: &str = "---\nname: demo-skill\ndescription: Does a thing\n---\nSteps.\r\nMore.\n";

    #[test]
    fn a_sub_agent_is_written_as_a_new_file_and_never_replaced() {
        let home = TempDir::new("gal-agent");
        let entry = detail(Kind::Subagent, AGENT);
        assert_eq!(install_subagent(home.path(), &entry).unwrap(), "demo-agent");
        let file = home.path().join(".claude/agents/demo-agent.md");
        assert_eq!(fs::read_to_string(&file).unwrap(), AGENT);
        let mine = AGENT.replace("Be careful.", "My own prompt.");
        fs::write(&file, &mine).unwrap();
        assert_eq!(
            install_subagent(home.path(), &entry),
            Err(GalleryError::Exists("demo-agent".to_owned()))
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), mine);
    }

    #[test]
    fn a_file_that_only_holds_the_name_makes_the_new_one_take_a_number() {
        let home = TempDir::new("gal-agent-name");
        let agents = home.path().join(".claude/agents");
        fs::create_dir_all(&agents).unwrap();
        // A broken file named like the new one: not a definition, but it must stay.
        fs::write(agents.join("demo-agent.md"), "no frontmatter\n").unwrap();
        install_subagent(home.path(), &detail(Kind::Subagent, AGENT)).unwrap();
        assert_eq!(
            fs::read_to_string(agents.join("demo-agent.md")).unwrap(),
            "no frontmatter\n"
        );
        assert_eq!(
            fs::read_to_string(agents.join("demo-agent-2.md")).unwrap(),
            AGENT
        );
    }

    #[test]
    fn a_skill_gets_its_own_new_folder() {
        let home = TempDir::new("gal-skill");
        let dirs = Dirs::under(home.path());
        let entry = detail(Kind::Skill, SKILL);
        assert_eq!(
            install_skill(home.path(), &dirs, &entry).unwrap(),
            "demo-skill"
        );
        let file = home.path().join(".claude/skills/demo-skill/SKILL.md");
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            SKILL.replace("\r\n", "\n")
        );
        fs::write(&file, "mine\n").unwrap();
        assert_eq!(
            install_skill(home.path(), &dirs, &entry),
            Err(GalleryError::Exists("demo-skill".to_owned()))
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "mine\n");
    }

    #[test]
    fn a_skill_folder_in_another_letter_case_also_stops_it() {
        let home = TempDir::new("gal-skill-case");
        let dirs = Dirs::under(home.path());
        fs::create_dir_all(home.path().join(".claude/skills/Demo-Skill")).unwrap();
        assert_eq!(
            install_skill(home.path(), &dirs, &detail(Kind::Skill, SKILL)),
            Err(GalleryError::Exists("demo-skill".to_owned()))
        );
    }

    #[test]
    fn the_record_keeps_what_was_taken_and_says_when_it_is_damaged() {
        let dir = TempDir::new("gal-record");
        assert!(installed(dir.path()).unwrap().is_empty());
        let first = Installed {
            id: "abc123def456".to_owned(),
            kind: Kind::Skill,
            version: 1,
            name: "demo-skill".to_owned(),
            started: true,
        };
        note(dir.path(), first.clone()).unwrap();
        let newer = Installed {
            version: 2,
            ..first
        };
        note(dir.path(), newer.clone()).unwrap();
        assert_eq!(installed(dir.path()), Ok(vec![newer]));
        fs::write(dir.path().join(RECORD_FILE), "{ broken").unwrap();
        assert!(matches!(
            installed(dir.path()),
            Err(GalleryError::RecordDamaged(_))
        ));
    }

    #[test]
    fn a_taken_profile_is_unstarted_until_the_person_starts_it() {
        let dir = TempDir::new("gal-started");
        let profile = Installed {
            id: "abc123def456".to_owned(),
            kind: Kind::Profile,
            version: 1,
            name: "Demo-Cli".to_owned(),
            started: false,
        };
        note(dir.path(), profile).unwrap();
        let only = Held::Only(vec!["demo-cli".to_owned()]);
        assert_eq!(unstarted_profiles(dir.path()), only);
        mark_started(dir.path(), "other");
        assert_eq!(unstarted_profiles(dir.path()), only);
        let all = ["Demo-Cli", "claude"].map(String::from).to_vec();
        let held = unstarted_profiles(dir.path());
        assert_eq!(without_held(&all, |id| id.as_str(), &held), vec!["claude"]);
        mark_started(dir.path(), "demo-cli");
        assert_eq!(unstarted_profiles(dir.path()), Held::Only(Vec::new()));
        let held = unstarted_profiles(dir.path());
        assert_eq!(without_held(&all, |id| id.as_str(), &held).len(), 2);
    }

    #[test]
    fn an_old_record_without_the_flag_counts_as_started() {
        let dir = TempDir::new("gal-started-old");
        fs::write(
            dir.path().join(RECORD_FILE),
            r#"{"entries":{"a":{"id":"a","kind":"profile","version":1,"name":"x"}}}"#,
        )
        .unwrap();
        assert_eq!(unstarted_profiles(dir.path()), Held::Only(Vec::new()));
    }

    fn taken(id: &str, name: &str) -> Installed {
        Installed {
            id: id.to_owned(),
            kind: Kind::Profile,
            version: 1,
            name: name.to_owned(),
            started: false,
        }
    }

    #[test]
    fn a_full_record_is_an_error_but_a_known_entry_still_fits() {
        let dir = TempDir::new("gal-full");
        let entries: BTreeMap<String, Installed> = (0..MAX_RECORDED)
            .map(|n| {
                (
                    format!("{n:012}"),
                    taken(&format!("{n:012}"), &"n".repeat(64)),
                )
            })
            .collect();
        let text = serde_json::to_vec_pretty(&Record { entries }).unwrap();
        assert!(
            text.len() < MAX_RECORD_BYTES,
            "a full record stays readable"
        );
        fs::write(dir.path().join(RECORD_FILE), text).unwrap();
        assert_eq!(
            note(dir.path(), taken("abc123def456", "demo")),
            Err(GalleryError::RecordFull)
        );
        assert!(note(dir.path(), taken("000000000000", "demo")).is_ok());

        let profiles = TempDir::new("gal-full-p");
        let file = profiles.path().join(profile::FILE_NAME);
        fs::write(&file, OWN).unwrap();
        assert_eq!(
            add(dir.path(), profiles.path(), "abc123def456"),
            Err(GalleryError::RecordFull)
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), OWN);
    }

    #[test]
    fn a_damaged_record_is_never_replaced() {
        for damage in ["{ broken", "{}", ""] {
            let dir = TempDir::new("gal-damaged");
            let file = dir.path().join(RECORD_FILE);
            fs::write(&file, damage).unwrap();
            assert!(matches!(
                note(dir.path(), taken("abc123def456", "demo")),
                Err(GalleryError::RecordDamaged(_))
            ));
            mark_started(dir.path(), "demo");
            let profiles = TempDir::new("gal-damaged-p");
            let own = profiles.path().join(profile::FILE_NAME);
            fs::write(&own, OWN).unwrap();
            assert!(matches!(
                add(dir.path(), profiles.path(), "abc123def456"),
                Err(GalleryError::RecordDamaged(_))
            ));
            assert_eq!(fs::read_to_string(&own).unwrap(), OWN);
            assert_eq!(fs::read_to_string(&file).unwrap(), damage);
        }
    }

    #[test]
    fn a_damaged_record_releases_no_profile_but_the_catalogs_own() {
        let dir = TempDir::new("gal-damaged-held");
        fs::write(dir.path().join(RECORD_FILE), "{ broken").unwrap();
        let held = unstarted_profiles(dir.path());
        assert_eq!(held, Held::Unknown);
        let all = ["demo", "claude", "own"].map(String::from).to_vec();
        assert_eq!(without_held(&all, |id| id.as_str(), &held), vec!["claude"]);
    }

    const OWN: &str = "[[profile]]\nid = \"own\"\nname = \"Own\"\ncommand = \"own\"\n";
    const ENTRY: &str = "[[profile]]\nid = \"own\"\nname = \"Demo\"\ncommand = \"demo-cli\"\n";

    fn add(record_dir: &Path, profiles_dir: &Path, id: &str) -> Result<String, GalleryError> {
        let entry = taken(id, "");
        add_profile(record_dir, profiles_dir, ENTRY, &entry, &[], &|_| false)
    }

    #[test]
    fn a_profile_is_noted_under_its_final_id_before_it_is_written() {
        let dir = TempDir::new("gal-order");
        let entry = taken("abc123def456", "");
        let (edited, id, previous) =
            noted_addition(dir.path(), OWN, ENTRY, &entry, &[], &|_| false).unwrap();
        // Only the new text exists so far, no profiles.toml; the note is there already.
        assert_eq!((id.as_str(), previous), ("own-2", None));
        assert!(edited.source.contains("own-2"));
        assert!(!dir.path().join(profile::FILE_NAME).exists());
        assert_eq!(
            unstarted_profiles(dir.path()),
            Held::Only(vec!["own-2".to_owned()])
        );
    }

    #[test]
    fn a_note_that_cannot_be_written_adds_no_profile() {
        let dir = TempDir::new("gal-note-fails");
        let profiles = dir.path().join("config");
        fs::create_dir_all(&profiles).unwrap();
        let file = profiles.join(profile::FILE_NAME);
        fs::write(&file, OWN).unwrap();
        // A file where the record's folder should be: nothing can be written below it.
        let blocked = dir.path().join("blocked");
        fs::write(&blocked, "x").unwrap();
        let error = add(&blocked, &profiles, "abc123def456").unwrap_err();
        // Windows calls the path missing (so the write fails), Unix refuses to read it.
        assert!(
            matches!(error, GalleryError::Io(_) | GalleryError::RecordDamaged(_)),
            "{error:?}"
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), OWN);
    }

    #[test]
    fn a_note_whose_profile_failed_is_taken_back() {
        let dir = TempDir::new("gal-take-back");
        let older = taken("abc123def456", "gone");
        note(dir.path(), older.clone()).unwrap();
        let replaced = note(dir.path(), taken("abc123def456", "new")).unwrap();
        take_back(dir.path(), "abc123def456", replaced);
        assert_eq!(installed(dir.path()), Ok(vec![older]));
        take_back(dir.path(), "abc123def456", None);
        assert_eq!(installed(dir.path()), Ok(Vec::new()));
    }

    #[test]
    fn the_same_entry_taken_again_keeps_the_first_note() {
        let dir = TempDir::new("gal-twice");
        fs::write(dir.path().join(profile::FILE_NAME), OWN).unwrap();
        let add = |id| add(dir.path(), dir.path(), id);
        assert_eq!(add("abc123def456"), Ok("own-2".to_owned()));
        assert_eq!(
            add("abc123def456"),
            Err(GalleryError::Exists("own-2".to_owned()))
        );
        assert_eq!(add("abc123def457"), Ok("own-3".to_owned()));
        assert_eq!(
            unstarted_profiles(dir.path()),
            Held::Only(vec!["own-2".to_owned(), "own-3".to_owned()])
        );
    }
}
