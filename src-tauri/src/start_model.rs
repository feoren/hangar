//! The model a session starts with (ADR 0022): one of the vendor's models from the catalog
//! (`models`, `model_args`), a model of a local LLM server (`local`, Ollama or LM Studio) or a
//! model of a cloud provider (`remote`, OpenRouter; ADR 0038).
//!
//! A vendor model may also take a reasoning effort (`efforts`, `effort_args`): only the levels the
//! catalog, the profile or the program's own model list name for that model are offered.
//!
//! The window names only the source, the model id and the effort; the arguments and variables
//! come from the catalog or the user's profile, never from the window. Id and effort are checked
//! here before anything starts, and everything they are placed into must pass a cmd.exe launcher
//! ([`crate::batch`]).

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Deserializer, Serialize};

use crate::local_address::LocalAddresses;

/// The placeholder for the model id, in `model_args` and in `local.*.args` and `env` values.
pub const MODEL: &str = "{model}";
/// The placeholder for the server's base URL, in `local.*` and `remote.*` args and env values.
pub const BASE: &str = "{base}";
/// The placeholder for the cloud provider's API key, in `remote.*.env` values only: arguments
/// are visible to every process on the machine, the environment is not (ADR 0038). It is filled
/// at each process start from the keychain ([`fill_key`]), never stored with the session.
pub const KEY: &str = "{key}";
/// The start of the optional key placeholder `{key:fallback}` of a local server that only may
/// take a key (Ollama behind a proxy, LM Studio, Llama, Strata): it becomes the stored key, or
/// the fallback (the dummy value the program needs anyway) while none is stored or it is not
/// bound to the address in use. `{key}` alone is for the server that demands one (Unsloth).
pub const KEY_OPTIONAL: &str = "{key:";
/// Longest model id, in characters.
pub const MAX_ID_CHARS: usize = 160;
/// Longest label of a vendor model in the catalog, in characters.
pub const MAX_LABEL_CHARS: usize = 80;
/// The placeholder for the reasoning effort, in `effort_args`.
pub const EFFORT: &str = "{effort}";
/// Longest effort id, in characters.
pub const MAX_EFFORT_CHARS: usize = 32;
/// Efforts per model at most; the submenu stays short.
pub const MAX_EFFORTS: usize = 12;
/// The reasoning efforts a cloud model offers when it takes reasoning and the program has
/// `effort_args` (ADR 0038): the levels Claude Code's `--effort`, Codex CLI's
/// `model_reasoning_effort` and OpenRouter's `reasoning.effort` share.
pub const CLOUD_EFFORTS: [&str; 3] = ["low", "medium", "high"];

/// A vendor model the menu offers: `id` goes into `{model}`, `label` is shown.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelOption {
    pub id: String,
    pub label: String,
    /// The reasoning efforts a start can pick for this model, in menu order; each goes into
    /// `{effort}` of `effort_args`. Empty: the model takes none Hangar knows of.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    /// The effort the program uses on its own for this model, one of `efforts`; only where the
    /// program says so (Codex CLI's model list). The menu marks it, a start never passes it.
    #[serde(
        default,
        rename(serialize = "defaultEffort", deserialize = "default_effort"),
        skip_serializing_if = "Option::is_none"
    )]
    pub default_effort: Option<String>,
}

/// How a program runs against one local server.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalLaunch {
    /// Placed after the profile's arguments. `{model}` must appear here or in an `env` value:
    /// some programs take the model only from a variable (Goose's `GOOSE_MODEL`).
    #[serde(default)]
    pub args: Vec<String>,
    /// Applied after the profile's variables and its secrets, so a real provider key never
    /// goes to the local port. An empty value sets the variable empty.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// The program takes no address and model from arguments or variables of its own: Hangar
    /// hands them over per session ([`crate::local_adapter`]), from the `HANGAR_LOCAL_*`
    /// variables of `env`.
    #[serde(default)]
    pub adapter: Option<LocalAdapter>,
    /// What the start menu says about this start, where it differs from the program's own.
    #[serde(default)]
    pub note: Option<LocalNote>,
}

/// A limit of a local start the user has to know before picking a model (ADR 0022).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalNote {
    /// Hermes Agent: none of the user's settings and no image or browser tools, while a typed
    /// `/model` can still move the session to the user's cloud provider.
    IsolatedStart,
}

impl LocalLaunch {
    /// The entry names the server's address (`{base}`). One that does not leaves the address to
    /// the program, which then knows only the default (Codex CLI's `--oss`): it cannot follow an
    /// address set in Settings.
    pub fn uses_base(&self) -> bool {
        self.args
            .iter()
            .chain(self.env.values())
            .any(|text| text.contains(BASE))
    }
}

/// How Hangar hands a local model to a program that cannot take it from its own arguments and
/// variables.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalAdapter {
    /// OpenCode 2.x: a provider in `OPENCODE_CONFIG_CONTENT`.
    Opencode,
    /// Pi: an extension that registers a provider, loaded with `-e`.
    Pi,
    /// Oh My Pi: the same extension in its own form of naming the key variable, and a settings
    /// overlay that names the model for every role.
    Omp,
    /// Aider: a model settings file laid over a project's last, which pins model and address.
    Aider,
    /// Qwen Code: no start while a settings file names providers of its own.
    Qwen,
    /// Goose: no start while a recipe names a provider or model.
    Goose,
    /// Kimi Code: no start while its configuration gives sub-agents another model.
    Kimi,
    /// Hermes Agent: its arguments hold the session, but only from the measured version on.
    Hermes,
}

impl LocalAdapter {
    /// Only reads before the start and hands nothing over, so it also fits a cloud model.
    pub fn only_checks(self) -> bool {
        matches!(self, Self::Qwen | Self::Goose | Self::Kimi | Self::Hermes)
    }

    /// Whether a resumed conversation takes the chosen model. Kimi Code's keeps the one it (and
    /// each of its sub-agents) was created with, and Hermes refuses a resume with another model or
    /// address than the session was created with, so such a session always starts fresh.
    pub fn resumes(self) -> bool {
        !matches!(self, Self::Kimi | Self::Hermes)
    }
}

/// `local = { ollama = {...}, lmstudio = {...}, llamaapp = {...}, strata = {...}, unsloth = {...}, magnitude = {...} }`
/// of a catalog entry or profile.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalSpecs {
    #[serde(default)]
    pub ollama: Option<LocalLaunch>,
    #[serde(default)]
    pub lmstudio: Option<LocalLaunch>,
    #[serde(default)]
    pub llamaapp: Option<LocalLaunch>,
    #[serde(default)]
    pub strata: Option<LocalLaunch>,
    #[serde(default)]
    pub unsloth: Option<LocalLaunch>,
    #[serde(default)]
    pub magnitude: Option<LocalLaunch>,
}

impl LocalSpecs {
    pub fn get(&self, server: LocalServer) -> Option<&LocalLaunch> {
        match server {
            LocalServer::Ollama => self.ollama.as_ref(),
            LocalServer::Lmstudio => self.lmstudio.as_ref(),
            LocalServer::Llamaapp => self.llamaapp.as_ref(),
            LocalServer::Strata => self.strata.as_ref(),
            LocalServer::Unsloth => self.unsloth.as_ref(),
            LocalServer::Magnitude => self.magnitude.as_ref(),
        }
    }

    /// The servers this program can run against, in menu order.
    pub fn servers(&self) -> Vec<LocalServer> {
        LocalServer::ALL
            .into_iter()
            .filter(|server| self.get(*server).is_some())
            .collect()
    }

    /// The servers this program reaches only at their default address
    /// ([`LocalLaunch::uses_base`]), in menu order. The start menu leaves them out while
    /// Settings name another address.
    pub fn default_only(&self) -> Vec<LocalServer> {
        LocalServer::ALL
            .into_iter()
            .filter(|server| self.get(*server).is_some_and(|launch| !launch.uses_base()))
            .collect()
    }
}

impl LocalSpecs {
    /// The note of this program's local starts, if one carries it.
    pub fn note(&self) -> Option<LocalNote> {
        LocalServer::ALL
            .into_iter()
            .find_map(|server| self.get(server)?.note)
    }

    /// The servers this program runs against without passing them a key (no `{key` in the entry's
    /// variables), in menu order. While such a server answers only with its key
    /// ([`crate::local_llm::ServerState::key_needed`]) the program cannot use it: it is not
    /// offered, and a start is refused ([`ModelError::KeyNeeded`]).
    pub fn keyless(&self) -> Vec<LocalServer> {
        LocalServer::ALL
            .into_iter()
            .filter(|server| {
                self.get(*server).is_some_and(|launch| {
                    !launch
                        .env
                        .values()
                        .any(|value| value.contains(KEY) || value.contains(KEY_OPTIONAL))
                })
            })
            .collect()
    }
}

/// A local LLM server Hangar knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalServer {
    Ollama,
    Lmstudio,
    /// The Llama desktop app of the llama.cpp team (llama.app).
    Llamaapp,
    /// Strata, the local inference server of github.com/Niko1221/Strata.
    Strata,
    /// Unsloth (Studio and Desktop), whose API takes a key in every request.
    Unsloth,
    /// Magnitude (github.com/magnitudedev/magnitude), which answers a model name it does not
    /// know with another model ([`Self::substitutes_unknown`]).
    Magnitude,
}

impl LocalServer {
    pub const ALL: [Self; 6] = [
        Self::Ollama,
        Self::Lmstudio,
        Self::Llamaapp,
        Self::Strata,
        Self::Unsloth,
        Self::Magnitude,
    ];

    /// The server's default base URL on this machine, the value of `{base}` while Settings name
    /// no other address ([`crate::local_address::LocalAddresses::base`]).
    pub fn default_base(self) -> &'static str {
        match self {
            Self::Ollama => "http://127.0.0.1:11434",
            Self::Lmstudio => "http://127.0.0.1:1234",
            Self::Llamaapp => "http://127.0.0.1:9931",
            Self::Strata => "http://127.0.0.1:8080",
            // The port of Unsloth Studio and Desktop; port 8888 is also Jupyter's, so the probe
            // asks for Unsloth's own marker ([`crate::local_llm::probe_unsloth`]).
            Self::Unsloth => "http://127.0.0.1:8888",
            Self::Magnitude => "http://127.0.0.1:10100",
        }
    }

    /// The keychain account of the server's API key. Every server may have one (Ollama behind a
    /// proxy, `--api-key` of llama-server, LM Studio's tokens, Strata's key); Unsloth demands it
    /// ([`Self::key_required`]). The name holds no `/` ([`CloudProvider::account`]), so it never
    /// meets a profile's secret.
    pub fn key_account(self) -> Option<&'static str> {
        Some(match self {
            Self::Ollama => "local_ollama",
            Self::Lmstudio => "local_lmstudio",
            Self::Llamaapp => "local_llamaapp",
            Self::Strata => "local_strata",
            Self::Unsloth => "local_unsloth",
            Self::Magnitude => "local_magnitude",
        })
    }

    /// The server refuses every request without a key (Unsloth); for the others a key is
    /// optional and without one everything works as before.
    pub fn key_required(self) -> bool {
        self == Self::Unsloth
    }

    /// The server does not refuse a model name it does not know: it answers with whatever model
    /// is active. A start checks first that the chosen model is still listed
    /// ([`ModelLaunch::must_list`]).
    pub fn substitutes_unknown(self) -> bool {
        self == Self::Magnitude
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Ollama => "Ollama",
            Self::Lmstudio => "LM Studio",
            Self::Llamaapp => "Llama (llama.app)",
            Self::Strata => "Strata",
            Self::Unsloth => "Unsloth",
            Self::Magnitude => "Magnitude",
        }
    }
}

