//! Groups of skills (ADR 0039): the person's own order in the skills area. Hangar keeps them in
//! one file in its config folder, keyed by the skill's name; the skill files are never touched,
//! and a name that is gone from the disk stays in its group until the person removes it.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::skill_switch::valid_skill_name;

pub const FILE: &str = "skill-groups.json";
pub const MAX_GROUPS: usize = 50;
pub const MAX_SKILLS_PER_GROUP: usize = 500;
pub const MAX_NAME_CHARS: usize = 40;
const MAX_ID_CHARS: usize = 40;
/// A group file this large is not real: 50 groups of 500 names of at most 130 bytes.
const MAX_BYTES: usize = 4 * 1024 * 1024;
/// Backups of damaged files kept side by side.
const MAX_BROKEN: u32 = 8;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Group {
    /// Chosen by the window; stays when the group is renamed.
    pub id: String,
    pub name: String,
    /// Skill names (`plugin:skill` for a plugin's), in the order the person keeps them.
    pub skills: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Groups {
    #[serde(default)]
    pub groups: Vec<Group>,
}

#[derive(Debug, thiserror::Error)]
pub enum GroupError {
    #[error("Invalid skill groups: {0}")]
    Invalid(&'static str),
    #[error("{0} cannot be written: {1}")]
    Write(std::path::PathBuf, String),
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error("Only the main window may do this")]
    WrongWindow,
}

impl Serialize for GroupError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// A skill name as a group may hold it: a plain name or `plugin:skill`.
fn member_ok(name: &str) -> bool {
    match name.split_once(':') {
        Some((plugin, skill)) => valid_skill_name(plugin) && valid_skill_name(skill),
        None => valid_skill_name(name),
    }
}

fn id_ok(id: &str) -> bool {
    !id.is_empty()
        && id.chars().count() <= MAX_ID_CHARS
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// The groups as the window may store them: names trimmed and unique, ids plain and unique,
/// every skill in at most one group.
pub fn validate(groups: Groups) -> Result<Groups, GroupError> {
    if groups.groups.len() > MAX_GROUPS {
        return Err(GroupError::Invalid("too many groups"));
    }
    let mut ids = std::collections::HashSet::new();
    let mut names = std::collections::HashSet::new();
    let mut members = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(groups.groups.len());
    for group in groups.groups {
        let name = group.name.trim().to_owned();
        if name.is_empty()
            || name.chars().count() > MAX_NAME_CHARS
            || name.chars().any(char::is_control)
        {
            return Err(GroupError::Invalid(
                "a group name must be 1 to 40 plain characters",
            ));
        }
        if !id_ok(&group.id) || !ids.insert(group.id.clone()) {
            return Err(GroupError::Invalid("a group id is not valid or used twice"));
        }
        if !names.insert(name.to_lowercase()) {
            return Err(GroupError::Invalid("two groups have the same name"));
        }
        if group.skills.len() > MAX_SKILLS_PER_GROUP {
            return Err(GroupError::Invalid("too many skills in one group"));
        }
        for skill in &group.skills {
            if !member_ok(skill) {
                return Err(GroupError::Invalid("a skill name is not valid"));
            }
            if !members.insert(skill.clone()) {
                return Err(GroupError::Invalid("a skill is in two groups"));
            }
        }
        out.push(Group {
            id: group.id,
            name,
            skills: group.skills,
        });
    }
    Ok(Groups { groups: out })
}

/// What [`load`] found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Loaded {
    pub groups: Groups,
    /// The file is there but unreadable, too large or invalid: the groups are empty, and the
    /// next [`save`] sets the file aside before it writes a new one.
    pub damaged: bool,
}

/// The stored groups. A missing file gives none; a damaged one gives none and says so, so the
/// window can warn before anything is overwritten.
pub fn load(dir: &Path) -> Loaded {
    let bytes = match crate::persist::read_limited(&dir.join(FILE), MAX_BYTES) {
        Ok(None) => return Loaded::default(),
        Ok(Some(bytes)) => bytes,
        Err(_) => {
            return Loaded {
                groups: Groups::default(),
                damaged: true,
            }
        }
    };
    match serde_json::from_slice::<Groups>(&bytes)
        .ok()
        .and_then(|groups| validate(groups).ok())
    {
        Some(groups) => Loaded {
            groups,
            damaged: false,
        },
        None => Loaded {
            groups: Groups::default(),
            damaged: true,
        },
    }
}

/// What [`save`] stored, and the file name a damaged file was set aside under.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    #[serde(flatten)]
    pub groups: Groups,
    pub backup: Option<String>,
}

