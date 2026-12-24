//! Whether Claude Code would send a note elsewhere than to Anthropic, although the list says Claude
//! (ADR 0052). Measured with 2.1.358 (wiki page `claude-redirect-measurement`): a variable, the `env`
//! block of its own state file and a profile of the Anthropic tools each move the request, the last
//! two without any variable. What cannot be read counts as a redirect.

use std::ffi::OsString;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::copies_the_text;
use crate::persist::read_limited;

const OFFICIAL: &str = "https://api.anthropic.com";
/// Claude Code's state file grows with the projects it knows.
const MAX_STATE_BYTES: usize = 32 * 1024 * 1024;
const MAX_PROFILE_BYTES: usize = 64 * 1024;

/// Asks the environment and the files the program will read.
pub fn redirected() -> bool {
    std::env::vars_os()
        .any(|(name, value)| by_variable(&name.to_string_lossy(), &value.to_string_lossy()))
        || by_files(&|name| std::env::var_os(name), cfg!(windows))
}

/// Whether a file the program will read with these variables sends it elsewhere. A folder that is
/// not named in full counts: the program would look for it from its own working folder.
fn by_files(var: &dyn Fn(&str) -> Option<OsString>, windows: bool) -> bool {
    let folder = |name: &str| match var(name).map(PathBuf::from) {
        Some(folder) if folder.is_absolute() => Ok(Some(folder)),
        Some(_) => Err(()),
        None => Ok(None),
    };
    // The variable and not the system's answer, since the program follows the variable.
    let home = folder(if windows { "USERPROFILE" } else { "HOME" });
    let (Ok(Some(home)), Ok(claude), Ok(anthropic)) = (
        home,
        folder("CLAUDE_CONFIG_DIR"),
        folder("ANTHROPIC_CONFIG_DIR"),
    ) else {
        return true;
    };
    let anthropic = match (anthropic, windows) {
        (Some(folder), _) => folder,
        (None, false) => home.join(".config").join("anthropic"),
        (None, true) => match folder("APPDATA") {
            Ok(Some(data)) => data.join("Anthropic"),
            _ => return true,
        },
    };
    let (state, older) = match claude {
        Some(folder) => (folder.join(".claude.json"), folder.join(".config.json")),
        None => (
            home.join(".claude.json"),
            home.join(".claude").join(".config.json"),
        ),
    };
    // The program still prefers the older name where such a file is left.
    by_state_file(&state) || by_state_file(&older) || by_profile(&anthropic.join("configs"))
}

/// Whether the variable makes Claude Code ask another address or provider than Anthropic's own, or
/// accept anybody in its place. By pattern, so that a new provider's variable closes the way too.
pub fn by_variable(name: &str, value: &str) -> bool {
    // Windows takes a name in any case.
    let name = name.to_ascii_uppercase();
    if name == "NODE_TLS_REJECT_UNAUTHORIZED" {
        return value.trim() == "0";
    }
    if official(value) {
        return false;
    }
    let switched_on = switched_on(value);
    if let Some(what) = name.strip_prefix("CLAUDE_CODE_USE_") {
        return switched_on && !matches!(what, "POWERSHELL_TOOL" | "COWORK_PLUGINS");
    }
    if matches!(name.as_str(), "USE_LOCAL_OAUTH" | "USE_STAGING_OAUTH") {
        return switched_on;
    }
    let ends = |ends: &[&str]| ends.iter().any(|end| name.ends_with(end));
    (name.starts_with("ANTHROPIC_") && ends(&["_BASE_URL", "_SOCKET", "_API_HOST"]))
        || (name.starts_with("CLAUDE_CODE_")
            && ends(&[
                "_GATEWAY",
                "_SOCKET",
                "_CODE_API_BASE_URL",
                "_CUSTOM_OAUTH_URL",
            ]))
        || name.starts_with("CLAUDE_LOCAL_OAUTH_")
}

fn switched_on(value: &str) -> bool {
    let value = value.trim();
    !value.is_empty() && value != "0" && !value.eq_ignore_ascii_case("false")
}

/// Whether the variable moves the folders [`by_files`] looks in.
fn moves_a_folder(name: &str) -> bool {
    const NAMES: [&str; 5] = [
        "ANTHROPIC_CONFIG_DIR",
        "APPDATA",
        "CLAUDE_CONFIG_DIR",
        "HOME",
        "USERPROFILE",
    ];
    NAMES.iter().any(|moved| name.eq_ignore_ascii_case(moved))
}

/// Empty or Anthropic's own address.
fn official(address: &str) -> bool {
    let address = address.trim().trim_end_matches('/');
    address.is_empty() || address.eq_ignore_ascii_case(OFFICIAL)
}

/// The file as JSON; `Ok(None)` when it is not there.
fn json(path: &Path, limit: usize) -> Result<Option<Value>, ()> {
    match read_limited(path, limit) {
        Ok(Some(bytes)) => serde_json::from_slice(&bytes).map(Some).map_err(|_| ()),
        Ok(None) => Ok(None),
        Err(_) => Err(()),
    }
}