/// Whose key fills `{key}` of a model's variables: a cloud provider's or a local server's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyOwner {
    Cloud(CloudProvider),
    Local(LocalServer),
}

impl KeyOwner {
    /// The keychain account of the key.
    pub fn account(self) -> &'static str {
        match self {
            Self::Cloud(provider) => provider.account(),
            Self::Local(server) => server.key_account().unwrap_or_default(),
        }
    }

    /// A start needs the key stored: every cloud provider, and the local server that demands one.
    pub fn required(self) -> bool {
        match self {
            Self::Cloud(_) => true,
            Self::Local(server) => server.key_required(),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Cloud(provider) => provider.name(),
            Self::Local(server) => server.name(),
        }
    }
}

/// The wire protocol a program speaks to a cloud provider: it picks the provider's base URL that
/// goes into `{base}`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    /// Anthropic Messages API (`/v1/messages` below the base URL).
    Anthropic,
    /// OpenAI API (`/chat/completions` or `/responses` below the base URL).
    Openai,
    /// The provider's origin alone, for programs that append the API path themselves (Goose's
    /// `OPENROUTER_HOST`).
    Origin,
}

/// A cloud provider Hangar knows (ADR 0038). Its base URLs are fixed here and never come from a
/// catalog, a profile or the window, so a key goes only where this table says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloudProvider {
    Openrouter,
}

impl CloudProvider {
    pub const ALL: [Self; 1] = [Self::Openrouter];

    /// The provider's base URL for a protocol, the value of `{base}`. HTTPS only.
    pub fn base(self, protocol: Protocol) -> &'static str {
        match (self, protocol) {
            // Claude Code appends `/v1/messages` itself, so the Anthropic base has no `/v1`.
            (Self::Openrouter, Protocol::Anthropic) => "https://openrouter.ai/api",
            (Self::Openrouter, Protocol::Openai) => "https://openrouter.ai/api/v1",
            (Self::Openrouter, Protocol::Origin) => "https://openrouter.ai",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Openrouter => "OpenRouter",
        }
    }

    /// The keychain account of the provider's key. Profile secrets always hold a `/`
    /// (`<profile id>/<VARIABLE>`, [`crate::secrets::account`]); this name has none, so it can
    /// never meet a profile's secret, also not on a keychain that ignores case.
    pub fn account(self) -> &'static str {
        match self {
            Self::Openrouter => "provider_openrouter",
        }
    }
}

/// How a program runs against one cloud provider.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteLaunch {
    /// Which of the provider's base URLs goes into `{base}`.
    pub protocol: Protocol,
    /// Placed after the profile's arguments. `{model}` must appear here or in an `env` value;
    /// `{key}` never may appear here.
    #[serde(default)]
    pub args: Vec<String>,
    /// Applied after the profile's variables and its secrets, so a key of another provider the
    /// profile stores never goes to this one. `{key}` is filled at each process start.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// What Hangar checks before the start, as for a local model.
    #[serde(default)]
    pub adapter: Option<LocalAdapter>,
    /// What the start menu says about this start.
    #[serde(default)]
    pub note: Option<RemoteNote>,
}

/// What the user has to know before picking a cloud model of a program (ADR 0038).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteNote {
    /// The program answers with the key stored in itself; Hangar hands none over and needs none
    /// for the start (Hermes Agent, whose gateway never sees a session's variables).
    OwnKey,
}

/// `remote = { openrouter = {...} }` of a catalog entry or profile.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteSpecs {
    #[serde(default)]
    pub openrouter: Option<RemoteLaunch>,
}

impl RemoteSpecs {
    pub fn get(&self, provider: CloudProvider) -> Option<&RemoteLaunch> {
        match provider {
            CloudProvider::Openrouter => self.openrouter.as_ref(),
        }
    }

    /// The providers this program can run against, in menu order.
    pub fn providers(&self) -> Vec<CloudProvider> {
        CloudProvider::ALL
            .into_iter()
            .filter(|provider| self.get(*provider).is_some())
            .collect()
    }

    /// The first note among the entries, in menu order.
    pub fn note(&self) -> Option<RemoteNote> {
        CloudProvider::ALL
            .into_iter()
            .find_map(|provider| self.get(provider)?.note)
    }
}

/// Where the chosen model comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelSource {
    /// One of the program's vendor models (`models`).
    Provider,
    Ollama,
    Lmstudio,
    Llamaapp,
    Strata,
    Unsloth,
    Magnitude,
    /// A model of OpenRouter (ADR 0038).
    Openrouter,
}

impl ModelSource {
    pub fn server(self) -> Option<LocalServer> {
        match self {
            Self::Ollama => Some(LocalServer::Ollama),
            Self::Lmstudio => Some(LocalServer::Lmstudio),
            Self::Llamaapp => Some(LocalServer::Llamaapp),
            Self::Strata => Some(LocalServer::Strata),
            Self::Unsloth => Some(LocalServer::Unsloth),
            Self::Magnitude => Some(LocalServer::Magnitude),
            Self::Provider | Self::Openrouter => None,
        }
    }

    pub fn cloud(self) -> Option<CloudProvider> {
        match self {
            Self::Openrouter => Some(CloudProvider::Openrouter),
            Self::Provider
            | Self::Ollama
            | Self::Lmstudio
            | Self::Llamaapp
            | Self::Strata
            | Self::Unsloth
            | Self::Magnitude => None,
        }
    }
}

/// The model a session starts with: `create_session`'s `model` argument, kept with the session
/// for restarts, restores and the recent sessions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartModel {
    pub source: ModelSource,
    pub id: String,
    /// The reasoning effort, one of the model's `efforts`; `None` leaves the program's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

/// What a model adds to one process start.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ModelLaunch {
    /// Placed after the start arguments, before the sub-agent and first prompt arguments.
    pub args: Vec<String>,
    /// Applied after the profile's variables and its secrets. A key owner's values may
    /// still hold `{key}`: [`fill_key`] puts the key in at each process start.
    pub env: Vec<(String, String)>,
    /// Whose key fills `{key}` in `env`: a cloud provider's, or the local server's that demands
    /// one (Unsloth); `None` for every other source.
    pub key: Option<KeyOwner>,
    /// For a local server's key: the address this launch goes to. The key is filled in only
    /// while it is still the address the key was entered for ([`ModelError::KeyAddress`]).
    pub key_base: Option<String>,
    /// Set for a server that answers an unknown model name with another model
    /// ([`LocalServer::substitutes_unknown`]): every process start first asks that server whether
    /// it still lists the model.
    pub must_list: Option<MustList>,
    /// Set for a local model the program gets through Hangar's own plugin or configuration.
    pub adapter: Option<LocalAdapter>,
    /// The program answers with the key stored in itself ([`RemoteNote::OwnKey`]).
    pub own_key: bool,
}

/// The model a start must still find in the server's list, at the address the launch goes to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MustList {
    pub server: LocalServer,
    pub base: String,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ModelError {
    #[error(
        "The model id must be 1 to 160 characters from A-Z a-z 0-9 . _ : / @ + - [ ] and must not \
         start with '-'"
    )]
    InvalidId,
    #[error("{program} offers no model '{id}'")]
    NotOffered { program: String, id: String },
    #[error("{program} cannot run against {server}")]
    NoLocal {
        program: String,
        server: &'static str,
    },
    #[error("{program} reaches {server} only at its default address, not at the one in Settings")]
    DefaultAddressOnly {
        program: String,
        server: &'static str,
    },
    #[error("{program} cannot run against {provider}")]
    NoRemote {
        program: String,
        provider: &'static str,
    },
    #[error("No {0} key is stored; enter it in Settings under Providers")]
    NoKey(&'static str),
    #[error(
        "The {0} key was entered for another address; enter it again in Settings under Providers"
    )]
    KeyAddress(&'static str),
    #[error("The {0} key could not be read from the keychain")]
    KeyUnreadable(&'static str),
    /// The server refused the stored key and answers nothing without one.
    #[error("The {0} server refused the stored key")]
    KeyRefused(&'static str),
    #[error("{program} cannot pass a key to {server}, which only answers with one")]
    KeyNeeded {
        program: String,
        server: &'static str,
    },
    /// The program answers for the provider with a key of its own and has none.
    #[error("{program} has no {provider} key of its own; store one in {program}")]
    NoOwnKey {
        program: String,
        provider: &'static str,
    },
    /// The server would silently answer with another model instead.
    #[error("{server} no longer lists the model '{id}'; pick another model")]
    NotListed { server: &'static str, id: String },
    /// Whether the model is still there cannot be checked, so nothing starts.
    #[error("{0} did not answer, so the chosen model could not be checked")]
    NotAnswering(&'static str),
    /// The program's own settings shut out the provider Hangar adds; started, it would answer
    /// with another model.
    #[error(
        "{0} cannot be limited to the chosen local model: its own settings exclude it, keep \
         other providers usable or change its definition, or it is too old or did not answer in \
         time; nothing was started"
    )]
    ProviderExcluded(String),
    /// A settings file of the program would take the session to another model or address.
    #[error("{program} would leave the chosen model because of the settings in {file}")]
    SettingsRedirect { program: String, file: String },
    /// The installed version was not measured to keep the chosen model.
    #[error("{program} keeps a chosen model only from version {version}")]
    NeedsVersion {
        program: String,
        version: &'static str,
    },
    #[error("The configuration for {0} could not be combined with OPENCODE_CONFIG_CONTENT")]
    ConfigConflict(String),
    #[error("The local model plugin for {0} could not be written")]
    PluginFile(String),
    #[error("The model's arguments for {0} would not pass its cmd.exe launcher")]
    UnsafeArgument(String),
    #[error(
        "The reasoning effort must be 1 to 32 characters from a-z 0-9 - and start with a letter or \
         digit"
    )]
    InvalidEffort,
    #[error("{program} offers no reasoning effort '{effort}' for '{id}'")]
    EffortNotOffered {
        program: String,
        id: String,
        effort: String,
    },
}

