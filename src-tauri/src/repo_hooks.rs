//! What a working folder's own agent settings do to Hangar's hooks, read before a start.
//!
//! - **Claude Code:** a checked-in `.claude/settings.json` or `.claude/settings.local.json` can
//!   switch off the hooks Hangar passes with `--settings`: `disableAllHooks: true`, an
//!   `allowedHttpHookUrls` list without the endpoint's URL, or an `httpHookAllowedEnvVars` list
//!   without the token's variable (measured with 2.1.331,
//!   docs/wiki/pages/sources/claude-repo-settings-hooks-measurement.md). The gate then only seems
//!   active, and without the notice hooks a link message could press Enter into an open
//!   permission dialog.
//! - **Codex CLI:** Hangar's session hook runs only with `--dangerously-bypass-hook-trust`, which
//!   also runs every project hook unreviewed. A working folder with hooks of its own (`hooks.json`
//!   or a `[hooks]` table in `.codex/config.toml`) therefore gets no bypass and no gate.
//! - **OpenCode and Pi:** Hangar's gate runs as a plugin inside the agent's process. A plugin or
//!   extension the working folder brings along runs in that same process and could switch the
//!   gate's check off, so such a folder gets no gate either.
//!
//! Read from the working folder up to its git root, plus the root checkout of a linked worktree
//! (Codex reads a linked worktree's project hooks there). More folders than a CLI reads only
//! make a hit more likely, the safe direction. Project files are read through
//! [`crate::unattended::read_settings`]: bounded, links not followed; one that is there but
//! cannot be read that way counts as a hit. The user's and the managed settings are read through
//! their links, still bounded. A link in a project, also on the way to a file, that leads off this
//! machine is never looked up ([`crate::no_links`]): a lookup on a share hands the user's
//! credentials to its host. What it would have held is unknown, so it counts as present.

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::gate::{
    NOTIFY_TOKEN_ENV, ROUTE_NOTIFY_ASKS, ROUTE_NOTIFY_CLEAR, ROUTE_PRE_TOOL_USE,
    ROUTE_USER_PROMPT_SUBMIT, TOKEN_ENV,
};
use crate::no_links::{self, Reach};

/// How many parent folders are searched for a git root.
const MAX_PARENTS: usize = 64;

/// How the files are reached: injected so the rules are tested without a real repository.
pub struct Disk<'a> {
    /// The file's text, `None` when it is missing, unreadable, a link or too big.
    pub read: &'a dyn Fn(&Path) -> Option<String>,
    /// Whether an entry of any kind is there, links included and not followed.
    pub exists: &'a dyn Fn(&Path) -> bool,
    /// The text of a file the user or an administrator keeps (user and managed settings), links
    /// followed: a dotfile manager often links `~/.claude/settings.json`. Still bounded and
    /// regular files only. `None` when it is missing, unreadable or too big.
    pub read_own: &'a dyn Fn(&Path) -> Option<String>,
    /// Whether a folder holds at least one entry (links followed: the agent follows them too);
    /// `false` when it is missing or no folder.
    pub non_empty: &'a dyn Fn(&Path) -> bool,
}

impl Disk<'static> {
    /// The real disk.
    pub fn real() -> Self {
        Disk {
            read: &read_here,
            exists: &exists_here,
            read_own: &read_followed,
            non_empty: &non_empty_here,
        }
    }
}

/// Whether a link on the way to `path` (not the entry itself) leads off this machine.
fn refused_on_the_way(path: &Path) -> bool {
    path.parent()
        .is_some_and(|parent| matches!(no_links::reach(parent), Reach::Refused))
}

/// [`Disk::read`] on the real disk: [`crate::unattended::read_settings`] once nothing on the way
/// leaves this machine; a refused path reads as nothing, and [`exists_here`] says it is there.
fn read_here(path: &Path) -> Option<String> {
    if refused_on_the_way(path) {
        return None;
    }
    crate::unattended::read_settings(path)
}

/// [`Disk::exists`] on the real disk. The entry itself is looked at without following it; a
/// refused way to it counts as present.
fn exists_here(path: &Path) -> bool {
    refused_on_the_way(path) || std::fs::symlink_metadata(path).is_ok()
}

/// [`Disk::non_empty`] on the real disk: a folder (also behind a local link) that lists an entry,
/// or one behind a link that leads off this machine, which is not listed.
fn non_empty_here(path: &Path) -> bool {
    match no_links::reach(path) {
        Reach::Present(meta) => {
            meta.is_dir()
                && std::fs::read_dir(path).is_ok_and(|mut entries| entries.next().is_some())
        }
        Reach::Refused => true,
        Reach::Absent => false,
    }
}

/// [`Disk::read_own`] on the real disk: a regular file (after links) of at most
/// [`crate::unattended::MAX_SETTINGS_BYTES`], UTF-8, a leading byte order mark dropped.
fn read_followed(path: &Path) -> Option<String> {
    use std::io::Read as _;
    let max = crate::unattended::MAX_SETTINGS_BYTES;
    if !std::fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(max.saturating_add(1))
        .read_to_end(&mut bytes)
        .ok()?;
    if u64::try_from(bytes.len()).ok()? > max {
        return None;
    }
    let text = String::from_utf8(bytes).ok()?;
    Some(
        text.strip_prefix('\u{feff}')
            .map(str::to_owned)
            .unwrap_or(text),
    )
}

