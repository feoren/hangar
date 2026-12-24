//! Whether a local LLM server answers and which models it has (ADR 0022): Ollama, LM Studio,
//! Llama (llama.app), Strata and Unsloth at their addresses ([`crate::local_address`]), by default
//! `127.0.0.1:11434`, `127.0.0.1:1234`, `127.0.0.1:9931`, `127.0.0.1:8080` and `127.0.0.1:8888` on
//! this machine, or another computer in the network set in Settings. The servers are probed side
//! by side, so one that accepts a connection and never answers costs one time limit, not five.
//!
//! A server that does not answer may still have its program running ([`Hint::AppOnly`]: "LM
//! Studio runs, but its server is off"); that is read from the process names only, and only for
//! an address on this machine ([`crate::local_apps`]). Unsloth is the one server that needs a key:
//! it is found by its own `/api/liveness` answer, which asks for no key, and its model list is
//! read with the key from the keychain ([`crate::local_keys`]); without one it shows as found
//! with the key missing ([`Hint::KeyMissing`]). The other four take a key only where the person
//! runs them behind one (llama-server's `--api-key`, LM Studio's tokens, a proxy before Ollama,
//! Strata's key): a request goes out without it first, and only an answer of 401 or 403 repeats
//! it with the stored key ([`HttpFetch`]); a refusal that stays is the same three hints.
//!
//! Where a loaded model lies comes only from what its server reports ([`LocalModel::memory`]):
//! Ollama's `/api/ps`, llama.cpp's router with its memory limit on, and Magnitude's command line
//! tool, whose HTTP list says nothing about it ([`Fetch::placements`]). LM Studio, Strata and
//! Unsloth report no complete split (wiki page `local-model-fit`).
//!
//! One thread probes the servers every [`POLL_INTERVAL`] ([`SAVING_INTERVAL`] while the machine
//! runs on battery) and emits [`EVENT`] only when the state changed; `local_llm_status` returns
//! the last state, `local_llm_refresh` probes at once (the window calls it when it gains focus,
//! Settings after a new address). A probe that ran while the address changed is dropped.
//!
//! The requests carry no credentials and no cookies (except a server's own bearer key, sent only
//! to the address it was entered for), use no proxy, follow no redirects (not to
//! another host, not on the same one), have a short time limit and a bounded body. The answers
//! are untrusted input: parsed into a fixed shape, at most [`MAX_MODELS`] models per server, ids
//! that fail [`crate::start_model::valid_id`] dropped. The frontend never talks to the servers
//! itself; the CSP stays as it is.

use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::local_address::LocalAddressBook;
use crate::local_keys::{send_keyed, Keyed, LocalKeys};
use crate::local_start::Installed;
use crate::lock;
use crate::magnitude_cli::Placed;
use crate::model_fit::{self, Fit, FitLevel, Hardware, Memory, Split};
use crate::start_model::{valid_id, LocalServer, ModelError, MustList};

/// Event with the new [`LocalLlmState`], sent only on a change.
pub const EVENT: &str = "local-llm-changed";
/// How often the thread probes on AC power.
pub const POLL_INTERVAL: Duration = Duration::from_secs(10);
/// How often the thread probes while the machine runs on battery.
pub const SAVING_INTERVAL: Duration = Duration::from_secs(30);
/// Time limit of one request, connecting included.
pub const REQUEST_LIMIT: Duration = Duration::from_millis(800);
/// Largest answer read; a longer one counts as no answer.
pub const BODY_LIMIT: usize = 1024 * 1024;
/// Time limit of Unsloth's model list: the server scans its disk catalog for it and can take longer
/// than a plain list.
pub const SLOW_LIMIT: Duration = Duration::from_secs(3);
/// Most models kept per server.
pub const MAX_MODELS: usize = 200;
/// Longest label kept, in characters.
pub const MAX_LABEL_CHARS: usize = 160;
/// The thread checks for [`LocalLlmMonitor::stop`] this often while it sleeps.
const STOP_CHECK: Duration = Duration::from_millis(500);

/// One model of a local server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    pub id: String,
    pub label: String,
    /// In memory right now; `false` when the server cannot tell.
    pub loaded: bool,
    /// The model's size on disk in bytes, as the server reports it; `None` when it does not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// Whether it runs on this computer; unknown without a size or without known hardware.
    pub fit: Fit,
    /// Where the loaded model lies, as the server reports it; `None` when it does not. Never an
    /// estimate: that is [`Fit::split`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory: Option<Memory>,
    /// Magnitude's own download (its file is in Magnitude's store): the menu offers to remove
    /// it. The removal asks Magnitude again ([`crate::magnitude_cli::remove`]).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub removable: bool,
    /// Writes text on the server's own computer: no embedding model and no cloud model behind
    /// Ollama, as far as the server says. Only for a note's answers ([`crate::note_chat`]).
    #[serde(skip)]
    pub chats: bool,
}

impl LocalModel {
    fn new(id: &str, label: String, loaded: bool, size: Option<u64>) -> Self {
        Self {
            id: id.to_owned(),
            label,
            loaded,
            size,
            fit: Fit::default(),
            memory: None,
            removable: false,
            chats: true,
        }
    }
}

/// Why a server that is not running is more than "off".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Hint {
    /// The server's program runs on this computer, but the server does not answer.
    AppOnly,
    /// Found, but it demands a key and none is stored.
    KeyMissing,
    /// Found, but it refused the stored key.
    KeyRejected,
    /// Found with a stored key that was entered for another address: it is not sent.
    KeyAddress,
}

/// One server: whether it answers, and its models.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerState {
    pub running: bool,
    pub models: Vec<LocalModel>,
    /// Settings name another address than the default; programs that reach the server only at
    /// its default ([`crate::start_model::LocalSpecs::default_only`]) are not offered then.
    pub custom: bool,
    /// Set only while the server is not running: what the window says instead of "off".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<Hint>,
    /// The server does not answer and Hangar can start it safely ([`crate::local_start`]).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub startable: bool,
    /// Magnitude only: its command line tool is installed here, so Hangar can download models.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub installs: bool,
    /// The server's app is installed here and Hangar can open it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub app: bool,
    /// A key is stored for the server in the keychain. Never the key itself.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub key_stored: bool,
    /// The server answers only with its key (an answer of 401 or 403 without it): programs whose
    /// catalog entry passes no key ([`crate::start_model::LocalSpecs::keyless`]) cannot run
    /// against it, so the window does not offer them.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub key_needed: bool,
}

/// What the window gets: `{ ollama, lmstudio, llamaapp, strata, unsloth, magnitude }`, each a
/// [`ServerState`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLlmState {
    pub ollama: ServerState,
    pub lmstudio: ServerState,
    pub llamaapp: ServerState,
    pub strata: ServerState,
    pub unsloth: ServerState,
    pub magnitude: ServerState,
}

impl LocalLlmState {
    pub fn server(&self, server: LocalServer) -> &ServerState {
        match server {
            LocalServer::Ollama => &self.ollama,
            LocalServer::Lmstudio => &self.lmstudio,
            LocalServer::Llamaapp => &self.llamaapp,
            LocalServer::Strata => &self.strata,
            LocalServer::Unsloth => &self.unsloth,
            LocalServer::Magnitude => &self.magnitude,
        }
    }

    fn server_mut(&mut self, server: LocalServer) -> &mut ServerState {
        match server {
            LocalServer::Ollama => &mut self.ollama,
            LocalServer::Lmstudio => &mut self.lmstudio,
            LocalServer::Llamaapp => &mut self.llamaapp,
            LocalServer::Strata => &mut self.strata,
            LocalServer::Unsloth => &mut self.unsloth,
            LocalServer::Magnitude => &mut self.magnitude,
        }
    }
}

/// The answer to one GET.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fetched {
    /// A complete answer within [`BODY_LIMIT`].
    Answer { status: u16, body: Vec<u8> },
    /// An answer longer than [`BODY_LIMIT`].
    TooLarge,
    /// Nothing listens, or no answer within [`REQUEST_LIMIT`].
    Unreachable,
}

impl Fetched {
    /// The body of a successful answer.
    fn ok_body(&self) -> Option<&[u8]> {
        match self {
            Self::Answer { status, body } if (200..300).contains(status) => Some(body),
            _ => None,
        }
    }

    fn answered(&self) -> bool {
        !matches!(self, Self::Unreachable)
    }
}

/// How the probe reaches a server; the app's goes over HTTP ([`HttpFetch`]), tests answer from
/// fixtures.
pub trait Fetch: Send + Sync {
    /// GET of `path` (starting with `/`) on the server's base URL.
    fn get(&self, server: LocalServer, path: &str) -> Fetched;

    /// Whether the server is set to another address than its default.
    fn custom(&self, _server: LocalServer) -> bool {
        false
    }

    /// Whether the server's address is on this machine, so that a program of its name running
    /// here says something about it.
    fn is_local(&self, _server: LocalServer) -> bool {
        true
    }

    /// Whether a key is stored for the server; the probe sends it only where the server demands
    /// it.
    fn key_stored(&self, _server: LocalServer) -> bool {
        false
    }

    /// Whether the stored key was entered for the address the server has now; a key that was not
    /// is never sent. The real [`HttpFetch`] checks this per request, against the very address
    /// the request goes to; this is for the state shown.
    fn key_bound(&self, _server: LocalServer) -> bool {
        true
    }

    /// Whether the server answers only with its key at the address it has now.
    fn key_needed(&self, _server: LocalServer) -> bool {
        false
    }

    /// Asks again with the key where a server refused it before ([`HttpFetch`] remembers a
    /// refusal per address). Never part of a refresh (the window refreshes at every focus, which
    /// would hand the key to a service that refused it again and again): only a new key, a
    /// deleted one or a new address ask for it.
    fn forget_refusals(&self) {}

    /// The names of the running processes ([`crate::local_apps::running_names`]); empty when
    /// unknown.
    fn process_names(&self) -> Vec<String> {
        Vec::new()
    }

    /// Whether the server's command line tool is installed here ([`crate::magnitude_cli`]).
    fn has_tool(&self, _server: LocalServer) -> bool {
        false
    }

    /// Whether the model's file lies in Magnitude's own store.
    fn downloaded(&self, _model: &str) -> bool {
        false
    }

    /// What Magnitude's tool says about the models `ids`: size, whether it is loaded, and where it
    /// lies. Empty when unknown.
    fn placements(&self, _ids: HashSet<String>) -> HashMap<String, Placed> {
        HashMap::new()
    }

    /// Whether [`Self::placements`] has something new since the last call: the thread then probes
    /// at once instead of at its next round.
    fn take_news(&self) -> bool {
        false
    }

    /// What Hangar can start and open here ([`crate::local_start`]); asked once per probe.
    fn installed(&self) -> Installed {
        Installed::default()
    }

    /// Changes with every new address; a probe that saw it change is dropped.
    fn generation(&self) -> u64 {
        0
    }

    /// The memory of this computer, for the traffic light of each model; `None`: unknown, and
    /// every light stays grey.
    fn hardware(&self) -> Option<Hardware> {
        None
    }
}

/// A label for display, at most [`MAX_LABEL_CHARS`] ([`crate::start_model::display_label`]): a
/// server in the network is no more trusted than a cloud provider's list.
fn clean_label(text: &str) -> String {
    crate::start_model::display_label(text, MAX_LABEL_CHARS)
}

/// The array `key` of a JSON object.
fn array<'a>(body: &'a [u8], key: &str, keep: &'a mut Option<Value>) -> Option<&'a Vec<Value>> {
    *keep = Some(serde_json::from_slice(body).ok()?);
    keep.as_ref()?.get(key)?.as_array()
}

/// A size in bytes from a JSON number; 0, negative, fractional and impossibly large values are no
/// size.
fn size_of(value: Option<&Value>) -> Option<u64> {
    model_fit::bytes_of(value?).filter(|size| *size > 0)
}

/// Models from entries in order: valid ids only, each once, at most [`MAX_MODELS`].
fn collect(entries: impl Iterator<Item = LocalModel>) -> Vec<LocalModel> {
    let mut seen = HashSet::new();
    entries
        .filter(|model| valid_id(&model.id) && seen.insert(model.id.clone()))
        .take(MAX_MODELS)
        .collect()
}

/// Ollama `GET /api/tags`: `{ "models": [{ "name": "qwen3:8b", ... }] }`. `None` when the body
/// is not that shape: then it is no Ollama answering.
pub fn parse_ollama_tags(body: &[u8]) -> Option<Vec<LocalModel>> {
    let mut keep = None;
    let models = array(body, "models", &mut keep)?;
    Some(collect(models.iter().filter_map(|entry| {
        let name = entry.get("name")?.as_str()?;
        Some(LocalModel {
            chats: !runs_elsewhere(entry) && completes(entry),
            ..LocalModel::new(
                name,
                clean_label(name),
                false,
                size_of(entry.get("size")).filter(|_| !runs_elsewhere(entry)),
            )
        })
    })))
}

/// `capabilities` names `completion`; an Ollama that lists none may mean any model.
fn completes(entry: &Value) -> bool {
    entry
        .get("capabilities")
        .and_then(Value::as_array)
        .is_none_or(|all| all.iter().any(|one| one.as_str() == Some("completion")))
}

/// A cloud model of Ollama (`remote_model`, `remote_host`): it runs on another computer, and its
/// `size` is only that of the small entry pointing there.
fn runs_elsewhere(entry: &Value) -> bool {
    ["remote_host", "remote_model"].iter().any(|key| {
        entry
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|text| !text.is_empty())
    })
}

/// What an entry of `/api/ps` says about its memory: `size` is all of it, `size_vram` the part on
/// the graphics card, the rest is RAM (measured, wiki page `memory-split-measurement`). Ollama
/// never reads from the disk while it runs a model.
fn ollama_memory(entry: &Value) -> Option<Memory> {
    if runs_elsewhere(entry) {
        return None;
    }
    let size = size_of(entry.get("size"))?;
    let vram = model_fit::bytes_of(entry.get("size_vram")?)?;
    Some(Memory {
        split: Split {
            vram,
            ram: size.checked_sub(vram)?,
            disk: 0,
        },
        context: size_of(entry.get("context_length")),
    })
}

/// Ollama `GET /api/ps`: the models in memory by name, each with where it lies.
pub fn parse_ollama_ps(body: &[u8]) -> HashMap<String, Option<Memory>> {
    let mut keep = None;
    let Some(models) = array(body, "models", &mut keep) else {
        return HashMap::new();
    };
    models
        .iter()
        .take(MAX_MODELS)
        .filter_map(|entry| {
            let name = entry.get("name").or_else(|| entry.get("model"))?.as_str()?;
            Some((name.to_owned(), ollama_memory(entry)))
        })
        .collect()
}

/// LM Studio `GET /api/v1/models`: `{ "models": [{ "type": "llm", "key": ..., "display_name":
/// ..., "loaded_instances": [...] }] }`. Only language models; embedding models cannot chat.
pub fn parse_lmstudio(body: &[u8]) -> Option<Vec<LocalModel>> {
    let mut keep = None;
    let models = array(body, "models", &mut keep)?;
    Some(collect(models.iter().filter_map(|entry| {
        if entry.get("type")?.as_str()? != "llm" {
            return None;
        }
        let key = entry.get("key")?.as_str()?;
        let label = entry
            .get("display_name")
            .and_then(Value::as_str)
            .map(clean_label)
            .filter(|label| !label.is_empty())
            .unwrap_or_else(|| clean_label(key));
        let loaded = entry
            .get("loaded_instances")
            .and_then(Value::as_array)
            .is_some_and(|instances| !instances.is_empty());
        Some(LocalModel::new(
            key,
            label,
            loaded,
            size_of(entry.get("size_bytes")),
        ))
    })))
}

/// The size llama.cpp's server puts in its OpenAI list entries (`"meta": { "size": ... }`, bytes)
/// [UNVERIFIED against llama.app and Strata]; plain OpenAI servers have none.
fn meta_size(entry: &Value) -> Option<u64> {
    size_of(entry.get("meta")?.get("size"))
}