/// A model id Hangar passes on: 1 to [`MAX_ID_CHARS`] characters from
/// `A-Z a-z 0-9 . _ : / @ + - [ ]`, no leading `-` (it would be read as an option).
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.chars().count() <= MAX_ID_CHARS
        && !id.starts_with('-')
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._:/@+-[]".contains(c))
}

/// Characters a hostile model name could use to reorder or hide text: control characters, the
/// bidi embeddings and isolates (U+202A to U+202E, U+2066 to U+2069), the zero-width characters
/// and marks (U+200B to U+200F), the byte order mark (U+FEFF), and every other invisible
/// character ([`crate::text::is_invisible`]: soft hyphen, Arabic letter mark, word joiner and
/// invisible operators, tag characters) and the line and paragraph separators.
pub(crate) fn hidden(c: char) -> bool {
    c.is_control()
        || crate::text::is_invisible(c)
        || matches!(c, '\u{2028}' | '\u{2029}')
        || matches!(c, '\u{2066}'..='\u{2069}')
}

/// A model name from outside (a cloud provider's list, a local server) for display: the
/// [`hidden`] characters dropped, trimmed, at most `max_chars` characters. One rule for every
/// source, so a name cannot pose as another one in the start menu.
pub fn display_label(text: &str, max_chars: usize) -> String {
    text.chars()
        .filter(|c| !hidden(*c))
        .collect::<String>()
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

/// A reasoning effort Hangar passes on: 1 to [`MAX_EFFORT_CHARS`] characters from `a-z 0-9 -`,
/// starting with a letter or digit. Such a value needs no quoting in an argument, a TOML value
/// (Codex CLI reads a bare word that is no TOML value as a string) or a cmd.exe launcher.
pub fn valid_effort(effort: &str) -> bool {
    let bytes = effort.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_EFFORT_CHARS
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// Does `text` hold only the placeholders in `allowed`? Any other `{...}`, or a `{` without its
/// `}`, is refused: a typo such as `{modle}` would otherwise reach the program verbatim.
/// Every `{key:...}` in `text` is closed and its fallback holds letters, digits, `.`, `_` and `-`
/// only (possibly none).
fn optional_keys_ok(text: &str) -> bool {
    let mut rest = text;
    while let Some(start) = rest.find(KEY_OPTIONAL) {
        let tail = &rest[start + KEY_OPTIONAL.len()..];
        let Some(end) = tail.find('}') else {
            return false;
        };
        if !tail[..end]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
        {
            return false;
        }
        rest = &tail[end + 1..];
    }
    true
}

/// `text` without its `{key:...}` placeholders, for the check of the others.
fn without_optional_keys(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(KEY_OPTIONAL) {
        out.push_str(&rest[..start]);
        let tail = &rest[start..];
        match tail.find('}') {
            Some(end) => rest = &tail[end + 1..],
            None => return out + tail,
        }
    }
    out.push_str(rest);
    out
}

fn placeholders_ok(text: &str, allowed: &[&str]) -> bool {
    let mut rest = text;
    while let Some(start) = rest.find('{') {
        let tail = &rest[start..];
        let Some(end) = tail.find('}') else {
            return false;
        };
        if !allowed.contains(&&tail[..=end]) {
            return false;
        }
        rest = &tail[end + 1..];
    }
    true
}

/// The model fields of a catalog entry or profile, for [`check`].
#[derive(Debug, Clone, Copy, Default)]
pub struct ModelFields<'a> {
    pub models: Option<&'a [ModelOption]>,
    pub model_args: Option<&'a [String]>,
    pub effort_args: Option<&'a [String]>,
    pub local: Option<&'a LocalSpecs>,
    pub remote: Option<&'a RemoteSpecs>,
}

/// Checks a model's `efforts` and `default_effort`.
fn check_efforts(model: &ModelOption) -> Result<(), &'static str> {
    if model.efforts.len() > MAX_EFFORTS {
        return Err("models: at most 12 efforts per model");
    }
    let mut seen = HashSet::new();
    for effort in &model.efforts {
        if !valid_effort(effort) {
            return Err(
                "models: an effort must be 1 to 32 characters from a-z 0-9 - without a leading -",
            );
        }
        if !seen.insert(effort.as_str()) {
            return Err("models: an effort appears more than once");
        }
    }
    match &model.default_effort {
        Some(effort) if !seen.contains(effort.as_str()) => {
            Err("models: default_effort must be one of the model's efforts")
        }
        _ => Ok(()),
    }
}

/// Checks `models`, `model_args`, `effort_args`, `local` and `remote` of a catalog entry or
/// profile at load. `need_args`: `models` without `model_args`, or efforts without
/// `effort_args`, is an
/// error (the catalog); a user profile may leave both to the catalog entry it replaces.
pub fn check(fields: ModelFields<'_>, need_args: bool) -> Result<(), &'static str> {
    let ModelFields {
        models,
        model_args,
        effort_args,
        local,
        remote,
    } = fields;
    let models = models.unwrap_or_default();
    let mut seen = HashSet::new();
    for model in models {
        if !valid_id(&model.id) {
            return Err("models: an id must be 1 to 160 characters from A-Z a-z 0-9 . _ : / @ + - [ ] without a leading -");
        }
        if !seen.insert(model.id.as_str()) {
            return Err("models: an id appears more than once");
        }
        let label = model.label.trim();
        if label.is_empty()
            || model.label.chars().count() > MAX_LABEL_CHARS
            || model.label.chars().any(char::is_control)
        {
            return Err("models: a label must be 1 to 80 characters without control characters");
        }
        check_efforts(model)?;
    }
    let model_args = model_args.filter(|args| !args.is_empty());
    if need_args && !models.is_empty() && model_args.is_none() {
        return Err("model_args is required when models is set");
    }
    if let Some(args) = model_args {
        if !args.iter().any(|arg| arg.contains(MODEL)) {
            return Err("model_args needs the placeholder {model}");
        }
        if !args.iter().all(|arg| placeholders_ok(arg, &[MODEL])) {
            return Err("model_args may only use the placeholder {model}");
        }
    }
    let effort_args = effort_args.filter(|args| !args.is_empty());
    if need_args && effort_args.is_none() && models.iter().any(|m| !m.efforts.is_empty()) {
        return Err("effort_args is required when a model has efforts");
    }
    if let Some(args) = effort_args {
        if !args.iter().any(|arg| arg.contains(EFFORT)) {
            return Err("effort_args needs the placeholder {effort}");
        }
        if !args.iter().all(|arg| placeholders_ok(arg, &[EFFORT])) {
            return Err("effort_args may only use the placeholder {effort}");
        }
    }
    if let Some(local) = local {
        for server in LocalServer::ALL {
            if let Some(launch) = local.get(server) {
                check_local(launch, server)?;
            }
        }
    }
    if let Some(remote) = remote {
        for launch in [&remote.openrouter].into_iter().flatten() {
            check_remote(launch)?;
        }
    }
    Ok(())
}

/// One `local.*` entry: `{model}` somewhere, only `{model}` and `{base}`; `{key}` only in env
/// values of a server that takes a key (an argument shows in every process list).
fn check_local(launch: &LocalLaunch, server: LocalServer) -> Result<(), &'static str> {
    if !launch
        .args
        .iter()
        .chain(launch.env.values())
        .any(|text| text.contains(MODEL))
    {
        return Err("local: args or an env value need the placeholder {model}");
    }
    if !launch
        .args
        .iter()
        .all(|text| placeholders_ok(text, &[MODEL, BASE]))
    {
        return Err("local: args may only use the placeholders {model} and {base}");
    }
    let env_allowed: &[&str] = if server.key_required() {
        &[MODEL, BASE, KEY]
    } else {
        &[MODEL, BASE]
    };
    // A server that only may take a key writes `{key:fallback}` instead of `{key}`.
    if !launch.env.values().all(|text| {
        if server.key_required() {
            placeholders_ok(text, env_allowed)
        } else {
            optional_keys_ok(text) && placeholders_ok(&without_optional_keys(text), env_allowed)
        }
    }) {
        return Err(
            "local: env values may only use {model} and {base}, {key} for the server that demands a key and {key:fallback} (letters, digits . _ -) for the others",
        );
    }
    if !launch
        .env
        .keys()
        .all(|key| crate::secrets::is_valid_name(key))
    {
        return Err("local: env names may only contain letters, digits and _");
    }
    if launch.env.values().any(|value| value.contains('\0')) {
        return Err("local: env values must not contain NUL");
    }
    if let Some(adapter) = launch.adapter {
        // Aider takes the key itself; only model and address go into Hangar's file.
        let names: &[&str] = match adapter {
            LocalAdapter::Aider => &[
                crate::local_adapter::BASE_ENV,
                crate::local_adapter::MODEL_ENV,
            ],
            LocalAdapter::Qwen
            | LocalAdapter::Goose
            | LocalAdapter::Kimi
            | LocalAdapter::Hermes => &[],
            LocalAdapter::Opencode | LocalAdapter::Pi | LocalAdapter::Omp => {
                &crate::local_adapter::ENV_NAMES
            }
        };
        if !names.iter().all(|name| launch.env.contains_key(*name)) {
            return Err("local: an adapter needs its HANGAR_LOCAL_* values in env");
        }
    }
    Ok(())
}

/// One `remote.*` entry: `{model}` somewhere, `{key}` only in env values (an argument shows in
/// every process list on the machine), no other placeholder.
fn check_remote(launch: &RemoteLaunch) -> Result<(), &'static str> {
    if !launch
        .args
        .iter()
        .chain(launch.env.values())
        .any(|text| text.contains(MODEL))
    {
        return Err("remote: args or an env value need the placeholder {model}");
    }
    if launch.args.iter().any(|arg| arg.contains(KEY)) {
        return Err("remote: the placeholder {key} is only allowed in env values, never in args");
    }
    if !launch
        .args
        .iter()
        .all(|arg| placeholders_ok(arg, &[MODEL, BASE]))
    {
        return Err("remote: args may only use the placeholders {model} and {base}");
    }
    if !launch
        .env
        .values()
        .all(|value| placeholders_ok(value, &[MODEL, BASE, KEY]))
    {
        return Err("remote: env values may only use the placeholders {model}, {base} and {key}");
    }
    if !launch
        .env
        .keys()
        .all(|key| crate::secrets::is_valid_name(key))
    {
        return Err("remote: env names may only contain letters, digits and _");
    }
    if launch.env.values().any(|value| value.contains('\0')) {
        return Err("remote: env values must not contain NUL");
    }
    if launch.adapter.is_some_and(|adapter| !adapter.only_checks()) {
        return Err("remote: this adapter only serves local models");
    }
    if launch.note == Some(RemoteNote::OwnKey)
        && launch.env.values().any(|value| value.contains(KEY))
    {
        return Err("remote: an entry with note own_key must not use the placeholder {key}");
    }
    Ok(())
}