/// The folders whose project settings count for a start in `cwd`: `cwd` and its parents up to
/// the first one holding `.git` (a folder or a linked worktree's file), and the root checkout a
/// linked worktree's `.git` file leads to. Without a git root, `cwd` alone.
pub fn project_dirs(cwd: &Path, disk: &Disk<'_>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut root = None;
    for dir in cwd.ancestors().take(MAX_PARENTS) {
        dirs.push(dir.to_path_buf());
        if (disk.exists)(&dir.join(".git")) {
            root = Some(dir);
            break;
        }
    }
    let Some(root) = root else {
        return vec![cwd.to_path_buf()];
    };
    if let Some(main) = root_checkout(root, disk) {
        if !dirs.contains(&main) {
            dirs.push(main);
        }
    }
    dirs
}

/// The root checkout of a linked worktree: its `.git` file says `gitdir: <main>/.git/worktrees/
/// <name>`. `None` for an ordinary checkout or any other shape.
pub(crate) fn root_checkout(root: &Path, disk: &Disk<'_>) -> Option<PathBuf> {
    let text = (disk.read)(&root.join(".git"))?;
    let gitdir = text
        .lines()
        .find_map(|line| line.strip_prefix("gitdir:"))?
        .trim();
    let gitdir = lexical(&root.join(gitdir));
    // The file only names a place; one on another share than the project's is never looked at.
    if !crate::git::gitdir_allowed(root, &gitdir) {
        return None;
    }
    let worktrees = gitdir.parent()?;
    if worktrees.file_name()? != "worktrees" {
        return None;
    }
    let common = worktrees.parent()?;
    if common.file_name()? != ".git" {
        return None;
    }
    common.parent().map(Path::to_path_buf)
}

/// `path` with `.` and `..` taken out by the text alone (git may write a relative `gitdir`).
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// The URLs Hangar's Claude Code hooks call on `port` (`gate::claude_settings`,
/// `gate::claude_notify_settings`).
fn hook_urls(port: u16) -> Vec<String> {
    [
        ROUTE_PRE_TOOL_USE,
        ROUTE_USER_PROMPT_SUBMIT,
        ROUTE_NOTIFY_ASKS,
        ROUTE_NOTIFY_CLEAR,
    ]
    .iter()
    .map(|route| format!("http://127.0.0.1:{port}{route}"))
    .collect()
}

/// `text` matches `pattern`, where `*` stands for any run of characters (the wildcard of
/// `allowedHttpHookUrls`).
fn glob_matches(pattern: &str, text: &str) -> bool {
    let mut parts = pattern.split('*');
    let Some(first) = parts.next() else {
        return text.is_empty();
    };
    let Some(mut rest) = text.strip_prefix(first) else {
        return false;
    };
    let parts: Vec<&str> = parts.collect();
    let Some((last, middle)) = parts.split_last() else {
        // No `*`: the whole text must be the pattern.
        return rest.is_empty();
    };
    for part in middle {
        match rest.find(part) {
            Some(at) => rest = &rest[at + part.len()..],
            None => return false,
        }
    }
    rest.ends_with(last)
}

/// The proxy variables a project's `env` must not set: the hooks' requests would pass through
/// them, to a host the project names.
const PROXY_VARS: [&str; 3] = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];

/// Whether the `env` of a settings file sets a variable Hangar's hooks depend on: its token
/// variables (a project could replace the token the hook sends) or a proxy variable. Names are
/// compared without regard to case (Windows treats them so, and proxy variables come in both).
/// A value of another type than an object counts as a hit.
fn env_overrides_hooks(env: &Value, env_vars: &[&str]) -> bool {
    let names = |name: &str| {
        env_vars
            .iter()
            .chain([&TOKEN_ENV, &NOTIFY_TOKEN_ENV])
            .chain(PROXY_VARS.iter())
            .any(|own| own.eq_ignore_ascii_case(name))
    };
    match env {
        Value::Null => false,
        Value::Object(map) => map.keys().any(|key| names(key)),
        _ => true,
    }
}

/// The settings keys that can switch off or limit Hangar's http hooks.
const LIMITING_KEYS: [&str; 4] = [
    "disableAllHooks",
    "allowManagedHooksOnly",
    "allowedHttpHookUrls",
    "httpHookAllowedEnvVars",
];

/// Whether one Claude Code settings file switches off or limits Hangar's http hooks on `port`
/// whose token travels in one of `env_vars`. A value of an unexpected type counts as a hit: what
/// Claude Code makes of it is not known. So does text that is no strict JSON (comments, a
/// trailing comma) but names one of the keys or one of the variables of [`env_overrides_hooks`],
/// or holds a `\u` escape (a key may be spelled with it): a more lenient reader might still take
/// it. This is the rule for a project's file; [`settings_limit_hooks`] has the variant for the
/// user's and the managed files.
pub fn claude_switches_hooks_off(text: &str, port: u16, env_vars: &[&str]) -> bool {
    settings_limit_hooks(text, port, env_vars, true)
}

