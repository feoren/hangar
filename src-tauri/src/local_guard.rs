//! What Hangar reads before a start with a chosen model, for programs whose arguments and
//! variables a settings file can overrule (ADR 0022): Qwen Code's providers, Goose's recipes and
//! Kimi's sub-agent model. Such a file would send the session to another model or address, so the
//! start is refused and the file named. Nothing is written or changed.
//!
//! Evidence: `docs/wiki/pages/sources/local-guard-measurement.md`.

use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::start_model::LocalAdapter;

/// Larger settings files are not read; one of this size cannot be checked.
const MAX_FILE: u64 = 1024 * 1024;

/// The first file that would let a session of `adapter` in `cwd` leave the chosen model, or that
/// cannot be read well enough to tell. `env` reads the session's variables.
pub fn redirecting_file(
    adapter: LocalAdapter,
    cwd: &Path,
    env: &dyn Fn(&str) -> Option<String>,
) -> Option<PathBuf> {
    match adapter {
        LocalAdapter::Qwen => qwen_settings(cwd, env)
            .into_iter()
            .find(|file| !settings_hold(file)),
        LocalAdapter::Goose => goose_recipes(cwd, env)
            .into_iter()
            .find(|file| !recipe_holds(file)),
        LocalAdapter::Kimi => Some(kimi_config(env)?).filter(|file| !kimi_holds(file)),
        // Hermes reads no configuration of the user's with `--ignore-user-config`; the cloud keys
        // its worker still has are kept idle by the fixed tool list of the catalog entry.
        LocalAdapter::Opencode
        | LocalAdapter::Pi
        | LocalAdapter::Omp
        | LocalAdapter::Aider
        | LocalAdapter::Hermes => None,
    }
}

