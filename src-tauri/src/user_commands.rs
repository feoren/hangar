//! The person's own `/` commands for a Claude Code session: the skills and command files that
//! apply to the session's folder, offered as "Deine Befehle" at the end of the session's
//! command menu (ADR 0039, contract: docs/wiki/pages/syntheses/agent-commands.md).
//!
//! - **Read only, frontmatter only.** Of a skill only its `SKILL.md`, of a command only its `.md`
//!   file is read, and only the name and the frontmatter's `description`, `user-invocable` and
//!   `argument-hint` are kept. Nothing else of those files, and no other file, leaves this module.
//! - **Known folders only.** The same folders and limits as the skills area ([`crate::skills`]):
//!   Claude Code's global folders, the session's project folder and the installed plugins' skills.
//!   Links are followed only into a known skills folder, a command file that is a link is skipped.
//! - **What shows.** Skills with `user-invocable: false` and skills Claude Code's `skillOverrides`
//!   switch off are left out. The rest is ordered by Claude Code's own use count
//!   ([`skills::usage`]), then alphabetically, and cut to [`MAX_SHOWN`].

use std::cmp::Reverse;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

use serde::Serialize;

use crate::agent_catalog::SkillSwitch;
use crate::agent_defs;
use crate::no_links::{self, Links};
use crate::skill_switch::{self, Dirs, State};
use crate::skills::{self, Source};

/// Most commands the menu offers: the menu must stay short next to the program's own commands.
pub const MAX_SHOWN: usize = 6;
/// Longest description handed to the window, in characters; it only serves as a tooltip.
const MAX_DESCRIPTION_CHARS: usize = 300;

/// One of the person's own commands, as the window gets it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserCommand {
    /// What follows the slash: the folder's or file's name, `plugin:skill` for a plugin's.
    pub name: String,
    pub description: String,
    /// The frontmatter has an `argument-hint`: the call is left in the prompt to be completed
    /// instead of sent at once.
    pub takes_argument: bool,
}

/// One skill folder or command file, as far as the menu needs it.
struct Entry {
    name: String,
    description: String,
    invocable: bool,
    takes_argument: bool,
}

impl From<skills::Found> for Entry {
    fn from(found: skills::Found) -> Self {
        Self {
            name: found.name,
            description: found.description,
            invocable: found.invocable,
            takes_argument: found.takes_argument,
        }
    }
}

/// The `.md` files directly in a commands folder, in name order. Sub folders (Claude Code's
/// namespaces), links, hidden files and files over the size cap are left out.
fn scan_commands(abs: &Path) -> Vec<Entry> {
    if no_links::is_network_or_device(abs) {
        return Vec::new();
    }
    let is_dir = no_links::metadata(abs, Links::FollowLocal).is_ok_and(|meta| meta.is_dir());
    let Some(entries) = is_dir.then(|| fs::read_dir(abs).ok()).flatten() else {
        return Vec::new();
    };
    let mut files: Vec<(String, String)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter_map(|file| {
            let stem = file.strip_suffix(".md")?.to_owned();
            (!file.starts_with('.') && skills::plain(&stem)).then_some((stem, file))
        })
        .collect();
    files.sort();
    files.truncate(skills::MAX_SKILLS);
    let mut out = Vec::new();
    for (name, file) in files {
        let path = abs.join(file);
        let plain_file = fs::symlink_metadata(&path)
            .is_ok_and(|meta| meta.is_file() && !no_links::is_reparse_point(&meta));
        if !plain_file {
            continue;
        }
        let Ok(text) = agent_defs::read_capped(&path) else {
            continue;
        };
        let fields = agent_defs::frontmatter(&text).unwrap_or_default();
        out.push(Entry {
            name,
            description: skills::text_of(&fields, "description").unwrap_or_default(),
            invocable: skills::invocable(&fields),
            takes_argument: fields.contains_key("argument-hint"),
        });
    }
    out
}

/// The commands folder next to a Claude Code skills folder: `.claude/skills` has
/// `.claude/commands` beside it.
fn commands_beside(root: &skills::Root) -> Option<std::path::PathBuf> {
    root.dir.strip_suffix("/skills")?;
    Some(root.abs.parent()?.join("commands"))
}