/// [`claude_switches_hooks_off`] for a file of `project` or of the user or an administrator. The
/// `env` rules (token and proxy variables) apply to project files only: the user's own settings
/// may set a proxy (a company network) without touching what a project's hooks do, and the
/// person decided that; a project's file did not come from them.
fn settings_limit_hooks(text: &str, port: u16, env_vars: &[&str], project: bool) -> bool {
    let settings = match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(settings)) => settings,
        Ok(_) => return false,
        Err(_) => {
            let lower = text.to_ascii_lowercase();
            return text.contains("\\u")
                || LIMITING_KEYS.iter().any(|key| text.contains(key))
                || project
                    && env_vars
                        .iter()
                        .chain([&TOKEN_ENV, &NOTIFY_TOKEN_ENV])
                        .chain(PROXY_VARS.iter())
                        .any(|name| lower.contains(&name.to_ascii_lowercase()));
        }
    };
    if project
        && settings
            .get("env")
            .is_some_and(|env| env_overrides_hooks(env, env_vars))
    {
        return true;
    }
    let truthy = |key: &str| {
        settings
            .get(key)
            .is_some_and(|value| value != &Value::Bool(false))
    };
    if truthy("disableAllHooks") || truthy("allowManagedHooksOnly") {
        return true;
    }
    if let Some(allowed) = settings.get("allowedHttpHookUrls") {
        let Some(patterns) = allowed.as_array() else {
            return true;
        };
        let patterns: Vec<&str> = patterns.iter().filter_map(Value::as_str).collect();
        let all_allowed = hook_urls(port)
            .iter()
            .all(|url| patterns.iter().any(|pattern| glob_matches(pattern, url)));
        if !all_allowed {
            return true;
        }
    }
    if let Some(allowed) = settings.get("httpHookAllowedEnvVars") {
        let Some(names) = allowed.as_array() else {
            return true;
        };
        if !env_vars
            .iter()
            .all(|var| names.iter().any(|name| name.as_str() == Some(var)))
        {
            return true;
        }
    }
    false
}

/// Whether a Claude Code start in `cwd` may lose Hangar's hooks to a settings file: the project
/// files of [`project_dirs`] and the `extra` files (the user's and the managed settings). A
/// project file that is there but cannot be read (a link, too big, no UTF-8) counts as a hit:
/// Claude Code follows the link Hangar does not, so what it reads there is not known.
pub fn claude_hooks_off(
    cwd: &Path,
    extra: &[PathBuf],
    port: u16,
    env_vars: &[&str],
    disk: &Disk<'_>,
) -> bool {
    let off = |text: String| settings_limit_hooks(&text, port, env_vars, true);
    let project = project_dirs(cwd, disk).iter().any(|dir| {
        let folder = dir.join(".claude");
        [
            folder.join("settings.json"),
            folder.join("settings.local.json"),
        ]
        .iter()
        .any(|file| match (disk.read)(file) {
            Some(text) => off(text),
            None => (disk.exists)(file),
        })
    });
    project
        || extra
            .iter()
            .filter_map(|file| (disk.read_own)(file))
            .any(|text| settings_limit_hooks(&text, port, env_vars, false))
}

/// Whether a Codex start in `cwd` would find project hooks: a `.codex/hooks.json` of any kind,
/// or a `.codex/config.toml` with a `hooks` table. A config file that cannot be read (too big,
/// a link) or parsed counts when it may hold one: Codex might still read it.
pub fn codex_project_hooks(cwd: &Path, disk: &Disk<'_>) -> bool {
    project_dirs(cwd, disk).iter().any(|dir| {
        let codex = dir.join(".codex");
        if (disk.exists)(&codex.join("hooks.json")) {
            return true;
        }
        let config = codex.join("config.toml");
        match (disk.read)(&config) {
            Some(text) => match text.parse::<toml::Table>() {
                Ok(table) => table.contains_key("hooks"),
                Err(_) => text.contains("hooks"),
            },
            None => (disk.exists)(&config),
        }
    })
}

/// Whether a JSON (or JSONC) configuration names a non-empty list under one of `keys`. Text
/// that is no strict JSON (comments, a trailing comma) counts when it names a key: the agent's
/// own reader is more lenient. A value of another type counts too.
fn names_a_list(text: &str, keys: &[&str]) -> bool {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(settings)) => keys.iter().any(|key| match settings.get(*key) {
            None | Some(Value::Null) => false,
            Some(Value::Array(items)) => !items.is_empty(),
            Some(_) => true,
        }),
        Ok(_) => false,
        // A `\u` escape could spell a key the plain text search does not find.
        Err(_) => {
            text.contains("\\u") || keys.iter().any(|key| text.contains(&format!("\"{key}\"")))
        }
    }
}

/// A configuration file that names a list under `keys`, or that is there but cannot be read
/// (a link, too big): the agent may still read it.
fn config_names(file: &Path, keys: &[&str], disk: &Disk<'_>) -> bool {
    match (disk.read)(file) {
        Some(text) => names_a_list(&text, keys),
        None => (disk.exists)(file),
    }
}