/// The OpenAI-compatible `GET /v1/models` of older LM Studio servers: `{ "data": [{ "id": ...
/// }] }`. Whether a model is loaded is unknown there.
pub fn parse_openai_models(body: &[u8]) -> Option<Vec<LocalModel>> {
    let mut keep = None;
    let models = array(body, "data", &mut keep)?;
    Some(collect(models.iter().filter_map(|entry| {
        let id = entry.get("id")?.as_str()?;
        Some(LocalModel::new(
            id,
            clean_label(id),
            false,
            meta_size(entry),
        ))
    })))
}

/// The memory a loaded model of llama.cpp's router has allocated: `"memory": { "effective": {
/// "n_ctx": ..., "devices": [{ "kind": "device" | "host", "model", "context", "compute" }] } }`.
/// The router reports it only when it runs with `--models-memory-margin`
/// (`tools/server/README.md`, read 2026-12-22) [UNVERIFIED against llama.app].
fn llamaapp_memory(entry: &Value) -> Option<Memory> {
    let effective = entry.get("memory")?.get("effective")?;
    let mut split = Split::default();
    let devices = effective.get("devices")?.as_array()?;
    for device in devices {
        let place = match device.get("kind")?.as_str()? {
            "device" => &mut split.vram,
            "host" => &mut split.ram,
            _ => return None,
        };
        for part in ["model", "context", "compute"] {
            *place = place.checked_add(model_fit::bytes_of(device.get(part)?)?)?;
        }
    }
    (split.total()? > 0).then_some(Memory {
        split,
        context: size_of(entry.get("context_length")).or_else(|| size_of(effective.get("n_ctx"))),
    })
}

/// Llama (llama.app) `GET /v1/models` (OpenAI-compatible, served by its llama.cpp server): `{
/// "data": [{ "id": ... }] }`. A server in router mode adds `"status": { "value": "loaded" }` per
/// model [UNVERIFIED against llama.app]; without it, whether a model is loaded is unknown.
pub fn parse_llamaapp_models(body: &[u8]) -> Option<Vec<LocalModel>> {
    let mut keep = None;
    let models = array(body, "data", &mut keep)?;
    Some(collect(models.iter().filter_map(|entry| {
        let id = entry.get("id")?.as_str()?;
        let loaded = entry
            .get("status")
            .and_then(|status| status.get("value"))
            .and_then(Value::as_str)
            == Some("loaded");
        Some(LocalModel {
            memory: loaded.then(|| llamaapp_memory(entry)).flatten(),
            ..LocalModel::new(id, clean_label(id), loaded, meta_size(entry))
        })
    })))
}

/// The server answered 401 or 403: it wants a key.
fn refused(fetched: &Fetched) -> bool {
    matches!(
        fetched,
        Fetched::Answer {
            status: 401 | 403,
            ..
        }
    )
}

/// A server that wants a key and does not get a working one: not running, since no program
/// could start against it, with the reason the person can act on.
fn needs_key(fetch: &dyn Fetch, server: LocalServer) -> ServerState {
    let key_stored = fetch.key_stored(server);
    let hint = if !key_stored {
        Hint::KeyMissing
    } else if !fetch.key_bound(server) {
        Hint::KeyAddress
    } else {
        Hint::KeyRejected
    };
    ServerState {
        key_stored,
        hint: Some(hint),
        ..ServerState::default()
    }
}

/// Ollama: running when `/api/tags` answers with its JSON; `loaded` from `/api/ps`. Ollama has
/// no key of its own; one in front of it (a proxy) answers 401 or 403 ([`needs_key`]).
pub fn probe_ollama(fetch: &dyn Fetch) -> ServerState {
    let tags = fetch.get(LocalServer::Ollama, "/api/tags");
    if refused(&tags) {
        return needs_key(fetch, LocalServer::Ollama);
    }
    let Some(mut models) = tags.ok_body().and_then(parse_ollama_tags) else {
        return ServerState::default();
    };
    if !models.is_empty() {
        let loaded = fetch
            .get(LocalServer::Ollama, "/api/ps")
            .ok_body()
            .map(parse_ollama_ps)
            .unwrap_or_default();
        for model in &mut models {
            let found = loaded.get(&model.id);
            model.loaded = found.is_some();
            // A cloud model, known by its missing size, lies nowhere here, whatever `/api/ps` says.
            model.memory = found.copied().flatten().filter(|_| model.size.is_some());
        }
    }
    ServerState {
        running: true,
        models,
        ..ServerState::default()
    }
}

/// LM Studio: `/api/v1/models`, falling back to `/v1/models` when the server answers but not
/// with the newer endpoint's shape (an older server). Nothing listening: no second request.
pub fn probe_lmstudio(fetch: &dyn Fetch) -> ServerState {
    let current = fetch.get(LocalServer::Lmstudio, "/api/v1/models");
    if refused(&current) {
        return needs_key(fetch, LocalServer::Lmstudio);
    }
    if let Some(models) = current.ok_body().and_then(parse_lmstudio) {
        return ServerState {
            running: true,
            models,
            ..ServerState::default()
        };
    }
    if !current.answered() {
        return ServerState::default();
    }
    let older = fetch.get(LocalServer::Lmstudio, "/v1/models");
    if refused(&older) {
        return needs_key(fetch, LocalServer::Lmstudio);
    }
    match older.ok_body().and_then(parse_openai_models) {
        Some(models) => ServerState {
            running: true,
            models,
            ..ServerState::default()
        },
        None => ServerState::default(),
    }
}

/// Llama (llama.app): running when `/v1/models` answers with the OpenAI list. The server's own
/// `/health` is not asked: it says nothing about the models, and it is public even with an
/// `--api-key`, which makes `/v1/models` answer 401 ([`needs_key`]).
pub fn probe_llamaapp(fetch: &dyn Fetch) -> ServerState {
    let list = fetch.get(LocalServer::Llamaapp, "/v1/models");
    if refused(&list) {
        return needs_key(fetch, LocalServer::Llamaapp);
    }
    match list.ok_body().and_then(parse_llamaapp_models) {
        Some(models) => ServerState {
            running: true,
            models,
            ..ServerState::default()
        },
        None => ServerState::default(),
    }
}

/// The line Strata's Prometheus text starts its own metrics with (`strata:live_tok_s`, ...).
const STRATA_METRIC_PREFIX: &str = "strata:";

/// Whether a `/metrics?format=prometheus` body is Strata's: some line starts with
/// [`STRATA_METRIC_PREFIX`] (its own values; the vLLM and llama-server names it also serves are
/// no proof, other servers use them too). Port 8080 is a common one, so a service that merely
/// answers there must not count.
pub fn is_strata_metrics(body: &[u8]) -> bool {
    String::from_utf8_lossy(body).lines().any(|line| {
        line.trim_start()
            .strip_prefix(STRATA_METRIC_PREFIX)
            .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_lowercase()))
    })
}

/// Strata: running only when `/metrics?format=prometheus` carries a `strata:` metric of its own;
/// the models are the OpenAI list of `/v1/models` (the one model the server serves). Anything
/// else answering on the port is no Strata, and no second request is made for it. A server with an
/// API key refuses the key-less request, also the metrics: with a key stored the request is
/// repeated with it. A 403 without a stored key proves nothing (port 8080 is a common one, and
/// plenty of services answer it so), so it is no hint; only with a key stored, which says the
/// person means a Strata here, the refusal is shown ([`needs_key`]). `/v1/models` refused after
/// the metrics were accepted (public metrics) is the hint in any case.
pub fn probe_strata(fetch: &dyn Fetch) -> ServerState {
    let proof = fetch.get(LocalServer::Strata, "/metrics?format=prometheus");
    if refused(&proof) {
        return if fetch.key_stored(LocalServer::Strata) {
            needs_key(fetch, LocalServer::Strata)
        } else {
            ServerState::default()
        };
    }
    if !proof.ok_body().is_some_and(is_strata_metrics) {
        return ServerState::default();
    }
    let list = fetch.get(LocalServer::Strata, "/v1/models");
    if refused(&list) {
        return needs_key(fetch, LocalServer::Strata);
    }
    let models = list
        .ok_body()
        .and_then(parse_openai_models)
        .unwrap_or_default();
    ServerState {
        running: true,
        models,
        ..ServerState::default()
    }
}

/// What Unsloth's backend answers at `GET /api/liveness`, which asks for no key: `{ "service":
/// "Unsloth UI Backend", ... }` (`studio/backend/main.py` in github.com/unslothai/unsloth, read
/// 2026-12-08). Port 8888 is also Jupyter's and 8000 is common, so only this answer counts.
pub const UNSLOTH_SERVICE: &str = "Unsloth UI Backend";

/// Whether an `/api/liveness` body is Unsloth's.
pub fn is_unsloth_liveness(body: &[u8]) -> bool {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|value| {
            value
                .get("service")?
                .as_str()
                .map(|name| name == UNSLOTH_SERVICE)
        })
        .unwrap_or(false)
}

/// Unsloth `GET /v1/models`: `{ "object": "list", "data": [{ "id": ..., "loaded": bool,
/// "display_name"?: ..., "task"?: ... }] }`. Only chat models (an entry with a `task` is an audio,
/// image or video model); no size, the server reports none, so the traffic light stays grey.
pub fn parse_unsloth_models(body: &[u8]) -> Option<Vec<LocalModel>> {
    let mut keep = None;
    let models = array(body, "data", &mut keep)?;
    Some(collect(models.iter().filter_map(|entry| {
        if entry.get("task").is_some_and(|task| !task.is_null()) {
            return None;
        }
        let id = entry.get("id")?.as_str()?;
        let label = entry
            .get("display_name")
            .and_then(Value::as_str)
            .map(clean_label)
            .filter(|label| !label.is_empty())
            .unwrap_or_else(|| clean_label(id));
        let loaded = entry.get("loaded").and_then(Value::as_bool) == Some(true);
        Some(LocalModel::new(id, label, loaded, None))
    })))
}

/// Unsloth: found only by its own `/api/liveness` ([`is_unsloth_liveness`]), which needs no key.
/// Found without a stored key: [`Hint::KeyMissing`], not running, since no program could start
/// against it. With a key, `/v1/models` lists the models; a refused key is [`Hint::KeyRejected`].
/// A list that is slow or unreadable leaves the server running with no models.
pub fn probe_unsloth(fetch: &dyn Fetch) -> ServerState {
    let key_stored = fetch.key_stored(LocalServer::Unsloth);
    let off = ServerState {
        key_stored,
        ..ServerState::default()
    };
    let proof = fetch.get(LocalServer::Unsloth, "/api/liveness");
    if !proof.ok_body().is_some_and(is_unsloth_liveness) {
        return off;
    }
    if !key_stored {
        return ServerState {
            hint: Some(Hint::KeyMissing),
            ..off
        };
    }
    // The key was entered for another address (the server's address changed since): not sent.
    if !fetch.key_bound(LocalServer::Unsloth) {
        return ServerState {
            hint: Some(Hint::KeyAddress),
            ..off
        };
    }
    let list = fetch.get(LocalServer::Unsloth, "/v1/models");
    if refused(&list) {
        return ServerState {
            hint: Some(Hint::KeyRejected),
            ..off
        };
    }
    ServerState {
        running: true,
        models: list
            .ok_body()
            .and_then(parse_unsloth_models)
            .unwrap_or_default(),
        ..off
    }
}

/// The `service` of Magnitude's `GET /health`, which asks for no key: measured on this computer
/// with 0.3.48, for other computers read from its source (`packages/acn/src/server.ts`). Its
/// unknown paths answer 200 with a web page, so only this counts.
pub const MAGNITUDE_SERVICE: &str = "magnitude-acn";
const MAGNITUDE_HEALTH_PATH: &str = "/health";

/// Whether a `/health` body is Magnitude's.
pub fn is_magnitude_health(body: &[u8]) -> bool {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|value| Some(value.get("service")?.as_str()? == MAGNITUDE_SERVICE))
        .unwrap_or(false)
}

/// Magnitude `GET /inference/v1/models`: `{ "object": "list", "data": [{ "id": "hf:...", "name":
/// ..., "supported_parameters": [...] }] }`. The list says neither a size nor what is loaded.
/// Models that take no tools are left out: no agent can work with them. `None` for another shape.
pub fn parse_magnitude_models(body: &[u8]) -> Option<Vec<LocalModel>> {
    let mut keep = None;
    let models = array(body, "data", &mut keep)?;
    Some(collect(models.iter().filter_map(|entry| {
        let takes_no_tools = entry
            .get("supported_parameters")
            .and_then(Value::as_array)
            .is_some_and(|parameters| !parameters.iter().any(|name| name == "tools"));
        if takes_no_tools {
            return None;
        }
        let id = entry.get("id")?.as_str()?;
        let label = entry
            .get("name")
            .and_then(Value::as_str)
            .map(clean_label)
            .filter(|label| !label.is_empty())
            .unwrap_or_else(|| clean_label(id));
        Some(LocalModel::new(id, label, false, None))
    })))
}

/// Magnitude: found only by its own `/health` ([`is_magnitude_health`]); a server that is still
/// starting answers 503 there and counts as not running. The models are
/// `/inference/v1/models`, which other computers may read only with the network access key.
pub fn probe_magnitude(fetch: &dyn Fetch) -> ServerState {
    let proof = fetch.get(LocalServer::Magnitude, MAGNITUDE_HEALTH_PATH);
    if !proof.ok_body().is_some_and(is_magnitude_health) {
        return ServerState::default();
    }
    let list = fetch.get(LocalServer::Magnitude, "/inference/v1/models");
    if refused(&list) {
        return needs_key(fetch, LocalServer::Magnitude);
    }
    match list.ok_body().and_then(parse_magnitude_models) {
        Some(models) => ServerState {
            running: true,
            models,
            ..ServerState::default()
        },
        None => ServerState::default(),
    }
}

/// Time limit of each request of [`check_listed`]: a start may wait longer than a probe, above all
/// while the server loads or runs a model.
pub const CHECK_LIMIT: Duration = Duration::from_secs(5);

/// Asks the Magnitude server at `base`, right now, whether it still lists `id`: it answers an
/// unknown name with another model instead of refusing it. `key`: the stored key, only when it may
/// go to `base`; it is sent only after a refusal. Blocks the calling thread, which must not be an
/// async task.
pub fn check_listed(must: &MustList, key: Option<&str>) -> Result<(), ModelError> {
    let silent = || ModelError::NotAnswering(must.server.name());
    crate::updates::ensure_crypto_provider();
    let client = reqwest::Client::builder()
        .user_agent(format!("Hangar/{}", env!("CARGO_PKG_VERSION")))
        .timeout(CHECK_LIMIT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|_| silent())?;
    let base = &must.base;
    let health = tauri::async_runtime::block_on(get_bounded(
        &client,
        &format!("{base}{MAGNITUDE_HEALTH_PATH}"),
        BODY_LIMIT,
    ));
    if !health.ok_body().is_some_and(is_magnitude_health) {
        return Err(silent());
    }
    let url = format!("{base}/inference/v1/models");
    let list = tauri::async_runtime::block_on(async {
        match send_keyed(|| client.get(&url), key).await {
            Keyed::Response(response) if response.status().is_success() => {
                Ok(response_json(response).await)
            }
            // It runs, but wants a key or another one: starting it again would not help.
            Keyed::Refused => Err(ModelError::KeyRefused(must.server.name())),
            _ => Ok(None),
        }
    })?;
    let models = list
        .as_deref()
        .and_then(parse_magnitude_models)
        .ok_or_else(silent)?;
    if models.iter().any(|model| model.id == must.id) {
        Ok(())
    } else {
        Err(ModelError::NotListed {
            server: must.server.name(),
            id: must.id.clone(),
        })
    }
}

