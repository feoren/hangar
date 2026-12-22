//! Whether a Gemini CLI team session may get the gate: its hooks sit in the worktree's
//! `.gemini/settings.json` and run only in a trusted folder, and Hangar trusts that folder for
//! the session (`GEMINI_CLI_TRUST_WORKSPACE`). That also trusts the folder's `.env`, MCP servers
//! and hooks, so it is done only when the person already trusts the repository in Gemini CLI or
//! has switched folder trust off, and only when their hooks are on.
//!
//! Read as Gemini CLI 0.74.1 reads it (its bundle): folder trust is on unless a settings file
//! says otherwise, the rules of `trustedFolders.json` match a folder and everything below it, and
//! the longest rule wins. Settings precedence: system defaults, user, system.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::git::{key_within, path_key};
use crate::repo_hooks::Disk;

/// Why a Gemini CLI team session cannot get the gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Block {
    /// The project has a `.gemini/settings.json` of its own.
    ProjectFile,
    /// Gemini CLI does not trust the repository.
    FolderNotTrusted,
    /// The person's or an administrator's settings switch hooks off (or cannot be read).
    HooksDisabled,
}

/// Where Gemini CLI reads its own settings for one session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Files {
    pub user: Option<PathBuf>,
    pub trusted_folders: Option<PathBuf>,
    pub system: PathBuf,
    pub system_defaults: PathBuf,
}

impl Files {
    /// From the session's environment (`var`) and the person's home folder.
    pub fn locate(var: &dyn Fn(&str) -> Option<OsString>, home: Option<PathBuf>) -> Self {
        let named = |name: &str| var(name).filter(|v| !v.is_empty()).map(PathBuf::from);
        let folder = named("GEMINI_CLI_HOME")
            .or(home)
            .map(|home| home.join(".gemini"));
        let system = named("GEMINI_CLI_SYSTEM_SETTINGS_PATH").unwrap_or_else(|| {
            PathBuf::from(if cfg!(windows) {
                r"C:\ProgramData\gemini-cli\settings.json"
            } else if cfg!(target_os = "macos") {
                "/Library/Application Support/GeminiCli/settings.json"
            } else {
                "/etc/gemini-cli/settings.json"
            })
        });
        Files {
            user: folder.as_ref().map(|folder| folder.join("settings.json")),
            trusted_folders: named("GEMINI_CLI_TRUSTED_FOLDERS_PATH")
                .or_else(|| folder.as_ref().map(|f| f.join("trustedFolders.json"))),
            system_defaults: named("GEMINI_CLI_SYSTEM_DEFAULTS_PATH")
                .unwrap_or_else(|| system.with_file_name("system-defaults.json")),
            system,
        }
    }
}

/// The name Hangar's hook goes by (`hooksConfig.disabled` lists hooks by name).
const HOOK_NAME: &str = "hangar-gate";

/// `text` without `//` and `/* */` comments, which Gemini CLI allows in its files.
pub(crate) fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_string = false;
    while let Some(c) = chars.next() {
        if in_string {
            out.push(c);
            match c {
                '\\' => out.extend(chars.next()),
                '"' => in_string = false,
                _ => {}
            }
        } else if c == '/' && chars.peek() == Some(&'/') {
            for next in chars.by_ref() {
                if next == '\n' {
                    out.push('\n');
                    break;
                }
            }
        } else if c == '/' && chars.peek() == Some(&'*') {
            chars.next();
            let mut star = false;
            for next in chars.by_ref() {
                if star && next == '/' {
                    break;
                }
                star = next == '*';
            }
            out.push(' ');
        } else {
            in_string = c == '"';
            out.push(c);
        }
    }
    out
}

/// A settings file as an object; `Ok(None)` when it is not there, `Err` when it is there and
/// cannot be read as one.
fn settings(path: &Path, disk: &Disk<'_>) -> Result<Option<Value>, ()> {
    match (disk.read_own)(path) {
        Some(text) if text.trim().is_empty() => Ok(None),
        Some(text) => match serde_json::from_str(&without_comments(&text)) {
            Ok(value @ Value::Object(_)) => Ok(Some(value)),
            _ => Err(()),
        },
        None if (disk.exists)(path) => Err(()),
        None => Ok(None),
    }
}

/// Whether the rules of `trustedFolders.json` trust `folder`: `None` when no rule covers it.
fn rule_for(rules: &Value, folder: &str, resolve: &dyn Fn(&Path) -> PathBuf) -> Option<bool> {
    let mut best: Option<(usize, bool)> = None;
    for (path, level) in rules.as_object()? {
        let level = level.as_str().unwrap_or_default();
        // Gemini compares real paths, so a rule saved through a link counts for its target;
        // for TRUST_PARENT it takes the folder above the path as written, then follows links.
        let mut named = Path::new(path);
        if level == "TRUST_PARENT" {
            named = named.parent().unwrap_or(named);
        }
        let covered = path_key(&resolve(named));
        if !key_within(folder, &covered) {
            continue;
        }
        let trusted = matches!(level, "TRUST_FOLDER" | "TRUST_PARENT");
        // The longest rule wins, as written.
        if best.is_none_or(|(length, _)| path.len() > length) {
            best = Some((path.len(), trusted));
        }
    }
    best.map(|(_, trusted)| trusted)
}