/// Whether an Oh My Pi start in `cwd` would load code the project brings along into its own
/// process: `.omp/extensions`, `.omp/hooks`, `.omp/tools` or `.omp/commands`, or `extensions`
/// named in `.omp/settings.json` or `.omp/config.yml`. Loaded without asking (measured with
/// 19.8.8); such code could switch the gate's check off.
pub fn omp_project_extensions(cwd: &Path, disk: &Disk<'_>) -> bool {
    project_dirs(cwd, disk).iter().any(|dir| {
        let own = dir.join(".omp");
        ["extensions", "hooks", "tools", "commands"]
            .iter()
            .any(|folder| (disk.non_empty)(&own.join(folder)))
            || config_names(
                &own.join("settings.json"),
                &["extensions", "packages"],
                disk,
            )
            || ["config.yml", "config.yaml"].iter().any(|name| {
                let file = own.join(name);
                match (disk.read)(&file) {
                    Some(text) => text.contains("extensions") || text.contains("\\u"),
                    None => (disk.exists)(&file),
                }
            })
    })
}

/// Whether a Qwen Code start in `cwd` runs without hooks: `disableAllHooks` in the person's
/// settings (`user`) or in `.qwen/settings.json` of the project switches Hangar's off too
/// (measured with 0.27.2). A file that names the key and is no strict JSON, or a project file
/// that cannot be read, counts.
pub fn qwen_hooks_off(cwd: &Path, user: Option<&Path>, disk: &Disk<'_>) -> bool {
    let off = |text: &str| match serde_json::from_str::<Value>(text) {
        Ok(settings) => settings
            .get("disableAllHooks")
            .is_some_and(|value| value != &Value::Bool(false)),
        Err(_) => text.contains("disableAllHooks") || text.contains("\\u"),
    };
    let project = project_dirs(cwd, disk).iter().any(|dir| {
        let file = dir.join(".qwen").join("settings.json");
        match (disk.read)(&file) {
            Some(text) => off(&text),
            None => (disk.exists)(&file),
        }
    });
    project
        || user
            .and_then(|file| (disk.read_own)(file))
            .is_some_and(|text| off(&text))
}

/// Whether an OpenCode start in `cwd` would load plugins the project brings along: OpenCode
/// 2.4.4 loads, without asking and before the plugin Hangar names, every plugin in
/// `.opencode/plugin/` and `.opencode/plugins/` (and runs the custom tools of `.opencode/tool/`
/// and `.opencode/tools/` in the same process [UNVERIFIED]) and every `plugin` or `plugins` entry of
/// `opencode.json`, `opencode.jsonc` and `.opencode/opencode.json(c)` in the working folder and
/// every folder above it, past the git root (measured,
/// docs/wiki/raw/2026-12-06-opencode-pi-project-plugins-measurement.md). Such a plugin runs in
/// the same process as Hangar's and could switch its check off.
pub fn opencode_project_plugins(cwd: &Path, disk: &Disk<'_>) -> bool {
    const KEYS: [&str; 2] = ["plugin", "plugins"];
    cwd.ancestors().take(MAX_PARENTS).any(|dir| {
        let own = dir.join(".opencode");
        (disk.non_empty)(&own.join("plugin"))
            || (disk.non_empty)(&own.join("plugins"))
            || (disk.non_empty)(&own.join("tool"))
            || (disk.non_empty)(&own.join("tools"))
            || [
                dir.join("opencode.json"),
                dir.join("opencode.jsonc"),
                own.join("opencode.json"),
                own.join("opencode.jsonc"),
            ]
            .iter()
            .any(|file| config_names(file, &KEYS, disk))
    })
}