/// The `env` block of Claude Code's state file is applied over the environment. So a variable that
/// copies the text elsewhere counts here as well, since it cannot be taken out beforehand, and so
/// does one that moves a folder, since Hangar would look in the wrong one.
fn by_state_file(path: &Path) -> bool {
    let state = match json(path, MAX_STATE_BYTES) {
        Ok(Some(state)) => state,
        Ok(None) => return false,
        Err(()) => return true,
    };
    match state.get("env") {
        None | Some(Value::Null) => false,
        Some(Value::Object(env)) => env.iter().any(|(name, value)| {
            let value = value
                .as_str()
                .map_or_else(|| value.to_string(), str::to_owned);
            by_variable(name, &value)
                || moves_a_folder(name)
                || (copies_the_text(name) && switched_on(&value))
        }),
        Some(_) => true,
    }
}

/// Whether any profile names an address of its own. Any, not only the active one: which one that is
/// can change between this look and the request.
fn by_profile(folder: &Path) -> bool {
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) => return error.kind() != ErrorKind::NotFound,
    };
    entries.into_iter().any(|entry| {
        let Ok(path) = entry.map(|entry| entry.path()) else {
            return true;
        };
        let profile = path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("json"));
        profile
            && match json(&path, MAX_PROFILE_BYTES) {
                Ok(Some(profile)) => match profile.get("base_url") {
                    None | Some(Value::Null) => false,
                    Some(address) => !address.as_str().is_some_and(official),
                },
                Ok(None) => false,
                Err(()) => true,
            }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    #[test]
    fn a_variable_that_moves_the_model_elsewhere_counts() {
        for (name, value) in [
            ("ANTHROPIC_BASE_URL", "http://127.0.0.1:9"),
            ("anthropic_base_url", "https://proxy.example"),
            ("ANTHROPIC_BASE_URL", "https://api.anthropic.com.example"),
            ("ANTHROPIC_VERTEX_BASE_URL", "https://proxy.example"),
            ("ANTHROPIC_UNIX_SOCKET", "/run/model.sock"),
            ("CLAUDE_CODE_USE_BEDROCK", "1"),
            ("CLAUDE_CODE_USE_VERTEX", "true"),
            ("CLAUDE_CODE_USE_SOMETHING_NEW", "1"),
            ("CLAUDE_CODE_USE_GATEWAY", "1"),
            ("CLAUDE_CODE_HOST_GATEWAY", "https://proxy.example"),
            ("CLAUDE_CODE_API_BASE_URL", "https://proxy.example"),
            ("CLAUDE_CODE_CUSTOM_OAUTH_URL", "https://proxy.example"),
            ("CLAUDE_CODE_RUNNER_MODEL_SOCKET", "/run/model.sock"),
            ("CLAUDE_LOCAL_OAUTH_API_BASE", "http://127.0.0.1:9"),
            ("USE_LOCAL_OAUTH", "1"),
            ("USE_STAGING_OAUTH", "true"),
            ("NODE_TLS_REJECT_UNAUTHORIZED", "0"),
        ] {
            assert!(by_variable(name, value), "{name}={value}");
        }
        for (name, value) in [
            ("ANTHROPIC_BASE_URL", ""),
            ("ANTHROPIC_BASE_URL", "https://api.anthropic.com/"),
            ("ANTHROPIC_API_KEY", "key"),
            ("ANTHROPIC_MODEL", "x"),
            ("ANTHROPIC_PROFILE", "work"),
            ("CLAUDE_CODE_USE_BEDROCK", "0"),
            ("CLAUDE_CODE_USE_VERTEX", "False"),
            ("CLAUDE_CODE_USE_POWERSHELL_TOOL", "1"),
            ("USE_LOCAL_OAUTH", "0"),
            ("NODE_TLS_REJECT_UNAUTHORIZED", "1"),
            ("HTTPS_PROXY", "http://proxy.example"),
            ("PATH", "x"),
        ] {
            assert!(!by_variable(name, value), "{name}={value}");
        }
    }

    #[test]
    fn the_env_block_of_the_state_file_counts() {
        let dir = TempDir::new("note-chat-state");
        let file = dir.path().join(".claude.json");
        assert!(!by_state_file(&file), "not there");
        for (text, counts) in [
            ("{}", false),
            (r#"{"env":null}"#, false),
            (r#"{"env":{"EDITOR":"vim"}}"#, false),
            (
                r#"{"env":{"ANTHROPIC_BASE_URL":"https://api.anthropic.com"}}"#,
                false,
            ),
            (
                r#"{"env":{"ANTHROPIC_BASE_URL":"http://127.0.0.1:9"}}"#,
                true,
            ),
            (r#"{"env":{"CLAUDE_CODE_USE_BEDROCK":1}}"#, true),
            (r#"{"env":{"OTEL_LOG_USER_PROMPTS":"1"}}"#, true),
            (r#"{"env":{"CLAUDE_CODE_ENABLE_TELEMETRY":"0"}}"#, false),
            (r#"{"env":{"ANTHROPIC_PROFILE":"work"}}"#, false),
            (r#"{"env":{"ANTHROPIC_CONFIG_DIR":"/other"}}"#, true),
            (r#"{"env":{"AppData":"/other"}}"#, true),
            (r#"{"env":{"CLAUDE_CONFIG_DIR":"/other"}}"#, true),
            (r#"{"env":{"HOME":"/other"}}"#, true),
            (r#"{"env":{"USERPROFILE":"/other"}}"#, true),
            (r#"{"env":["x"]}"#, true),
            ("{broken", true),
            ("", true),
        ] {
            std::fs::write(&file, text).unwrap();
            assert_eq!(by_state_file(&file), counts, "{text}");
        }
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir(&file).unwrap();
        assert!(by_state_file(&file), "a folder in its place");
    }

    #[test]
    fn a_profile_with_an_address_of_its_own_counts() {
        let dir = TempDir::new("note-chat-profile");
        let folder = dir.path().join("configs");
        assert!(!by_profile(&folder), "not there");
        std::fs::create_dir(&folder).unwrap();
        assert!(!by_profile(&folder), "empty");
        std::fs::write(folder.join("notes.txt"), "{broken").unwrap();
        for (text, counts) in [
            (r#"{"version":"1.0"}"#, false),
            (r#"{"base_url":"https://api.anthropic.com"}"#, false),
            (r#"{"base_url":"https://proxy.example"}"#, true),
            (r#"{"base_url":1}"#, true),
            ("{broken", true),
        ] {
            std::fs::write(folder.join("work.json"), text).unwrap();
            assert_eq!(by_profile(&folder), counts, "{text}");
        }
        // One beside a harmless one is enough.
        std::fs::write(folder.join("default.json"), "{}").unwrap();
        assert!(by_profile(&folder));
    }

    #[test]
    fn looks_where_the_program_looks() {
        const STATE: &str = r#"{"env":{"ANTHROPIC_BASE_URL":"http://127.0.0.1:9"}}"#;
        const PROFILE: &str = r#"{"base_url":"http://127.0.0.1:9"}"#;
        let own = [("CLAUDE_CONFIG_DIR", "claude")];
        let moved = [("ANTHROPIC_CONFIG_DIR", "tools")];
        // System, variables with a folder below the test's, file in it, its text, counts.
        type Case<'a> = (bool, &'a [(&'a str, &'a str)], &'a str, &'a str, bool);
        let cases: [Case; 13] = [
            (true, &[], "home/.claude.json", STATE, true),
            (false, &[], "home/.claude.json", STATE, true),
            (true, &[], "home/.claude.json", "{}", false),
            (true, &[], "home/.claude/.config.json", STATE, true),
            (true, &own, "claude/.claude.json", STATE, true),
            (true, &own, "claude/.config.json", STATE, true),
            (true, &own, "home/.claude.json", STATE, false),
            (true, &[], "data/Anthropic/configs/a.json", PROFILE, true),
            (false, &[], "data/Anthropic/configs/a.json", PROFILE, false),
            (
                false,
                &[],
                "home/.config/anthropic/configs/a.json",
                PROFILE,
                true,
            ),
            (
                true,
                &[],
                "home/.config/anthropic/configs/a.json",
                PROFILE,
                false,
            ),
            (true, &moved, "tools/configs/a.json", PROFILE, true),
            (
                true,
                &moved,
                "data/Anthropic/configs/a.json",
                PROFILE,
                false,
            ),
        ];
        for (windows, vars, file, text, counts) in cases {
            let dir = TempDir::new("note-chat-where");
            let file = dir.path().join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, text).unwrap();
            let home = if windows { "USERPROFILE" } else { "HOME" };
            let var = |name: &str| {
                [(home, "home"), ("APPDATA", "data")]
                    .iter()
                    .chain(vars)
                    .find(|(known, _)| *known == name)
                    .map(|(_, folder)| dir.path().join(folder).into_os_string())
            };
            assert_eq!(by_files(&var, windows), counts, "{windows} {file:?}");
        }
    }

    #[test]
    fn a_folder_that_is_not_known_in_full_counts() {
        let dir = TempDir::new("note-chat-relative");
        let with = |changed: &str, value: Option<&str>, windows: bool| {
            let var = |name: &str| {
                if name == changed {
                    return value.map(OsString::from);
                }
                matches!(name, "HOME" | "USERPROFILE" | "APPDATA")
                    .then(|| dir.path().as_os_str().to_owned())
            };
            by_files(&var, windows)
        };
        assert!(!with("", None, true));
        assert!(!with("", None, false));
        for name in [
            "CLAUDE_CONFIG_DIR",
            "ANTHROPIC_CONFIG_DIR",
            "USERPROFILE",
            "APPDATA",
        ] {
            assert!(with(name, Some("../other"), true), "{name}");
            assert!(with(name, Some(""), true), "{name}");
        }
        assert!(with("USERPROFILE", None, true));
        assert!(with("APPDATA", None, true));
        assert!(with("HOME", None, false));
        assert!(!with("APPDATA", None, false));
    }
}
