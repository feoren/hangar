//! Local models for programs whose arguments and variables alone do not hold a session at the
//! chosen model (ADR 0022): OpenCode gets a provider in its inline configuration and loses every
//! other one, Pi an extension that registers one, Oh My Pi that extension and a settings overlay
//! naming the model for every role, Aider a model settings file that replaces what a project's
//! says. All hold for one session and touch no file of the user's; what Hangar writes lies in its
//! own data folder. The address, model and key come from the `HANGAR_LOCAL_*` variables of the
//! catalog entry, so the key stays in the environment and never reaches a file or an argument.
//!
//! Evidence: `docs/wiki/pages/sources/local-adapter-measurement.md`.

use std::io;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::start_model::LocalAdapter;

/// The server's OpenAI-compatible base address.
pub const BASE_ENV: &str = "HANGAR_LOCAL_BASE";
/// The model id as the server lists it.
pub const MODEL_ENV: &str = "HANGAR_LOCAL_MODEL";
/// The stored key, or the placeholder value of a server that needs none.
pub const KEY_ENV: &str = "HANGAR_LOCAL_KEY";
/// What a catalog entry with an adapter must set.
pub const ENV_NAMES: [&str; 3] = [BASE_ENV, MODEL_ENV, KEY_ENV];
/// The provider id in both programs; not one of their own, so it never replaces one.
pub const PROVIDER: &str = "hangar-local";
/// Oldest OpenCode the configuration was measured with; its 1.x line has another schema.
pub const OPENCODE_FROM: &str = "2.4.6";
/// File name of the Pi extension.
pub const PI_FILE: &str = "hangar-local-model.js";
/// File name of Oh My Pi's form of it.
pub const OMP_FILE: &str = "hangar-local-model-omp.js";
/// Oldest Oh My Pi whose overlay was measured to hold every role; an older one might skip a
/// setting it does not know and use its own model there.
pub const OMP_FROM: &str = "19.8.9";

const PI_EXTENSION: &str = include_str!("local_plugins/pi.js");

/// Oldest Qwen Code, Goose and Kimi Code the check before a start was measured with; a newer
/// name for a setting or a model would pass an older one unnoticed.
pub const QWEN_FROM: &str = "0.31.0";
pub const GOOSE_FROM: &str = "1.64.0";
pub const KIMI_FROM: &str = "2.10.2";
/// Oldest Hermes Agent measured to freeze `--base-url` with the session; an older one may drop it
/// and take an address from its environment.
pub const HERMES_FROM: &str = "0.22.2";

/// The oldest version `adapter` was measured with, where the version decides.
pub fn minimum_version(adapter: LocalAdapter) -> Option<&'static str> {
    match adapter {
        LocalAdapter::Opencode => Some(OPENCODE_FROM),
        LocalAdapter::Omp => Some(OMP_FROM),
        LocalAdapter::Qwen => Some(QWEN_FROM),
        LocalAdapter::Goose => Some(GOOSE_FROM),
        LocalAdapter::Kimi => Some(KIMI_FROM),
        LocalAdapter::Hermes => Some(HERMES_FROM),
        LocalAdapter::Pi | LocalAdapter::Aider => None,
    }
}

/// Whether an installed `version` is new enough for `adapter`; an unknown one is not.
pub fn supported(adapter: LocalAdapter, version: Option<&str>) -> bool {
    let Some(from) = minimum_version(adapter) else {
        return true;
    };
    let from = crate::agent_catalog::MinVersion::parse(from);
    version
        .and_then(crate::agent_catalog::MinVersion::parse)
        .is_some_and(|installed| from.is_some_and(|from| installed >= from))
}

/// The model reference OpenCode knows the local model by.
pub fn opencode_model(model: &str) -> String {
    format!("{PROVIDER}/{model}")
}

/// OpenCode 2.x's configuration for one session with `model` of the server at `base`. The model
/// is declared, so it is never an unknown id that OpenCode would swap for another one.
/// `policies` removes every other provider for this session, so no sub-agent, title or summary
/// agent, custom command or resumed conversation can reach another model; the built-in agents
/// get the local one as theirs, so they work without the providers they would otherwise name.
/// The user's and the project's own policies outrank these, which [`only_local`] finds out.
pub fn opencode_config(base: &str, model: &str) -> Value {
    let reference = opencode_model(model);
    let agents: Map<String, Value> = [
        "build",
        "plan",
        "general",
        "explore",
        "title",
        "summary",
        "compaction",
    ]
    .into_iter()
    .map(|agent| (agent.to_owned(), json!({ "model": reference })))
    .collect();
    json!({
        "model": reference,
        "default_agent": "build",
        "agents": agents,
        "policies": [
            { "action": "provider.use", "resource": "*", "effect": "deny" },
            { "action": "provider.use", "resource": PROVIDER, "effect": "allow" },
        ],
        "providers": { PROVIDER: {
            "name": "Hangar local",
            "package": "@ai-sdk/openai-compatible",
            "settings": { "baseURL": base, "apiKey": format!("{{env:{KEY_ENV}}}") },
            "models": { model: { "name": model } },
        } },
    })
}