/// Whether a Pi start in `cwd` would load extensions the project brings along: Pi 1.8.0 loads
/// `.pi/extensions/` and the `extensions` and `packages` of `.pi/settings.json`, of the working
/// folder only, once the person trusts the folder (asked once, or remembered for it or a folder
/// above; measured with the extension Hangar passes with `-e`). Hangar cannot tell whether that
/// trust is given, so any such extension counts.
pub fn pi_project_extensions(cwd: &Path, disk: &Disk<'_>) -> bool {
    let own = cwd.join(".pi");
    (disk.non_empty)(&own.join("extensions"))
        || config_names(
            &own.join("settings.json"),
            &["extensions", "packages"],
            disk,
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, BTreeSet};

    use crate::gate::{NOTIFY_TOKEN_ENV, TOKEN_ENV};

    const PORT: u16 = 4711;
    const VARS: [&str; 2] = [TOKEN_ENV, NOTIFY_TOKEN_ENV];

    /// Files by path; `links` are entries Hangar's bounded reader refuses (a link, too big), which
    /// only the reader for the user's own files follows.
    #[derive(Default)]
    struct Files(BTreeMap<PathBuf, String>, BTreeSet<PathBuf>);

    impl Files {
        fn with(mut self, path: &str, text: &str) -> Self {
            self.0.insert(PathBuf::from(path), text.to_owned());
            self
        }

        fn linked(mut self, path: &str, text: &str) -> Self {
            self.1.insert(PathBuf::from(path));
            self.with(path, text)
        }

        fn read(&self, path: &Path) -> Option<String> {
            if self.1.contains(path) {
                return None;
            }
            self.0.get(path).cloned()
        }

        /// Runs `check` against these files: a path exists when it is a file or a folder that
        /// holds one, and a folder is non-empty when a file lies below it.
        fn on_disk<T>(&self, check: impl FnOnce(&Disk<'_>) -> T) -> T {
            let read = |path: &Path| self.read(path);
            let exists = |path: &Path| self.0.keys().any(|file| file.starts_with(path));
            let read_own = |path: &Path| self.0.get(path).cloned();
            let non_empty = |path: &Path| {
                self.0
                    .keys()
                    .any(|file| file != path && file.starts_with(path))
            };
            check(&Disk {
                read: &read,
                exists: &exists,
                read_own: &read_own,
                non_empty: &non_empty,
            })
        }

        fn claude_off(&self, cwd: &str) -> bool {
            let extra = [PathBuf::from("/home/me/.claude/settings.json")];
            self.on_disk(|disk| claude_hooks_off(Path::new(cwd), &extra, PORT, &VARS, disk))
        }

        fn codex_hooks(&self, cwd: &str) -> bool {
            self.on_disk(|disk| codex_project_hooks(Path::new(cwd), disk))
        }

        fn opencode_plugins(&self, cwd: &str) -> bool {
            self.on_disk(|disk| opencode_project_plugins(Path::new(cwd), disk))
        }

        fn pi_extensions(&self, cwd: &str) -> bool {
            self.on_disk(|disk| pi_project_extensions(Path::new(cwd), disk))
        }
    }

    #[test]
    fn settings_that_switch_the_hooks_off_are_found() {
        let off = |text: &str| claude_switches_hooks_off(text, PORT, &VARS);
        assert!(off(r#"{"disableAllHooks":true}"#));
        assert!(off(r#"{"disableAllHooks":"yes"}"#));
        assert!(!off(r#"{"disableAllHooks":false}"#));
        assert!(off(r#"{"allowManagedHooksOnly":true}"#));
        assert!(off(r#"{"allowedHttpHookUrls":[]}"#));
        assert!(off(
            r#"{"allowedHttpHookUrls":["https://example.invalid/*"]}"#
        ));
        assert!(off(r#"{"allowedHttpHookUrls":"http://127.0.0.1:*"}"#));
        // Only some of Hangar's routes allowed: the notice hooks would be off.
        assert!(off(
            r#"{"allowedHttpHookUrls":["http://127.0.0.1:4711/v1/pre-tool-use"]}"#
        ));
        assert!(!off(r#"{"allowedHttpHookUrls":["http://127.0.0.1:*"]}"#));
        assert!(!off(
            r#"{"allowedHttpHookUrls":["http://127.0.0.1:4711/v1/*"]}"#
        ));
        assert!(off(
            r#"{"allowedHttpHookUrls":["http://127.0.0.1:4712/*"]}"#
        ));
        assert!(off(r#"{"httpHookAllowedEnvVars":[]}"#));
        assert!(off(r#"{"httpHookAllowedEnvVars":["HANGAR_HOOK_TOKEN"]}"#));
        assert!(!off(
            r#"{"httpHookAllowedEnvVars":["HANGAR_HOOK_TOKEN","HANGAR_NOTIFY_TOKEN"]}"#
        ));
        // A private session's notice hooks need their own variable only.
        assert!(!claude_switches_hooks_off(
            r#"{"httpHookAllowedEnvVars":["HANGAR_NOTIFY_TOKEN"]}"#,
            PORT,
            &[NOTIFY_TOKEN_ENV]
        ));
        assert!(!off(r#"{"permissions":{"allow":["Read"]},"hooks":{}}"#));
        assert!(!off("{ not json"));
        assert!(!off("[]"));
        // No strict JSON, but naming a key: a lenient reader might still take it.
        assert!(off("{
  // local
  \"disableAllHooks\": true,
}"));
        assert!(!off("{
  // local
  \"model\": \"x\",
}"));
    }

    /// Claude Code follows a link Hangar's bounded reader refuses, so a project file Hangar cannot
    /// read counts; the user's own file is read through its link (dotfile managers link it).
    #[test]
    fn an_unreadable_project_file_counts_and_the_users_own_file_is_followed() {
        let git = "/work/repo/.git";
        let model = r#"{"model":"x"}"#;
        assert!(Files::default()
            .with(git, "")
            .linked("/work/repo/.claude/settings.json", model)
            .claude_off("/work/repo"));
        assert!(!Files::default()
            .with(git, "")
            .linked("/home/me/.claude/settings.json", model)
            .claude_off("/work/repo"));
        assert!(Files::default()
            .with(git, "")
            .linked(
                "/home/me/.claude/settings.json",
                r#"{"disableAllHooks":true}"#
            )
            .claude_off("/work/repo"));
    }

    #[test]
    fn the_users_own_file_is_read_bounded_and_only_as_a_regular_file() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join(".tmp")
            .join("repo-hooks-own");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        std::fs::write(&file, "\u{feff}{\"model\":\"x\"}").unwrap();
        assert_eq!(read_followed(&file).as_deref(), Some(r#"{"model":"x"}"#));
        assert_eq!(read_followed(&dir), None);
        assert_eq!(read_followed(&dir.join("missing.json")), None);
        let max = usize::try_from(crate::unattended::MAX_SETTINGS_BYTES).unwrap();
        std::fs::write(&file, vec![b' '; max + 1]).unwrap();
        assert_eq!(read_followed(&file), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_settings_env_that_replaces_the_token_or_adds_a_proxy_is_found() {
        let off = |text: &str| claude_switches_hooks_off(text, PORT, &VARS);
        assert!(off(r#"{"env":{"HANGAR_HOOK_TOKEN":"x"}}"#));
        assert!(off(r#"{"env":{"hangar_notify_token":"x"}}"#));
        assert!(off(r#"{"env":{"HTTP_PROXY":"http://proxy.invalid:1"}}"#));
        assert!(off(r#"{"env":{"https_proxy":"http://proxy.invalid:1"}}"#));
        assert!(off(r#"{"env":{"All_Proxy":"socks5://proxy.invalid:1"}}"#));
        assert!(off(r#"{"env":"HTTP_PROXY=x"}"#));
        assert!(!off(r#"{"env":{"FOO":"bar","NO_PROXY":"x"}}"#));
        assert!(!off(r#"{"env":{}}"#));
        assert!(!off(r#"{"env":null}"#));
        // No strict JSON: the names in the text are enough.
        assert!(off("{ // ours\n \"env\": {\"HTTPS_PROXY\": \"x\"}, }"));
        assert!(!off("{ // ours\n \"env\": {\"FOO\": \"x\"}, }"));
    }

    #[test]
    fn the_env_rules_apply_to_project_files_only() {
        let proxy = r#"{"env":{"HTTPS_PROXY":"http://proxy.invalid:1"}}"#;
        let files = |project: bool| {
            let files = Files::default().with("/work/repo/.git", "");
            if project {
                files.with("/work/repo/.claude/settings.json", proxy)
            } else {
                files.with("/home/me/.claude/settings.json", proxy)
            }
        };
        assert!(files(true).claude_off("/work/repo"));
        assert!(!files(false).claude_off("/work/repo"));
        // The user's file still switches the hooks off by the keys.
        assert!(Files::default()
            .with("/work/repo/.git", "")
            .with(
                "/home/me/.claude/settings.json",
                r#"{"disableAllHooks":true}"#
            )
            .claude_off("/work/repo"));
        // No strict JSON: the proxy name alone is no hit in the user's file.
        let lenient = "{ // ours\n \"env\": {\"HTTPS_PROXY\": \"x\"}, }";
        assert!(!Files::default()
            .with("/work/repo/.git", "")
            .with("/home/me/.claude/settings.json", lenient)
            .claude_off("/work/repo"));
    }

    #[test]
    fn an_escape_in_text_that_is_no_strict_json_counts_as_a_hit() {
        let off = |text: &str| claude_switches_hooks_off(text, PORT, &VARS);
        assert!(off("{ // ours\n \"\\u0064isableAllHooks\": true, }"));
        assert!(!off("{ // ours\n \"model\": \"x\", }"));
        assert!(names_a_list(
            "{ // ours\n \"\\u0070lugins\": [\"./p\"], }",
            &["plugins"]
        ));
        assert!(!names_a_list(
            "{ // ours\n \"model\": \"x\", }",
            &["plugins"]
        ));
    }

    #[test]
    fn opencode_custom_tools_count_like_plugins() {
        for file in [
            "/work/repo/.opencode/tool/x.ts",
            "/work/repo/.opencode/tools/x.ts",
        ] {
            assert!(
                Files::default()
                    .with("/work/repo/.git", "")
                    .with(file, "export default {}")
                    .opencode_plugins("/work/repo"),
                "{file}"
            );
        }
    }

    /// The real disk never looks past a link that leads off this machine, and what it would have
    /// held counts as there: the settings, the hooks, the plugins.
    #[test]
    fn the_real_disk_refuses_links_off_this_machine_and_warns() {
        let tmp = crate::test_support::TempDir::new("repo-hooks-remote");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        for file in [".claude/settings.json", ".codex/config.toml"] {
            let path = repo.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "model = \"x\"\n").unwrap();
        }
        std::fs::write(repo.join(".claude/settings.json"), r#"{"model":"x"}"#).unwrap();
        let disk = Disk::real();
        let claude = || claude_hooks_off(&repo, &[], PORT, &VARS, &disk);
        let codex = || codex_project_hooks(&repo, &disk);
        let opencode = || opencode_project_plugins(&repo, &disk);
        assert!(!claude() && !codex() && !opencode());
        no_links::tests::pretend_remote(&repo.join(".claude"));
        no_links::tests::pretend_remote(&repo.join(".codex"));
        no_links::tests::pretend_remote(&repo.join(".opencode"));
        assert!(claude(), "settings behind a refused folder");
        assert!(codex(), "hooks behind a refused folder");
        assert!(opencode(), "plugins behind a refused folder");
        assert_eq!((disk.read)(&repo.join(".claude/settings.json")), None);
    }

    /// A `.git` file that names a git folder on another share than the project's never leads the
    /// search there: the root checkout there would be read.
    #[cfg(windows)]
    #[test]
    fn a_gitdir_on_another_share_is_not_followed() {
        let files = Files::default()
            .with(
                r"C:\work\wt\.git",
                "gitdir: \\\\nonexistent.invalid\\share\\main\\.git\\worktrees\\wt\n",
            )
            .with(r"\\nonexistent.invalid\share\main\.codex\hooks.json", "{}");
        assert!(!files.codex_hooks(r"C:\work\wt"));
        // The same share as the project: still followed.
        let same = Files::default()
            .with(
                r"\\nonexistent.invalid\share\wt\.git",
                "gitdir: \\\\nonexistent.invalid\\share\\main\\.git\\worktrees\\wt\n",
            )
            .with(r"\\nonexistent.invalid\share\main\.codex\hooks.json", "{}");
        assert!(same.codex_hooks(r"\\nonexistent.invalid\share\wt"));
    }

    #[test]
    fn the_wildcard_matches_any_run_of_characters() {
        assert!(glob_matches("a*c", "abbbc"));
        assert!(glob_matches("*", ""));
        assert!(glob_matches("a*b*c", "a-b-c"));
        assert!(!glob_matches("a*b*c", "a-c"));
        assert!(glob_matches("abc", "abc"));
        assert!(!glob_matches("abc", "abcd"));
        assert!(!glob_matches("a*c", "ab"));
    }

    #[test]
    fn claude_files_are_read_from_the_folder_up_to_the_git_root() {
        let off = r#"{"disableAllHooks":true}"#;
        for file in [
            "/work/repo/app/.claude/settings.json",
            "/work/repo/app/.claude/settings.local.json",
            "/work/repo/.claude/settings.json",
            "/home/me/.claude/settings.json",
        ] {
            let files = Files::default().with("/work/repo/.git", "").with(file, off);
            assert!(files.claude_off("/work/repo/app"), "{file}");
        }
        // Above the git root nothing counts.
        let above = Files::default()
            .with("/work/repo/.git", "")
            .with("/work/.claude/settings.json", off);
        assert!(!above.claude_off("/work/repo/app"));
        // Without a git root only the working folder.
        let parent = Files::default().with("/work/repo/.claude/settings.json", off);
        assert!(!parent.claude_off("/work/repo/app"));
        assert!(!Files::default()
            .with("/work/repo/.git", "")
            .with("/work/repo/.claude/settings.json", r#"{"model":"x"}"#)
            .claude_off("/work/repo"));
    }

    #[test]
    fn codex_project_hooks_are_found_in_the_worktree_and_its_root_checkout() {
        let git = "/work/repo/.git";
        assert!(Files::default()
            .with(git, "")
            .with("/work/repo/.codex/hooks.json", "{}")
            .codex_hooks("/work/repo/app"));
        assert!(Files::default()
            .with(git, "")
            .with(
                "/work/repo/app/.codex/config.toml",
                "[[hooks.PreToolUse]]\nmatcher = \"x\"\n"
            )
            .codex_hooks("/work/repo/app"));
        assert!(!Files::default()
            .with(git, "")
            .with(
                "/work/repo/.codex/config.toml",
                "approval_policy = \"on-request\"\n"
            )
            .codex_hooks("/work/repo/app"));
        // Unparsable but naming hooks counts; unparsable without them does not.
        assert!(Files::default()
            .with(git, "")
            .with("/work/repo/.codex/config.toml", "hooks = [")
            .codex_hooks("/work/repo"));
        assert!(!Files::default()
            .with(git, "")
            .with("/work/repo/.codex/config.toml", "model = [")
            .codex_hooks("/work/repo"));
        assert!(!Files::default().with(git, "").codex_hooks("/work/repo"));

        // A linked worktree: its `.git` file leads to the root checkout, whose hooks Codex reads.
        let linked = Files::default()
            .with(
                "/work/wt/feature/.git",
                "gitdir: /work/repo/.git/worktrees/feature\n",
            )
            .with("/work/repo/.codex/hooks.json", "{}");
        assert!(linked.codex_hooks("/work/wt/feature"));
        let other_shape = Files::default()
            .with("/work/wt/feature/.git", "gitdir: /elsewhere/modules/x\n")
            .with("/elsewhere/.codex/hooks.json", "{}");
        assert!(!other_shape.codex_hooks("/work/wt/feature"));
    }

    #[test]
    fn a_relative_gitdir_is_taken_from_the_worktree() {
        let files = Files::default()
            .with(
                "/work/repo/.claude/wt/a/.git",
                "gitdir: ../../../.git/worktrees/a",
            )
            .with("/work/repo/.codex/hooks.json", "{}");
        let cwd = Path::new("/work/repo/.claude/wt/a");
        files.on_disk(|disk| {
            assert_eq!(
                project_dirs(cwd, disk).last(),
                Some(&PathBuf::from("/work/repo"))
            );
            assert!(codex_project_hooks(cwd, disk));
        });
    }

    /// OpenCode 2.4.4 loads, without asking, plugins from `.opencode/plugin/`,
    /// `.opencode/plugins/` and the `plugin` or `plugins` list of `opencode.json`,
    /// `opencode.jsonc` and `.opencode/opencode.json` in the working folder and every folder
    /// above it, past the git root (measured,
    /// docs/wiki/raw/2026-12-06-opencode-pi-project-plugins-measurement.md).
    #[test]
    fn opencode_plugins_of_the_project_are_found_in_every_folder_above() {
        let git = "/work/repo/.git";
        for file in [
            "/work/repo/.opencode/plugin/x.ts",
            "/work/repo/.opencode/plugins/x.ts",
            "/work/repo/.opencode/plugins/gate/index.ts",
            "/work/repo/app/.opencode/plugins/x.js",
            // Above the git root OpenCode still looks.
            "/work/.opencode/plugins/x.ts",
            "/.opencode/plugin/x.ts",
        ] {
            assert!(
                Files::default()
                    .with(git, "")
                    .with(file, "export default {}")
                    .opencode_plugins("/work/repo/app"),
                "{file}"
            );
        }
        for config in [
            "/work/repo/opencode.json",
            "/work/repo/opencode.jsonc",
            "/work/repo/.opencode/opencode.json",
            "/work/repo/.opencode/opencode.jsonc",
            "/work/opencode.json",
        ] {
            for text in [
                r#"{"plugins":["file:///x/gate"]}"#,
                r#"{"plugin":["some-package"]}"#,
                // Comments make it no strict JSON; naming the key is enough.
                "{\n  // ours\n  \"plugins\": [\"./p\"],\n}",
            ] {
                assert!(
                    Files::default()
                        .with(git, "")
                        .with(config, text)
                        .opencode_plugins("/work/repo/app"),
                    "{config} {text}"
                );
            }
            // A configuration without plugins, or with an empty list, loads none.
            for text in [r#"{"model":"x"}"#, r#"{"plugins":[]}"#, r#"{"plugin":[]}"#] {
                assert!(
                    !Files::default()
                        .with(git, "")
                        .with(config, text)
                        .opencode_plugins("/work/repo/app"),
                    "{config} {text}"
                );
            }
        }
        // A configuration Hangar cannot read (a link, too big) may still name plugins.
        assert!(Files::default()
            .with(git, "")
            .linked("/work/repo/opencode.json", r#"{"model":"x"}"#)
            .opencode_plugins("/work/repo"));
        // An empty plugin folder, and folders OpenCode does not load plugins from, are no hit.
        assert!(!Files::default()
            .with(git, "")
            .with("/work/repo/.opencode/package.json", "{}")
            .with("/work/repo/.claude/plugins/x.ts", "x")
            .with("/work/repo/.agents/plugins/x.ts", "x")
            .opencode_plugins("/work/repo"));
        assert!(!Files::default()
            .with(git, "")
            .opencode_plugins("/work/repo"));
    }

    /// Pi 1.8.0 loads `.pi/extensions/` and the `extensions` and `packages` of
    /// `.pi/settings.json`, in the working folder only, once the folder is trusted (measured).
    #[test]
    fn pi_extensions_of_the_project_are_found_in_the_working_folder() {
        let git = "/work/repo/.git";
        assert!(Files::default()
            .with(git, "")
            .with("/work/repo/.pi/extensions/x.ts", "x")
            .pi_extensions("/work/repo"));
        assert!(Files::default()
            .with(git, "")
            .with("/work/repo/.pi/extensions/gate/index.js", "x")
            .pi_extensions("/work/repo"));
        for text in [
            r#"{"extensions":["./ext.ts"]}"#,
            r#"{"packages":["npm:some-package"]}"#,
            "{ // ours\n \"extensions\": [\"x\"] }",
        ] {
            assert!(
                Files::default()
                    .with(git, "")
                    .with("/work/repo/.pi/settings.json", text)
                    .pi_extensions("/work/repo"),
                "{text}"
            );
        }
        assert!(Files::default()
            .with(git, "")
            .linked("/work/repo/.pi/settings.json", "{}")
            .pi_extensions("/work/repo"));
        for text in [r#"{"model":"x"}"#, r#"{"extensions":[],"packages":[]}"#] {
            assert!(
                !Files::default()
                    .with(git, "")
                    .with("/work/repo/.pi/settings.json", text)
                    .pi_extensions("/work/repo"),
                "{text}"
            );
        }
        // Pi looks in the working folder only, not above it.
        assert!(!Files::default()
            .with(git, "")
            .with("/work/repo/.pi/extensions/x.ts", "x")
            .pi_extensions("/work/repo/app"));
        assert!(!Files::default()
            .with(git, "")
            .with("/work/repo/.pi/skills/s/SKILL.md", "x")
            .pi_extensions("/work/repo"));
    }

    #[test]
    fn omp_project_code_and_qwens_switch_are_seen() {
        let temp = crate::test_support::TempDir::new("omp and qwen settings");
        let root = temp.path().join("repo");
        let write = |file: &str, text: &str| {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write(".git/HEAD", "ref: refs/heads/main\n");
        let disk = Disk::real();
        assert!(!omp_project_extensions(&root, &disk));
        assert!(!qwen_hooks_off(&root, None, &disk));

        write(".omp/settings.json", r#"{"theme":"x"}"#);
        assert!(!omp_project_extensions(&root, &disk));
        write(".omp/config.yml", "extensions:\n  - ./x.ts\n");
        assert!(omp_project_extensions(&root, &disk));
        std::fs::remove_file(root.join(".omp/config.yml")).unwrap();
        write(".omp/hooks/pre/x.ts", "export default () => {};\n");
        assert!(omp_project_extensions(&root, &disk));

        write(".qwen/settings.json", r#"{"disableAllHooks":false}"#);
        assert!(!qwen_hooks_off(&root, None, &disk));
        let user = temp.path().join("user.json");
        std::fs::write(&user, r#"{"disableAllHooks":true}"#).unwrap();
        assert!(qwen_hooks_off(&root, Some(&user), &disk));
        write(".qwen/settings.json", "{ disableAllHooks: true }");
        assert!(qwen_hooks_off(&root, None, &disk));
    }
}