/// The body of an answer, at most [`BODY_LIMIT`].
async fn response_json(mut response: reqwest::Response) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > BODY_LIMIT {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

/// The servers, side by side (one that accepts a connection and never answers must not hold up the
/// others), each marked with whether its address is the default; then the hint for a server that
/// does not answer while its program runs here.
pub fn probe(fetch: &dyn Fetch) -> LocalLlmState {
    let mut state = thread::scope(|scope| {
        let ollama = scope.spawn(|| probe_ollama(fetch));
        let lmstudio = scope.spawn(|| probe_lmstudio(fetch));
        let llamaapp = scope.spawn(|| probe_llamaapp(fetch));
        let strata = scope.spawn(|| probe_strata(fetch));
        let unsloth = scope.spawn(|| probe_unsloth(fetch));
        let magnitude = scope.spawn(|| probe_magnitude(fetch));
        // A probe that panicked counts as a server that does not answer.
        LocalLlmState {
            ollama: ollama.join().unwrap_or_default(),
            lmstudio: lmstudio.join().unwrap_or_default(),
            llamaapp: llamaapp.join().unwrap_or_default(),
            strata: strata.join().unwrap_or_default(),
            unsloth: unsloth.join().unwrap_or_default(),
            magnitude: magnitude.join().unwrap_or_default(),
        }
    });
    for server in LocalServer::ALL {
        let found = state.server_mut(server);
        found.custom = fetch.custom(server);
        found.key_stored = fetch.key_stored(server);
        found.key_needed = found.running && fetch.key_needed(server);
    }
    mark_apps(&mut state, fetch);
    mark_magnitude(&mut state.magnitude, fetch);
    mark_offers(&mut state, fetch);
    rate_models(&mut state, fetch.hardware(), |server| {
        fetch.is_local(server)
    });
    state
}

/// Sets [`Hint::AppOnly`] on every server that does not answer, has no hint yet and whose program
/// runs on this machine. The process list is read once, and only when a server could use it.
fn mark_apps(state: &mut LocalLlmState, fetch: &dyn Fetch) {
    let asked: Vec<LocalServer> = LocalServer::ALL
        .into_iter()
        .filter(|server| {
            let found = state.server(*server);
            !found.running && found.hint.is_none() && fetch.is_local(*server)
        })
        .collect();
    if asked.is_empty() {
        return;
    }
    let names = fetch.process_names();
    for server in asked {
        if crate::local_apps::is_running(server, &names) {
            let found = state.server_mut(server);
            found.hint = Some(Hint::AppOnly);
        }
    }
}

/// What Hangar can do with a running Magnitude on this computer when its tool is installed:
/// download, remove the models that lie in its own store, and tell how large each model is,
/// whether it is loaded and where it lies.
fn mark_magnitude(state: &mut ServerState, fetch: &dyn Fetch) {
    if !state.running || state.custom || !fetch.has_tool(LocalServer::Magnitude) {
        return;
    }
    state.installs = true;
    if state.models.is_empty() {
        return;
    }
    let ids = state.models.iter().map(|model| model.id.clone()).collect();
    let mut placed = fetch.placements(ids);
    for model in &mut state.models {
        model.removable = fetch.downloaded(&model.id);
        if let Some(found) = placed.remove(&model.id) {
            model.size = found.size;
            model.loaded = found.loaded;
            model.fit = found.fit;
            model.memory = found.memory;
        }
    }
}

/// What the window may offer for each server: to start one that does not answer, to open its
/// app. A start is offered only for the default address, since nothing here can make a server
/// listen elsewhere; LM Studio's own command serves wherever LM Studio is set to, on this
/// computer. A server that answers but wants a key needs no start.
fn mark_offers(state: &mut LocalLlmState, fetch: &dyn Fetch) {
    let installed = fetch.installed();
    for server in LocalServer::ALL {
        let local = fetch.is_local(server);
        let custom = fetch.custom(server);
        let found = state.server_mut(server);
        found.app = local && installed.app.contains(&server);
        let beside_app = found.hint == Some(Hint::AppOnly);
        let answers = found.running || !(found.hint.is_none() || beside_app);
        let here = if server == LocalServer::Lmstudio {
            local
        } else {
            local && !custom
        };
        found.startable = !answers
            && here
            && installed.start.contains(&server)
            && (!beside_app || crate::local_start::starts_beside_its_app(server));
    }
}

/// Whether the server fills the graphics card first and puts the rest of a model into RAM, so that
/// the estimate of [`crate::model_fit::assess`] describes it. Strata keeps a cache of the experts
/// used most on the card, the others in RAM or, where that is short, in the model file; Magnitude
/// streams as well and gives its own figures. Sources: wiki page `local-model-fit`.
fn fills_vram_first(server: LocalServer) -> bool {
    match server {
        LocalServer::Ollama
        | LocalServer::Lmstudio
        | LocalServer::Llamaapp
        | LocalServer::Unsloth => true,
        LocalServer::Strata | LocalServer::Magnitude => false,
    }
}

/// Sets every model's traffic light for `hardware` ([`crate::model_fit::assess`]); a light the
/// server gave itself stays, and Magnitude's models have only that. The expected split is about
/// this computer, so it is left out for a server on another one (`local`) and for one that places
/// a model otherwise.
pub fn rate_models(
    state: &mut LocalLlmState,
    hardware: Option<Hardware>,
    local: impl Fn(LocalServer) -> bool,
) {
    let unified = hardware.is_some_and(|hardware| hardware.unified);
    for server in LocalServer::ALL {
        let here = local(server);
        for model in &mut state.server_mut(server).models {
            // Magnitude's own verdict or none: it streams, so the estimate would be wrong.
            if server != LocalServer::Magnitude && model.fit.level == FitLevel::Unknown {
                model.fit = model_fit::assess(hardware, model.size);
                if !here || !fills_vram_first(server) {
                    model.fit.split = None;
                }
            }
            if let Some(memory) = model.memory.as_mut().filter(|_| here && unified) {
                memory.split = memory.split.unified();
            }
        }
    }
}

/// The app's [`Fetch`]: reqwest at the servers' addresses ([`LocalAddressBook`], read at every
/// request), no proxy, no redirects, no credentials but a server's own key,
/// [`REQUEST_LIMIT`], [`BODY_LIMIT`]. The whole request is bounded, connecting and reading the
/// answer: a port that accepts and never answers ends as [`Fetched::Unreachable`]. Blocks the
/// calling thread, which must not be an async task.
pub struct HttpFetch {
    client: Option<reqwest::Client>,
    addresses: Arc<LocalAddressBook>,
    keys: Option<Arc<LocalKeys>>,
    placements: crate::magnitude_cli::Placements,
}

impl Default for HttpFetch {
    fn default() -> Self {
        Self::new(Arc::default(), None)
    }
}

impl HttpFetch {
    /// `keys`: the stored keys of the servers; `None` sends none.
    pub fn new(addresses: Arc<LocalAddressBook>, keys: Option<Arc<LocalKeys>>) -> Self {
        crate::updates::ensure_crypto_provider();
        let client = reqwest::Client::builder()
            .user_agent(format!("Hangar/{}", env!("CARGO_PKG_VERSION")))
            .timeout(REQUEST_LIMIT)
            .connect_timeout(REQUEST_LIMIT)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .ok();
        Self {
            client,
            addresses,
            keys,
            placements: crate::magnitude_cli::Placements::default(),
        }
    }
}

impl HttpFetch {
    /// One GET. `with_key`: the server's stored key goes along as a bearer token, if it is bound
    /// to the address this request goes to; without a usable key the request goes out plain.
    fn request(&self, server: LocalServer, path: &str, with_key: bool) -> Fetched {
        let Some(client) = &self.client else {
            return Fetched::Unreachable;
        };
        // One snapshot for the address and for the key's binding: the key goes only to the very
        // address it was entered for, even if the address changes while this request is made.
        let addresses = self.addresses.current();
        let base = addresses.base(server);
        let url = format!("{base}{path}");
        let mut request = client.get(&url);
        if with_key {
            let key = addresses
                .key_bound(server, base)
                .then(|| self.keys.as_ref().and_then(|keys| keys.get(server)))
                .flatten();
            if let Some(key) = key {
                if let Ok(mut value) =
                    reqwest::header::HeaderValue::from_str(&format!("Bearer {}", key.as_str()))
                {
                    value.set_sensitive(true);
                    request = request.header(reqwest::header::AUTHORIZATION, value);
                }
            }
        }
        if server == LocalServer::Unsloth && path.starts_with("/v1/") {
            request = request.timeout(SLOW_LIMIT);
        }
        tauri::async_runtime::block_on(read_bounded(request, BODY_LIMIT))
    }
}

impl Fetch for HttpFetch {
    /// Unsloth demands a key: it goes to its API paths (`/v1/...`), never to its liveness check.
    /// Every other server is asked without one first, as before; only an answer of 401 or 403
    /// repeats the request with the stored key (when it is bound to this address), so a server
    /// that wants none never sees it and a service that merely shares the port gets it only after
    /// it refused the plain request. No redirect is followed ([`HttpFetch::new`]).
    /// Magnitude's `/health` is open even where its API wants the key, so its answer says nothing
    /// about the key and leaves the notes about it alone.
    fn get(&self, server: LocalServer, path: &str) -> Fetched {
        if server.key_required() {
            return self.request(server, path, path.starts_with("/v1/"));
        }
        if server == LocalServer::Magnitude && path == MAGNITUDE_HEALTH_PATH {
            return self.request(server, path, false);
        }
        let base = self.addresses.current().base(server).to_owned();
        let plain = self.request(server, path, false);
        if !refused(&plain) {
            if plain.answered() {
                self.addresses.note_key_needed(server, &base, false);
                self.addresses.note_answers_without_key(server, &base, true);
            }
            return plain;
        }
        self.addresses
            .note_answers_without_key(server, &base, false);
        // The key is bound to the address, not to the service that answers there: one that
        // refused it once is not sent it again until something asks for a new try.
        if !self.key_stored(server)
            || !self.key_bound(server)
            || self.addresses.key_refused(server, &base)
        {
            return plain;
        }
        let keyed = self.request(server, path, true);
        if refused(&keyed) {
            self.addresses.note_key_refused(server, &base);
        } else if keyed.answered() {
            self.addresses.note_key_needed(server, &base, true);
        }
        keyed
    }

    fn key_needed(&self, server: LocalServer) -> bool {
        self.addresses.current().key_needed(server)
    }

    fn forget_refusals(&self) {
        self.addresses.forget_refusals();
    }

    fn is_local(&self, server: LocalServer) -> bool {
        self.addresses.current().is_local(server)
    }

    fn key_stored(&self, server: LocalServer) -> bool {
        self.keys.as_ref().is_some_and(|keys| keys.stored(server))
    }

    fn key_bound(&self, server: LocalServer) -> bool {
        let addresses = self.addresses.current();
        addresses.key_bound(server, addresses.base(server))
    }

    fn process_names(&self) -> Vec<String> {
        crate::local_apps::running_names()
    }

    fn installed(&self) -> Installed {
        Installed::of(&crate::local_start::Places::current())
    }

    fn has_tool(&self, server: LocalServer) -> bool {
        server == LocalServer::Magnitude && crate::magnitude_cli::tool_path().is_some()
    }

    fn downloaded(&self, model: &str) -> bool {
        crate::magnitude_cli::in_store(&crate::magnitude_cli::stores(), model, None)
    }

    fn placements(&self, ids: HashSet<String>) -> HashMap<String, Placed> {
        crate::magnitude_cli::Tool::installed()
            .map(|tool| self.placements.get(Arc::new(tool), ids, self.hardware()))
            .unwrap_or_default()
    }

    fn take_news(&self) -> bool {
        self.placements.take_news()
    }

    fn custom(&self, server: LocalServer) -> bool {
        self.addresses.current().is_custom(server)
    }

    fn generation(&self) -> u64 {
        self.addresses.generation()
    }

    fn hardware(&self) -> Option<Hardware> {
        crate::hardware::detect()
    }
}

#[cfg(test)]
async fn get(client: &reqwest::Client, url: &str) -> Fetched {
    get_bounded(client, url, BODY_LIMIT).await
}

/// GET of `url` with a JSON accept header; a body longer than `limit` is [`Fetched::TooLarge`]
/// and never read on (by its header, or once the chunks pass it). Shared with the cloud model
/// list ([`crate::cloud_models`]), which has a limit of its own.
pub(crate) async fn get_bounded(client: &reqwest::Client, url: &str, limit: usize) -> Fetched {
    read_bounded(client.get(url), limit).await
}

/// [`get_bounded`] for a request the caller built, e.g. with an authorization header
/// ([`crate::cloud_top`]).
pub(crate) async fn read_bounded(request: reqwest::RequestBuilder, limit: usize) -> Fetched {
    let Ok(mut response) = request
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    else {
        return Fetched::Unreachable;
    };
    let status = response.status().as_u16();
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Fetched::TooLarge;
    }
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= limit => {
                body.extend_from_slice(&chunk);
            }
            Ok(Some(_)) => return Fetched::TooLarge,
            Ok(None) => return Fetched::Answer { status, body },
            Err(_) => return Fetched::Unreachable,
        }
    }
}

/// The polling thread and the last state it saw.
#[derive(Default)]
pub struct LocalLlmMonitor {
    latest: Arc<Mutex<LocalLlmState>>,
    stop: Arc<AtomicBool>,
    /// The thread's [`Fetch`], for [`Self::refresh`]; `None` until [`Self::start`].
    fetch: Mutex<Option<Arc<dyn Fetch>>>,
}

impl LocalLlmMonitor {
    /// Starts the thread: it probes at once, then every `interval()` (read anew each round, so
    /// battery power slows it down), and hands every change to `emit`.
    pub fn start(
        &self,
        fetch: Arc<dyn Fetch>,
        interval: impl Fn() -> Duration + Send + 'static,
        emit: impl Fn(&LocalLlmState) + Send + 'static,
    ) -> io::Result<()> {
        *lock(&self.fetch) = Some(Arc::clone(&fetch));
        let latest = Arc::clone(&self.latest);
        let stop = Arc::clone(&self.stop);
        thread::Builder::new()
            .name("local-llm".into())
            .spawn(move || loop {
                if let Some(state) = Self::probe_unchanged(fetch.as_ref())
                    .and_then(|state| Self::store(&latest, state))
                {
                    emit(&state);
                }
                let until = Instant::now() + interval();
                while Instant::now() < until {
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    if fetch.take_news() {
                        break;
                    }
                    thread::sleep(STOP_CHECK.min(until.saturating_duration_since(Instant::now())));
                }
                if stop.load(Ordering::Relaxed) {
                    return;
                }
            })
            .map(drop)
    }

    /// Probes at once, as `local_llm_refresh` does: the new state and whether it changed (for
    /// the event). Before [`Self::start`] the last state, unchanged. Blocks for up to two rounds
    /// (a second one when the address changed meanwhile) of at most two requests in a row per
    /// server, so never on the main thread.
    pub fn refresh(&self) -> (LocalLlmState, bool) {
        let fetch = lock(&self.fetch).clone();
        let Some(fetch) = fetch else {
            return (self.current(), false);
        };
        for _ in 0..2 {
            if let Some(state) = Self::probe_unchanged(fetch.as_ref()) {
                let changed = Self::store(&self.latest, state.clone()).is_some();
                return (state, changed);
            }
        }
        (self.current(), false)
    }

    /// One probe, `None` when an address changed while it ran: its answers may mix the old
    /// server and the new one, and the next probe covers the new address.
    fn probe_unchanged(fetch: &dyn Fetch) -> Option<LocalLlmState> {
        let generation = fetch.generation();
        let state = probe(fetch);
        (fetch.generation() == generation).then_some(state)
    }

    /// The last state seen.
    pub fn current(&self) -> LocalLlmState {
        lock(&self.latest).clone()
    }

    /// Ends the thread within [`STOP_CHECK`].
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }

    /// Stores `state`; `Some` when it differs from the one before.
    fn store(latest: &Mutex<LocalLlmState>, state: LocalLlmState) -> Option<LocalLlmState> {
        let mut current = lock(latest);
        if *current == state {
            return None;
        }
        *current = state.clone();
        Some(state)
    }
}