/// Several inline configurations as one: objects merge key by key, lists are joined, any other
/// value of a later one wins. `None` when one of `texts` is no JSON object.
pub fn merge_config(texts: &[&str], last: Value) -> Option<String> {
    let mut merged = Value::Object(Map::new());
    for text in texts {
        let value: Value = serde_json::from_str(text).ok()?;
        if !value.is_object() {
            return None;
        }
        merge(&mut merged, value);
    }
    merge(&mut merged, last);
    Some(merged.to_string())
}

fn merge(into: &mut Value, from: Value) {
    match (into, from) {
        (Value::Object(into), Value::Object(from)) => {
            for (key, value) in from {
                merge(into.entry(key).or_insert(Value::Null), value);
            }
        }
        (Value::Array(into), Value::Array(from)) => into.extend(from),
        (into, from) => *into = from,
    }
}

/// Whether the output of `opencode models` is the local model and nothing else. Without its
/// line the user's settings shut Hangar's provider out; with further lines they keep other
/// providers usable. In both cases another model could answer, so nothing starts.
pub fn only_local(output: &str, model: &str) -> bool {
    let reference = opencode_model(model);
    let mut lines = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty());
    lines.next() == Some(reference.as_str()) && lines.next().is_none()
}

/// Whether the output of `opencode debug config` defines Hangar's provider exactly once, by
/// Hangar. A second definition (the user's, a project's or a managed one) can give the model
/// another name at the server or send it elsewhere.
pub fn defined_once(output: &str) -> bool {
    let Ok(Value::Array(sources)) = serde_json::from_str::<Value>(output) else {
        return false;
    };
    sources
        .iter()
        .filter(|source| source["info"]["providers"].get(PROVIDER).is_some())
        .count()
        == 1
}

/// Oh My Pi's chat roles: each can name a model of its own for titles, sub-agents, plans and
/// the like. Its other roles (image, web, speech, dictation, judge) belong to tools, which the
/// overlay switches off or restricts to the session's provider.
const OMP_ROLES: [&str; 11] = [
    "default", "smol", "slow", "vision", "plan", "commit", "tiny", "memory", "task", "advisor",
    "widget",
];

/// The settings overlay (`--config`) that holds an Oh My Pi session at `model`: every role, no
/// fallback to another model, side services only at the session's provider, and the tools that
/// call models of their own switched off. It wins over the user's and the project's settings.
fn omp_overlay(model: &str) -> String {
    let reference = format!("{PROVIDER}/{model}");
    let roles: Map<String, Value> = OMP_ROLES
        .into_iter()
        .map(|role| (role.to_owned(), Value::String(reference.clone())))
        .collect();
    json!({
        "modelRoles": roles,
        "retry": { "modelFallback": false },
        "models": { "offline": true },
        "prewalk": { "enabled": false },
        "memory": { "backend": "off" },
        "web_search": { "enabled": false },
        "generate_image": { "enabled": false },
        "speechgen": { "enabled": false },
    })
    .to_string()
}

/// Aider's model settings for a session with `model` (as `--model` names it) at `base`: the one
/// entry `aider/extra_params`, whose parameters Aider applies to every request last. They pin model
/// and address over whatever a project's settings file sets for the model, and switch off what
/// would send a request elsewhere after a failure. A settings entry under the model's own name
/// would drop Aider's built-in rules for it (edit format, reasoning tags) and the user's.
fn aider_settings(model: &str, base: &str) -> String {
    json!([{
        "name": "aider/extra_params",
        "extra_params": {
            "model": model,
            "api_base": base,
            "base_url": base,
            "custom_llm_provider": null,
            "deployment_id": null,
            "fallbacks": null,
            "context_window_fallback_dict": null,
            "model_list": null,
        },
    }])
    .to_string()
}

/// Start of the name of every file written for one model, for [`remove_model_files`].
const MODEL_FILE_STEMS: [&str; 2] = ["hangar-local-omp-", "hangar-local-aider-"];

