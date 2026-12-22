//! What the person's own settings of an agent do to Hangar's gate (OpenClaw, Goose, Cline), read
//! before a team session starts. Nothing is ever written. What cannot be read for certain counts
//! against the gate.

use std::path::{Path, PathBuf};

use serde_json::Value;

/// A lookup of one environment variable of the session.
pub type Var<'a> = &'a dyn Fn(&str) -> Option<String>;

fn set(var: Var, name: &str) -> Option<PathBuf> {
    var(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// OpenClaw's state folder as the program finds it.
pub fn openclaw_state(var: Var, home: Option<&Path>) -> Option<PathBuf> {
    set(var, "OPENCLAW_STATE_DIR").or_else(|| {
        set(var, "OPENCLAW_HOME")
            .or_else(|| home.map(Path::to_path_buf))
            .map(|home| home.join(".openclaw"))
    })
}

/// The person's OpenClaw configuration file, whether or not it exists.
pub fn openclaw_config(var: Var, home: Option<&Path>) -> Option<PathBuf> {
    set(var, "OPENCLAW_CONFIG_PATH")
        .or_else(|| openclaw_state(var, home).map(|state| state.join("openclaw.json")))
}

fn has_include(value: &Value) -> bool {
    match value {
        Value::Object(fields) => {
            fields.contains_key("$include") || fields.values().any(has_include)
        }
        Value::Array(entries) => entries.iter().any(has_include),
        _ => false,
    }
}

fn names_gate(list: &Value) -> bool {
    list.as_array()
        .is_some_and(|list| list.iter().any(|id| id == "hangar-gate"))
}

/// Whether the person's OpenClaw configuration `text` leaves Hangar's overlay in charge: no
/// agent with a working folder of its own, and the plugin neither blocked nor left out. A file
/// with further includes, or in a form that is not plain JSON with comments, cannot be told.
pub fn openclaw_allows_gate(text: &str) -> bool {
    let Ok(config) = serde_json::from_str::<Value>(&crate::gemini_trust::without_comments(text))
    else {
        return false;
    };
    if has_include(&config) {
        return false;
    }
    let own_cwd = |agent: &Value| agent.get("cwd").is_some();
    let entries = &config["agents"]["entries"];
    let list = &config["agents"]["list"];
    if entries
        .as_object()
        .is_some_and(|all| all.values().any(own_cwd))
        || list.as_array().is_some_and(|all| all.iter().any(own_cwd))
    {
        return false;
    }
    let plugins = &config["plugins"];
    let allow = &plugins["allow"];
    plugins["enabled"] != Value::Bool(false)
        && !names_gate(&plugins["deny"])
        && plugins["entries"]["hangar-gate"]["enabled"] != Value::Bool(false)
        && (allow.as_array().is_none_or(Vec::is_empty) || names_gate(allow))
}

/// Goose's configuration file.
pub fn goose_config(var: Var, home: Option<&Path>) -> Option<PathBuf> {
    if let Some(root) = set(var, "GOOSE_PATH_ROOT") {
        return Some(root.join("config").join("config.yaml"));
    }
    if cfg!(windows) {
        set(var, "APPDATA").map(|data| data.join(r"Block\goose\config\config.yaml"))
    } else {
        home.map(|home| home.join(".config/goose/config.yaml"))
    }
}

/// `line` without its comment as YAML reads it: a " #" inside a quoted name belongs to the name.
/// An unclosed quote keeps the whole line.
fn without_comment(line: &str) -> &str {
    let mut quote = None;
    let mut before = ' ';
    // Whether a quote here would open a quoted value rather than be part of a plain one.
    let mut start = true;
    for (at, c) in line.char_indices() {
        match quote {
            Some(open) if c == open && !(open == '"' && before == '\\') => quote = None,
            Some(_) => {}
            None if c == '#' && before.is_whitespace() => return line[..at].trim_end(),
            None if start && matches!(c, '\'' | '"') => quote = Some(c),
            None => {}
        }
        if !c.is_whitespace() {
            start = matches!(c, ':' | '?' | '-' | '{' | '[' | ',');
        }
        before = c;
    }
    line
}

/// Whether Goose's configuration `text` switches off the plugin of the worktree `cwd`, or says
/// about it something Hangar cannot read. Goose records every plugin it finds under `plugins`,
/// by its path, with `enabled` (a long path as a `? <path>` key with `: enabled: true` below);
/// a person can set that to false, and the hooks of a later session there would then not run.
pub fn goose_plugin_off(text: &str, cwd: &Path) -> bool {
    let plain = |text: &str| text.replace('\\', "/").replace("//", "/").to_lowercase();
    let folder = format!(
        "{}/.agents/plugins/hangar-gate",
        plain(&cwd.to_string_lossy())
    );
    let indent = |line: &str| line.len() - line.trim_start().len();
    // A " #" read as a comment must not take the plugin's folder with it: unclear counts as off.
    let cut = text.lines().any(|line| {
        plain(line).contains(&folder) && !plain(without_comment(line)).contains(&folder)
    });
    if cut {
        return true;
    }
    let lines: Vec<&str> = text
        .lines()
        .map(without_comment)
        .filter(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#'))
        .collect();
    lines.iter().enumerate().any(|(at, line)| {
        if !plain(line).contains(&folder) {
            return false;
        }
        let (depth, key) = (indent(line), line.trim());
        let complex = key.starts_with("? ");
        if !complex && !key.ends_with(':') {
            return true;
        }
        let values: Vec<String> = lines[at + 1..]
            .iter()
            .take_while(|next| {
                indent(next) > depth || (complex && next.trim_start().starts_with(": "))
            })
            .map(|next| {
                let next = next.trim();
                let next = next.strip_prefix(": ").unwrap_or(next);
                next.replace(' ', "").to_lowercase()
            })
            .filter(|next| next.starts_with("enabled:"))
            .collect();
        values != ["enabled:true"]
    })
}

/// Cline's own data folder.
fn cline_data(var: Var, home: Option<&Path>) -> Option<PathBuf> {
    set(var, "CLINE_DATA_DIR").or_else(|| {
        set(var, "CLINE_DIR")
            .or_else(|| home.map(|home| home.join(".cline")))
            .map(|folder| folder.join("data"))
    })
}

/// Cline's comparison of folders: the resolved path without case.
fn cline_key(path: &str) -> String {
    let path = if cfg!(windows) {
        path.replace('/', "\\")
    } else {
        path.to_owned()
    };
    path.trim_end_matches(['/', '\\']).to_lowercase()
}

/// Whether the person told Cline to trust the folder `main` (`trusted-workspaces.json`, read
/// with 3.0.77).
pub fn cline_trusts(var: Var, home: Option<&Path>, main: &Path) -> bool {
    let Some(file) =
        cline_data(var, home).map(|data| data.join("settings").join("trusted-workspaces.json"))
    else {
        return false;
    };
    let Some(list) = crate::unattended::read_settings(&file)
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
    else {
        return false;
    };
    let wanted = cline_key(&main.to_string_lossy());
    list["trustedWorkspaces"].as_array().is_some_and(|folders| {
        folders
            .iter()
            .filter_map(Value::as_str)
            .any(|folder| cline_key(folder) == wanted)
    })
}

/// Whether the folder `cwd` brings Cline hooks or plugins of its own, which trusting it would run.
/// Hangar's own two files do not count: a second session of the worktree finds them there.
pub fn cline_brings_code(cwd: &Path) -> bool {
    [".cline/hooks", ".cline/plugins", ".clinerules/hooks"]
        .iter()
        .any(
            |folder| match crate::worktree_hooks::linked_on_the_way(cwd, folder) {
                true => true,
                false => match std::fs::read_dir(cwd.join(folder)) {
                    Ok(entries) => entries.into_iter().any(|entry| {
                        entry.map_or(true, |entry| {
                            let name = entry.file_name();
                            *folder != ".cline/hooks"
                                || !crate::worktree_hooks::is_hangars_cline_name(&name)
                        })
                    }),
                    Err(error) => error.kind() != std::io::ErrorKind::NotFound,
                },
            },
        )
}

/// What the `PATH` of a session has to become so that `sh` is found: `Some(None)` as it is,
/// `Some(Some(..))` with Git's folder appended, `None` when no `sh` can be found. `path` is the
/// session's `PATH`.
pub fn path_with_sh(
    path: &str,
    program_files: Option<&Path>,
    is_file: &dyn Fn(&Path) -> bool,
) -> Option<Option<String>> {
    let folders: Vec<PathBuf> = std::env::split_paths(path).collect();
    if folders.iter().any(|folder| is_file(&folder.join("sh.exe"))) {
        return Some(None);
    }
    // Git for Windows puts `cmd\git.exe` into PATH and keeps `sh.exe` in `bin`.
    let beside_git = folders.iter().filter_map(|folder| {
        is_file(&folder.join("git.exe"))
            .then(|| folder.parent().map(|git| git.join("bin")))
            .flatten()
    });
    let installed = program_files.map(|files| files.join("Git").join("bin"));
    let bin = beside_git
        .chain(installed)
        .find(|bin| is_file(&bin.join("sh.exe")))?;
    let joined = std::env::join_paths(folders.iter().chain([&bin])).ok()?;
    joined.into_string().ok().map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn none(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn openclaw_settings_that_keep_the_gate_out_are_seen() {
        for fine in [
            "{}",
            "{ // note\n \"plugins\": { \"allow\": [] } }",
            r#"{"plugins":{"allow":["hangar-gate"]},"agents":{"defaults":{"cwd":"x"}}}"#,
        ] {
            assert!(openclaw_allows_gate(fine), "{fine}");
        }
        for blocked in [
            "not json",
            "{ a: 1 }",
            r#"{"$include":"more.json"}"#,
            r#"{"agents":{"entries":{"main":{"cwd":"x"}}}}"#,
            r#"{"agents":{"list":[{"cwd":"x"}]}}"#,
            r#"{"plugins":{"enabled":false}}"#,
            r#"{"plugins":{"allow":["other"]}}"#,
            r#"{"plugins":{"deny":["hangar-gate"]}}"#,
            r#"{"plugins":{"entries":{"hangar-gate":{"enabled":false}}}}"#,
        ] {
            assert!(!openclaw_allows_gate(blocked), "{blocked}");
        }
    }

    #[test]
    fn openclaw_paths_follow_the_variables() {
        let home = Path::new("home");
        assert_eq!(
            openclaw_config(&none, Some(home)),
            Some(home.join(".openclaw").join("openclaw.json"))
        );
        let var = |name: &str| (name == "OPENCLAW_STATE_DIR").then(|| "state".to_owned());
        assert_eq!(
            openclaw_config(&var, Some(home)),
            Some(Path::new("state").join("openclaw.json"))
        );
    }

    #[test]
    fn a_goose_plugin_switched_off_for_this_worktree_is_seen() {
        let cwd = Path::new("C:\\work\\tree one");
        let entry = |path: &str, on: &str| {
            format!(
                "plugins:\n  {path}:\n    enabled: {on}\nextensions:\n  x:\n    enabled: false\n"
            )
        };
        let ours = "C:\\work\\tree one\\.agents\\plugins\\hangar-gate";
        assert!(goose_plugin_off(&entry(ours, "false"), cwd));
        assert!(!goose_plugin_off(&entry(ours, "true"), cwd));
        assert!(!goose_plugin_off(
            &entry("C:\\other\\.agents\\plugins\\hangar-gate", "false"),
            cwd
        ));
    }

    #[test]
    fn cline_trust_is_the_exact_folder_and_own_code_is_seen() {
        let temp = TempDir::new("cline trust");
        let home = temp.path();
        let main = home.join("Repo One");
        assert!(!cline_trusts(&none, Some(home), &main));
        let settings = home.join(".cline").join("data").join("settings");
        std::fs::create_dir_all(&settings).unwrap();
        let list = serde_json::json!({
            "trustedWorkspaces": [main.to_string_lossy().to_uppercase()]
        });
        std::fs::write(settings.join("trusted-workspaces.json"), list.to_string()).unwrap();
        assert!(cline_trusts(&none, Some(home), &main));
        assert!(!cline_trusts(&none, Some(home), &main.join("sub")));

        let hooks = main.join(".cline").join("hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        std::fs::write(hooks.join("PreToolUse.mjs"), "ours").unwrap();
        std::fs::write(hooks.join(".gitignore"), "ours").unwrap();
        assert!(!cline_brings_code(&main));
        std::fs::write(hooks.join("PostToolUse.mjs"), "theirs").unwrap();
        assert!(cline_brings_code(&main));
    }

    #[test]
    fn sh_is_taken_from_gits_folder_when_path_has_none() {
        let git = Path::new("tools").join("Git");
        let cmd = git.join("cmd");
        let bin = git.join("bin");
        let has = |file: &Path| file == cmd.join("git.exe") || file == bin.join("sh.exe");
        let path = cmd.to_string_lossy().into_owned();
        let joined = path_with_sh(&path, None, &has).unwrap().unwrap();
        assert!(std::env::split_paths(&joined).any(|folder| folder == bin));
        let already = bin.to_string_lossy().into_owned();
        assert_eq!(path_with_sh(&already, None, &has), Some(None));
        assert_eq!(path_with_sh("", None, &|_| false), None);
    }

    #[test]
    fn gooses_switch_counts_in_every_form_and_anything_unclear_against_the_gate() {
        let cwd = Path::new("/trees/work");
        let folder = "/trees/work/.agents/plugins/hangar-gate";
        for off in [
            format!("plugins:\n  ? {folder}\n  : enabled: false\n"),
            format!("plugins:\n  {folder}:\n    enabled: false # mine\n"),
            format!("plugins:\n  {folder}: {{ enabled: false }}\n"),
            format!("plugins:\n  {folder}:\n    enabled: no\n"),
            format!("plugins: {{ {folder}: {{ enabled: false }} }}\n"),
            format!("plugins:\n  {folder} #old:\n    enabled: true\n"),
        ] {
            assert!(goose_plugin_off(&off, cwd), "{off}");
        }
        for on in [
            format!("plugins:\n  ? {folder}\n  : enabled: true\n"),
            format!("plugins:\n  {folder}:\n    enabled: true\nother: 1\n"),
            "plugins:\n  /elsewhere:\n    enabled: false\n".to_owned(),
        ] {
            assert!(!goose_plugin_off(&on, cwd), "{on}");
        }
        // A " #" inside a quoted folder name is part of the name.
        let cwd = Path::new("/trees/my #1");
        let quoted = "'/trees/my #1/.agents/plugins/hangar-gate'";
        let off = format!("plugins:\n  {quoted}:\n    enabled: false\n");
        assert!(goose_plugin_off(&off, cwd), "{off}");
        let on = format!("plugins:\n  {quoted}: # mine\n    enabled: true # mine\n");
        assert!(!goose_plugin_off(&on, cwd), "{on}");
    }
}
