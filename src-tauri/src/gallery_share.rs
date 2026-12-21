//! Reading the person's own profile, sub-agent or skill for sharing (ADR 0049). The window names
//! one by kind and name; the text comes from the file here, never from the window, and goes
//! through [`crate::gallery::prepare_share`] (home folder, secret guard, shape) every time, so a
//! changed file can never be sent without the preview having shown it.

use std::fs;
use std::path::Path;

use crate::agent_defs;
use crate::gallery::{self, ContentProblem, Draft, GalleryError, Kind};
use crate::skill_switch::{self, Dirs};

/// `profiles.toml` is a few KiB; a bigger file is not read for sharing.
const MAX_PROFILES_BYTES: usize = 1024 * 1024;

fn read(path: &Path, max: usize) -> Result<String, GalleryError> {
    let bytes = crate::persist::read_regular_capped(path, max)
        .map_err(|_| GalleryError::NotFound)?
        .ok_or(GalleryError::Content(ContentProblem::TooLarge))?;
    String::from_utf8(bytes).map_err(|_| GalleryError::Content(ContentProblem::Encoding))
}

/// The draft of the own item `name` of `kind` (a profile's id, a sub-agent's or skill's name).
pub fn draft(
    kind: Kind,
    name: &str,
    home: &Path,
    profiles_dir: &Path,
    dirs: &Dirs,
) -> Result<Draft, GalleryError> {
    match kind {
        Kind::Profile => {
            let source = read(
                &profiles_dir.join(crate::profile::FILE_NAME),
                MAX_PROFILES_BYTES,
            )?;
            let (table, removed) = gallery::shareable_profile(&source, name)?;
            gallery::prepare_share(kind, &table, removed, Some(home))
        }
        Kind::Subagent => {
            let path =
                agent_defs::def_path(home, name, None).map_err(|_| GalleryError::NotFound)?;
            let text = read(&path, agent_defs::MAX_FILE_BYTES)?;
            gallery::prepare_share(kind, &text, Vec::new(), Some(home))
        }
        Kind::Skill => {
            if !skill_switch::valid_skill_name(name) {
                return Err(GalleryError::NotFound);
            }
            let folder = dirs.global_dir(home, ".claude/skills").join(name);
            let meta = fs::symlink_metadata(&folder).map_err(|_| GalleryError::NotFound)?;
            if crate::no_links::is_reparse_point(&meta) || !meta.is_dir() {
                return Err(GalleryError::NotFound);
            }
            // A skill is one SKILL.md (ADR 0049); a folder with scripts or other files cannot
            // be shared whole.
            let others = fs::read_dir(&folder)
                .map_err(|_| GalleryError::NotFound)?
                .filter_map(Result::ok)
                .any(|entry| entry.file_name() != "SKILL.md");
            if others {
                return Err(GalleryError::Content(ContentProblem::Unsupported(
                    "files".to_owned(),
                )));
            }
            let text = read(&folder.join("SKILL.md"), agent_defs::MAX_FILE_BYTES)?;
            gallery::prepare_share(kind, &text, Vec::new(), Some(home))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    #[test]
    fn a_profile_is_read_from_profiles_toml_without_cwd_and_env_values() {
        let home = TempDir::new("gal-share-p");
        let config = home.path().join("config");
        fs::create_dir_all(&config).unwrap();
        fs::write(
            config.join("profiles.toml"),
            "[[profile]]\nid = \"mine\"\nname = \"Mine\"\ncommand = \"my-cli\"\ncwd = \"/work\"\nenv = { A = \"1\" }\nsecret_env = [\"MY_KEY\"]\n",
        )
        .unwrap();
        let draft = draft(
            Kind::Profile,
            "mine",
            home.path(),
            &config,
            &Dirs::under(home.path()),
        )
        .unwrap();
        assert_eq!(draft.removed, vec!["cwd", "env"]);
        assert!(draft.content.contains("secret_env"));
        assert!(!draft.content.contains("/work"));
        assert_eq!(
            super::draft(
                Kind::Profile,
                "none",
                home.path(),
                &config,
                &Dirs::under(home.path())
            ),
            Err(GalleryError::NotFound)
        );
    }

    #[test]
    fn a_sub_agent_is_read_from_its_file_and_its_home_folder_is_replaced() {
        let home = TempDir::new("gal-share-a");
        let agents = home.path().join(".claude/agents");
        fs::create_dir_all(&agents).unwrap();
        let path = home.path().to_string_lossy().replace('\\', "/");
        fs::write(
            agents.join("any-file-name.md"),
            format!("---\nname: mine\ndescription: Does x\n---\nLook in {path}/docs.\n"),
        )
        .unwrap();
        let draft = draft(
            Kind::Subagent,
            "mine",
            home.path(),
            home.path(),
            &Dirs::under(home.path()),
        )
        .unwrap();
        assert!(draft.home_replaced);
        assert!(
            draft.content.contains("Look in ~/docs."),
            "{}",
            draft.content
        );
    }

    #[test]
    fn a_skill_with_more_than_its_skill_file_cannot_be_shared() {
        let home = TempDir::new("gal-share-s");
        let folder = home.path().join(".claude/skills/mine");
        fs::create_dir_all(&folder).unwrap();
        fs::write(
            folder.join("SKILL.md"),
            "---\nname: mine\ndescription: Does x\n---\nSteps.\n",
        )
        .unwrap();
        let dirs = Dirs::under(home.path());
        assert!(draft(Kind::Skill, "mine", home.path(), home.path(), &dirs).is_ok());
        fs::write(folder.join("helper.sh"), "echo\n").unwrap();
        assert_eq!(
            draft(Kind::Skill, "mine", home.path(), home.path(), &dirs),
            Err(GalleryError::Content(ContentProblem::Unsupported(
                "files".to_owned()
            )))
        );
        for bad in ["", "..", "a/b"] {
            assert_eq!(
                draft(Kind::Skill, bad, home.path(), home.path(), &dirs),
                Err(GalleryError::NotFound),
                "{bad:?}"
            );
        }
    }
}