/// FNV-1a: the same name for the same content in every build of Hangar, unlike the standard
/// library's hasher.
fn content_hash(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

/// Writes `text` into Hangar's folder `dir`, one file per content, so that sessions with
/// different models never change each other's.
fn model_file(dir: &Path, stem: &str, text: &str) -> io::Result<PathBuf> {
    let path = dir.join(format!("{stem}{:016x}.yml", content_hash(text)));
    write_if_changed(&path, text)?;
    Ok(path)
}

pub fn omp_overlay_file(dir: &Path, model: &str) -> io::Result<PathBuf> {
    model_file(dir, MODEL_FILE_STEMS[0], &omp_overlay(model))
}

pub fn aider_settings_file(dir: &Path, model: &str, base: &str) -> io::Result<PathBuf> {
    model_file(dir, MODEL_FILE_STEMS[1], &aider_settings(model, base))
}

/// Removes the per-model files of earlier runs from Hangar's folder `dir`. Call only while no
/// session runs: a program reads its file when it starts. A file that stays is harmless.
pub fn remove_model_files(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let ours = name.to_str().is_some_and(|name| {
            name.ends_with(".yml") && MODEL_FILE_STEMS.iter().any(|stem| name.starts_with(stem))
        });
        if ours {
            if let Err(error) = std::fs::remove_file(entry.path()) {
                eprintln!("hangar: old local model file not removed: {error}");
            }
        }
    }
}

fn write_if_changed(path: &Path, text: &str) -> io::Result<()> {
    if std::fs::read_to_string(path).is_ok_and(|current| current == text) {
        return Ok(());
    }
    crate::persist::write_atomic(path, text.as_bytes())
}