/// The interval for a power state: slower on battery.
pub fn interval_for(power: crate::power::PowerState) -> Duration {
    use crate::power::PowerState;
    match power {
        PowerState::Battery | PowerState::Saver => SAVING_INTERVAL,
        PowerState::Unknown | PowerState::NoBattery | PowerState::Ac => POLL_INTERVAL,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;
    use crate::secrets::{SecretError, SecretStore};

    /// A keychain in memory.
    #[derive(Default)]
    struct Keys(Mutex<std::collections::HashMap<String, String>>);

    impl SecretStore for Keys {
        fn get(&self, account: &str) -> Result<Option<zeroize::Zeroizing<String>>, SecretError> {
            Ok(lock(&self.0)
                .get(account)
                .map(|value| zeroize::Zeroizing::new(value.clone())))
        }
        fn exists(&self, account: &str) -> Result<bool, SecretError> {
            Ok(lock(&self.0).contains_key(account))
        }
        fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
            lock(&self.0).insert(account.to_owned(), value.to_owned());
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<(), SecretError> {
            lock(&self.0).remove(account);
            Ok(())
        }
    }

    const TAGS: &str = r#"{"models":[
        {"name":"qwen3:8b","model":"qwen3:8b","size":5200000000,"details":{"family":"qwen3"}},
        {"name":"llama3.2:latest","model":"llama3.2:latest"},
        {"name":"hf.co/org/model:Q4_K_M"},
        {"name":"-bad"},
        {"name":"has space"},
        {"model":"no-name"},
        {"name":42},
        {"name":"qwen3:8b"}
    ]}"#;
    const PS: &str = r#"{"models":[{"name":"qwen3:8b","model":"qwen3:8b","size_vram":1}]}"#;
    const LMSTUDIO: &str = r#"{"models":[
        {"type":"llm","publisher":"qwen","key":"qwen/qwen3-8b","display_name":"Qwen3 8B","loaded_instances":[{"id":"qwen/qwen3-8b"}]},
        {"type":"llm","key":"google/gemma-3-12b","display_name":"","loaded_instances":[]},
        {"type":"embedding","key":"text-embedding-nomic","display_name":"Nomic"},
        {"type":"llm","key":"mistral","display_name":"Mistral\u0007 Small"}
    ]}"#;
    const OPENAI: &str =
        r#"{"object":"list","data":[{"id":"qwen3-8b","object":"model"},{"id":"bad id"}]}"#;
    const LLAMAAPP: &str = r#"{"object":"list","data":[
        {"id":"unsloth/Qwen3-8B-GGUF:Q4_K_M","object":"model","status":{"value":"loaded"}},
        {"id":"gemma-3-12b","object":"model","status":{"value":"unloaded"}},
        {"id":"plain","object":"model"},
        {"id":"bad id"},
        {"id":"gemma-3-12b"},
        {"object":"model"}
    ]}"#;

    /// Answers from fixtures; every request is counted.
    #[derive(Default)]
    struct Fixtures {
        answers: HashMap<(LocalServer, &'static str), Fetched>,
        asked: Mutex<Vec<String>>,
    }

    impl Fixtures {
        fn with(mut self, server: LocalServer, path: &'static str, fetched: Fetched) -> Self {
            self.answers.insert((server, path), fetched);
            self
        }

        fn json(self, server: LocalServer, path: &'static str, body: &str) -> Self {
            self.with(
                server,
                path,
                Fetched::Answer {
                    status: 200,
                    body: body.as_bytes().to_vec(),
                },
            )
        }
    }

    impl Fetch for Fixtures {
        fn get(&self, server: LocalServer, path: &str) -> Fetched {
            lock(&self.asked).push(format!("{server:?}{path}"));
            self.answers
                .iter()
                .find(|((s, p), _)| *s == server && *p == path)
                .map_or(Fetched::Unreachable, |(_, fetched)| fetched.clone())
        }
    }

    fn ids(state: &ServerState) -> Vec<&str> {
        state.models.iter().map(|m| m.id.as_str()).collect()
    }

    #[test]
    fn ollama_models_and_the_loaded_ones() {
        let fixtures = Fixtures::default()
            .json(LocalServer::Ollama, "/api/tags", TAGS)
            .json(LocalServer::Ollama, "/api/ps", PS);
        let state = probe_ollama(&fixtures);
        assert!(state.running);
        assert_eq!(
            ids(&state),
            ["qwen3:8b", "llama3.2:latest", "hf.co/org/model:Q4_K_M"]
        );
        assert!(state.models[0].loaded);
        assert!(!state.models[1].loaded);
        assert_eq!(state.models[0].label, "qwen3:8b");
    }

    #[test]
    fn ollama_without_models_or_ps_still_runs() {
        let fixtures =
            Fixtures::default().json(LocalServer::Ollama, "/api/tags", r#"{"models":[]}"#);
        let state = probe_ollama(&fixtures);
        assert_eq!(
            state,
            ServerState {
                running: true,
                ..ServerState::default()
            }
        );
        // No /api/ps for an empty list.
        assert_eq!(lock(&fixtures.asked).len(), 1);
        // A broken /api/ps only loses the marks.
        let fixtures = Fixtures::default()
            .json(LocalServer::Ollama, "/api/tags", TAGS)
            .json(LocalServer::Ollama, "/api/ps", "not json");
        let state = probe_ollama(&fixtures);
        assert!(state.running && state.models.iter().all(|m| !m.loaded));
    }

    #[test]
    fn lmstudio_lists_language_models_only() {
        let fixtures = Fixtures::default().json(LocalServer::Lmstudio, "/api/v1/models", LMSTUDIO);
        let state = probe_lmstudio(&fixtures);
        assert!(state.running);
        assert_eq!(
            ids(&state),
            ["qwen/qwen3-8b", "google/gemma-3-12b", "mistral"]
        );
        assert_eq!(state.models[0].label, "Qwen3 8B");
        assert!(state.models[0].loaded);
        // An empty display name falls back to the key; control characters go.
        assert_eq!(state.models[1].label, "google/gemma-3-12b");
        assert!(!state.models[1].loaded);
        assert_eq!(state.models[2].label, "Mistral Small");
        assert_eq!(lock(&fixtures.asked).len(), 1);
    }

    #[test]
    fn an_older_lmstudio_falls_back_to_the_openai_list() {
        let fixtures = Fixtures::default()
            .with(
                LocalServer::Lmstudio,
                "/api/v1/models",
                Fetched::Answer {
                    status: 404,
                    body: b"Unexpected endpoint".to_vec(),
                },
            )
            .json(LocalServer::Lmstudio, "/v1/models", OPENAI);
        let state = probe_lmstudio(&fixtures);
        assert!(state.running);
        assert_eq!(ids(&state), ["qwen3-8b"]);
        assert!(!state.models[0].loaded);
    }

    #[test]
    fn llamaapp_lists_its_openai_models_and_the_loaded_ones() {
        let fixtures = Fixtures::default().json(LocalServer::Llamaapp, "/v1/models", LLAMAAPP);
        let state = probe_llamaapp(&fixtures);
        assert!(state.running);
        assert_eq!(
            ids(&state),
            ["unsloth/Qwen3-8B-GGUF:Q4_K_M", "gemma-3-12b", "plain"]
        );
        let loaded: Vec<bool> = state.models.iter().map(|model| model.loaded).collect();
        assert_eq!(loaded, [true, false, false]);
        assert_eq!(lock(&fixtures.asked).len(), 1);
    }

    #[test]
    fn llamaapp_without_models_still_runs_and_needs_no_ollama_path() {
        let empty = Fixtures::default().json(LocalServer::Llamaapp, "/v1/models", r#"{"data":[]}"#);
        let state = probe_llamaapp(&empty);
        assert!(state.running && state.models.is_empty());
        // Ollama's tags path on the Llama address is no Llama.
        let tags = Fixtures::default().json(
            LocalServer::Llamaapp,
            "/api/tags",
            r#"{"models":[{"name":"qwen3:8b"}]}"#,
        );
        assert!(!probe_llamaapp(&tags).running);
        // The server answers but is no model list (an api key set, an error page): not running.
        for (status, body) in [
            (401, r#"{"error":{"message":"Invalid API Key"}}"#),
            (200, "<html>hello</html>"),
            (200, r#"{"models":[]}"#),
            (500, r#"{"data":[]}"#),
        ] {
            let fixtures = Fixtures::default().with(
                LocalServer::Llamaapp,
                "/v1/models",
                Fetched::Answer {
                    status,
                    body: body.as_bytes().to_vec(),
                },
            );
            assert!(!probe_llamaapp(&fixtures).running, "{status} {body}");
        }
    }

    const STRATA_METRICS: &str = "# HELP vllm:num_requests_running Requests\n\
        vllm:num_requests_running 0\n\
        strata:live_tok_s 41.5\n";

    #[test]
    fn strata_is_known_by_its_own_metrics_and_lists_its_model() {
        let fixtures = Fixtures::default()
            .json(
                LocalServer::Strata,
                "/metrics?format=prometheus",
                STRATA_METRICS,
            )
            .json(
                LocalServer::Strata,
                "/v1/models",
                r#"{"object":"list","data":[{"id":"qwen3.6-35b-a3b","object":"model"}]}"#,
            );
        let state = probe_strata(&fixtures);
        assert!(state.running);
        assert_eq!(ids(&state), ["qwen3.6-35b-a3b"]);
        // Without a readable model list Strata still runs, with nothing to choose.
        let no_list = Fixtures::default().json(
            LocalServer::Strata,
            "/metrics?format=prometheus",
            STRATA_METRICS,
        );
        let state = probe_strata(&no_list);
        assert!(state.running && state.models.is_empty());
    }

    #[test]
    fn strata_metrics_are_read_in_the_servers_own_shape() {
        // As Strata's terminal/serve/prometheus.py writes them: labels right after the name, and
        // `live_state` always, even with no model loaded and no request served yet.
        let idle = "# HELP vllm:num_requests_running Requests.\n\
            # TYPE vllm:num_requests_running gauge\n\
            vllm:num_requests_running{model_name=\"strata\"} 0\n\
            # HELP strata:live_state 1 for what the engine is doing (live.state).\n\
            # TYPE strata:live_state gauge\n\
            strata:live_state{model_name=\"strata\",state=\"unloaded\"} 1\n";
        assert!(is_strata_metrics(idle.as_bytes()));
        // Its HELP and TYPE comments alone are no sample and no proof.
        let comments_only = "# HELP strata:live_state x\n# TYPE strata:live_state gauge\n";
        assert!(!is_strata_metrics(comments_only.as_bytes()));
    }

    #[test]
    fn another_service_on_the_port_is_no_strata() {
        let models = r#"{"data":[{"id":"qwen3-8b"}]}"#;
        for (status, body) in [
            // llama-server and vLLM names alone are no proof.
            (
                200,
                "vllm:num_requests_running 0\nllamacpp:prompt_tokens_total 1\n",
            ),
            (200, "<html>strata: welcome</html>"),
            (200, "mystrata:thing 1\n"),
            (200, "strata:\n"),
            (200, ""),
            (401, STRATA_METRICS),
            (404, "not found"),
        ] {
            let fixtures = Fixtures::default()
                .with(
                    LocalServer::Strata,
                    "/metrics?format=prometheus",
                    Fetched::Answer {
                        status,
                        body: body.as_bytes().to_vec(),
                    },
                )
                .json(LocalServer::Strata, "/v1/models", models);
            let state = probe_strata(&fixtures);
            assert!(!state.running && state.models.is_empty(), "{status} {body}");
            // The model list is not asked for a service that did not prove itself.
            assert_eq!(lock(&fixtures.asked).len(), 1, "{status} {body}");
        }
        // A service that answers /v1/models only (any OpenAI server) is no Strata.
        let only_models = Fixtures::default().json(LocalServer::Strata, "/v1/models", models);
        assert!(!probe_strata(&only_models).running);
        let too_large = Fixtures::default().with(
            LocalServer::Strata,
            "/metrics?format=prometheus",
            Fetched::TooLarge,
        );
        assert!(!probe_strata(&too_large).running);
    }

    #[test]
    fn nothing_listening_is_off_without_a_second_request() {
        let fixtures = Fixtures::default();
        assert_eq!(probe(&fixtures), LocalLlmState::default());
        // The servers are asked side by side, so the order is not fixed.
        let mut asked = lock(&fixtures.asked).clone();
        asked.sort();
        assert_eq!(
            asked,
            [
                "Llamaapp/v1/models",
                "Lmstudio/api/v1/models",
                "Magnitude/health",
                "Ollama/api/tags",
                "Strata/metrics?format=prometheus",
                "Unsloth/api/liveness"
            ]
        );
    }

    #[test]
    fn junk_and_oversized_answers_are_no_server() {
        for body in [
            "",
            "<html>404</html>",
            "[]",
            r#"{"models":"x"}"#,
            r#"{"data":[]}"#,
            "null",
        ] {
            let fixtures = Fixtures::default()
                .json(LocalServer::Ollama, "/api/tags", body)
                .json(LocalServer::Lmstudio, "/api/v1/models", body)
                .json(LocalServer::Lmstudio, "/v1/models", body)
                .json(LocalServer::Llamaapp, "/v1/models", body)
                .json(LocalServer::Strata, "/metrics?format=prometheus", body)
                .json(LocalServer::Strata, "/v1/models", body);
            let state = probe(&fixtures);
            assert!(!state.ollama.running, "{body:?}");
            // `{"data":[]}` is a valid (empty) OpenAI list.
            assert_eq!(state.lmstudio.running, body == r#"{"data":[]}"#, "{body:?}");
            assert_eq!(state.llamaapp.running, body == r#"{"data":[]}"#, "{body:?}");
            assert!(!state.strata.running, "{body:?}");
        }
        let fixtures = Fixtures::default()
            .with(LocalServer::Ollama, "/api/tags", Fetched::TooLarge)
            .with(LocalServer::Lmstudio, "/api/v1/models", Fetched::TooLarge)
            .with(LocalServer::Lmstudio, "/v1/models", Fetched::TooLarge)
            .with(LocalServer::Llamaapp, "/v1/models", Fetched::TooLarge);
        assert_eq!(probe(&fixtures), LocalLlmState::default());
        // A server error is no answer either.
        let fixtures = Fixtures::default().with(
            LocalServer::Ollama,
            "/api/tags",
            Fetched::Answer {
                status: 500,
                body: br#"{"models":[]}"#.to_vec(),
            },
        );
        assert!(!probe_ollama(&fixtures).running);
    }

    #[test]
    fn lists_and_labels_are_bounded() {
        let many: Vec<String> = (0..500).map(|i| format!(r#"{{"name":"m{i}"}}"#)).collect();
        let body = format!(r#"{{"models":[{}]}}"#, many.join(","));
        let models = parse_ollama_tags(body.as_bytes()).unwrap();
        assert_eq!(models.len(), MAX_MODELS);
        // Too long for an id: dropped, never cut into another model's name.
        let long = "a".repeat(161);
        let body = format!(r#"{{"models":[{{"name":"{long}"}}]}}"#);
        assert!(parse_ollama_tags(body.as_bytes()).unwrap().is_empty());
        let label = "L".repeat(400);
        let body = format!(r#"{{"models":[{{"type":"llm","key":"k","display_name":"{label}"}}]}}"#);
        let models = parse_lmstudio(body.as_bytes()).unwrap();
        assert_eq!(models[0].label.chars().count(), MAX_LABEL_CHARS);
    }

    #[test]
    fn labels_lose_characters_that_reorder_or_hide_text() {
        // A server in the network names its models as it likes: bidi overrides and isolates,
        // zero-width characters and the byte order mark go, as for a cloud provider's list.
        let name = "\u{202E}evil\u{202C} \u{2066}x\u{2069}\u{200B}y\u{200F}\u{FEFF}z";
        let body = format!(r#"{{"models":[{{"type":"llm","key":"k","display_name":"{name}"}}]}}"#);
        assert_eq!(
            parse_lmstudio(body.as_bytes()).unwrap()[0].label,
            "evil xyz"
        );
        // A name of hidden characters only falls back to the id.
        let hidden = "\u{202E}\u{200B}\u{FEFF}";
        let body =
            format!(r#"{{"models":[{{"type":"llm","key":"k","display_name":"{hidden}"}}]}}"#);
        assert_eq!(parse_lmstudio(body.as_bytes()).unwrap()[0].label, "k");
    }

    #[test]
    fn sizes_come_from_what_each_server_reports() {
        // Ollama: `size` of /api/tags; none for an entry without it, 0 or junk.
        let models = parse_ollama_tags(
            br#"{"models":[{"name":"a","size":5200000000},{"name":"b"},{"name":"c","size":0},
                {"name":"d","size":"big"},{"name":"e","size":-3},{"name":"f","size":1.5}]}"#,
        )
        .unwrap();
        let sizes: Vec<Option<u64>> = models.iter().map(|m| m.size).collect();
        assert_eq!(sizes, [Some(5_200_000_000), None, None, None, None, None]);
        // LM Studio: `size_bytes`, as its REST docs list it.
        let models = parse_lmstudio(
            br#"{"models":[{"type":"llm","key":"a","size_bytes":17990911801,"architecture":"gemma4"},
                {"type":"llm","key":"b"}]}"#,
        )
        .unwrap();
        assert_eq!(models[0].size, Some(17_990_911_801));
        assert_eq!(models[1].size, None);
        // llama.cpp's list: `meta.size`; a plain OpenAI list has none.
        let body = br#"{"data":[{"id":"a","meta":{"size":4400000000,"n_params":8000000000}},
            {"id":"b","meta":{}},{"id":"c"}]}"#;
        let sizes: Vec<Option<u64>> = parse_llamaapp_models(body)
            .unwrap()
            .iter()
            .map(|m| m.size)
            .collect();
        assert_eq!(sizes, [Some(4_400_000_000), None, None]);
        let sizes: Vec<Option<u64>> = parse_openai_models(body)
            .unwrap()
            .iter()
            .map(|m| m.size)
            .collect();
        assert_eq!(sizes, [Some(4_400_000_000), None, None]);
    }

    /// `/api/ps` of Ollama 0.40.25 with a model on the card, one shared with RAM (`num_gpu` 10)
    /// and one in RAM only (measured 2026-12-22, wiki page `memory-split-measurement`), then
    /// entries that give no split.
    const PS_SPLIT: &str = r#"{"models":[
        {"name":"gpu","size":5395269550,"size_vram":5395269550,"context_length":40960},
        {"name":"both","size":5878872799,"size_vram":2189888060,"context_length":40960},
        {"name":"cpu","size":5500211034,"size_vram":0,"context_length":40960},
        {"name":"old","size_vram":1},
        {"name":"odd","size":5,"size_vram":6}]}"#;

    #[test]
    fn ollama_says_where_a_loaded_model_lies() {
        let tags = r#"{"models":[{"name":"gpu","size":1},{"name":"both","size":1},
            {"name":"cpu","size":1},{"name":"old","size":1},{"name":"odd","size":1},
            {"name":"resting","size":1}]}"#;
        let state = probe_ollama(
            &Fixtures::default()
                .json(LocalServer::Ollama, "/api/tags", tags)
                .json(LocalServer::Ollama, "/api/ps", PS_SPLIT),
        );
        let memory = |vram, ram| {
            Some(Memory {
                split: Split { vram, ram, disk: 0 },
                context: Some(40960),
            })
        };
        let found: Vec<_> = state.models.iter().map(|m| (m.loaded, m.memory)).collect();
        assert_eq!(
            found,
            [
                (true, memory(5_395_269_550, 0)),
                (true, memory(2_189_888_060, 3_688_984_739)),
                (true, memory(0, 5_500_211_034)),
                (true, None),
                (true, None),
                (false, None),
            ]
        );
        assert_eq!(
            serde_json::to_value(&state.models[1]).unwrap()["memory"],
            serde_json::json!({ "vram": 2_189_888_060u64, "ram": 3_688_984_739u64, "disk": 0,
                                "context": 40960 })
        );
    }

    #[test]
    fn a_cloud_model_of_ollama_has_no_size_light_or_place() {
        // The size of a cloud entry is that of its few bytes on this computer.
        let tags = r#"{"models":[
            {"name":"a:cloud","size":384,"remote_model":"a","remote_host":"https://ollama.com:443"},
            {"name":"b:cloud","size":384,"remote_model":"b"},
            {"name":"here","size":5000000000,"remote_model":"","remote_host":""}]}"#;
        let ps = r#"{"models":[{"name":"a:cloud","size":384,"size_vram":384},
            {"name":"b:cloud","size":384,"size_vram":384,"remote_host":"https://ollama.com:443"},
            {"name":"here","size":6000000000,"size_vram":6000000000}]}"#;
        let mut machine = Machine::new(
            Fixtures::default()
                .json(LocalServer::Ollama, "/api/tags", tags)
                .json(LocalServer::Ollama, "/api/ps", ps),
        );
        machine.hardware = Some(PC);
        let state = probe(&machine).ollama;
        assert_eq!(ids(&state), ["a:cloud", "b:cloud", "here"]);
        for model in &state.models[..2] {
            assert_eq!((model.size, model.memory), (None, None), "{}", model.id);
            assert_eq!(model.fit, Fit::default(), "{}", model.id);
        }
        let here = &state.models[2];
        assert_eq!(here.fit.level, FitLevel::Green);
        assert!(here.fit.split.is_some() && here.memory.is_some());
        assert_eq!(
            parse_ollama_ps(ps.as_bytes()).get("b:cloud"),
            Some(&None::<Memory>)
        );
    }

    #[test]
    fn a_figure_the_window_cannot_hold_exactly_is_none() {
        let most = model_fit::MAX_BYTES;
        for (figure, known) in [(most, true), (most + 1, false), (u64::MAX, false)] {
            let entry = serde_json::json!({ "size": figure, "size_vram": 1 });
            assert_eq!(size_of(entry.get("size")).is_some(), known, "{figure}");
            assert_eq!(ollama_memory(&entry).is_some(), known, "{figure}");
        }
        let device = |kind: &str, model: u64| serde_json::json!({ "kind": kind, "model": model, "context": 0, "compute": 0 });
        let entry = |devices: Vec<Value>| {
            llamaapp_memory(
                &serde_json::json!({ "memory": { "effective": { "devices": devices } } }),
            )
        };
        assert!(entry(vec![device("device", most)]).is_some());
        assert_eq!(entry(vec![device("device", most + 1)]), None);
        // Each part is possible, all together are not.
        assert_eq!(entry(vec![device("device", most), device("host", 1)]), None);
    }

    #[test]
    fn the_llama_router_says_where_a_loaded_model_lies() {
        // The devices of the example in llama.cpp's tools/server/README.md.
        let devices = r#"[{"kind":"device","name":"CUDA0","total":25757220864,"free":24387584000,
            "model":4986635264,"context":536870912,"compute":301989888},
            {"kind":"host","name":"Host","model":263454720,"context":0,"compute":16793600}]"#;
        let body = format!(
            r#"{{"data":[
            {{"id":"loaded","status":{{"value":"loaded"}},
              "memory":{{"status":"measured","effective":{{"n_ctx":4096,"devices":{devices}}}}}}},
            {{"id":"plain","status":{{"value":"loaded"}}}},
            {{"id":"odd","status":{{"value":"loaded"}},"memory":{{"effective":{{"devices":
              [{{"kind":"other","model":1,"context":1,"compute":1}}]}}}}}},
            {{"id":"resting","status":{{"value":"unloaded"}},"memory":{{"effective":null}}}}]}}"#
        );
        let models = parse_llamaapp_models(body.as_bytes()).unwrap();
        assert_eq!(
            models[0].memory,
            Some(Memory {
                split: Split {
                    vram: 5_825_496_064,
                    ram: 280_248_320,
                    disk: 0
                },
                context: Some(4096),
            })
        );
        assert!(models[1..].iter().all(|model| model.memory.is_none()));
    }

    #[test]
    fn a_split_is_expected_only_where_the_estimate_describes_the_server() {
        let list = r#"{"data":[{"id":"gguf","meta":{"size":20000000000}}]}"#;
        let mut machine = Machine::new(
            Fixtures::default()
                .json(LocalServer::Llamaapp, "/v1/models", list)
                .json(
                    LocalServer::Strata,
                    "/metrics?format=prometheus",
                    "strata:live_tok_s 1\n",
                )
                .json(LocalServer::Strata, "/v1/models", list),
        );
        machine.hardware = Some(PC);
        let state = probe(&machine);
        let split = state.llamaapp.models[0].fit.split.unwrap();
        assert_eq!((split.vram, split.disk), (PC.vram, 0));
        assert_eq!(split.total(), state.llamaapp.models[0].fit.need);
        // Strata may read experts from the file: the light stays, no split is claimed.
        let strata = state.strata.models[0].fit;
        assert_eq!((strata.level, strata.split), (FitLevel::Yellow, None));
        // On another computer this one's memory says nothing about where the model lies.
        machine.local = false;
        let fit = probe(&machine).llamaapp.models[0].fit;
        assert_eq!((fit.level, fit.split), (FitLevel::Yellow, None));
    }

    #[test]
    fn shared_memory_folds_what_a_local_server_reports() {
        let mut machine = Machine::new(
            Fixtures::default()
                .json(
                    LocalServer::Ollama,
                    "/api/tags",
                    r#"{"models":[{"name":"both","size":1}]}"#,
                )
                .json(LocalServer::Ollama, "/api/ps", PS_SPLIT),
        );
        machine.hardware = Some(Hardware {
            unified: true,
            ..PC
        });
        let split = |machine: &Machine| probe(machine).ollama.models[0].memory.unwrap().split;
        let folded = split(&machine);
        assert_eq!((folded.vram, folded.ram), (5_878_872_799, 0));
        machine.local = false;
        assert_eq!(split(&machine).vram, 2_189_888_060);
    }

    /// 12 GiB of video memory, 32 GiB of RAM.
    const PC: Hardware = Hardware {
        ram: 32 << 30,
        vram: 12 << 30,
        unified: false,
    };

    struct WithHardware(Option<Hardware>, Fixtures);

    impl Fetch for WithHardware {
        fn get(&self, server: LocalServer, path: &str) -> Fetched {
            self.1.get(server, path)
        }
        fn hardware(&self) -> Option<Hardware> {
            self.0
        }
    }

    #[test]
    fn every_model_gets_its_light_from_the_hardware() {
        let fixtures = Fixtures::default()
            .json(
                LocalServer::Ollama,
                "/api/tags",
                r#"{"models":[{"name":"small","size":5200000000},{"name":"mid","size":20000000000},
                    {"name":"huge","size":90000000000},{"name":"nosize"}]}"#,
            )
            .json(
                LocalServer::Llamaapp,
                "/v1/models",
                r#"{"data":[{"id":"gguf","meta":{"size":4400000000}}]}"#,
            );
        let state = probe(&WithHardware(Some(PC), fixtures));
        let levels: Vec<_> = state.ollama.models.iter().map(|m| m.fit.level).collect();
        assert_eq!(
            levels,
            [
                model_fit::FitLevel::Green,
                model_fit::FitLevel::Yellow,
                model_fit::FitLevel::Red,
                model_fit::FitLevel::Unknown
            ]
        );
        assert_eq!(
            state.llamaapp.models[0].fit.level,
            model_fit::FitLevel::Green
        );
        assert_eq!(state.ollama.models[0].fit.vram, Some(12 << 30));
    }

    #[test]
    fn unknown_hardware_leaves_every_light_grey() {
        let fixtures = Fixtures::default().json(
            LocalServer::Ollama,
            "/api/tags",
            r#"{"models":[{"name":"small","size":5200000000}]}"#,
        );
        let state = probe(&WithHardware(None, fixtures));
        assert_eq!(state.ollama.models[0].fit, Fit::default());
        assert_eq!(state.ollama.models[0].size, Some(5_200_000_000));
    }

    #[test]
    fn the_state_serializes_as_the_contract_says() {
        let fixtures = Fixtures::default()
            .json(
                LocalServer::Ollama,
                "/api/tags",
                r#"{"models":[{"name":"qwen3:8b"}]}"#,
            )
            .json(LocalServer::Ollama, "/api/ps", PS);
        let json = serde_json::to_value(probe(&fixtures)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "ollama": { "running": true, "custom": false, "models": [
                    { "id": "qwen3:8b", "label": "qwen3:8b", "loaded": true, "fit": { "level": "unknown" } }
                ] },
                "lmstudio": { "running": false, "custom": false, "models": [] },
                "llamaapp": { "running": false, "custom": false, "models": [] },
                "strata": { "running": false, "custom": false, "models": [] },
                "unsloth": { "running": false, "custom": false, "models": [] },
                "magnitude": { "running": false, "custom": false, "models": [] }
            })
        );
    }

    #[test]
    fn a_probe_across_an_address_change_is_dropped() {
        /// Answers as Ollama and moves the address on during its first request.
        struct Moving {
            generation: std::sync::atomic::AtomicU64,
            moves: AtomicBool,
        }
        impl Fetch for Moving {
            fn get(&self, server: LocalServer, _: &str) -> Fetched {
                if self.moves.swap(false, Ordering::SeqCst) {
                    self.generation.fetch_add(1, Ordering::SeqCst);
                }
                if server == LocalServer::Ollama {
                    Fetched::Answer {
                        status: 200,
                        body: br#"{"models":[]}"#.to_vec(),
                    }
                } else {
                    Fetched::Unreachable
                }
            }
            fn custom(&self, server: LocalServer) -> bool {
                server == LocalServer::Ollama
            }
            fn generation(&self) -> u64 {
                self.generation.load(Ordering::SeqCst)
            }
        }
        let fetch = Moving {
            generation: std::sync::atomic::AtomicU64::new(0),
            moves: AtomicBool::new(true),
        };
        assert_eq!(LocalLlmMonitor::probe_unchanged(&fetch), None);
        let state = LocalLlmMonitor::probe_unchanged(&fetch).unwrap();
        assert!(state.ollama.running && state.ollama.custom);
        assert!(!state.lmstudio.custom && !state.llamaapp.custom && !state.strata.custom);
        assert!(!state.unsloth.custom);
    }

    #[test]
    fn the_thread_emits_only_changes_and_stops() {
        struct Flip(AtomicBool);
        impl Fetch for Flip {
            fn get(&self, server: LocalServer, _: &str) -> Fetched {
                if server == LocalServer::Ollama && self.0.load(Ordering::Relaxed) {
                    Fetched::Answer {
                        status: 200,
                        body: br#"{"models":[]}"#.to_vec(),
                    }
                } else {
                    Fetched::Unreachable
                }
            }
        }
        let fetch = Arc::new(Flip(AtomicBool::new(true)));
        let monitor = LocalLlmMonitor::default();
        let (tx, rx) = mpsc::channel();
        monitor
            .start(
                Arc::clone(&fetch) as Arc<dyn Fetch>,
                || Duration::from_millis(20),
                move |state| {
                    let _ = tx.send(state.clone());
                },
            )
            .unwrap();
        let first = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(first.ollama.running);
        // Unchanged rounds emit nothing.
        assert!(rx.recv_timeout(Duration::from_millis(150)).is_err());
        fetch.0.store(false, Ordering::Relaxed);
        let second = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!second.ollama.running);
        assert_eq!(monitor.current(), second);
        // A refresh with the same state is no change; a flip is.
        assert_eq!(monitor.refresh(), (second, false));
        // The thread dropped its sender once it ended: it can no longer see the flip first.
        monitor.stop();
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(5)),
            Err(mpsc::RecvTimeoutError::Disconnected)
        );
        fetch.0.store(true, Ordering::Relaxed);
        let (state, changed) = monitor.refresh();
        assert!(changed && state.ollama.running);
    }

    #[test]
    fn news_from_the_background_is_probed_at_once() {
        #[derive(Default)]
        struct News(AtomicBool, AtomicBool);
        impl Fetch for News {
            fn get(&self, server: LocalServer, _: &str) -> Fetched {
                if server == LocalServer::Ollama && self.1.load(Ordering::Relaxed) {
                    Fetched::Answer {
                        status: 200,
                        body: br#"{"models":[]}"#.to_vec(),
                    }
                } else {
                    Fetched::Unreachable
                }
            }
            fn take_news(&self) -> bool {
                self.0.swap(false, Ordering::Relaxed)
            }
        }
        let fetch = Arc::new(News::default());
        let monitor = LocalLlmMonitor::default();
        let (tx, rx) = mpsc::channel();
        monitor
            .start(
                Arc::clone(&fetch) as Arc<dyn Fetch>,
                || Duration::from_secs(3600),
                move |state| {
                    let _ = tx.send(state.ollama.running);
                },
            )
            .unwrap();
        // The first round sees nothing; without news the next one would come in an hour.
        assert!(rx.recv_timeout(Duration::from_millis(200)).is_err());
        fetch.1.store(true, Ordering::Relaxed);
        fetch.0.store(true, Ordering::Relaxed);
        assert_eq!(rx.recv_timeout(Duration::from_secs(10)), Ok(true));
        monitor.stop();
    }

    #[test]
    fn battery_slows_the_probe_down() {
        use crate::power::PowerState;
        assert_eq!(interval_for(PowerState::Ac), POLL_INTERVAL);
        assert_eq!(interval_for(PowerState::NoBattery), POLL_INTERVAL);
        assert_eq!(interval_for(PowerState::Battery), SAVING_INTERVAL);
        assert_eq!(interval_for(PowerState::Saver), SAVING_INTERVAL);
    }

    const UNSLOTH_LIVE: &str = r#"{"status":"alive","service":"Unsloth UI Backend",
        "desktop_protocol_version":1,"studio_root_id":"abc"}"#;
    const UNSLOTH_MODELS: &str = r#"{"object":"list","data":[
        {"id":"unsloth/gemma-4-26B-A4B-it-GGUF","object":"model","loaded":true,"display_name":"Gemma 4 26B"},
        {"id":"unsloth/Qwen3-8B-GGUF:Q4_K_M","object":"model","loaded":false},
        {"id":"whisper-large","object":"model","task":"transcribe"},
        {"id":"bad id"},
        {"object":"model"},
        {"id":"unsloth/Qwen3-8B-GGUF:Q4_K_M"}
    ]}"#;

    /// Fixtures plus a key flag, process names and what can be started.
    struct Machine {
        fixtures: Fixtures,
        key: bool,
        /// The key was entered for the address the server has now.
        bound: bool,
        names: Vec<String>,
        local: bool,
        start: bool,
        custom: Vec<LocalServer>,
        asked: Calls,
        hardware: Option<Hardware>,
    }

    /// A counter the probe's threads may share.
    #[derive(Default)]
    struct Calls(std::sync::atomic::AtomicU32);

    impl Calls {
        fn get(&self) -> u32 {
            self.0.load(std::sync::atomic::Ordering::Relaxed)
        }
        fn set(&self, value: u32) {
            self.0.store(value, std::sync::atomic::Ordering::Relaxed);
        }
    }

    impl Machine {
        fn new(fixtures: Fixtures) -> Self {
            Self {
                fixtures,
                key: false,
                bound: true,
                names: Vec::new(),
                local: true,
                start: false,
                custom: Vec::new(),
                asked: Calls::default(),
                hardware: None,
            }
        }
    }

    impl Fetch for Machine {
        fn get(&self, server: LocalServer, path: &str) -> Fetched {
            self.fixtures.get(server, path)
        }
        fn key_stored(&self, _: LocalServer) -> bool {
            self.key
        }
        fn key_bound(&self, _: LocalServer) -> bool {
            self.bound
        }
        fn is_local(&self, _: LocalServer) -> bool {
            self.local
        }
        fn process_names(&self) -> Vec<String> {
            self.names.clone()
        }
        fn installed(&self) -> Installed {
            self.asked.set(self.asked.get() + 1);
            if !self.start {
                return Installed::default();
            }
            Installed {
                start: LocalServer::ALL.to_vec(),
                app: vec![LocalServer::Strata],
            }
        }
        fn custom(&self, server: LocalServer) -> bool {
            self.custom.contains(&server)
        }
        fn hardware(&self) -> Option<Hardware> {
            self.hardware
        }
    }

    fn unsloth_machine(key: bool) -> Machine {
        let mut machine = Machine::new(
            Fixtures::default()
                .json(LocalServer::Unsloth, "/api/liveness", UNSLOTH_LIVE)
                .json(LocalServer::Unsloth, "/v1/models", UNSLOTH_MODELS),
        );
        machine.key = key;
        machine
    }

    const MAGNITUDE_HEALTH: &str =
        r#"{"service":"magnitude-acn","version":"0.3.48","state":{"_tag":"Ready"}}"#;
    const MAGNITUDE_MODELS: &str = r#"{"object":"list","data":[
        {"id":"hf:unsloth/Qwen3.5-GGUF/Qwen3.5-Q4_K_M.gguf","name":"Qwen3.5 0.8B",
         "supported_parameters":["max_tokens","tools"]},
        {"id":"hf:a/b/plain.gguf","name":"No tools","supported_parameters":["max_tokens"]},
        {"id":"hf:a/b/unknown.gguf"},
        {"id":"bad id","supported_parameters":["tools"]}
    ]}"#;

    #[test]
    fn magnitude_lists_the_models_that_take_tools() {
        let state = probe_magnitude(
            &Fixtures::default()
                .json(LocalServer::Magnitude, "/health", MAGNITUDE_HEALTH)
                .json(
                    LocalServer::Magnitude,
                    "/inference/v1/models",
                    MAGNITUDE_MODELS,
                ),
        );
        assert!(state.running && state.hint.is_none());
        assert_eq!(
            ids(&state),
            [
                "hf:unsloth/Qwen3.5-GGUF/Qwen3.5-Q4_K_M.gguf",
                "hf:a/b/unknown.gguf"
            ]
        );
        assert_eq!(state.models[0].label, "Qwen3.5 0.8B");
        assert_eq!(state.models[1].label, "hf:a/b/unknown.gguf");
        // It reports neither what is loaded nor a size.
        assert!(state
            .models
            .iter()
            .all(|model| !model.loaded && model.size.is_none()));
    }

    #[test]
    fn magnitude_is_managed_only_with_its_tool_and_only_its_own_files() {
        struct WithTool(Fixtures, bool);
        impl Fetch for WithTool {
            fn get(&self, server: LocalServer, path: &str) -> Fetched {
                self.0.get(server, path)
            }
            fn has_tool(&self, _server: LocalServer) -> bool {
                self.1
            }
            fn downloaded(&self, model: &str) -> bool {
                model.ends_with("own.gguf")
            }
        }
        let list = r#"{"data":[
            {"id":"hf:a/b/own.gguf","supported_parameters":["tools"]},
            {"id":"hf:a/b/found.gguf","supported_parameters":["tools"]}]}"#;
        for tool in [true, false] {
            let fetch = WithTool(
                Fixtures::default()
                    .json(LocalServer::Magnitude, "/health", MAGNITUDE_HEALTH)
                    .json(LocalServer::Magnitude, "/inference/v1/models", list),
                tool,
            );
            let magnitude = probe(&fetch).magnitude;
            assert_eq!(magnitude.installs, tool);
            let removable: Vec<bool> = magnitude.models.iter().map(|m| m.removable).collect();
            assert_eq!(removable, [tool, false]);
        }
    }

    #[test]
    fn magnitudes_tool_adds_size_place_and_whether_it_is_loaded() {
        struct WithList(Fixtures, bool, Mutex<Vec<HashSet<String>>>);
        impl Fetch for WithList {
            fn get(&self, server: LocalServer, path: &str) -> Fetched {
                self.0.get(server, path)
            }
            fn has_tool(&self, _server: LocalServer) -> bool {
                true
            }
            fn custom(&self, _server: LocalServer) -> bool {
                self.1
            }
            fn hardware(&self) -> Option<Hardware> {
                Some(PC)
            }
            fn placements(&self, ids: HashSet<String>) -> HashMap<String, Placed> {
                lock(&self.2).push(ids);
                let split = Split {
                    vram: 1,
                    ram: 2,
                    disk: 3,
                };
                let placed = Placed {
                    size: Some(20_000_000_000),
                    loaded: true,
                    fit: Fit {
                        level: FitLevel::Yellow,
                        need: Some(6),
                        split: Some(split),
                        ..Fit::default()
                    },
                    memory: Some(Memory {
                        split,
                        context: None,
                    }),
                };
                HashMap::from([("hf:a/b/unknown.gguf".to_owned(), placed)])
            }
        }
        for custom in [false, true] {
            let fetch = WithList(
                Fixtures::default()
                    .json(LocalServer::Magnitude, "/health", MAGNITUDE_HEALTH)
                    .json(
                        LocalServer::Magnitude,
                        "/inference/v1/models",
                        MAGNITUDE_MODELS,
                    ),
                custom,
                Mutex::default(),
            );
            let models = probe(&fetch).magnitude.models;
            // Another computer's service is not asked through this computer's tool.
            assert_eq!(lock(&fetch.2).len(), usize::from(!custom));
            assert_eq!(models[0].fit, Fit::default());
            assert!(!models[0].loaded);
            assert_eq!(models[1].loaded, !custom);
            assert_eq!(models[1].memory.is_some(), !custom);
            // Its own verdict stays, the estimate does not replace it.
            assert_eq!(models[1].fit.need, (!custom).then_some(6));
        }
    }

    #[test]
    fn a_web_page_or_a_starting_service_is_no_running_magnitude() {
        for (status, body) in [
            // What Magnitude itself and many others answer on an unknown path.
            (200, "<!doctype html><title>Magnitude</title>"),
            (200, r#"{"service":"other"}"#),
            (200, r#"{"status":"ok"}"#),
            (503, MAGNITUDE_HEALTH),
        ] {
            let fixtures = Fixtures::default()
                .with(
                    LocalServer::Magnitude,
                    "/health",
                    Fetched::Answer {
                        status,
                        body: body.as_bytes().to_vec(),
                    },
                )
                .json(
                    LocalServer::Magnitude,
                    "/inference/v1/models",
                    MAGNITUDE_MODELS,
                );
            assert_eq!(
                probe_magnitude(&fixtures),
                ServerState::default(),
                "{status} {body}"
            );
            // Nothing more is asked of a service that did not prove itself.
            assert_eq!(*lock(&fixtures.asked), ["Magnitude/health"]);
        }
    }

    #[test]
    fn magnitude_in_the_network_names_its_missing_or_refused_key() {
        for (key, hint) in [(false, Hint::KeyMissing), (true, Hint::KeyRejected)] {
            let machine = Machine {
                key,
                ..Machine::new(
                    Fixtures::default()
                        .json(LocalServer::Magnitude, "/health", MAGNITUDE_HEALTH)
                        .with(
                            LocalServer::Magnitude,
                            "/inference/v1/models",
                            Fetched::Answer {
                                status: 401,
                                body: Vec::new(),
                            },
                        ),
                )
            };
            let state = probe_magnitude(&machine);
            assert!(!state.running && state.models.is_empty());
            assert_eq!(state.hint, Some(hint));
        }
    }

    /// A stand-in for Magnitude on 127.0.0.1. With `key` its model list answers 401 without it.
    /// Reports every request, lowercase.
    fn magnitude_server(
        health: &'static str,
        key: Option<&'static str>,
    ) -> (String, mpsc::Receiver<String>) {
        use std::io::{Read as _, Write as _};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut buffer = [0u8; 4096];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_ascii_lowercase();
                let allowed =
                    key.is_none_or(|key| request.contains(&format!("authorization: bearer {key}")));
                let (status, body) = if request.starts_with("get /health ") {
                    ("200 OK", health)
                } else if allowed {
                    ("200 OK", MAGNITUDE_MODELS)
                } else {
                    ("401 Unauthorized", "")
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                if tx.send(request).is_err() {
                    return;
                }
            }
        });
        (base, rx)
    }

    fn must(base: &str, id: &str) -> MustList {
        MustList {
            server: LocalServer::Magnitude,
            base: base.to_owned(),
            id: id.to_owned(),
        }
    }

    const LISTED: &str = "hf:unsloth/Qwen3.5-GGUF/Qwen3.5-Q4_K_M.gguf";

    #[test]
    fn a_start_goes_on_only_with_a_model_the_server_still_lists() {
        let (base, asked) = magnitude_server(MAGNITUDE_HEALTH, None);
        assert_eq!(check_listed(&must(&base, LISTED), Some("marker")), Ok(()));
        assert_eq!(
            check_listed(&must(&base, "hf:a/b/gone.gguf"), None),
            Err(ModelError::NotListed {
                server: "Magnitude",
                id: "hf:a/b/gone.gguf".into()
            })
        );
        // A server that wants no key never sees it.
        assert!(asked.try_iter().all(|request| !request.contains("marker")));
    }

    #[test]
    fn the_check_sends_the_key_only_after_a_refusal() {
        let (base, asked) = magnitude_server(MAGNITUDE_HEALTH, Some("marker"));
        assert_eq!(check_listed(&must(&base, LISTED), Some("marker")), Ok(()));
        let with_key: Vec<bool> = asked
            .try_iter()
            .map(|request| request.contains("marker"))
            .collect();
        assert_eq!(with_key, [false, false, true]);
        // No key or a wrong one: the server runs, so the text is about the key.
        for key in [None, Some("wrong")] {
            assert_eq!(
                check_listed(&must(&base, LISTED), key),
                Err(ModelError::KeyRefused("Magnitude"))
            );
        }
    }

    /// `/health` answers without a key even where the models need it: asking it must not make the
    /// server look keyless, or a program that passes no key would be started against it.
    #[test]
    fn magnitudes_open_health_leaves_the_key_state_alone() {
        let (base, asked) = magnitude_server(MAGNITUDE_HEALTH, Some("marker"));
        let keys = Arc::new(LocalKeys::new(Arc::new(Keys::default())));
        keys.set(LocalServer::Magnitude, "marker").unwrap();
        let book = Arc::new(LocalAddressBook::default());
        book.set(LocalServer::Magnitude, Some(&base)).unwrap();
        book.bind_key(LocalServer::Magnitude).unwrap();
        let fetch = HttpFetch::new(book, Some(keys));
        assert!(probe_magnitude(&fetch).running);
        assert!(fetch.key_needed(LocalServer::Magnitude));
        // The next round, between its two requests.
        fetch.get(LocalServer::Magnitude, "/health");
        assert!(fetch.key_needed(LocalServer::Magnitude));
        assert!(asked
            .try_iter()
            .filter(|request| request.starts_with("get /health "))
            .all(|request| !request.contains("marker")));
    }

    #[test]
    fn nothing_starts_when_the_list_cannot_be_checked() {
        let silent = Err(ModelError::NotAnswering("Magnitude"));
        // Another service took the port.
        let (base, _asked) = magnitude_server("<!doctype html>", None);
        assert_eq!(check_listed(&must(&base, LISTED), None), silent);
        // Nothing listens.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", closed.local_addr().unwrap());
        drop(closed);
        assert_eq!(check_listed(&must(&base, LISTED), None), silent);
    }

    #[test]
    fn unsloth_lists_its_chat_models_with_the_key() {
        let state = probe_unsloth(&unsloth_machine(true));
        assert!(state.running && state.key_stored && state.hint.is_none());
        assert_eq!(
            ids(&state),
            [
                "unsloth/gemma-4-26B-A4B-it-GGUF",
                "unsloth/Qwen3-8B-GGUF:Q4_K_M"
            ]
        );
        assert_eq!(state.models[0].label, "Gemma 4 26B");
        assert!(state.models[0].loaded && !state.models[1].loaded);
        // The server reports no size: the light stays grey.
        assert!(state.models.iter().all(|model| model.size.is_none()));
    }

    #[test]
    fn unsloth_with_a_key_for_another_address_is_found_but_not_asked() {
        let mut machine = unsloth_machine(true);
        machine.bound = false;
        let state = probe_unsloth(&machine);
        assert!(!state.running && state.key_stored && state.models.is_empty());
        assert_eq!(state.hint, Some(Hint::KeyAddress));
        assert_eq!(serde_json::to_value(&state).unwrap()["hint"], "keyAddress");
        // No request for the model list: the key would have gone with it.
        assert!(lock(&machine.fixtures.asked)
            .iter()
            .all(|asked| !asked.ends_with("/v1/models")));
    }

    #[test]
    fn unsloth_without_a_key_is_found_but_not_offered() {
        let state = probe_unsloth(&unsloth_machine(false));
        assert!(!state.running && !state.key_stored && state.models.is_empty());
        assert_eq!(state.hint, Some(Hint::KeyMissing));
        // Not even the model list is asked for without a key.
        let machine = unsloth_machine(false);
        probe_unsloth(&machine);
        assert_eq!(*lock(&machine.fixtures.asked), ["Unsloth/api/liveness"]);
    }

    #[test]
    fn unsloth_refusing_the_key_is_named() {
        let machine = Machine {
            key: true,
            ..Machine::new(
                Fixtures::default()
                    .json(LocalServer::Unsloth, "/api/liveness", UNSLOTH_LIVE)
                    .with(
                        LocalServer::Unsloth,
                        "/v1/models",
                        Fetched::Answer {
                            status: 401,
                            body: br#"{"error":{"message":"Invalid API key"}}"#.to_vec(),
                        },
                    ),
            )
        };
        let state = probe_unsloth(&machine);
        assert!(!state.running && state.key_stored);
        assert_eq!(state.hint, Some(Hint::KeyRejected));
        // A slow or broken list leaves the proven server running with nothing to choose.
        for list in [
            Fetched::Unreachable,
            Fetched::TooLarge,
            Fetched::Answer {
                status: 200,
                body: b"<html>".to_vec(),
            },
        ] {
            let machine = Machine {
                key: true,
                ..Machine::new(
                    Fixtures::default()
                        .json(LocalServer::Unsloth, "/api/liveness", UNSLOTH_LIVE)
                        .with(LocalServer::Unsloth, "/v1/models", list),
                )
            };
            let state = probe_unsloth(&machine);
            assert!(state.running && state.models.is_empty() && state.hint.is_none());
        }
    }

    fn refusal(status: u16) -> Fetched {
        Fetched::Answer {
            status,
            body: br#"{"error":{"message":"Invalid API Key","code":401}}"#.to_vec(),
        }
    }

    /// The four servers a key is optional for, each with the request their probe starts with and
    /// the answer of a server that works.
    fn optional_servers() -> [(LocalServer, &'static str, &'static str); 4] {
        [
            (LocalServer::Ollama, "/api/tags", TAGS),
            (LocalServer::Lmstudio, "/api/v1/models", LMSTUDIO),
            (LocalServer::Llamaapp, "/v1/models", LLAMAAPP),
            (
                LocalServer::Strata,
                "/metrics?format=prometheus",
                STRATA_METRICS,
            ),
        ]
    }

    #[test]
    fn a_401_or_403_becomes_the_hint_for_the_missing_stored_or_moved_key() {
        for (server, path, _) in optional_servers() {
            for status in [401, 403] {
                // The refusal of Strata's metrics is a hint only where a key says it is Strata.
                let fixtures = || Fixtures::default().with(server, path, refusal(status));
                let ask = |key: bool, bound: bool| {
                    let machine = Machine {
                        key,
                        bound,
                        ..Machine::new(fixtures())
                    };
                    probe(&machine).server(server).clone()
                };
                let expected = |hint| ServerState {
                    hint: Some(hint),
                    key_stored: hint != Hint::KeyMissing,
                    ..ServerState::default()
                };
                if server == LocalServer::Strata {
                    assert_eq!(ask(false, true), ServerState::default(), "{server:?}");
                } else {
                    assert_eq!(ask(false, true), expected(Hint::KeyMissing), "{server:?}");
                }
                assert_eq!(ask(true, true), expected(Hint::KeyRejected), "{server:?}");
                assert_eq!(ask(true, false), expected(Hint::KeyAddress), "{server:?}");
                assert!(!ask(true, true).running);
            }
        }
        // Strata with public metrics and a protected model list: the key is missing for sure.
        let machine = Machine::new(
            Fixtures::default()
                .json(
                    LocalServer::Strata,
                    "/metrics?format=prometheus",
                    STRATA_METRICS,
                )
                .with(LocalServer::Strata, "/v1/models", refusal(403)),
        );
        assert_eq!(probe_strata(&machine).hint, Some(Hint::KeyMissing));
        // LM Studio's older endpoint answers 401 as well.
        let machine = Machine::new(
            Fixtures::default()
                .json(LocalServer::Lmstudio, "/api/v1/models", "{}")
                .with(LocalServer::Lmstudio, "/v1/models", refusal(401)),
        );
        assert_eq!(probe_lmstudio(&machine).hint, Some(Hint::KeyMissing));
    }

    #[test]
    fn a_server_that_wants_no_key_is_probed_as_before() {
        // Without a stored key and with one: the same state, and the key is no reason to hint.
        for (server, path, body) in optional_servers() {
            for key in [false, true] {
                let machine = Machine {
                    key,
                    ..Machine::new(
                        Fixtures::default()
                            .json(server, path, body)
                            .json(server, "/v1/models", OPENAI)
                            .json(server, "/api/ps", PS),
                    )
                };
                let state = probe(&machine).server(server).clone();
                assert!(state.running, "{server:?}");
                assert_eq!(state.hint, None, "{server:?}");
                assert_eq!(state.key_stored, key, "{server:?}");
            }
        }
        // Ollama without a key, exactly the answer it gave before: nothing but its models.
        let machine = Machine::new(
            Fixtures::default()
                .json(LocalServer::Ollama, "/api/tags", TAGS)
                .json(LocalServer::Ollama, "/api/ps", PS),
        );
        let state = probe(&machine).ollama;
        assert_eq!(state, probe_ollama(&machine));
        assert!(state.running && !state.key_stored && state.hint.is_none());
        assert_eq!(state.models.len(), 3);
    }

    #[test]
    fn another_service_on_port_8888_is_no_unsloth() {
        // Jupyter, any OpenAI server and a service that merely names Unsloth in its page.
        for (status, body) in [
            (200, r#"{"version":"2.0","server":"jupyter"}"#),
            (200, r#"{"service":"Unsloth"}"#),
            (200, r#"{"service":"unsloth ui backend"}"#),
            (200, r#"{"status":"alive"}"#),
            (200, "<html>Unsloth UI Backend</html>"),
            (200, ""),
            (404, UNSLOTH_LIVE),
            (500, UNSLOTH_LIVE),
        ] {
            let machine = Machine {
                key: true,
                ..Machine::new(
                    Fixtures::default()
                        .with(
                            LocalServer::Unsloth,
                            "/api/liveness",
                            Fetched::Answer {
                                status,
                                body: body.as_bytes().to_vec(),
                            },
                        )
                        .json(LocalServer::Unsloth, "/v1/models", UNSLOTH_MODELS),
                )
            };
            let state = probe_unsloth(&machine);
            assert!(!state.running && state.hint.is_none(), "{status} {body}");
            assert_eq!(lock(&machine.fixtures.asked).len(), 1, "{status} {body}");
        }
        // A server that answers /v1/models only is no Unsloth either.
        let only_models =
            Fixtures::default().json(LocalServer::Unsloth, "/v1/models", UNSLOTH_MODELS);
        assert!(!probe_unsloth(&Machine::new(only_models)).running);
    }

    #[test]
    fn a_program_that_runs_without_its_server_gets_a_hint() {
        let mut machine = Machine::new(Fixtures::default());
        machine.names = ["System", "lm studio", "strata-desktop", "ollama app"]
            .map(str::to_owned)
            .to_vec();
        machine.start = true;
        let state = probe(&machine);
        for server in [
            LocalServer::Lmstudio,
            LocalServer::Strata,
            LocalServer::Ollama,
        ] {
            assert!(!state.server(server).running);
            assert_eq!(state.server(server).hint, Some(Hint::AppOnly), "{server:?}");
        }
        // A running tray app takes no second start; LM Studio's command does.
        assert!(state.lmstudio.startable);
        assert!(!state.strata.startable && !state.ollama.startable);
        // Programs that do not run get no hint.
        assert_eq!(state.llamaapp.hint, None);
        assert_eq!(state.unsloth.hint, None);
        machine.start = false;
        assert!(!probe(&machine).lmstudio.startable);
    }

    #[test]
    fn a_server_that_answers_has_no_hint_and_a_remote_address_is_not_judged_by_this_machine() {
        let mut machine = Machine::new(Fixtures::default().json(
            LocalServer::Ollama,
            "/api/tags",
            r#"{"models":[]}"#,
        ));
        machine.names = ["ollama", "lm studio"].map(str::to_owned).to_vec();
        let state = probe(&machine);
        assert!(state.ollama.running && state.ollama.hint.is_none());
        assert_eq!(state.lmstudio.hint, Some(Hint::AppOnly));
        // A server on another computer: a program of its name here says nothing.
        machine.local = false;
        let state = probe(&machine);
        assert_eq!(state.lmstudio.hint, None);
        assert!(!state.lmstudio.startable);
    }

    #[test]
    fn a_server_that_is_off_is_offered_a_start_only_where_it_would_be_found() {
        let mut machine = Machine::new(Fixtures::default().json(
            LocalServer::Ollama,
            "/api/tags",
            r#"{"models":[]}"#,
        ));
        machine.start = true;
        let state = probe(&machine);
        // Off and not running as a program: a start helps. A server that answers needs none.
        assert!(state.llamaapp.startable && state.magnitude.startable);
        // What is installed is looked up once for all servers.
        assert_eq!(machine.asked.get(), 1);
        assert!(!state.ollama.startable);
        assert!(state.strata.app && !state.llamaapp.app);
        // Another port: only LM Studio's own command knows where to serve.
        machine.custom = vec![LocalServer::Llamaapp, LocalServer::Lmstudio];
        let state = probe(&machine);
        assert!(!state.llamaapp.startable && state.lmstudio.startable);
        // Another computer: nothing is started or opened here.
        machine.local = false;
        let state = probe(&machine);
        for server in LocalServer::ALL {
            let found = state.server(server);
            assert!(!found.startable && !found.app, "{server:?}");
        }
    }

    #[test]
    fn magnitude_running_without_its_service_gets_no_start() {
        let mut machine = Machine::new(Fixtures::default());
        machine.names = vec!["magnitude".to_owned()];
        machine.start = true;
        let state = probe(&machine);
        assert_eq!(state.magnitude.hint, Some(Hint::AppOnly));
        assert!(!state.magnitude.startable);
    }

    #[test]
    fn the_process_list_is_read_only_when_a_server_could_use_it() {
        struct Counting(Mutex<u32>);
        impl Fetch for Counting {
            fn get(&self, _: LocalServer, _: &str) -> Fetched {
                Fetched::Unreachable
            }
            fn is_local(&self, _: LocalServer) -> bool {
                false
            }
            fn process_names(&self) -> Vec<String> {
                *lock(&self.0) += 1;
                Vec::new()
            }
        }
        let counting = Counting(Mutex::new(0));
        probe(&counting);
        assert_eq!(*lock(&counting.0), 0);
        let local = Machine::new(Fixtures::default());
        assert_eq!(probe(&local), LocalLlmState::default());
    }

    /// A server that accepts the connection and never answers: the probe must come back after the
    /// time limit with "unreachable", not hang, and the others must not wait for it.
    #[test]
    fn a_port_that_accepts_and_never_answers_ends_at_the_time_limit() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        // The held connections stay open until the test ends.
        let held = Arc::new(Mutex::new(Vec::new()));
        let keep = Arc::clone(&held);
        thread::spawn(move || {
            while let Ok((stream, _)) = listener.accept() {
                lock(&keep).push(stream);
            }
        });
        let book = Arc::new(LocalAddressBook::default());
        book.set(
            LocalServer::Lmstudio,
            Some(&format!("http://127.0.0.1:{port}")),
        )
        .unwrap();
        let fetch = HttpFetch::new(Arc::clone(&book), None);
        let started = Instant::now();
        let state = probe_lmstudio(&fetch);
        let took = started.elapsed();
        assert_eq!(state, ServerState::default());
        assert!(took >= REQUEST_LIMIT / 2, "{took:?}");
        // No second request after the first one got no answer: one limit, with room for a slow
        // machine.
        assert!(took < REQUEST_LIMIT * 3, "{took:?}");
        drop(held);
    }

    /// The key goes as a bearer header to Unsloth's API paths only: not to its liveness check, and
    /// no other server is sent one.
    #[test]
    fn the_key_is_sent_to_unsloth_api_paths_only() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        fn serve_once(reply: &'static [u8]) -> (u16, mpsc::Receiver<String>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let (tx, rx) = mpsc::channel();
            thread::spawn(move || {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut buffer = [0u8; 4096];
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    let _ = tx.send(String::from_utf8_lossy(&buffer[..read]).into_owned());
                    let _ = stream.write_all(reply);
                }
            });
            (port, rx)
        }
        const OK: &[u8] = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"data\":[]}";
        let keychain = Arc::new(Keys::default());
        let keys = Arc::new(LocalKeys::new(keychain));
        keys.set(LocalServer::Unsloth, "sk-unsloth-TESTMARKER")
            .unwrap();
        let book = Arc::new(LocalAddressBook::default());
        let fetch = HttpFetch::new(Arc::clone(&book), Some(keys));
        assert!(fetch.key_stored(LocalServer::Unsloth));
        assert!(!fetch.key_stored(LocalServer::Ollama));
        let ask = |server: LocalServer, path: &str| {
            let (port, asked) = serve_once(OK);
            book.set(server, Some(&format!("http://127.0.0.1:{port}")))
                .unwrap();
            // The key was entered for this address.
            book.bind_key(LocalServer::Unsloth).unwrap();
            fetch.get(server, path);
            asked
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .to_ascii_lowercase()
        };
        let request = ask(LocalServer::Unsloth, "/v1/models");
        assert!(request.starts_with("get /v1/models http/1.1"), "{request}");
        assert!(
            request.contains("authorization: bearer sk-unsloth-testmarker"),
            "{request}"
        );
        let request = ask(LocalServer::Unsloth, "/api/liveness");
        assert!(!request.contains("authorization"), "{request}");
        assert!(!request.contains("testmarker"), "{request}");
        let request = ask(LocalServer::Ollama, "/v1/models");
        assert!(!request.contains("authorization"), "{request}");
    }

    /// A server that wants no key is asked without one; only an answer of 401 repeats the request
    /// with the stored key, and a key bound to another address is not sent at all.
    #[test]
    fn an_optional_key_follows_a_refusal_and_only_to_its_own_address() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        /// Answers each connection in turn from `replies` and reports every request.
        fn serve(replies: &'static [&'static [u8]]) -> (u16, mpsc::Receiver<String>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let (tx, rx) = mpsc::channel();
            thread::spawn(move || {
                for reply in replies {
                    let Ok((mut stream, _)) = listener.accept() else {
                        return;
                    };
                    let mut buffer = [0u8; 4096];
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    let _ = tx.send(String::from_utf8_lossy(&buffer[..read]).to_ascii_lowercase());
                    let _ = stream.write_all(reply);
                }
            });
            (port, rx)
        }
        const DENIED: &[u8] =
            b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        const OK: &[u8] =
            b"HTTP/1.1 200 OK\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{\"models\":[]}";
        let keys = Arc::new(LocalKeys::new(Arc::new(Keys::default())));
        keys.set(LocalServer::Ollama, "ollama-TESTMARKER").unwrap();
        let book = Arc::new(LocalAddressBook::default());
        let fetch = HttpFetch::new(Arc::clone(&book), Some(keys));
        let at = |port: u16| {
            book.set(
                LocalServer::Ollama,
                Some(&format!("http://127.0.0.1:{port}")),
            )
            .unwrap();
        };
        // A server that wants none: one plain request, no key on the wire.
        let (port, asked) = serve(&[OK]);
        at(port);
        book.bind_key(LocalServer::Ollama).unwrap();
        assert!(matches!(
            fetch.get(LocalServer::Ollama, "/api/tags"),
            Fetched::Answer { status: 200, .. }
        ));
        let request = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!request.contains("authorization"), "{request}");
        assert!(asked.recv_timeout(Duration::from_millis(200)).is_err());
        // One that refuses: the same request again, now with the bearer key.
        let (port, asked) = serve(&[DENIED, OK]);
        at(port);
        book.bind_key(LocalServer::Ollama).unwrap();
        assert!(matches!(
            fetch.get(LocalServer::Ollama, "/api/tags"),
            Fetched::Answer { status: 200, .. }
        ));
        let plain = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        let keyed = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!plain.contains("authorization") && !plain.contains("testmarker"));
        assert!(
            keyed.contains("authorization: bearer ollama-testmarker"),
            "{keyed}"
        );
        // The same refusal at an address the key was not entered for: the answer is 401 and the
        // key stays home.
        let (port, asked) = serve(&[DENIED]);
        at(port);
        assert!(!fetch.key_bound(LocalServer::Ollama));
        assert!(matches!(
            fetch.get(LocalServer::Ollama, "/api/tags"),
            Fetched::Answer { status: 401, .. }
        ));
        let request = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!request.contains("authorization") && !request.contains("testmarker"));
        assert!(asked.recv_timeout(Duration::from_millis(200)).is_err());
        // Another server's key is never sent to this one: LM Studio has none stored.
        let (port, asked) = serve(&[DENIED]);
        book.set(
            LocalServer::Lmstudio,
            Some(&format!("http://127.0.0.1:{port}")),
        )
        .unwrap();
        book.bind_key(LocalServer::Lmstudio).unwrap();
        fetch.get(LocalServer::Lmstudio, "/api/v1/models");
        let request = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!request.contains("authorization") && !request.contains("testmarker"));
        assert!(asked.recv_timeout(Duration::from_millis(200)).is_err());
    }

    /// Answers every connection with `reply` until the test ends and reports each request.
    fn serve_always(reply: &'static [u8]) -> (u16, mpsc::Receiver<String>) {
        use std::io::{Read as _, Write as _};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            while let Ok((mut stream, _)) = listener.accept() {
                let mut buffer = [0u8; 4096];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let _ = tx.send(String::from_utf8_lossy(&buffer[..read]).to_ascii_lowercase());
                let _ = stream.write_all(reply);
            }
        });
        (port, rx)
    }

    /// The key is bound to the address, not to the service answering there: one that refused it
    /// is not sent it by the next probes, until the window asks for a refresh, a key is entered
    /// again or the address changes.
    #[test]
    fn a_service_that_refuses_the_key_is_not_asked_with_it_again_until_a_refresh() {
        const DENIED: &[u8] = b"HTTP/1.1 403 Forbidden
Content-Length: 2
Connection: close

{}";
        let keys = Arc::new(LocalKeys::new(Arc::new(Keys::default())));
        keys.set(LocalServer::Llamaapp, "llama-TESTMARKER").unwrap();
        let book = Arc::new(LocalAddressBook::default());
        let fetch = HttpFetch::new(Arc::clone(&book), Some(keys));
        let (port, asked) = serve_always(DENIED);
        let address = format!("http://127.0.0.1:{port}");
        book.set(LocalServer::Llamaapp, Some(&address)).unwrap();
        book.bind_key(LocalServer::Llamaapp).unwrap();
        let count = |asked: &mpsc::Receiver<String>| {
            let mut requests = Vec::new();
            while let Ok(request) = asked.recv_timeout(Duration::from_millis(300)) {
                requests.push(request);
            }
            requests
        };
        // The first probe: plain, then with the key; the refusal stays.
        assert!(matches!(
            fetch.get(LocalServer::Llamaapp, "/v1/models"),
            Fetched::Answer { status: 403, .. }
        ));
        let first = count(&asked);
        assert_eq!(first.len(), 2);
        assert!(first[1].contains("bearer llama-testmarker"));
        // The background probes after it: plain only, never the key.
        for _ in 0..3 {
            fetch.get(LocalServer::Llamaapp, "/v1/models");
        }
        let later = count(&asked);
        assert_eq!(later.len(), 3);
        assert!(later
            .iter()
            .all(|request| !request.contains("authorization")));
        // Entering a key again (the command forgets the notes) tries it once more, and so does a
        // new address.
        book.forget_refusals();
        fetch.get(LocalServer::Llamaapp, "/v1/models");
        assert_eq!(count(&asked).len(), 2);
        let (other, asked_there) = serve_always(DENIED);
        book.set(
            LocalServer::Llamaapp,
            Some(&format!("http://127.0.0.1:{other}")),
        )
        .unwrap();
        book.bind_key(LocalServer::Llamaapp).unwrap();
        fetch.get(LocalServer::Llamaapp, "/v1/models");
        assert_eq!(count(&asked).len(), 0);
        assert_eq!(count(&asked_there).len(), 2);
        assert!(!fetch.key_needed(LocalServer::Llamaapp));
    }

    /// The window refreshes at every focus: that only probes, and the note of a refusal stays, so
    /// a service that refused the key does not get it again after each focus.
    #[test]
    fn a_refresh_does_not_hand_the_key_to_a_service_that_refused_it() {
        const DENIED: &[u8] = b"HTTP/1.1 401 Unauthorized
Content-Length: 2
Connection: close

{}";
        let keys = Arc::new(LocalKeys::new(Arc::new(Keys::default())));
        keys.set(LocalServer::Llamaapp, "llama-TESTMARKER").unwrap();
        let book = Arc::new(LocalAddressBook::default());
        let fetch = Arc::new(HttpFetch::new(Arc::clone(&book), Some(keys)));
        let (port, asked) = serve_always(DENIED);
        book.set(
            LocalServer::Llamaapp,
            Some(&format!("http://127.0.0.1:{port}")),
        )
        .unwrap();
        book.bind_key(LocalServer::Llamaapp).unwrap();
        let monitor = LocalLlmMonitor::default();
        *lock(&monitor.fetch) = Some(Arc::clone(&fetch) as Arc<dyn Fetch>);
        let drain = |asked: &mpsc::Receiver<String>| {
            let mut requests = Vec::new();
            while let Ok(request) = asked.recv_timeout(Duration::from_millis(300)) {
                requests.push(request);
            }
            requests
        };
        // The first probe notes the refusal (plain, then with the key).
        monitor.refresh();
        assert_eq!(drain(&asked).len(), 2);
        assert!(book.key_refused(
            LocalServer::Llamaapp,
            book.current().base(LocalServer::Llamaapp)
        ));
        // Every later refresh, as at each focus of the window, asks plain only.
        for _ in 0..3 {
            monitor.refresh();
        }
        let later = drain(&asked);
        assert_eq!(later.len(), 3);
        assert!(later
            .iter()
            .all(|request| !request.contains("authorization") && !request.contains("testmarker")));
        // A new key forgets the note, and then the key is sent once more.
        book.forget_refusals();
        monitor.refresh();
        let again = drain(&asked);
        assert_eq!(again.len(), 2);
        assert!(again[1].contains("bearer llama-testmarker"));
    }

    /// A refusal of the key sticks (the key is never sent again) but does not block a start once
    /// the server answers without one.
    #[test]
    fn a_server_that_answers_without_a_key_after_a_refusal_is_noted_open() {
        const OK: &[u8] = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        let book = Arc::new(LocalAddressBook::default());
        let fetch = HttpFetch::new(Arc::clone(&book), None);
        let (port, _asked) = serve_always(OK);
        let base = format!("http://127.0.0.1:{port}");
        book.set(LocalServer::Llamaapp, Some(&base)).unwrap();
        let base = book.current().base(LocalServer::Llamaapp).to_owned();
        book.note_key_refused(LocalServer::Llamaapp, &base);
        assert!(!book.answers_without_key(LocalServer::Llamaapp, &base));
        fetch.get(LocalServer::Llamaapp, "/v1/models");
        assert!(book.key_refused(LocalServer::Llamaapp, &base));
        assert!(book.answers_without_key(LocalServer::Llamaapp, &base));
        book.forget_refusals();
        assert!(!book.answers_without_key(LocalServer::Llamaapp, &base));
    }

    /// A server that answers only with its key is marked, and the mark follows the answers.
    #[test]
    fn a_server_that_answers_only_with_its_key_is_marked() {
        const DENIED: &[u8] = b"HTTP/1.1 401 Unauthorized
Content-Length: 2
Connection: close

{}";
        const OK: &[u8] = b"HTTP/1.1 200 OK
Content-Length: 13
Connection: close

{\"models\":[]}";
        let keys = Arc::new(LocalKeys::new(Arc::new(Keys::default())));
        keys.set(LocalServer::Ollama, "proxy-TESTMARKER").unwrap();
        let book = Arc::new(LocalAddressBook::default());
        let fetch = HttpFetch::new(Arc::clone(&book), Some(keys));
        // A proxy that wants the key: plain 401, then 200 with it, again and again.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            use std::io::{Read as _, Write as _};
            while let Ok((mut stream, _)) = listener.accept() {
                let mut buffer = [0u8; 4096];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_ascii_lowercase();
                let _ = stream.write_all(if request.contains("bearer proxy-testmarker") {
                    OK
                } else {
                    DENIED
                });
            }
        });
        book.set(
            LocalServer::Ollama,
            Some(&format!("http://127.0.0.1:{port}")),
        )
        .unwrap();
        book.bind_key(LocalServer::Ollama).unwrap();
        assert!(!fetch.key_needed(LocalServer::Ollama));
        assert!(matches!(
            fetch.get(LocalServer::Ollama, "/api/tags"),
            Fetched::Answer { status: 200, .. }
        ));
        assert!(fetch.key_needed(LocalServer::Ollama));
        // The probe's state carries it, only for a server that runs.
        let state = probe(&fetch);
        assert!(state.ollama.running && state.ollama.key_needed && state.ollama.key_stored);
        assert!(!state.lmstudio.key_needed && !state.unsloth.key_needed);
        // An address with no mark yet, and the flag leaves the JSON when it is false.
        book.set(LocalServer::Ollama, None).unwrap();
        assert!(!fetch.key_needed(LocalServer::Ollama));
        let json = serde_json::to_value(ServerState::default()).unwrap();
        assert!(json.get("keyNeeded").is_none());
        let needed = ServerState {
            key_needed: true,
            ..ServerState::default()
        };
        assert_eq!(serde_json::to_value(needed).unwrap()["keyNeeded"], true);
    }

    /// An address changed after the key was entered (by whoever): the key is not sent to the new
    /// one, whatever listens there; entering it again binds it to the new address.
    #[test]
    fn a_changed_address_gets_no_key_until_it_is_entered_again() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        fn serve_once() -> (u16, mpsc::Receiver<String>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let (tx, rx) = mpsc::channel();
            thread::spawn(move || {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut buffer = [0u8; 4096];
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    let _ = tx.send(String::from_utf8_lossy(&buffer[..read]).into_owned());
                    let _ = stream.write_all(
                        b"HTTP/1.1 200 OK
Content-Length: 11
Connection: close

{\"data\":[]}",
                    );
                }
            });
            (port, rx)
        }
        let keys = Arc::new(LocalKeys::new(Arc::new(Keys::default())));
        keys.set(LocalServer::Unsloth, "sk-unsloth-TESTMARKER")
            .unwrap();
        let book = Arc::new(LocalAddressBook::default());
        let fetch = HttpFetch::new(Arc::clone(&book), Some(keys));
        let ask = |bind: bool| {
            let (port, asked) = serve_once();
            book.set(
                LocalServer::Unsloth,
                Some(&format!("http://127.0.0.1:{port}")),
            )
            .unwrap();
            if bind {
                book.bind_key(LocalServer::Unsloth).unwrap();
            }
            let bound = fetch.key_bound(LocalServer::Unsloth);
            fetch.get(LocalServer::Unsloth, "/v1/models");
            let request = asked
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .to_ascii_lowercase();
            (bound, request)
        };
        let (bound, request) = ask(true);
        assert!(bound && request.contains("bearer sk-unsloth-testmarker"));
        // The address moves (a redirect through the window, say): the key stays home.
        let (bound, request) = ask(false);
        assert!(!bound);
        assert!(!request.contains("authorization"), "{request}");
        assert!(!request.contains("testmarker"), "{request}");
        // The key is still in the keychain, so the state says what to do.
        assert!(fetch.key_stored(LocalServer::Unsloth));
        // Entered again for the new address, it goes there.
        let (bound, request) = ask(true);
        assert!(bound && request.contains("bearer sk-unsloth-testmarker"));
    }

    /// The app's fetch at an address set in Settings: the request goes there, carries no
    /// credentials or cookies, and a redirect to another host is not followed. The test server
    /// is this test's own, on 127.0.0.1 with a free port (another address than the default).
    #[test]
    fn the_probe_goes_to_the_address_in_settings_without_credentials() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        fn serve(reply: &'static [u8]) -> (u16, mpsc::Receiver<String>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let (tx, rx) = mpsc::channel();
            thread::spawn(move || {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut buffer = [0u8; 4096];
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    let _ = tx.send(String::from_utf8_lossy(&buffer[..read]).into_owned());
                    let _ = stream.write_all(reply);
                }
            });
            (port, rx)
        }
        let book = Arc::new(LocalAddressBook::default());
        let fetch = HttpFetch::new(Arc::clone(&book), None);
        assert!(!fetch.custom(LocalServer::Ollama));
        let (port, asked) = serve(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{\"models\":[]}",
        );
        book.set(
            LocalServer::Ollama,
            Some(&format!("http://127.0.0.1:{port}/")),
        )
        .unwrap();
        assert!(fetch.custom(LocalServer::Ollama));
        assert_eq!(
            fetch.get(LocalServer::Ollama, "/api/tags"),
            Fetched::Answer {
                status: 200,
                body: br#"{"models":[]}"#.to_vec()
            }
        );
        let request = asked
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .to_ascii_lowercase();
        assert!(
            request.starts_with("get /api/tags http/1.1\r\n"),
            "{request}"
        );
        assert!(
            request.contains(&format!("host: 127.0.0.1:{port}")),
            "{request}"
        );
        assert!(!request.contains("authorization"), "{request}");
        assert!(!request.contains("cookie"), "{request}");
        // A redirect to another host is an answer of its own, never followed.
        let (port, _asked) = serve(
            b"HTTP/1.1 307 Temporary Redirect\r\nLocation: http://example.org/api/tags\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        book.set(
            LocalServer::Ollama,
            Some(&format!("http://127.0.0.1:{port}")),
        )
        .unwrap();
        assert!(matches!(
            fetch.get(LocalServer::Ollama, "/api/tags"),
            Fetched::Answer { status: 307, .. }
        ));
    }

    /// The real client against a one-shot server on 127.0.0.1, so the limits are measured, not
    /// assumed. The server stands in for both ports: the test calls [`get`] directly.
    #[test]
    fn the_http_client_reads_bounded_answers() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        fn serve(reply: Vec<u8>) -> u16 {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            thread::spawn(move || {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut buffer = [0u8; 1024];
                    let _ = stream.read(&mut buffer);
                    let _ = stream.write_all(&reply);
                }
            });
            port
        }
        let client = HttpFetch::default().client.unwrap();
        let body = br#"{"models":[]}"#;
        let mut reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        reply.extend_from_slice(body);
        let port = serve(reply);
        let fetched = tauri::async_runtime::block_on(get(
            &client,
            &format!("http://127.0.0.1:{port}/api/tags"),
        ));
        assert_eq!(
            fetched,
            Fetched::Answer {
                status: 200,
                body: body.to_vec()
            }
        );
        // Too large by its header.
        let port = serve(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                BODY_LIMIT + 1
            )
            .into_bytes(),
        );
        let fetched =
            tauri::async_runtime::block_on(get(&client, &format!("http://127.0.0.1:{port}/")));
        assert_eq!(fetched, Fetched::TooLarge);
        // A redirect is not followed.
        let port = serve(
            b"HTTP/1.1 302 Found\r\nLocation: http://example.org/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_vec(),
        );
        let fetched =
            tauri::async_runtime::block_on(get(&client, &format!("http://127.0.0.1:{port}/")));
        assert!(matches!(fetched, Fetched::Answer { status: 302, .. }));
        // A closed port is unreachable.
        let closed = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = closed.local_addr().unwrap().port();
        drop(closed);
        let fetched =
            tauri::async_runtime::block_on(get(&client, &format!("http://127.0.0.1:{port}/")));
        assert_eq!(fetched, Fetched::Unreachable);
    }
}