/// What the program of a catalog entry or profile offers for a model choice.
#[derive(Debug, Clone, Copy)]
pub struct ModelSpec<'a> {
    pub program: &'a str,
    pub models: &'a [ModelOption],
    pub model_args: Option<&'a [String]>,
    pub effort_args: Option<&'a [String]>,
    pub local: Option<&'a LocalSpecs>,
    pub remote: Option<&'a RemoteSpecs>,
}

impl ModelSpec<'_> {
    /// The vendor models the menu offers: none without `model_args`, since they could not start.
    pub fn offered(&self) -> &[ModelOption] {
        match self.model_args {
            Some(args) if !args.is_empty() => self.models,
            _ => &[],
        }
    }

    fn effort_args(&self) -> Option<&[String]> {
        self.effort_args.filter(|args| !args.is_empty())
    }

    /// [`Self::offered`] as the menu shows it: without `effort_args` no effort could start, so
    /// the models carry none.
    pub fn menu(&self) -> Vec<ModelOption> {
        let mut models = self.offered().to_vec();
        if self.effort_args().is_none() {
            for model in &mut models {
                model.efforts.clear();
                model.default_effort = None;
            }
        }
        models
    }

    /// The efforts a cloud model of this program can start with: [`CLOUD_EFFORTS`] when the
    /// program has `effort_args` and a `remote` entry, none otherwise. Whether a model takes
    /// reasoning at all comes from the provider's list; the menu offers levels only then.
    pub fn cloud_efforts(&self) -> Vec<String> {
        let remote = self
            .remote
            .is_some_and(|remote| !remote.providers().is_empty());
        if remote && self.effort_args().is_some() {
            CLOUD_EFFORTS
                .iter()
                .map(|effort| (*effort).to_owned())
                .collect()
        } else {
            Vec::new()
        }
    }
}

fn expand(text: &str, model: &str, base: &str) -> String {
    // The id holds no `{`, so a replaced value never forms a new placeholder.
    text.replace(MODEL, model).replace(BASE, base)
}

/// Checks `choice` against `spec` and returns what it adds to a start; a local server's `{base}`
/// is its address in `addresses` (Settings, or the default). Every expanded argument must pass a
/// cmd.exe launcher ([`crate::batch::argument_ok`]), whatever the program is: the same choice must
/// start the same way on every machine.
pub fn launch(
    spec: ModelSpec<'_>,
    choice: &StartModel,
    addresses: &LocalAddresses,
) -> Result<ModelLaunch, ModelError> {
    if !valid_id(&choice.id) {
        return Err(ModelError::InvalidId);
    }
    if choice
        .effort
        .as_deref()
        .is_some_and(|effort| !valid_effort(effort))
    {
        return Err(ModelError::InvalidEffort);
    }
    let launch = match (choice.source.server(), choice.effort.as_deref()) {
        // A cloud provider's model: the provider's entry, plus one of the shared levels
        // ([`CLOUD_EFFORTS`]) through the program's own `effort_args`.
        (None, effort) if choice.source.cloud().is_some() => {
            let mut launch = remote_launch(spec, choice)?;
            if let Some(effort) = effort {
                // Only the shared levels, and only for a program that says how to pass one.
                let effort_args = spec
                    .effort_args()
                    .filter(|_| CLOUD_EFFORTS.contains(&effort))
                    .ok_or_else(|| not_offered(spec, choice, effort))?;
                // The effort holds no `{`, so it never forms a new placeholder.
                launch
                    .args
                    .extend(effort_args.iter().map(|arg| arg.replace(EFFORT, effort)));
            }
            launch
        }
        (None, effort) => {
            let Some(model) = spec.offered().iter().find(|model| model.id == choice.id) else {
                return Err(ModelError::NotOffered {
                    program: spec.program.to_owned(),
                    id: choice.id.clone(),
                });
            };
            let model_args = spec.model_args.unwrap_or_default();
            let mut args: Vec<String> = model_args
                .iter()
                .map(|arg| expand(arg, &choice.id, ""))
                .collect();
            if let Some(effort) = effort {
                let effort_args = spec
                    .effort_args()
                    .filter(|_| model.efforts.iter().any(|known| known == effort))
                    .ok_or_else(|| not_offered(spec, choice, effort))?;
                // The effort holds no `{`, so it never forms a new placeholder.
                args.extend(effort_args.iter().map(|arg| arg.replace(EFFORT, effort)));
            }
            ModelLaunch {
                args,
                env: Vec::new(),
                key: None,
                key_base: None,
                own_key: false,
                must_list: None,
                adapter: None,
            }
        }
        // A local server's models take no effort from Hangar.
        (Some(_), Some(effort)) => return Err(not_offered(spec, choice, effort)),
        (Some(server), None) => {
            let local = spec
                .local
                .and_then(|local| local.get(server))
                .ok_or_else(|| ModelError::NoLocal {
                    program: spec.program.to_owned(),
                    server: server.name(),
                })?;
            // The program would talk to the default address while the menu listed the models of
            // the server set in Settings: refused, never started against the wrong server.
            if addresses.is_custom(server) && !local.uses_base() {
                return Err(ModelError::DefaultAddressOnly {
                    program: spec.program.to_owned(),
                    server: server.name(),
                });
            }
            let base = addresses.base(server);
            ModelLaunch {
                args: local
                    .args
                    .iter()
                    .map(|arg| expand(arg, &choice.id, base))
                    .collect(),
                env: local
                    .env
                    .iter()
                    .map(|(name, value)| (name.clone(), expand(value, &choice.id, base)))
                    .collect(),
                // `{key}` and `{key:fallback}` stay in the variables until the process starts
                // ([`fill_key`]).
                key: local
                    .env
                    .values()
                    .any(|value| value.contains(KEY) || value.contains(KEY_OPTIONAL))
                    .then_some(KeyOwner::Local(server)),
                key_base: Some(base.to_owned()),
                own_key: false,
                must_list: server.substitutes_unknown().then(|| MustList {
                    server,
                    base: base.to_owned(),
                    id: choice.id.clone(),
                }),
                adapter: local.adapter,
            }
        }
    };
    if !launch.args.iter().all(|arg| crate::batch::argument_ok(arg)) {
        return Err(ModelError::UnsafeArgument(spec.program.to_owned()));
    }
    Ok(launch)
}

/// What a cloud provider's model adds to a start. `{key}` stays in the variables: the key itself
/// is read from the keychain and put in only when the process starts ([`fill_key`]), so it is
/// never kept with the session or in its stored choice.
fn remote_launch(spec: ModelSpec<'_>, choice: &StartModel) -> Result<ModelLaunch, ModelError> {
    let provider = choice.source.cloud().ok_or(ModelError::InvalidId)?;
    let remote = spec
        .remote
        .and_then(|remote| remote.get(provider))
        .ok_or_else(|| ModelError::NoRemote {
            program: spec.program.to_owned(),
            provider: provider.name(),
        })?;
    let base = provider.base(remote.protocol);
    Ok(ModelLaunch {
        args: remote
            .args
            .iter()
            .map(|arg| expand(arg, &choice.id, base))
            .collect(),
        env: remote
            .env
            .iter()
            .map(|(name, value)| (name.clone(), expand(value, &choice.id, base)))
            .collect(),
        key: (remote.note != Some(RemoteNote::OwnKey)).then_some(KeyOwner::Cloud(provider)),
        key_base: None,
        own_key: remote.note == Some(RemoteNote::OwnKey),
        must_list: None,
        adapter: remote.adapter,
    })
}

/// A model's variables with `{key}` replaced by `key`, ready for the child's environment. The
/// caller has the key for a server that demands one: a start without it does not happen
/// ([`ModelError::NoKey`]). Without a key (`None`) `{key:fallback}` becomes its fallback, so a
/// local server that only may take a key starts as before. The key goes in once, in one pass, so
/// a key that happens to contain `{model}` or `{key}` is never expanded again.
pub fn fill_key(
    env: &[(String, String)],
    key: Option<&str>,
) -> Vec<(String, zeroize::Zeroizing<String>)> {
    env.iter()
        .map(|(name, value)| (name.clone(), zeroize::Zeroizing::new(fill_one(value, key))))
        .collect()
}

fn fill_one(value: &str, key: Option<&str>) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find("{key") {
        out.push_str(&rest[..start]);
        let tail = &rest[start..];
        if let Some(after) = tail.strip_prefix(KEY) {
            out.push_str(key.unwrap_or_default());
            rest = after;
        } else if let Some((fallback, after)) = tail
            .strip_prefix(KEY_OPTIONAL)
            .and_then(|after| after.split_once('}'))
        {
            out.push_str(key.unwrap_or(fallback));
            rest = after;
        } else {
            out.push_str("{key");
            rest = &tail["{key".len()..];
        }
    }
    out.push_str(rest);
    out
}

/// Checks a stored choice (workspace, recent sessions) for its shape only; whether the program
/// still offers it is checked when the session starts again.
pub fn stored_ok(choice: &StartModel) -> bool {
    valid_id(&choice.id) && choice.effort.as_deref().is_none_or(valid_effort)
}

fn not_offered(spec: ModelSpec<'_>, choice: &StartModel, effort: &str) -> ModelError {
    ModelError::EffortNotOffered {
        program: spec.program.to_owned(),
        id: choice.id.clone(),
        effort: effort.to_owned(),
    }
}