/// The extension for Pi, or for Oh My Pi (`omp`), in the folder `dir` of Hangar's own, written
/// atomically when it is missing or differs. Pi reads the key variable as `$NAME`; Oh My Pi takes
/// the bare name and would send `$NAME` itself as the key (both measured).
pub fn pi_extension_file(dir: &Path, omp: bool) -> io::Result<PathBuf> {
    let (file, text) = if omp {
        let text = PI_EXTENSION.replace(&format!("\"${KEY_ENV}\""), &format!("\"{KEY_ENV}\""));
        (OMP_FILE, text)
    } else {
        (PI_FILE, PI_EXTENSION.to_owned())
    };
    let path = dir.join(file);
    write_if_changed(&path, &text)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "local:source-q4_k_m:c6c07e40201e";

    #[test]
    fn the_opencode_configuration_declares_the_model_it_starts_with() {
        let config = opencode_config("http://127.0.0.1:10100/inference/v1", ID);
        let reference = format!("hangar-local/{ID}");
        assert_eq!(config["model"], reference.as_str());
        assert_eq!(config["agents"]["build"]["model"], reference.as_str());
        assert_eq!(config["agents"]["plan"]["model"], reference.as_str());
        assert_eq!(config["default_agent"], "build");
        let provider = &config["providers"][PROVIDER];
        assert!(provider["models"][ID].is_object());
        assert_eq!(
            provider["settings"]["baseURL"],
            "http://127.0.0.1:10100/inference/v1"
        );
        // The key is named, never written.
        assert_eq!(provider["settings"]["apiKey"], "{env:HANGAR_LOCAL_KEY}");
    }

    #[test]
    fn configurations_merge_with_the_local_model_last() {
        let user = r#"{"model":"a/b","plugins":["file:///user"],"theme":"x"}"#;
        let gate = r#"{"plugins":["file:///gate"]}"#;
        let merged = merge_config(&[user, gate], opencode_config("http://h/v1", "m")).unwrap();
        let value: Value = serde_json::from_str(&merged).unwrap();
        assert_eq!(value["model"], "hangar-local/m");
        assert_eq!(value["theme"], "x");
        assert_eq!(value["plugins"], json!(["file:///user", "file:///gate"]));
    }

    #[test]
    fn a_configuration_that_is_no_json_object_is_not_replaced() {
        for text in ["{ // comment\n}", "[]", ""] {
            assert_eq!(merge_config(&[text], json!({})), None, "{text:?}");
        }
    }

    #[test]
    fn the_configuration_removes_every_other_provider_and_gives_each_agent_the_model() {
        let config = opencode_config("http://127.0.0.1:10100/inference/v1", ID);
        assert_eq!(
            config["policies"],
            json!([
                { "action": "provider.use", "resource": "*", "effect": "deny" },
                { "action": "provider.use", "resource": "hangar-local", "effect": "allow" },
            ])
        );
        for agent in [
            "build",
            "plan",
            "general",
            "explore",
            "title",
            "summary",
            "compaction",
        ] {
            assert_eq!(config["agents"][agent]["model"], config["model"], "{agent}");
        }
    }

    #[test]
    fn only_the_local_model_alone_counts() {
        assert!(only_local("hangar-local/gemma4:12b\r\n\n", "gemma4:12b"));
        assert!(!only_local(
            "hangar-local/gemma4:12b\nopencode/big-pickle\n",
            "gemma4:12b"
        ));
        assert!(!only_local("hangar-local/gemma4:12b\n", "gemma4"));
        assert!(!only_local("other/other-model\n", "gemma4:12b"));
        assert!(!only_local("", "gemma4:12b"));
    }

    #[test]
    fn a_second_definition_of_the_provider_is_found() {
        let ours = r#"{"type":"document","info":{"providers":{"hangar-local":{}}}}"#;
        let other = r#"{"type":"document","path":"x","info":{"providers":{"cloud":{}}}}"#;
        let folder = r#"{"type":"directory","path":"y"}"#;
        assert!(defined_once(&format!("[{other},{folder},{ours}]")));
        assert!(!defined_once(&format!("[{ours},{ours}]")));
        assert!(!defined_once(&format!("[{other}]")));
        assert!(!defined_once("no JSON"));
    }

    #[test]
    fn only_measured_versions_are_supported() {
        let opencode = |version| supported(LocalAdapter::Opencode, version);
        assert!(opencode(Some("2.4.6")));
        assert!(opencode(Some("2.5.0")));
        assert!(!opencode(Some("1.19.5")));
        assert!(!opencode(Some("2.3.2")));
        assert!(!opencode(None));
        assert!(supported(LocalAdapter::Omp, Some("19.8.9")));
        assert!(!supported(LocalAdapter::Omp, Some("19.8.8")));
        assert!(!supported(LocalAdapter::Omp, None));
        assert!(supported(LocalAdapter::Pi, None));
        let hermes = |version| supported(LocalAdapter::Hermes, version);
        assert!(hermes(Some("0.22.2+1636.gbb834a2")));
        assert!(!hermes(Some("0.22.1")));
        assert!(!hermes(None));
    }

    #[test]
    fn the_oh_my_pi_overlay_names_the_model_for_every_role() {
        let dir = crate::test_support::TempDir::new("local-omp");
        let path = omp_overlay_file(dir.path(), ID).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let overlay: Value = serde_json::from_str(&text).unwrap();
        let reference = format!("hangar-local/{ID}");
        for role in ["default", "smol", "tiny", "task", "advisor", "commit"] {
            assert_eq!(overlay["modelRoles"][role], reference.as_str(), "{role}");
        }
        assert_eq!(overlay["retry"]["modelFallback"], false);
        assert_eq!(overlay["models"]["offline"], true);
        assert_eq!(omp_overlay_file(dir.path(), ID).unwrap(), path);
        assert_ne!(omp_overlay_file(dir.path(), "other").unwrap(), path);
    }

    #[test]
    fn the_aider_settings_pin_model_and_address_without_an_entry_of_the_model() {
        let dir = crate::test_support::TempDir::new("local-aider");
        let path = aider_settings_file(dir.path(), "openai/a:b", "http://h/v1").unwrap();
        let settings: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(settings.as_array().map(Vec::len), Some(1));
        assert_eq!(settings[0]["name"], "aider/extra_params");
        let params = &settings[0]["extra_params"];
        assert_eq!(params["model"], "openai/a:b");
        assert_eq!(params["api_base"], "http://h/v1");
        assert_eq!(params["base_url"], "http://h/v1");
        assert!(params["fallbacks"].is_null());
        assert!(params.get("api_key").is_none());
        assert_ne!(
            aider_settings_file(dir.path(), "openai/a:b", "http://other/v1").unwrap(),
            path
        );
    }

    #[test]
    fn model_files_of_earlier_runs_are_removed_and_nothing_else() {
        let dir = crate::test_support::TempDir::new("local-clean");
        let overlay = omp_overlay_file(dir.path(), ID).unwrap();
        let settings = aider_settings_file(dir.path(), ID, "http://h/v1").unwrap();
        let extension = pi_extension_file(dir.path(), false).unwrap();
        let other = dir.path().join("hangar-local-omp-notes.txt");
        std::fs::write(&other, "TESTMARKER").unwrap();
        remove_model_files(dir.path());
        assert!(!overlay.exists() && !settings.exists());
        assert!(extension.exists() && other.exists());
    }

    #[test]
    fn a_file_name_does_not_change_between_builds() {
        assert_eq!(content_hash("a"), 0xaf63_dc4c_8601_ec8c);
    }

    #[test]
    fn the_pi_extension_is_written_once_and_repaired() {
        let dir = crate::test_support::TempDir::new("local-adapter");
        let path = pi_extension_file(dir.path(), false).unwrap();
        std::fs::write(&path, "changed").unwrap();
        pi_extension_file(dir.path(), false).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, PI_EXTENSION);
        assert!(text.contains("\"hangar-local\""));
        assert!(text.contains("\"$HANGAR_LOCAL_KEY\""));
        let omp = std::fs::read_to_string(pi_extension_file(dir.path(), true).unwrap()).unwrap();
        assert!(omp.contains("apiKey: \"HANGAR_LOCAL_KEY\""));
    }
}