/// The person's own commands for a Claude Code session working in `folder` (`None`: no project
/// folder known), best first, at most [`MAX_SHOWN`]. Empty when the catalog has no Claude Code
/// skills source or nothing applies.
pub fn list(
    home: &Path,
    dirs: &Dirs,
    folder: Option<&Path>,
    sources: &[Source],
) -> Vec<UserCommand> {
    let Some(claude) = sources
        .iter()
        .find(|source| source.switch == Some(SkillSwitch::ClaudeOverrides))
    else {
        return Vec::new();
    };
    let folders: Vec<_> = folder.map(Path::to_owned).into_iter().collect();
    let roots = skills::roots(home, dirs, &folders, sources);
    let known = skills::known_of(&roots);
    let mut entries: Vec<Entry> = Vec::new();
    for root in roots
        .iter()
        .filter(|root| root.readers.contains(&claude.program))
    {
        entries.extend(
            skills::scan_dir(&root.abs, &known, |_, _| {})
                .into_iter()
                .map(Entry::from),
        );
        if let Some(commands) = commands_beside(root) {
            entries.extend(scan_commands(&commands));
        }
    }
    entries.extend(
        skills::plugin_skills(dirs)
            .into_iter()
            .map(|(plugin, found)| {
                let mut entry = Entry::from(found);
                entry.name = format!("{plugin}:{}", entry.name);
                entry
            }),
    );
    pick(
        entries,
        &skill_switch::claude_states(dirs),
        &skills::usage(dirs),
    )
}