fn home(env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    env(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
}

fn set(env: &dyn Fn(&str) -> Option<String>, name: &str) -> Option<PathBuf> {
    env(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// The file's text; `Ok(None)` when there is no such file.
fn text_of(file: &Path) -> Result<Option<String>, ()> {
    let opened = match std::fs::File::open(file) {
        Ok(opened) => opened,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    let mut text = String::new();
    opened
        .take(MAX_FILE + 1)
        .read_to_string(&mut text)
        .map_err(|_| ())?;
    if text.len() as u64 > MAX_FILE {
        return Err(());
    }
    Ok(Some(text))
}

/// Qwen Code's settings files: the project's, the user's, and the system's two.
fn qwen_settings(cwd: &Path, env: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let system_folder = if cfg!(windows) {
        PathBuf::from(r"C:\ProgramData\qwen-code")
    } else if cfg!(target_os = "macos") {
        PathBuf::from("/Library/Application Support/QwenCode")
    } else {
        PathBuf::from("/etc/qwen-code")
    };
    let system = set(env, "QWEN_CODE_SYSTEM_SETTINGS_PATH")
        .unwrap_or_else(|| system_folder.join("settings.json"));
    let defaults = set(env, "QWEN_CODE_SYSTEM_DEFAULTS_PATH")
        .unwrap_or_else(|| system.with_file_name("system-defaults.json"));
    let user = match set(env, "QWEN_HOME") {
        // Qwen Code takes `~` for the home folder and a relative path from the session's folder.
        Some(folder) => match (folder.strip_prefix("~"), home(env)) {
            (Ok(rest), Some(home)) => Some(home.join(rest)),
            _ => Some(cwd.join(folder)),
        },
        None => home(env).map(|home| home.join(".qwen")),
    };
    [
        Some(cwd.join(".qwen").join("settings.json")),
        user.map(|user| user.join("settings.json")),
        Some(system),
        Some(defaults),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Whether a Qwen settings file leaves providers alone: none of its own, and no other protocol
/// for a provider id. A file that is no JSON (comments allowed) does not count as harmless.
fn settings_hold(file: &Path) -> bool {
    let text = match text_of(file) {
        Ok(Some(text)) => text,
        Ok(None) => return true,
        Err(()) => return false,
    };
    let text = without_comments(text.trim_start_matches('\u{feff}'));
    if text.trim().is_empty() {
        return true;
    }
    let Ok(Value::Object(settings)) = serde_json::from_str::<Value>(&text) else {
        return false;
    };
    ["modelProviders", "providerProtocol"]
        .iter()
        .all(|key| match settings.get(*key) {
            None | Some(Value::Null) => true,
            Some(Value::Object(entries)) => entries.is_empty(),
            Some(_) => false,
        })
}

/// `text` with `//` and `/* */` comments outside strings replaced by spaces.
fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_string = false;
    while let Some(c) = chars.next() {
        if in_string {
            out.push(c);
            if c == '\\' {
                out.extend(chars.next());
            } else if c == '"' {
                in_string = false;
            }
        } else if c == '/' && chars.peek() == Some(&'/') {
            while chars.peek().is_some_and(|next| *next != '\n') {
                chars.next();
            }
            out.push(' ');
        } else if c == '/' && chars.peek() == Some(&'*') {
            chars.next();
            let mut last = ' ';
            for next in chars.by_ref() {
                if last == '*' && next == '/' {
                    break;
                }
                last = next;
            }
            out.push(' ');
        } else {
            in_string = c == '"';
            out.push(c);
        }
    }
    out
}

/// Every file Goose would take for a recipe in the folders it searches.
fn goose_recipes(cwd: &Path, env: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let home = home(env);
    let config = set(env, "GOOSE_PATH_ROOT")
        .map(|root| root.join("config"))
        .or_else(|| {
            if cfg!(windows) {
                set(env, "APPDATA")
                    .or_else(dirs::config_dir)
                    .map(|data| data.join("Block").join("goose").join("config"))
            } else {
                set(env, "XDG_CONFIG_HOME")
                    .or_else(|| home.as_ref().map(|home| home.join(".config")))
                    .map(|config| config.join("goose"))
            }
        });
    let listed = set(env, "GOOSE_RECIPE_PATH")
        .map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
        .unwrap_or_default();
    let folders = [
        cwd.to_path_buf(),
        cwd.join(".goose").join("recipes"),
        cwd.join(".agents").join("recipes"),
    ]
    .into_iter()
    .chain(home.iter().map(|home| home.join(".goose").join("recipes")))
    .chain(home.iter().map(|home| home.join(".agents").join("recipes")))
    .chain(config.map(|config| config.join("recipes")))
    // A relative entry is read from the session's folder, as Goose does.
    .chain(listed.into_iter().map(|folder| cwd.join(folder)));
    folders
        .filter_map(|folder| std::fs::read_dir(folder).ok())
        .flat_map(|entries| entries.flatten().map(|entry| entry.path()))
        .filter(|path| {
            path.extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| matches!(extension, "yaml" | "yml" | "json"))
                && path.is_file()
        })
        .collect()
}

/// Whether a recipe leaves provider and model to the session. The keys are looked for in the
/// bytes: a recipe is YAML or JSON, and either way has to name them. Read in pieces and without a
/// size limit, since every JSON or YAML file of the folder counts, lock files included.
fn recipe_holds(file: &Path) -> bool {
    match std::fs::File::open(file) {
        Ok(opened) => names_no_model(opened).unwrap_or(false),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

fn names_no_model(mut source: impl Read) -> std::io::Result<bool> {
    const KEYS: [&[u8]; 2] = [b"goose_provider", b"goose_model"];
    // Long enough to keep a key that straddles two pieces.
    const OVERLAP: usize = 16;
    let mut buffer = vec![0; 64 * 1024];
    let mut kept = 0;
    loop {
        let read = match source.read(&mut buffer[kept..]) {
            Ok(0) => return Ok(true),
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let filled = kept + read;
        let seen = &buffer[..filled];
        if KEYS
            .iter()
            .any(|key| seen.windows(key.len()).any(|window| window == *key))
        {
            return Ok(false);
        }
        kept = filled.min(OVERLAP);
        buffer.copy_within(filled - kept..filled, 0);
    }
}

/// Kimi's configuration file; a project has none that can name models.
fn kimi_config(env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    set(env, "KIMI_CODE_HOME")
        .or_else(|| home(env).map(|home| home.join(".kimi-code")))
        .map(|folder| folder.join("config.toml"))
}

/// Whether Kimi's sub-agents inherit the session's model: no `[secondary_model]` section.
fn kimi_holds(file: &Path) -> bool {
    match text_of(file) {
        Ok(Some(text)) => text
            .trim_start_matches('\u{feff}')
            .parse::<toml::Table>()
            .is_ok_and(|config| !config.contains_key("secondary_model")),
        Ok(None) => true,
        Err(()) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// Variables pointing every folder into `dir`.
    fn env_in(dir: &Path) -> impl Fn(&str) -> Option<String> + '_ {
        move |name| {
            let folder = match name {
                "USERPROFILE" | "HOME" => "home",
                "APPDATA" => "appdata",
                "XDG_CONFIG_HOME" => "xdg",
                "QWEN_CODE_SYSTEM_SETTINGS_PATH" => "system/settings.json",
                _ => return None,
            };
            Some(dir.join(folder).to_string_lossy().into_owned())
        }
    }

    #[test]
    fn a_qwen_settings_file_with_providers_of_its_own_is_named() {
        let dir = TempDir::new("guard-qwen");
        let cwd = dir.path().join("project");
        let env = env_in(dir.path());
        let check = || redirecting_file(LocalAdapter::Qwen, &cwd, &env);
        assert_eq!(check(), None);

        let project = cwd.join(".qwen").join("settings.json");
        write(
            &project,
            "{ // \"modelProviders\"\n \"ui\": {\"a\": \"//\"}, /* c */ \"modelProviders\": {} }",
        );
        assert_eq!(check(), None);
        for text in [
            "{\"modelProviders\": {\"openai\": []}}",
            "{\"providerProtocol\": {\"mine\": \"openai\"}}",
            "{\"modelProviders\": ",
        ] {
            write(&project, text);
            assert_eq!(check(), Some(project.clone()), "{text}");
        }
        write(&project, "{}");
        let user = dir.path().join("home").join(".qwen").join("settings.json");
        write(&user, "{\"modelProviders\": {\"mine\": []}}");
        assert_eq!(check(), Some(user.clone()));
        write(&user, "{}");
        let system = dir.path().join("system").join("settings.json");
        write(&system, "{\"modelProviders\": {\"mine\": []}}");
        assert_eq!(check(), Some(system));
    }

    #[test]
    fn a_qwen_home_is_found_from_the_home_folder_and_from_the_session_folder() {
        let dir = TempDir::new("guard-qwen-home");
        let cwd = dir.path().join("project");
        std::fs::create_dir_all(&cwd).unwrap();
        for (value, folder) in [
            ("~/own qwen", dir.path().join("home").join("own qwen")),
            ("own qwen", cwd.join("own qwen")),
        ] {
            let base = env_in(dir.path());
            let env = |name: &str| match name {
                "QWEN_HOME" => Some(value.to_owned()),
                _ => base(name),
            };
            let settings = folder.join("settings.json");
            write(&settings, "{}");
            assert_eq!(redirecting_file(LocalAdapter::Qwen, &cwd, &env), None);
            write(&settings, "{\"modelProviders\": {\"mine\": []}}");
            let found = redirecting_file(LocalAdapter::Qwen, &cwd, &env);
            assert_eq!(found, Some(settings), "{value}");
        }
    }

    #[test]
    fn a_goose_recipe_naming_a_provider_or_model_is_named() {
        let dir = TempDir::new("guard-goose");
        let cwd = dir.path().join("project");
        std::fs::create_dir_all(&cwd).unwrap();
        let env = env_in(dir.path());
        let check = || redirecting_file(LocalAdapter::Goose, &cwd, &env);
        write(&cwd.join("package.json"), "{\"name\": \"x\"}");
        // An agent file that names a model only leaves the start alone: the sub-agent provider
        // stays the session's.
        write(
            &cwd.join(".claude").join("agents").join("a.md"),
            "---\nmodel: sonnet\n---\n",
        );
        assert_eq!(check(), None);
        // Goose takes every JSON and YAML file of the folder for a possible recipe: a large lock
        // file without those keys must not stop the start, one with them still does.
        let lock = cwd.join("package-lock.json");
        let filler = "x".repeat(2 * MAX_FILE as usize);
        write(&lock, &filler);
        assert_eq!(check(), None);
        write(&lock, &format!("{filler}goose_model"));
        assert_eq!(check(), Some(lock.clone()));
        std::fs::remove_file(&lock).unwrap();
        for recipe in [
            cwd.join("review.yaml"),
            cwd.join(".goose").join("recipes").join("r.yaml"),
            cwd.join(".agents").join("recipes").join("r.json"),
            dir.path()
                .join("home")
                .join(".goose")
                .join("recipes")
                .join("r.yaml"),
        ] {
            write(&recipe, "settings:\n  goose_provider: other\n");
            assert_eq!(check(), Some(recipe.clone()));
            std::fs::remove_file(recipe).unwrap();
        }
    }

    #[test]
    fn kimis_secondary_model_is_named() {
        let dir = TempDir::new("guard-kimi");
        let env = env_in(dir.path());
        let check = || redirecting_file(LocalAdapter::Kimi, dir.path(), &env);
        assert_eq!(check(), None);
        let config = dir
            .path()
            .join("home")
            .join(".kimi-code")
            .join("config.toml");
        write(&config, "default_model = \"x\"\n# [secondary_model]\n");
        assert_eq!(check(), None);
        for text in [
            "[secondary_model]\ndefault_model = \"c\"\n",
            "secondary_model = { model = \"c\" }\n",
            "[secondary_model.models]\nc = \"c\"\n",
            "not toml [",
        ] {
            write(&config, text);
            assert_eq!(check(), Some(config.clone()), "{text}");
        }
    }
}