/// Why a session in the worktree `worktree` of the repository checked out at `main` gets no gate;
/// `None` when it may. `own_settings` says whether a text is a settings file Hangar wrote.
/// `resolve` follows links, as Gemini CLI compares real paths.
pub fn check(
    files: &Files,
    worktree: &Path,
    main: &Path,
    disk: &Disk<'_>,
    own_settings: &dyn Fn(&str) -> bool,
    resolve: &dyn Fn(&Path) -> PathBuf,
) -> Option<Block> {
    let project = [worktree, main].iter().any(|folder| {
        let file = folder.join(".gemini").join("settings.json");
        match (disk.read)(&file) {
            Some(text) => !own_settings(&text),
            None => (disk.exists)(&file),
        }
    });
    if project {
        return Some(Block::ProjectFile);
    }
    let mut folder_trust = true;
    // Lowest precedence first; a later file's value replaces an earlier one.
    let ordered = [
        Some(&files.system_defaults),
        files.user.as_ref(),
        Some(&files.system),
    ];
    for path in ordered.into_iter().flatten() {
        let Ok(found) = settings(path, disk) else {
            return Some(Block::HooksDisabled);
        };
        let Some(found) = found else { continue };
        if let Some(enabled) = found.pointer("/security/folderTrust/enabled") {
            folder_trust = enabled != &Value::Bool(false);
        }
        // Off in any file counts: a higher one that switches hooks on again is not relied on.
        let off = found
            .pointer("/hooksConfig/enabled")
            .is_some_and(|enabled| enabled != &Value::Bool(true));
        let named = found
            .pointer("/hooksConfig/disabled")
            .and_then(Value::as_array)
            .is_some_and(|names| names.iter().any(|name| name == HOOK_NAME));
        if off || named {
            return Some(Block::HooksDisabled);
        }
    }
    let rules = match &files.trusted_folders {
        Some(path) => match settings(path, disk) {
            Ok(rules) => rules,
            Err(()) => return Some(Block::FolderNotTrusted),
        },
        None => None,
    };
    let rule = |folder: &Path| {
        rules
            .as_ref()
            .and_then(|rules| rule_for(rules, &path_key(&resolve(folder)), resolve))
    };
    // A folder the person marked as not to be trusted stays so, whatever the repository says.
    let distrusted = rule(worktree) == Some(false);
    if folder_trust && (distrusted || rule(main) != Some(true)) {
        return Some(Block::FolderNotTrusted);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn root() -> PathBuf {
        PathBuf::from(if cfg!(windows) { r"C:\r" } else { "/r" })
    }

    fn files() -> Files {
        Files {
            user: Some(root().join("home/settings.json")),
            trusted_folders: Some(root().join("home/trustedFolders.json")),
            system: root().join("etc/settings.json"),
            system_defaults: root().join("etc/system-defaults.json"),
        }
    }

    fn run(present: &[(PathBuf, String)]) -> Option<Block> {
        let map: HashMap<PathBuf, String> = present.iter().cloned().collect();
        let read = |path: &Path| map.get(path).cloned();
        let exists = |path: &Path| map.contains_key(path);
        let non_empty = |_: &Path| false;
        let disk = Disk {
            read: &read,
            exists: &exists,
            read_own: &read,
            non_empty: &non_empty,
        };
        check(
            &files(),
            &root().join("trees/wt"),
            &root().join("main repo"),
            &disk,
            &|text| text == "own",
            &|path| path.to_path_buf(),
        )
    }

    fn trusted(folder: &str, level: &str) -> (PathBuf, String) {
        let mut rules = serde_json::Map::new();
        rules.insert(
            root().join(folder).to_string_lossy().into_owned(),
            Value::from(level),
        );
        (
            files().trusted_folders.unwrap(),
            Value::Object(rules).to_string(),
        )
    }

    fn user(text: &str) -> (PathBuf, String) {
        (files().user.unwrap(), text.to_owned())
    }

    #[test]
    fn only_a_repository_gemini_trusts_gets_the_gate() {
        assert_eq!(run(&[]), Some(Block::FolderNotTrusted));
        assert_eq!(run(&[trusted("main repo", "TRUST_FOLDER")]), None);
        assert_eq!(run(&[trusted("", "TRUST_FOLDER")]), None);
        // TRUST_PARENT trusts the folder above the one named.
        assert_eq!(run(&[trusted("main repo", "TRUST_PARENT")]), None);
        assert_eq!(
            run(&[trusted("other", "TRUST_FOLDER")]),
            Some(Block::FolderNotTrusted)
        );
        assert_eq!(
            run(&[trusted("main repo", "DO_NOT_TRUST")]),
            Some(Block::FolderNotTrusted)
        );
        let mut both = trusted("", "TRUST_FOLDER");
        let distrust = trusted("trees", "DO_NOT_TRUST").1;
        both.1 = format!(
            "{},{}",
            both.1.trim_end_matches('}'),
            distrust.trim_start_matches('{')
        );
        assert_eq!(run(&[both]), Some(Block::FolderNotTrusted));
    }

    #[test]
    fn folder_trust_switched_off_needs_no_rule() {
        let off = r#"{ // mine
            "security": { "folderTrust": { "enabled": false } } }"#;
        assert_eq!(run(&[user(off)]), None);
        // An administrator's setting wins over the person's.
        let on = r#"{"security":{"folderTrust":{"enabled":true}}}"#.to_owned();
        assert_eq!(
            run(&[user(off), (files().system, on)]),
            Some(Block::FolderNotTrusted)
        );
    }

    #[test]
    fn switched_off_hooks_and_unreadable_settings_refuse() {
        let trust = trusted("main repo", "TRUST_FOLDER");
        for text in [
            r#"{"hooksConfig":{"enabled":false}}"#,
            r#"{"hooksConfig":{"disabled":["x","hangar-gate"]}}"#,
            "{ broken",
        ] {
            assert_eq!(
                run(&[trust.clone(), user(text)]),
                Some(Block::HooksDisabled),
                "{text}"
            );
        }
        assert_eq!(
            run(&[trust, user(r#"{"hooksConfig":{"disabled":["x"]}}"#)]),
            None
        );
    }

    #[test]
    fn a_settings_file_of_the_project_refuses_and_hangars_own_does_not() {
        let trust = trusted("main repo", "TRUST_FOLDER");
        for folder in ["trees/wt", "main repo"] {
            let file = root().join(folder).join(".gemini").join("settings.json");
            assert_eq!(
                run(&[trust.clone(), (file.clone(), "{}".to_owned())]),
                Some(Block::ProjectFile)
            );
            assert_eq!(run(&[trust.clone(), (file, "own".to_owned())]), None);
        }
    }

    #[test]
    fn the_session_environment_moves_the_files() {
        let var = |name: &str| (name == "GEMINI_CLI_HOME").then(|| OsString::from("elsewhere"));
        let found = Files::locate(&var, Some(PathBuf::from("home")));
        assert_eq!(
            found.user,
            Some(Path::new("elsewhere").join(".gemini").join("settings.json"))
        );
        let none = |_: &str| None;
        let found = Files::locate(&none, Some(PathBuf::from("home")));
        assert_eq!(
            found.trusted_folders,
            Some(
                Path::new("home")
                    .join(".gemini")
                    .join("trustedFolders.json")
            )
        );
    }

    #[test]
    fn trust_parent_takes_the_parent_before_following_links() {
        let linked = root().join("link to main");
        let trust = trusted("link to main", "TRUST_PARENT");
        let read = |path: &Path| (path == trust.0).then(|| trust.1.clone());
        let exists = |path: &Path| path == trust.0;
        let non_empty = |_: &Path| false;
        let disk = Disk {
            read: &read,
            exists: &exists,
            read_own: &read,
            non_empty: &non_empty,
        };
        // Gemini takes the folder above the rule as written, then follows links.
        let resolve = |path: &Path| {
            if path == linked {
                root().join("elsewhere/target")
            } else {
                path.to_path_buf()
            }
        };
        let block = check(
            &files(),
            &root().join("trees/wt"),
            &root().join("main repo"),
            &disk,
            &|_| false,
            &resolve,
        );
        assert_eq!(block, None);
    }

    #[test]
    fn a_rule_saved_through_a_link_counts_for_its_target() {
        let linked = root().join("shortcut");
        let target = root().join("trees");
        let mut rules = serde_json::Map::new();
        rules.insert(
            root().to_string_lossy().into_owned(),
            Value::from("TRUST_FOLDER"),
        );
        rules.insert(
            linked.to_string_lossy().into_owned(),
            Value::from("DO_NOT_TRUST"),
        );
        let map = HashMap::from([(
            files().trusted_folders.unwrap(),
            Value::Object(rules).to_string(),
        )]);
        let read = |path: &Path| map.get(path).cloned();
        let exists = |path: &Path| map.contains_key(path);
        let non_empty = |_: &Path| false;
        let disk = Disk {
            read: &read,
            exists: &exists,
            read_own: &read,
            non_empty: &non_empty,
        };
        let resolve = |path: &Path| {
            if path == linked {
                target.clone()
            } else {
                path.to_path_buf()
            }
        };
        let block = check(
            &files(),
            &root().join("trees/wt"),
            &root().join("trees/repo"),
            &disk,
            &|_| false,
            &resolve,
        );
        assert_eq!(block, Some(Block::FolderNotTrusted));
    }
}