/// Copies a damaged file to the first free `skill-groups.json.broken`, `.broken.2`, ...; the
/// original stays until the new file replaces it.
fn set_aside(dir: &Path) -> Result<String, GroupError> {
    let path = dir.join(FILE);
    for n in 1..=MAX_BROKEN {
        let name = if n == 1 {
            format!("{FILE}.broken")
        } else {
            format!("{FILE}.broken.{n}")
        };
        let target = dir.join(&name);
        if target.exists() {
            continue;
        }
        return std::fs::copy(&path, &target)
            .map(|_| name)
            .map_err(|error| GroupError::Write(path, error.to_string()));
    }
    Err(GroupError::Write(
        path,
        "too many earlier backups; remove some skill-groups.json.broken files".to_owned(),
    ))
}

pub fn save(dir: &Path, groups: Groups) -> Result<Saved, GroupError> {
    let groups = validate(groups)?;
    let path = dir.join(FILE);
    let backup = if load(dir).damaged {
        Some(set_aside(dir)?)
    } else {
        None
    };
    let json = serde_json::to_vec(&groups)
        .map_err(|error| GroupError::Write(path.clone(), error.to_string()))?;
    crate::persist::write_atomic(&path, &json)
        .map_err(|error| GroupError::Write(path, error.to_string()))?;
    Ok(Saved { groups, backup })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn group(id: &str, name: &str, skills: &[&str]) -> Group {
        Group {
            id: id.into(),
            name: name.into(),
            skills: skills.iter().map(|s| (*s).to_owned()).collect(),
        }
    }

    #[test]
    fn groups_round_trip_and_keep_their_order() {
        let dir = TempDir::new("skill-groups");
        assert_eq!(load(dir.path()), Loaded::default());
        let groups = Groups {
            groups: vec![
                group("g1", " Office ", &["pdf-tools", "kit:helper"]),
                group("g2", "Code", &[]),
            ],
        };
        let saved = save(dir.path(), groups).unwrap();
        assert_eq!(saved.groups.groups[0].name, "Office");
        assert_eq!(saved.backup, None);
        assert_eq!(
            load(dir.path()),
            Loaded {
                groups: saved.groups,
                damaged: false
            }
        );
    }

    #[test]
    fn invalid_groups_are_refused() {
        let bad = [
            vec![group("", "A", &[])],
            vec![group("G 1", "A", &[])],
            vec![group("g1", "  ", &[])],
            vec![group("g1", "A", &[]), group("g2", "a", &[])],
            vec![group("g1", "A", &[]), group("g1", "B", &[])],
            vec![group("g1", "A", &["x"]), group("g2", "B", &["x"])],
            vec![group("g1", "A", &["a b"])],
            vec![group("g1", "A", &["../x"])],
            vec![group("g1", &"n".repeat(41), &[])],
        ];
        for groups in bad {
            assert!(
                validate(Groups {
                    groups: groups.clone()
                })
                .is_err(),
                "{groups:?}"
            );
        }
    }

    #[test]
    fn a_damaged_or_invalid_file_gives_no_groups_and_says_so() {
        let dir = TempDir::new("skill-groups-bad");
        std::fs::write(dir.path().join(FILE), "{broken").unwrap();
        assert_eq!(
            load(dir.path()),
            Loaded {
                groups: Groups::default(),
                damaged: true
            }
        );
        std::fs::write(
            dir.path().join(FILE),
            r#"{"groups":[{"id":"g1","name":"A","skills":["a b"]}]}"#,
        )
        .unwrap();
        assert!(load(dir.path()).damaged);
    }

    #[test]
    fn saving_over_a_damaged_file_sets_it_aside_first() {
        let dir = TempDir::new("skill-groups-aside");
        std::fs::write(dir.path().join(FILE), "{broken").unwrap();
        let saved = save(dir.path(), Groups::default()).unwrap();
        assert_eq!(saved.backup.as_deref(), Some("skill-groups.json.broken"));
        assert_eq!(
            std::fs::read(dir.path().join("skill-groups.json.broken")).unwrap(),
            b"{broken"
        );
        assert!(!load(dir.path()).damaged);
        // A second damaged file gets the next free name and never replaces the first backup.
        std::fs::write(dir.path().join(FILE), "also broken").unwrap();
        let again = save(dir.path(), Groups::default()).unwrap();
        assert_eq!(again.backup.as_deref(), Some("skill-groups.json.broken.2"));
        assert_eq!(
            std::fs::read(dir.path().join("skill-groups.json.broken")).unwrap(),
            b"{broken"
        );
        // An intact file needs no backup.
        assert_eq!(save(dir.path(), Groups::default()).unwrap().backup, None);
    }
}