/// The offer from every entry found: the first of a name wins (global before project, skills
/// before commands), then the hidden ones go and the rest is ordered and cut.
fn pick(
    entries: Vec<Entry>,
    states: &std::collections::BTreeMap<String, State>,
    used: &std::collections::BTreeMap<String, skills::Usage>,
) -> Vec<UserCommand> {
    let mut seen = HashSet::new();
    let mut shown: Vec<Entry> = entries
        .into_iter()
        .filter(|entry| seen.insert(entry.name.clone()))
        .filter(|entry| entry.invocable && states.get(&entry.name) != Some(&State::Off))
        .collect();
    shown.sort_by(|a, b| {
        let rank = |entry: &Entry| {
            used.get(&entry.name)
                .map_or((0, 0), |usage| (usage.count, usage.last_used_at))
        };
        (Reverse(rank(a)), &a.name).cmp(&(Reverse(rank(b)), &b.name))
    });
    shown
        .into_iter()
        .take(MAX_SHOWN)
        .map(|entry| UserCommand {
            description: skills::cut(entry.description, MAX_DESCRIPTION_CHARS),
            name: entry.name,
            takes_argument: entry.takes_argument,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_catalog::SkillDirs;
    use crate::test_support::TempDir;

    fn sources() -> Vec<Source> {
        vec![
            Source {
                program: "claude".into(),
                dirs: SkillDirs {
                    global: vec![".claude/skills".into()],
                    project: vec![".claude/skills".into()],
                },
                switch: Some(SkillSwitch::ClaudeOverrides),
            },
            Source {
                program: "codex".into(),
                dirs: SkillDirs {
                    global: vec![".agents/skills".into()],
                    project: vec![".agents/skills".into()],
                },
                switch: Some(SkillSwitch::CodexConfig),
            },
        ]
    }

    fn skill(base: &Path, dir: &str, name: &str, frontmatter: &str) {
        let folder = dir
            .split('/')
            .fold(base.to_owned(), |path, part| path.join(part))
            .join(name);
        fs::create_dir_all(&folder).unwrap();
        fs::write(
            folder.join("SKILL.md"),
            format!("---\n{frontmatter}\n---\nBody\n"),
        )
        .unwrap();
    }

    fn command(base: &Path, dir: &str, name: &str, text: &str) {
        let folder = dir
            .split('/')
            .fold(base.to_owned(), |path, part| path.join(part));
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(format!("{name}.md")), text).unwrap();
    }

    fn names(list: &[UserCommand]) -> Vec<&str> {
        list.iter().map(|command| command.name.as_str()).collect()
    }

    fn run(home: &Path, project: Option<&Path>) -> Vec<UserCommand> {
        list(home, &Dirs::under(home), project, &sources())
    }

    #[test]
    fn global_project_and_command_files_are_offered() {
        let home = TempDir::new("usercmd-all");
        let project = TempDir::new("usercmd-all-project");
        skill(
            home.path(),
            ".claude/skills",
            "global-skill",
            "description: G",
        );
        command(
            home.path(),
            ".claude/commands",
            "global-cmd",
            "---\ndescription: C\n---\nx",
        );
        skill(
            project.path(),
            ".claude/skills",
            "project-skill",
            "description: P",
        );
        command(
            project.path(),
            ".claude/commands",
            "project-cmd",
            "no frontmatter at all",
        );
        // Another project's folder and other programs' skills do not belong to this session.
        let other = TempDir::new("usercmd-all-other");
        skill(other.path(), ".claude/skills", "foreign", "description: F");
        skill(
            home.path(),
            ".agents/skills",
            "codex-only",
            "description: X",
        );
        let all = run(home.path(), Some(project.path()));
        assert_eq!(
            names(&all),
            ["global-cmd", "global-skill", "project-cmd", "project-skill"]
        );
        assert_eq!(all[0].description, "C");
        // Without a project folder only the global ones show.
        assert_eq!(
            names(&run(home.path(), None)),
            ["global-cmd", "global-skill"]
        );
    }

    #[test]
    fn used_commands_come_first_by_count_then_the_rest_alphabetically_and_six_at_most() {
        let home = TempDir::new("usercmd-sort");
        for name in [
            "delta", "alpha", "echo", "bravo", "charlie", "foxtrot", "golf", "hotel",
        ] {
            skill(home.path(), ".claude/skills", name, "description: x");
        }
        fs::write(
            home.path().join(".claude.json"),
            serde_json::json!({"skillUsage": {
                "golf": {"usageCount": 9, "lastUsedAt": 1},
                "echo": {"usageCount": 3, "lastUsedAt": 5},
                "hotel": {"usageCount": 3, "lastUsedAt": 8},
                "gone": {"usageCount": 99, "lastUsedAt": 1}
            }})
            .to_string(),
        )
        .unwrap();
        let shown = run(home.path(), None);
        // A used command without a file is not invented; equal counts go by the newer use.
        assert_eq!(
            names(&shown),
            ["golf", "hotel", "echo", "alpha", "bravo", "charlie"]
        );
    }

    #[test]
    fn switched_off_and_not_invocable_skills_are_hidden() {
        let home = TempDir::new("usercmd-hidden");
        skill(home.path(), ".claude/skills", "shown", "description: x");
        skill(home.path(), ".claude/skills", "limited", "description: x");
        skill(
            home.path(),
            ".claude/skills",
            "switched-off",
            "description: x",
        );
        skill(
            home.path(),
            ".claude/skills",
            "background",
            "description: x\nuser-invocable: false",
        );
        skill(
            home.path(),
            ".claude/skills",
            "explicit",
            "description: x\nuser-invocable: true",
        );
        command(
            home.path(),
            ".claude/commands",
            "hidden-cmd",
            "---\nuser-invocable: False\n---\n",
        );
        command(home.path(), ".claude/commands", "off-cmd", "x");
        fs::write(
            home.path().join(".claude").join("settings.json"),
            r#"{"skillOverrides": {"switched-off": "off", "off-cmd": "off", "limited": "name-only"}}"#,
        )
        .unwrap();
        assert_eq!(
            names(&run(home.path(), None)),
            ["explicit", "limited", "shown"]
        );
    }

    #[test]
    fn a_name_is_offered_once_and_a_hint_leaves_the_call_open() {
        let home = TempDir::new("usercmd-dup");
        let project = TempDir::new("usercmd-dup-project");
        skill(
            home.path(),
            ".claude/skills",
            "same",
            "description: from home",
        );
        skill(
            project.path(),
            ".claude/skills",
            "same",
            "description: from project",
        );
        command(
            project.path(),
            ".claude/commands",
            "fix",
            "---\nargument-hint: [issue]\n---\n",
        );
        let shown = run(home.path(), Some(project.path()));
        assert_eq!(names(&shown), ["fix", "same"]);
        assert!(shown[0].takes_argument && !shown[1].takes_argument);
        assert_eq!(shown[1].description, "from home");
    }

    #[test]
    fn plugin_skills_are_offered_under_the_plugins_name() {
        let home = TempDir::new("usercmd-plugin");
        let install = home
            .path()
            .join(".claude")
            .join("plugins")
            .join("cache")
            .join("kit")
            .join("1.0.0");
        skill(&install, "skills", "helper", "description: Plugin helper");
        fs::write(
            home.path()
                .join(".claude")
                .join("plugins")
                .join("installed_plugins.json"),
            serde_json::json!({"plugins": {"kit@market": [{"installPath": install}]}}).to_string(),
        )
        .unwrap();
        assert_eq!(names(&run(home.path(), None)), ["kit:helper"]);
    }

    #[test]
    fn a_program_without_a_claude_source_or_without_files_offers_nothing() {
        let home = TempDir::new("usercmd-none");
        skill(home.path(), ".claude/skills", "x", "description: x");
        let no_claude = &sources()[1..];
        assert!(list(home.path(), &Dirs::under(home.path()), None, no_claude).is_empty());
        let empty = TempDir::new("usercmd-empty");
        assert!(run(empty.path(), None).is_empty());
    }

    #[test]
    fn broken_or_oversized_files_and_odd_names_are_skipped() {
        let home = TempDir::new("usercmd-bad");
        command(home.path(), ".claude/commands", "fine", "x");
        command(home.path(), ".claude/commands", "has space", "x");
        command(home.path(), ".claude/commands", ".hidden", "x");
        // Sub folders are namespaces of Claude Code, not commands of their own.
        command(home.path(), ".claude/commands/team", "nested", "x");
        let big = "y".repeat(skills::MAX_FILE_BYTES + 1);
        command(home.path(), ".claude/commands", "huge", &big);
        fs::write(
            home.path().join(".claude/commands/binary.md"),
            [0xff_u8, 0xfe, 0x00],
        )
        .unwrap();
        assert_eq!(names(&run(home.path(), None)), ["fine"]);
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
    fn links_out_of_the_known_folders_are_not_followed() {
        let home = TempDir::new("usercmd-link");
        let outside = TempDir::new("usercmd-link-outside");
        skill(outside.path(), "stash", "stolen", "description: x");
        let skills_dir = home.path().join(".claude").join("skills");
        fs::create_dir_all(&skills_dir).unwrap();
        make_link(
            &outside.path().join("stash").join("stolen"),
            &skills_dir.join("stolen"),
        );
        // A skill folder of another program's known folder may be linked in, as `npx skills` does.
        skill(home.path(), ".agents/skills", "shared", "description: x");
        make_link(
            &home.path().join(".agents").join("skills").join("shared"),
            &skills_dir.join("shared"),
        );
        assert_eq!(names(&run(home.path(), None)), ["shared"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_command_file_that_is_a_link_is_skipped() {
        let home = TempDir::new("usercmd-filelink");
        let outside = TempDir::new("usercmd-filelink-outside");
        fs::write(
            outside.path().join("secret.md"),
            "---\ndescription: s\n---\n",
        )
        .unwrap();
        command(home.path(), ".claude/commands", "real", "x");
        std::os::unix::fs::symlink(
            outside.path().join("secret.md"),
            home.path().join(".claude/commands/linked.md"),
        )
        .unwrap();
        assert_eq!(names(&run(home.path(), None)), ["real"]);
    }

    #[test]
    fn only_name_and_frontmatter_fields_reach_the_window() {
        let home = TempDir::new("usercmd-fields");
        command(
            home.path(),
            ".claude/commands",
            "plain",
            "---\ndescription: Short\nallowed-tools: Bash\n---\nSECRET-BODY",
        );
        let json = serde_json::to_string(&run(home.path(), None)).unwrap();
        assert_eq!(
            json,
            r#"[{"name":"plain","description":"Short","takesArgument":false}]"#
        );
    }
}