/// `deserialize_with` for a stored choice (`SavedSession.model`, `ClosedSession.model`): a value
/// this Hangar cannot use (an unknown source, an extra field, a bad id) costs only the model,
/// never the session or the whole file. The drop goes to the log, the value does not.
pub fn lenient_stored<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<StartModel>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    if value.is_null() {
        return Ok(None);
    }
    match serde_json::from_value::<StartModel>(value) {
        Ok(choice) if stored_ok(&choice) => Ok(Some(choice)),
        // A bad effort costs only the effort: the model still starts.
        Ok(choice) if valid_id(&choice.id) => {
            eprintln!("hangar: dropping a stored reasoning effort that is not valid");
            Ok(Some(StartModel {
                effort: None,
                ..choice
            }))
        }
        _ => {
            eprintln!("hangar: dropping a stored model choice that is not valid");
            Ok(None)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    fn option(id: &str) -> ModelOption {
        ModelOption {
            id: id.into(),
            label: id.to_uppercase(),
            ..ModelOption::default()
        }
    }

    fn with_efforts(id: &str, efforts: &[&str], default: Option<&str>) -> ModelOption {
        ModelOption {
            efforts: strings(efforts),
            default_effort: default.map(str::to_owned),
            ..option(id)
        }
    }

    /// [`check`] for the fields without efforts.
    fn check_old(
        models: Option<&[ModelOption]>,
        model_args: Option<&[String]>,
        local: Option<&LocalSpecs>,
        need_args: bool,
    ) -> Result<(), &'static str> {
        check(
            ModelFields {
                models,
                model_args,
                effort_args: None,
                local,
                remote: None,
            },
            need_args,
        )
    }

    fn local() -> LocalSpecs {
        LocalSpecs {
            ollama: Some(LocalLaunch {
                args: strings(&["--model", "{model}"]),
                env: [
                    ("ANTHROPIC_BASE_URL".to_owned(), "{base}".to_owned()),
                    ("ANTHROPIC_API_KEY".to_owned(), String::new()),
                ]
                .into(),
                adapter: None,
                note: None,
            }),
            lmstudio: None,
            llamaapp: None,
            strata: None,
            unsloth: None,
            magnitude: None,
        }
    }

    fn choice(source: ModelSource, id: &str) -> StartModel {
        StartModel {
            source,
            id: id.into(),
            effort: None,
        }
    }

    fn with_effort(source: ModelSource, id: &str, effort: &str) -> StartModel {
        StartModel {
            effort: Some(effort.into()),
            ..choice(source, id)
        }
    }

    #[test]
    fn efforts_follow_the_rule() {
        for good in [
            "low",
            "xhigh",
            "max",
            "ultra",
            "level-2",
            "9",
            &"a".repeat(32),
        ] {
            assert!(valid_effort(good), "{good}");
        }
        for bad in [
            "",
            "-x",
            "High",
            "a b",
            "a_b",
            "a=b",
            "a{effort}",
            "ä",
            "a\n",
            &"a".repeat(33),
        ] {
            assert!(!valid_effort(bad), "{bad:?}");
        }
    }

    #[test]
    fn efforts_in_the_catalog_are_checked() {
        let model_args = strings(&["--model", "{model}"]);
        let effort_args = strings(&["--effort", "{effort}"]);
        let fields = |models: &[ModelOption], effort_args: Option<&[String]>| {
            check(
                ModelFields {
                    models: Some(models),
                    model_args: Some(&model_args),
                    effort_args,
                    local: None,
                    remote: None,
                },
                true,
            )
        };
        let opus = with_efforts("opus", &["low", "high"], Some("high"));
        assert_eq!(
            fields(&[opus.clone(), option("haiku")], Some(&effort_args)),
            Ok(())
        );
        // Efforts need effort_args in the catalog; a profile may take them from the catalog.
        assert!(fields(std::slice::from_ref(&opus), None).is_err());
        assert_eq!(
            check(
                ModelFields {
                    models: Some(std::slice::from_ref(&opus)),
                    ..ModelFields::default()
                },
                false
            ),
            Ok(())
        );
        // effort_args without {effort}, or with another placeholder.
        assert!(fields(&[option("a")], Some(&strings(&["--effort"]))).is_err());
        assert!(fields(&[option("a")], Some(&strings(&["{effort}", "{model}"]))).is_err());
        // Bad, repeated or too many efforts; a default that is not among them.
        for bad in [
            with_efforts("a", &["Low"], None),
            with_efforts("a", &["low", "low"], None),
            with_efforts("a", &["low"], Some("high")),
            with_efforts("a", &[], Some("low")),
            ModelOption {
                efforts: (0..=MAX_EFFORTS).map(|i| format!("e{i}")).collect(),
                ..option("a")
            },
        ] {
            assert!(
                fields(std::slice::from_ref(&bad), Some(&effort_args)).is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn an_effort_goes_after_the_model_when_the_model_takes_it() {
        let model_args = strings(&["--model", "{model}"]);
        let effort_args = strings(&["-c", "model_reasoning_effort={effort}"]);
        let models = [with_efforts("opus", &["low", "max"], None), option("haiku")];
        let spec = ModelSpec {
            effort_args: Some(&effort_args),
            ..make_spec(&models, Some(&model_args), None)
        };
        let launch = start(spec, &with_effort(ModelSource::Provider, "opus", "max")).unwrap();
        assert_eq!(
            launch.args,
            strings(&["--model", "opus", "-c", "model_reasoning_effort=max"])
        );
        // A .cmd launcher takes the expanded arguments as they are.
        assert!(crate::batch::check(std::path::Path::new(r"C:\x\codex.cmd"), &launch.args).is_ok());
        // Without an effort the program's default stays: no effort argument.
        let plain = start(spec, &choice(ModelSource::Provider, "opus")).unwrap();
        assert_eq!(plain.args, strings(&["--model", "opus"]));
        // An effort the model does not list, a model without efforts, a bad effort.
        for (id, effort) in [("opus", "high"), ("haiku", "low")] {
            assert!(matches!(
                start(spec, &with_effort(ModelSource::Provider, id, effort)),
                Err(ModelError::EffortNotOffered { .. })
            ));
        }
        assert_eq!(
            start(spec, &with_effort(ModelSource::Provider, "opus", "-x")),
            Err(ModelError::InvalidEffort)
        );
        // Without effort_args no effort starts, and the menu shows none.
        let bare = make_spec(&models, Some(&model_args), None);
        assert!(matches!(
            start(bare, &with_effort(ModelSource::Provider, "opus", "low")),
            Err(ModelError::EffortNotOffered { .. })
        ));
        assert!(bare.menu().iter().all(|model| model.efforts.is_empty()));
        assert_eq!(spec.menu()[0].efforts, strings(&["low", "max"]));
        // A local model takes no effort.
        let local = local();
        let spec = ModelSpec {
            effort_args: Some(&effort_args),
            ..make_spec(&[], None, Some(&local))
        };
        assert!(matches!(
            start(spec, &with_effort(ModelSource::Ollama, "qwen3:8b", "low")),
            Err(ModelError::EffortNotOffered { .. })
        ));
    }

    #[test]
    fn a_stored_effort_that_is_not_valid_costs_only_the_effort() {
        #[derive(Deserialize)]
        struct Stored {
            #[serde(deserialize_with = "lenient_stored")]
            model: Option<StartModel>,
        }
        let read = |json: &str| serde_json::from_str::<Stored>(json).unwrap().model;
        assert_eq!(
            read(r#"{"model":{"source":"provider","id":"opus","effort":"high"}}"#),
            Some(with_effort(ModelSource::Provider, "opus", "high"))
        );
        assert_eq!(
            read(r#"{"model":{"source":"provider","id":"opus","effort":"&x"}}"#),
            Some(choice(ModelSource::Provider, "opus"))
        );
        // Stored before efforts existed.
        assert_eq!(
            read(r#"{"model":{"source":"provider","id":"opus"}}"#),
            Some(choice(ModelSource::Provider, "opus"))
        );
        assert_eq!(
            read(r#"{"model":{"source":"provider","id":"-x","effort":"low"}}"#),
            None
        );
    }

    #[test]
    fn ids_follow_the_rule() {
        for good in [
            "opus",
            "gpt-6.2-sol",
            "qwen3:8b",
            "hf.co/org/model:Q4_K_M",
            "user@host+x",
            "model[1m]",
            &"a".repeat(160),
        ] {
            assert!(valid_id(good), "{good}");
        }
        for bad in [
            "",
            "-rf",
            "--model",
            "a b",
            "a&b",
            "a%b",
            "a\"b",
            "a{model}",
            "a(b)",
            "ä",
            "a\nb",
            &"a".repeat(161),
        ] {
            assert!(!valid_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn placeholders_are_only_model_and_base() {
        assert!(placeholders_ok("--model={model}", &[MODEL]));
        assert!(placeholders_ok("plain }", &[MODEL]));
        assert!(!placeholders_ok("{base}/v1", &[MODEL]));
        assert!(placeholders_ok("{base}/v1", &[MODEL, BASE]));
        assert!(!placeholders_ok("{modle}", &[MODEL, BASE]));
        assert!(!placeholders_ok("{model", &[MODEL]));
    }

    #[test]
    fn the_catalog_fields_are_checked() {
        let args = strings(&["--model", "{model}"]);
        let models = [option("opus"), option("sonnet")];
        assert_eq!(
            check_old(Some(&models), Some(&args), Some(&local()), true),
            Ok(())
        );
        assert_eq!(check_old(None, None, None, true), Ok(()));
        // models need model_args in the catalog, not in a profile.
        assert!(check_old(Some(&models), None, None, true).is_err());
        assert_eq!(check_old(Some(&models), None, None, false), Ok(()));
        // model_args without {model}, or with another placeholder.
        assert!(check_old(Some(&models), Some(&strings(&["--model"])), None, true).is_err());
        assert!(check_old(None, Some(&strings(&["{model}", "{base}"])), None, true).is_err());
        // Bad ids, duplicates, bad labels.
        assert!(check_old(Some(&[option("-x")]), Some(&args), None, true).is_err());
        assert!(check_old(Some(&[option("a"), option("a")]), Some(&args), None, true).is_err());
        let blank = ModelOption {
            id: "a".into(),
            label: " ".into(),
            ..ModelOption::default()
        };
        assert!(check_old(Some(&[blank]), Some(&args), None, true).is_err());
        // local: {model} required in args or an env value, names valid, placeholders known.
        let mut bad = local();
        bad.ollama.as_mut().unwrap().args = strings(&["--oss"]);
        assert!(check_old(None, None, Some(&bad), true).is_err());
        let env_only = LocalSpecs {
            ollama: Some(LocalLaunch {
                args: Vec::new(),
                env: [("GOOSE_MODEL".to_owned(), "{model}".to_owned())].into(),
                adapter: None,
                note: None,
            }),
            lmstudio: None,
            llamaapp: None,
            strata: None,
            unsloth: None,
            magnitude: None,
        };
        assert_eq!(check_old(None, None, Some(&env_only), true), Ok(()));
        let neither = LocalSpecs {
            ollama: Some(LocalLaunch {
                args: strings(&["--oss"]),
                env: [("OLLAMA_HOST".to_owned(), "{base}".to_owned())].into(),
                adapter: None,
                note: None,
            }),
            lmstudio: None,
            llamaapp: None,
            strata: None,
            unsloth: None,
            magnitude: None,
        };
        assert!(check_old(None, None, Some(&neither), true).is_err());
        let mut bad = local();
        bad.ollama
            .as_mut()
            .unwrap()
            .env
            .insert("BAD-NAME".into(), "x".into());
        assert!(check_old(None, None, Some(&bad), true).is_err());
        let mut bad = local();
        bad.ollama
            .as_mut()
            .unwrap()
            .env
            .insert("URL".into(), "{host}".into());
        assert!(check_old(None, None, Some(&bad), true).is_err());
        let mut bad = local();
        bad.ollama
            .as_mut()
            .unwrap()
            .env
            .insert("X".into(), "a\0b".into());
        assert!(check_old(None, None, Some(&bad), true).is_err());
    }

    /// [`launch`] at the default addresses.
    fn start(spec: ModelSpec<'_>, choice: &StartModel) -> Result<ModelLaunch, ModelError> {
        launch(spec, choice, &LocalAddresses::default())
    }

    fn make_spec<'a>(
        models: &'a [ModelOption],
        args: Option<&'a [String]>,
        local: Option<&'a LocalSpecs>,
    ) -> ModelSpec<'a> {
        ModelSpec {
            program: "Claude Code",
            models,
            model_args: args,
            effort_args: None,
            local,
            remote: None,
        }
    }

    #[test]
    fn a_vendor_model_must_be_offered() {
        let args = strings(&["--model={model}"]);
        let models = [option("opus")];
        let spec = make_spec(&models, Some(&args), None);
        let launch = start(spec, &choice(ModelSource::Provider, "opus")).unwrap();
        assert_eq!(launch.args, strings(&["--model=opus"]));
        assert!(launch.env.is_empty());
        assert!(matches!(
            start(spec, &choice(ModelSource::Provider, "gpt")),
            Err(ModelError::NotOffered { .. })
        ));
        assert_eq!(
            start(spec, &choice(ModelSource::Provider, "-opus")),
            Err(ModelError::InvalidId)
        );
        // Without model_args nothing is offered.
        let bare = make_spec(&models, None, None);
        assert!(bare.offered().is_empty());
        assert!(start(bare, &choice(ModelSource::Provider, "opus")).is_err());
    }

    #[test]
    fn a_local_model_needs_the_local_entry() {
        let local = local();
        let spec = make_spec(&[], None, Some(&local));
        let launch = start(spec, &choice(ModelSource::Ollama, "qwen3:8b")).unwrap();
        assert_eq!(launch.args, strings(&["--model", "qwen3:8b"]));
        assert_eq!(
            launch.env,
            vec![
                ("ANTHROPIC_API_KEY".to_owned(), String::new()),
                (
                    "ANTHROPIC_BASE_URL".to_owned(),
                    "http://127.0.0.1:11434".to_owned()
                ),
            ]
        );
        assert_eq!(
            start(spec, &choice(ModelSource::Lmstudio, "qwen3:8b")),
            Err(ModelError::NoLocal {
                program: "Claude Code".into(),
                server: "LM Studio",
            })
        );
        let none = make_spec(&[], None, None);
        assert!(start(none, &choice(ModelSource::Ollama, "qwen3:8b")).is_err());
    }

    fn addresses(ollama: &str, lmstudio: &str) -> LocalAddresses {
        use crate::local_address::LocalAddress;
        let mut addresses = LocalAddresses::default();
        addresses.set(LocalServer::Ollama, LocalAddress::parse(ollama).ok());
        addresses.set(LocalServer::Lmstudio, LocalAddress::parse(lmstudio).ok());
        addresses
    }

    #[test]
    fn a_local_start_carries_the_address_set_in_settings() {
        let local = LocalSpecs {
            ollama: Some(LocalLaunch {
                args: strings(&["--model", "{model}", "--base={base}/v1"]),
                env: BTreeMap::from([
                    ("ANTHROPIC_BASE_URL".to_owned(), "{base}".to_owned()),
                    ("ANTHROPIC_API_KEY".to_owned(), String::new()),
                ]),
                adapter: None,
                note: None,
            }),
            lmstudio: Some(LocalLaunch {
                args: strings(&["--model", "{model}"]),
                env: BTreeMap::from([("OPENAI_BASE_URL".to_owned(), "{base}/v1".to_owned())]),
                adapter: None,
                note: None,
            }),
            ..LocalSpecs::default()
        };
        let spec = make_spec(&[], None, Some(&local));
        let set = addresses("http://GPU-Box.example:11434/", "https://192.0.2.5:4321");
        let ollama = launch(spec, &choice(ModelSource::Ollama, "qwen3:8b"), &set).unwrap();
        assert_eq!(
            ollama.args,
            strings(&[
                "--model",
                "qwen3:8b",
                "--base=http://gpu-box.example:11434/v1"
            ])
        );
        assert!(ollama.env.contains(&(
            "ANTHROPIC_BASE_URL".to_owned(),
            "http://gpu-box.example:11434".to_owned()
        )));
        let lmstudio = launch(spec, &choice(ModelSource::Lmstudio, "m"), &set).unwrap();
        assert_eq!(
            lmstudio.env,
            vec![(
                "OPENAI_BASE_URL".to_owned(),
                "https://192.0.2.5:4321/v1".to_owned()
            )]
        );
        // A refused value is no address: the default applies.
        let broken = addresses("http://u:p@evil.example:1", "http://host/v1");
        let ollama = launch(spec, &choice(ModelSource::Ollama, "m"), &broken).unwrap();
        assert!(ollama.env.contains(&(
            "ANTHROPIC_BASE_URL".to_owned(),
            "http://127.0.0.1:11434".to_owned()
        )));
        let lmstudio = launch(spec, &choice(ModelSource::Lmstudio, "m"), &broken).unwrap();
        assert_eq!(lmstudio.env[0].1, "http://127.0.0.1:1234/v1");
    }

    #[test]
    fn an_entry_without_the_base_is_only_offered_at_the_default_address() {
        // Codex CLI's `--oss` finds the server on its own, at the default address only.
        let local = LocalSpecs {
            ollama: Some(LocalLaunch {
                args: strings(&["--oss", "--local-provider", "ollama", "-m", "{model}"]),
                env: BTreeMap::new(),
                adapter: None,
                note: None,
            }),
            lmstudio: Some(LocalLaunch {
                args: strings(&["-m", "{model}"]),
                env: BTreeMap::from([("BASE".to_owned(), "{base}".to_owned())]),
                adapter: None,
                note: None,
            }),
            ..LocalSpecs::default()
        };
        assert_eq!(local.default_only(), [LocalServer::Ollama]);
        let spec = make_spec(&[], None, Some(&local));
        assert!(start(spec, &choice(ModelSource::Ollama, "m")).is_ok());
        let set = addresses(
            "http://gpu-box.example:11434",
            "http://gpu-box.example:1234",
        );
        assert_eq!(
            launch(spec, &choice(ModelSource::Ollama, "m"), &set),
            Err(ModelError::DefaultAddressOnly {
                program: "Claude Code".into(),
                server: "Ollama",
            })
        );
        assert!(launch(spec, &choice(ModelSource::Lmstudio, "m"), &set).is_ok());
    }

    #[test]
    fn an_argument_a_launcher_would_interpret_is_refused() {
        // The catalog could hold such an argument; the id itself never can.
        let local = LocalSpecs {
            ollama: None,
            lmstudio: Some(LocalLaunch {
                args: strings(&["--model", "{model}", "a(b)"]),
                env: BTreeMap::new(),
                adapter: None,
                note: None,
            }),
            ..LocalSpecs::default()
        };
        let spec = make_spec(&[], None, Some(&local));
        assert_eq!(
            start(spec, &choice(ModelSource::Lmstudio, "m")),
            Err(ModelError::UnsafeArgument("Claude Code".into()))
        );
    }

    #[test]
    fn an_entry_without_a_key_placeholder_is_keyless() {
        let launch = |env: &[(&str, &str)]| LocalLaunch {
            args: strings(&["--model", "{model}"]),
            env: env
                .iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect(),
            adapter: None,
            note: None,
        };
        let local = LocalSpecs {
            ollama: Some(launch(&[("BASE", "{base}")])),
            lmstudio: Some(launch(&[("TOKEN", "{key:lm}")])),
            llamaapp: Some(launch(&[])),
            strata: None,
            unsloth: Some(launch(&[("TOKEN", "{key}")])),
            magnitude: None,
        };
        // Offered servers in menu order; those that take a key anywhere in `env` are not keyless.
        assert_eq!(
            local.keyless(),
            [LocalServer::Ollama, LocalServer::Llamaapp]
        );
        assert_eq!(
            ModelError::KeyNeeded {
                program: "Codex CLI".into(),
                server: LocalServer::Llamaapp.name(),
            }
            .to_string(),
            "Codex CLI cannot pass a key to Llama (llama.app), which only answers with one"
        );
    }

    #[test]
    fn the_local_refusals_keep_the_text_the_window_reads() {
        // The window recognizes these two texts by regex (src/localServers.ts, `DEFAULT_ONLY` and
        // `NO_LOCAL`) and shows its own notice instead; src/localServers.test.ts holds the same
        // literal texts. A change here needs the same change there.
        assert_eq!(
            ModelError::DefaultAddressOnly {
                program: "Codex CLI".into(),
                server: LocalServer::Lmstudio.name(),
            }
            .to_string(),
            "Codex CLI reaches LM Studio only at its default address, not at the one in Settings"
        );
        assert_eq!(
            ModelError::NoLocal {
                program: "Claude Code".into(),
                server: LocalServer::Ollama.name(),
            }
            .to_string(),
            "Claude Code cannot run against Ollama"
        );
        // The window's regexes name the newer servers as written here.
        assert_eq!(
            ModelError::NoLocal {
                program: "Aider".into(),
                server: LocalServer::Llamaapp.name(),
            }
            .to_string(),
            "Aider cannot run against Llama (llama.app)"
        );
        assert_eq!(
            ModelError::DefaultAddressOnly {
                program: "Codex CLI".into(),
                server: LocalServer::Strata.name(),
            }
            .to_string(),
            "Codex CLI reaches Strata only at its default address, not at the one in Settings"
        );
        // `KEY_REFUSED` in src/localServers.ts reads this text.
        assert_eq!(
            ModelError::KeyRefused(LocalServer::Llamaapp.name()).to_string(),
            "The Llama (llama.app) server refused the stored key"
        );
    }

    #[test]
    fn unsloth_takes_its_key_from_the_keychain_and_never_from_an_argument() {
        assert_eq!(LocalServer::Unsloth.default_base(), "http://127.0.0.1:8888");
        assert_eq!(LocalServer::Unsloth.key_account(), Some("local_unsloth"));
        // Only Unsloth must have a key; the others may.
        assert!(LocalServer::ALL
            .into_iter()
            .all(|server| server.key_required() == (server == LocalServer::Unsloth)));
        assert_eq!(
            serde_json::to_value(LocalServer::Unsloth).unwrap(),
            "unsloth"
        );
        let source = serde_json::from_value::<ModelSource>(serde_json::json!("unsloth")).unwrap();
        assert_eq!(source.server(), Some(LocalServer::Unsloth));
        let entry = |args: &[&str], env: &[(&str, &str)]| LocalSpecs {
            unsloth: Some(LocalLaunch {
                args: strings(args),
                env: env
                    .iter()
                    .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                    .collect(),
                adapter: None,
                note: None,
            }),
            ..LocalSpecs::default()
        };
        // `{key}` is allowed in an env value of Unsloth, never in an argument, and not for a
        // server that only may take one (that one writes `{key:fallback}`).
        let good = entry(
            &["--model", "{model}"],
            &[
                ("ANTHROPIC_AUTH_TOKEN", "{key}"),
                ("ANTHROPIC_BASE_URL", "{base}"),
            ],
        );
        assert_eq!(check_old(None, None, Some(&good), true), Ok(()));
        let in_args = entry(&["--model", "{model}", "--api-key", "{key}"], &[]);
        assert!(check_old(None, None, Some(&in_args), true).is_err());
        let other = LocalSpecs {
            ollama: good.unsloth.clone(),
            ..LocalSpecs::default()
        };
        assert!(check_old(None, None, Some(&other), true).is_err());
        // The launch names the owner of the key and leaves `{key}` for the process start.
        let spec = make_spec(&[], None, Some(&good));
        let started = start(spec, &choice(ModelSource::Unsloth, "m")).unwrap();
        assert_eq!(started.key, Some(KeyOwner::Local(LocalServer::Unsloth)));
        assert_eq!(started.key.map(KeyOwner::account), Some("local_unsloth"));
        assert!(started.args.iter().all(|arg| !arg.contains("{key}")));
        assert!(started
            .env
            .contains(&("ANTHROPIC_AUTH_TOKEN".to_owned(), "{key}".to_owned())));
        // An entry without `{key}` needs no key.
        let keyless = entry(&["--model", "{model}"], &[("ANTHROPIC_BASE_URL", "{base}")]);
        let started = start(
            make_spec(&[], None, Some(&keyless)),
            &choice(ModelSource::Unsloth, "m"),
        )
        .unwrap();
        assert_eq!(started.key, None);
    }

    #[test]
    fn llama_and_strata_have_their_own_defaults_ids_and_launches() {
        assert_eq!(
            LocalServer::Llamaapp.default_base(),
            "http://127.0.0.1:9931"
        );
        assert_eq!(LocalServer::Strata.default_base(), "http://127.0.0.1:8080");
        assert_eq!(LocalServer::ALL.len(), 6);
        // The ids the window and the files use.
        for (server, id) in [
            (LocalServer::Llamaapp, "llamaapp"),
            (LocalServer::Strata, "strata"),
        ] {
            assert_eq!(serde_json::to_value(server).unwrap(), id);
            let source = serde_json::from_value::<ModelSource>(serde_json::json!(id)).unwrap();
            assert_eq!(source.server(), Some(server));
            assert_eq!(source.cloud(), None);
        }
        let local = LocalSpecs {
            llamaapp: Some(LocalLaunch {
                args: strings(&["--model", "{model}"]),
                env: BTreeMap::from([("ANTHROPIC_BASE_URL".to_owned(), "{base}".to_owned())]),
                adapter: None,
                note: None,
            }),
            ..LocalSpecs::default()
        };
        assert_eq!(local.servers(), [LocalServer::Llamaapp]);
        assert_eq!(local.default_only(), []);
        let spec = make_spec(&[], None, Some(&local));
        let mut set = LocalAddresses::default();
        set.set(
            LocalServer::Llamaapp,
            crate::local_address::LocalAddress::parse("http://192.0.2.9:9931").ok(),
        );
        let started = launch(spec, &choice(ModelSource::Llamaapp, "m"), &set).unwrap();
        assert_eq!(
            started.env,
            [(
                "ANTHROPIC_BASE_URL".to_owned(),
                "http://192.0.2.9:9931".to_owned()
            )]
        );
        // A program without an entry for the server is refused by name.
        assert_eq!(
            start(spec, &choice(ModelSource::Strata, "m")),
            Err(ModelError::NoLocal {
                program: "Claude Code".into(),
                server: "Strata",
            })
        );
        // A catalog entry for a server that is not known is an error, a known one parses.
        assert!(toml::from_str::<LocalSpecs>("strata = { args = [\"{model}\"] }").is_ok());
        assert!(toml::from_str::<LocalSpecs>("llama = { args = [\"{model}\"] }").is_err());
    }

    /// Magnitude answers an unknown model name with another model, so its launch names the model
    /// to look up at every process start; no other server's does.
    #[test]
    fn only_a_magnitude_launch_must_find_its_model_in_the_list() {
        assert_eq!(
            LocalServer::Magnitude.default_base(),
            "http://127.0.0.1:10100"
        );
        assert_eq!(
            LocalServer::Magnitude.key_account(),
            Some("local_magnitude")
        );
        let source = serde_json::from_value::<ModelSource>(serde_json::json!("magnitude")).unwrap();
        assert_eq!(source.server(), Some(LocalServer::Magnitude));
        assert_eq!(source.cloud(), None);
        let entry = Some(LocalLaunch {
            args: strings(&["--model", "{model}"]),
            env: BTreeMap::from([("ANTHROPIC_BASE_URL".to_owned(), "{base}".to_owned())]),
            adapter: None,
            note: None,
        });
        let local = LocalSpecs {
            strata: entry.clone(),
            magnitude: entry,
            ..LocalSpecs::default()
        };
        let spec = make_spec(&[], None, Some(&local));
        let id = "hf:unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf";
        let mut set = LocalAddresses::default();
        set.set(
            LocalServer::Magnitude,
            crate::local_address::LocalAddress::parse("http://192.0.2.9:10100").ok(),
        );
        // At the address the launch goes to, not the default one.
        let started = launch(spec, &choice(ModelSource::Magnitude, id), &set).unwrap();
        assert_eq!(
            started.must_list,
            Some(MustList {
                server: LocalServer::Magnitude,
                base: "http://192.0.2.9:10100".into(),
                id: id.into(),
            })
        );
        let strata = launch(spec, &choice(ModelSource::Strata, "m"), &set).unwrap();
        assert_eq!(strata.must_list, None);
        // The window recognizes these two by their wording (cloudModels.ts).
        assert_eq!(
            ModelError::NotListed {
                server: "Magnitude",
                id: "m".into()
            }
            .to_string(),
            "Magnitude no longer lists the model 'm'; pick another model"
        );
        assert_eq!(
            ModelError::NotAnswering("Magnitude").to_string(),
            "Magnitude did not answer, so the chosen model could not be checked"
        );
    }

    #[test]
    fn the_choice_serializes_as_the_window_sends_it() {
        let choice = choice(ModelSource::Lmstudio, "qwen/qwen3-8b");
        let json = serde_json::to_value(&choice).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "source": "lmstudio", "id": "qwen/qwen3-8b" })
        );
        let back: StartModel = serde_json::from_value(json).unwrap();
        assert_eq!(back, choice);
        let picked = with_effort(ModelSource::Provider, "opus", "xhigh");
        assert_eq!(
            serde_json::to_value(&picked).unwrap(),
            serde_json::json!({ "source": "provider", "id": "opus", "effort": "xhigh" })
        );
        // The window reads a model's efforts and default in camelCase.
        let shown = serde_json::to_value(with_efforts("gpt", &["low"], Some("low"))).unwrap();
        assert_eq!(
            shown,
            serde_json::json!({ "id": "gpt", "label": "GPT", "efforts": ["low"], "defaultEffort": "low" })
        );
        assert_eq!(
            serde_json::to_value(option("haiku")).unwrap(),
            serde_json::json!({ "id": "haiku", "label": "HAIKU" })
        );
        assert!(serde_json::from_str::<StartModel>(r#"{"source":"cloud","id":"x"}"#).is_err());
        assert!(
            serde_json::from_str::<StartModel>(r#"{"source":"provider","id":"x","extra":1}"#)
                .is_err()
        );
    }

    fn remote(protocol: Protocol, args: &[&str], env: &[(&str, &str)]) -> RemoteSpecs {
        RemoteSpecs {
            openrouter: Some(RemoteLaunch {
                protocol,
                args: strings(args),
                env: env
                    .iter()
                    .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                    .collect(),
                adapter: None,
                note: None,
            }),
        }
    }

    #[test]
    fn a_program_with_its_own_key_gets_none_from_hangar() {
        let mut specs = remote(Protocol::Openai, &["-m", "{model}"], &[]);
        specs.openrouter.as_mut().unwrap().note = Some(RemoteNote::OwnKey);
        assert_eq!(check_remote_only(&specs), Ok(()));
        assert_eq!(specs.note(), Some(RemoteNote::OwnKey));
        let mut both = remote(Protocol::Openai, &["{model}"], &[("X", "{key}")]);
        assert_eq!(check_remote_only(&both), Ok(()));
        both.openrouter.as_mut().unwrap().note = Some(RemoteNote::OwnKey);
        assert!(check_remote_only(&both).is_err());
    }

    fn check_remote_only(remote: &RemoteSpecs) -> Result<(), &'static str> {
        check(
            ModelFields {
                remote: Some(remote),
                ..ModelFields::default()
            },
            true,
        )
    }

    #[test]
    fn the_key_placeholder_is_only_allowed_in_env_values() {
        let good = remote(
            Protocol::Anthropic,
            &["--model", "{model}"],
            &[
                ("ANTHROPIC_BASE_URL", "{base}"),
                ("ANTHROPIC_AUTH_TOKEN", "{key}"),
            ],
        );
        assert_eq!(check_remote_only(&good), Ok(()));
        // The key in an argument would show in every process list: refused, also inside a value.
        for args in [
            &["--model", "{model}", "--api-key", "{key}"][..],
            &["--model", "{model}", "--api-key={key}"][..],
        ] {
            let bad = remote(Protocol::Openai, args, &[]);
            assert_eq!(
                check_remote_only(&bad),
                Err("remote: the placeholder {key} is only allowed in env values, never in args")
            );
        }
        // Other placeholders, a missing {model}, bad names and NUL are refused as for `local`.
        for bad in [
            remote(Protocol::Openai, &["{model}"], &[("X", "{token}")]),
            remote(Protocol::Openai, &["{model}", "{effort}"], &[]),
            remote(Protocol::Openai, &["--x"], &[("KEY", "{key}")]),
            remote(Protocol::Openai, &["{model}"], &[("BAD-NAME", "{key}")]),
            remote(Protocol::Openai, &["{model}"], &[("X", "a\0b")]),
        ] {
            assert!(check_remote_only(&bad).is_err(), "{bad:?}");
        }
        // `local` entries still know no {key}.
        let local = LocalSpecs {
            ollama: Some(LocalLaunch {
                args: strings(&["{model}"]),
                env: [("KEY".to_owned(), "{key}".to_owned())].into(),
                adapter: None,
                note: None,
            }),
            lmstudio: None,
            llamaapp: None,
            strata: None,
            unsloth: None,
            magnitude: None,
        };
        assert!(check_old(None, None, Some(&local), true).is_err());
    }

    #[test]
    fn a_cloud_model_takes_the_base_of_its_protocol_and_keeps_the_key_placeholder() {
        let specs = remote(
            Protocol::Anthropic,
            &["--model", "{model}"],
            &[
                ("ANTHROPIC_BASE_URL", "{base}"),
                ("ANTHROPIC_AUTH_TOKEN", "{key}"),
                ("ANTHROPIC_API_KEY", ""),
            ],
        );
        let spec = ModelSpec {
            remote: Some(&specs),
            ..make_spec(&[], None, None)
        };
        let launch = start(
            spec,
            &choice(ModelSource::Openrouter, "anthropic/claude-sonnet-4.5"),
        )
        .unwrap();
        assert_eq!(
            launch.args,
            strings(&["--model", "anthropic/claude-sonnet-4.5"])
        );
        assert_eq!(launch.key, Some(KeyOwner::Cloud(CloudProvider::Openrouter)));
        assert_eq!(
            launch.env,
            vec![
                ("ANTHROPIC_API_KEY".to_owned(), String::new()),
                ("ANTHROPIC_AUTH_TOKEN".to_owned(), "{key}".to_owned()),
                (
                    "ANTHROPIC_BASE_URL".to_owned(),
                    "https://openrouter.ai/api".to_owned()
                ),
            ]
        );
        let openai = remote(
            Protocol::Openai,
            &["--model", "{model}"],
            &[("OPENAI_BASE_URL", "{base}")],
        );
        let spec = ModelSpec {
            remote: Some(&openai),
            ..make_spec(&[], None, None)
        };
        let launch = start(spec, &choice(ModelSource::Openrouter, "qwen/qwen3-coder")).unwrap();
        assert_eq!(
            launch.env,
            vec![(
                "OPENAI_BASE_URL".to_owned(),
                "https://openrouter.ai/api/v1".to_owned()
            )]
        );
        // No effort, no entry, no bad id.
        assert!(matches!(
            start(
                spec,
                &with_effort(ModelSource::Openrouter, "qwen/qwen3-coder", "low")
            ),
            Err(ModelError::EffortNotOffered { .. })
        ));
        assert_eq!(
            start(
                make_spec(&[], None, None),
                &choice(ModelSource::Openrouter, "qwen/qwen3-coder")
            ),
            Err(ModelError::NoRemote {
                program: "Claude Code".into(),
                provider: "OpenRouter",
            })
        );
        assert_eq!(
            start(spec, &choice(ModelSource::Openrouter, "a b")),
            Err(ModelError::InvalidId)
        );
        // Local and vendor sources carry no key.
        let local = local();
        let plain = start(
            make_spec(&[], None, Some(&local)),
            &choice(ModelSource::Ollama, "qwen3:8b"),
        )
        .unwrap();
        assert_eq!(plain.key, None);
    }

    #[test]
    fn an_optional_key_is_the_key_or_its_fallback_and_nothing_else() {
        let env = vec![
            ("A".to_owned(), "{key:ollama}".to_owned()),
            ("B".to_owned(), "Bearer {key:}".to_owned()),
            ("C".to_owned(), "{key:x}-{key:y}".to_owned()),
            ("D".to_owned(), "{keyboard} {key".to_owned()),
        ];
        let text = |filled: Vec<(String, zeroize::Zeroizing<String>)>| -> Vec<String> {
            filled.iter().map(|(_, value)| value.to_string()).collect()
        };
        assert_eq!(
            text(fill_key(&env, None)),
            ["ollama", "Bearer ", "x-y", "{keyboard} {key"]
        );
        assert_eq!(
            text(fill_key(&env, Some("K{key:z}"))),
            [
                "K{key:z}",
                "Bearer K{key:z}",
                "K{key:z}-K{key:z}",
                "{keyboard} {key"
            ]
        );
        // Checked: `{key:fallback}` for a server that only may take a key, `{key}` for Unsloth,
        // and never one in the other's place, nor in an argument.
        let entry = |args: &[&str], value: &str| LocalLaunch {
            args: strings(args),
            env: [("T".to_owned(), value.to_owned())].into(),
            adapter: None,
            note: None,
        };
        let ok = |server: LocalServer, launch: LocalLaunch| check_local(&launch, server).is_ok();
        let m = &["--model", "{model}"];
        assert!(ok(LocalServer::Ollama, entry(m, "{key:ollama}")));
        assert!(ok(LocalServer::Lmstudio, entry(m, "{key:}")));
        assert!(ok(
            LocalServer::Llamaapp,
            entry(m, "{key:lm-studio_1.x}/{base}")
        ));
        assert!(!ok(LocalServer::Strata, entry(m, "{key}")));
        assert!(!ok(LocalServer::Strata, entry(m, "{key:a b}")));
        assert!(!ok(LocalServer::Strata, entry(m, "{key:open")));
        assert!(!ok(LocalServer::Strata, entry(m, "{key:{model}}")));
        assert!(!ok(
            LocalServer::Ollama,
            entry(&["--model", "{model}", "{key:x}"], "v")
        ));
        assert!(ok(LocalServer::Unsloth, entry(m, "{key}")));
        assert!(!ok(LocalServer::Unsloth, entry(m, "{key:x}")));
    }

    #[test]
    fn the_key_goes_in_once_and_never_as_the_literal_placeholder() {
        let env = vec![
            ("TOKEN".to_owned(), "{key}".to_owned()),
            ("BEARER".to_owned(), "Bearer {key}".to_owned()),
            ("PLAIN".to_owned(), "x".to_owned()),
        ];
        let filled = fill_key(&env, Some("sk-or-{model}-marker"));
        let plain: Vec<(&str, &str)> = filled
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect();
        assert_eq!(
            plain,
            [
                ("TOKEN", "sk-or-{model}-marker"),
                ("BEARER", "Bearer sk-or-{model}-marker"),
                ("PLAIN", "x"),
            ]
        );
        assert!(filled.iter().all(|(_, value)| !value.contains(KEY)));
    }

    #[test]
    fn a_cloud_model_takes_only_the_shared_efforts_and_only_with_effort_args() {
        let specs = remote(
            Protocol::Anthropic,
            &["--model", "{model}"],
            &[("ANTHROPIC_AUTH_TOKEN", "{key}")],
        );
        let effort_args = strings(&["--effort", "{effort}"]);
        let spec = ModelSpec {
            remote: Some(&specs),
            effort_args: Some(&effort_args),
            ..make_spec(&[], None, None)
        };
        assert_eq!(spec.cloud_efforts(), strings(&["low", "medium", "high"]));
        let started = start(
            spec,
            &with_effort(ModelSource::Openrouter, "qwen/qwen3-max", "high"),
        )
        .unwrap();
        assert_eq!(
            started.args,
            strings(&["--model", "qwen/qwen3-max", "--effort", "high"])
        );
        assert_eq!(
            started.key,
            Some(KeyOwner::Cloud(CloudProvider::Openrouter))
        );
        // Without an effort the program's default stays.
        let plain = start(spec, &choice(ModelSource::Openrouter, "qwen/qwen3-max")).unwrap();
        assert_eq!(plain.args, strings(&["--model", "qwen/qwen3-max"]));
        // Levels beyond the shared three, and any level without effort_args, are refused.
        for effort in ["xhigh", "max", "ultra", "minimal"] {
            assert!(matches!(
                start(spec, &with_effort(ModelSource::Openrouter, "a/b", effort)),
                Err(ModelError::EffortNotOffered { .. })
            ));
        }
        let bare = ModelSpec {
            remote: Some(&specs),
            ..make_spec(&[], None, None)
        };
        assert!(bare.cloud_efforts().is_empty());
        assert!(matches!(
            start(bare, &with_effort(ModelSource::Openrouter, "a/b", "low")),
            Err(ModelError::EffortNotOffered { .. })
        ));
        // effort_args without a remote entry offer no cloud efforts either.
        let local_only = ModelSpec {
            effort_args: Some(&effort_args),
            ..make_spec(&[], None, None)
        };
        assert!(local_only.cloud_efforts().is_empty());
    }

    #[test]
    fn a_stored_cloud_choice_and_the_old_format_load() {
        #[derive(Deserialize)]
        struct Stored {
            #[serde(default, deserialize_with = "lenient_stored")]
            model: Option<StartModel>,
        }
        let read = |json: &str| serde_json::from_str::<Stored>(json).unwrap().model;
        assert_eq!(
            read(r#"{"model":{"source":"openrouter","id":"anthropic/claude-sonnet-4.5"}}"#),
            Some(choice(
                ModelSource::Openrouter,
                "anthropic/claude-sonnet-4.5"
            ))
        );
        // Written before cloud providers and before models at all.
        assert_eq!(
            read(r#"{"model":{"source":"lmstudio","id":"qwen/qwen3-8b"}}"#),
            Some(choice(ModelSource::Lmstudio, "qwen/qwen3-8b"))
        );
        assert_eq!(read("{}"), None);
        // A provider this Hangar does not know costs only the model.
        assert_eq!(
            read(r#"{"model":{"source":"someprovider","id":"x"}}"#),
            None
        );
        assert_eq!(
            serde_json::to_value(choice(ModelSource::Openrouter, "x/y")).unwrap(),
            serde_json::json!({ "source": "openrouter", "id": "x/y" })
        );
    }

    #[test]
    fn provider_accounts_never_meet_a_profile_secret() {
        for provider in CloudProvider::ALL {
            // The messages name the provider, not the keychain entry: CodeQL treats any value
            // called an account as sensitive (alerts 22 and 23), though it is only a fixed name.
            let account = provider.account();
            assert!(!account.contains('/'), "{provider:?}");
            assert!(crate::secrets::is_valid_name(account), "{provider:?}");
            for protocol in [Protocol::Anthropic, Protocol::Openai, Protocol::Origin] {
                assert!(provider.base(protocol).starts_with("https://"));
            }
        }
        assert_eq!(
            CloudProvider::Openrouter.base(Protocol::Anthropic),
            "https://openrouter.ai/api"
        );
        assert_eq!(
            CloudProvider::Openrouter.base(Protocol::Openai),
            "https://openrouter.ai/api/v1"
        );
    }

    #[test]
    fn a_display_label_loses_every_invisible_character() {
        for c in [
            '\u{061C}',
            '\u{2060}',
            '\u{2064}',
            '\u{00AD}',
            '\u{2028}',
            '\u{2029}',
            '\u{E0041}',
            '\u{202E}',
            '\u{200B}',
            '\u{FEFF}',
            '\u{0007}',
        ] {
            assert_eq!(display_label(&format!("a{c}b"), 10), "ab", "{c:?}");
        }
        assert_eq!(display_label("  Llama 3.1 8B  ", 10), "Llama 3.1 ");
        assert_eq!(display_label("Ünï-ço", 10), "Ünï-ço");
    }
}
