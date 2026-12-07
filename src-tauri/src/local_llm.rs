//! Whether a local LLM server answers and which models it has (ADR 0022): Ollama, LM Studio,
//! Llama (llama.app) and Strata at their addresses ([`crate::local_address`]), by default `127.0.0.1:11434`,
//! `127.0.0.1:1234`, `127.0.0.1:9931` and `127.0.0.1:8080` on this machine, or another computer in the network set
//! in Settings.
//!
//! One thread probes the servers every [`POLL_INTERVAL`] ([`SAVING_INTERVAL`] while the machine
//! runs on battery) and emits [`EVENT`] only when the state changed; `local_llm_status` returns
//! the last state, `local_llm_refresh` probes at once (the window calls it when it gains focus,
//! Settings after a new address). A probe that ran while the address changed is dropped.
//!
//! The requests carry no credentials and no cookies, use no proxy, follow no redirects (not to
//! another host, not on the same one), have a short time limit and a bounded body. The answers
//! are untrusted input: parsed into a fixed shape, at most [`MAX_MODELS`] models per server, ids
//! that fail [`crate::start_model::valid_id`] dropped. The frontend never talks to the servers
//! itself; the CSP stays as it is.

use std::collections::HashSet;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::local_address::LocalAddressBook;
use crate::lock;
use crate::model_fit::{self, Fit, Hardware};
use crate::start_model::{valid_id, LocalServer};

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
}

impl LocalModel {
    fn new(id: &str, label: String, loaded: bool, size: Option<u64>) -> Self {
        Self {
            id: id.to_owned(),
            label,
            loaded,
            size,
            fit: Fit::default(),
        }
    }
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
}

/// What the window gets: `{ ollama: Server, lmstudio: Server, llamaapp: Server, strata: Server }`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLlmState {
    pub ollama: ServerState,
    pub lmstudio: ServerState,
    pub llamaapp: ServerState,
    pub strata: ServerState,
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

/// A size in bytes from a JSON number; 0, negative and fractional values are no size.
fn size_of(value: Option<&Value>) -> Option<u64> {
    value?.as_u64().filter(|size| *size > 0)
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
        Some(LocalModel::new(
            name,
            clean_label(name),
            false,
            size_of(entry.get("size")),
        ))
    })))
}

/// Ollama `GET /api/ps`: the names of the models in memory.
pub fn parse_ollama_ps(body: &[u8]) -> HashSet<String> {
    let mut keep = None;
    let Some(models) = array(body, "models", &mut keep) else {
        return HashSet::new();
    };
    models
        .iter()
        .take(MAX_MODELS)
        .filter_map(|entry| {
            entry
                .get("name")
                .or_else(|| entry.get("model"))?
                .as_str()
                .map(str::to_owned)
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
        Some(LocalModel::new(
            id,
            clean_label(id),
            loaded,
            meta_size(entry),
        ))
    })))
}

/// Ollama: running when `/api/tags` answers with its JSON; `loaded` from `/api/ps`.
pub fn probe_ollama(fetch: &dyn Fetch) -> ServerState {
    let tags = fetch.get(LocalServer::Ollama, "/api/tags");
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
            model.loaded = loaded.contains(&model.id);
        }
    }
    ServerState {
        running: true,
        models,
        custom: false,
    }
}

/// LM Studio: `/api/v1/models`, falling back to `/v1/models` when the server answers but not
/// with the newer endpoint's shape (an older server). Nothing listening: no second request.
pub fn probe_lmstudio(fetch: &dyn Fetch) -> ServerState {
    let current = fetch.get(LocalServer::Lmstudio, "/api/v1/models");
    if let Some(models) = current.ok_body().and_then(parse_lmstudio) {
        return ServerState {
            running: true,
            models,
            custom: false,
        };
    }
    if !current.answered() {
        return ServerState::default();
    }
    match fetch
        .get(LocalServer::Lmstudio, "/v1/models")
        .ok_body()
        .and_then(parse_openai_models)
    {
        Some(models) => ServerState {
            running: true,
            models,
            custom: false,
        },
        None => ServerState::default(),
    }
}

/// Llama (llama.app): running when `/v1/models` answers with the OpenAI list. The server's own
/// `/health` is not asked: it says nothing about the models, and an `--api-key` makes both refuse
/// the credential-free request alike.
pub fn probe_llamaapp(fetch: &dyn Fetch) -> ServerState {
    match fetch
        .get(LocalServer::Llamaapp, "/v1/models")
        .ok_body()
        .and_then(parse_llamaapp_models)
    {
        Some(models) => ServerState {
            running: true,
            models,
            custom: false,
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
/// the models are the OpenAI list of `/v1/models` (the one model the server serves). A server
/// with an API key refuses the credential-free request and counts as not found. Anything else
/// answering on the port is no Strata, and no second request is made for it.
pub fn probe_strata(fetch: &dyn Fetch) -> ServerState {
    let proof = fetch.get(LocalServer::Strata, "/metrics?format=prometheus");
    if !proof.ok_body().is_some_and(is_strata_metrics) {
        return ServerState::default();
    }
    let models = fetch
        .get(LocalServer::Strata, "/v1/models")
        .ok_body()
        .and_then(parse_openai_models)
        .unwrap_or_default();
    ServerState {
        running: true,
        models,
        custom: false,
    }
}

/// The servers, one after the other, each marked with whether its address is the default.
pub fn probe(fetch: &dyn Fetch) -> LocalLlmState {
    let mut state = LocalLlmState {
        ollama: probe_ollama(fetch),
        lmstudio: probe_lmstudio(fetch),
        llamaapp: probe_llamaapp(fetch),
        strata: probe_strata(fetch),
    };
    state.ollama.custom = fetch.custom(LocalServer::Ollama);
    state.lmstudio.custom = fetch.custom(LocalServer::Lmstudio);
    state.llamaapp.custom = fetch.custom(LocalServer::Llamaapp);
    state.strata.custom = fetch.custom(LocalServer::Strata);
    rate_models(&mut state, fetch.hardware());
    state
}

/// Sets every model's traffic light for `hardware` ([`crate::model_fit::assess`]).
pub fn rate_models(state: &mut LocalLlmState, hardware: Option<Hardware>) {
    for server in [
        &mut state.ollama,
        &mut state.lmstudio,
        &mut state.llamaapp,
        &mut state.strata,
    ] {
        for model in &mut server.models {
            model.fit = model_fit::assess(hardware, model.size);
        }
    }
}

/// The app's [`Fetch`]: reqwest at the servers' addresses ([`LocalAddressBook`], read at every
/// request), no proxy, no redirects, no credentials, [`REQUEST_LIMIT`], [`BODY_LIMIT`]. Blocks
/// the calling thread, which must not be an async task.
pub struct HttpFetch {
    client: Option<reqwest::Client>,
    addresses: Arc<LocalAddressBook>,
}

impl Default for HttpFetch {
    fn default() -> Self {
        Self::new(Arc::default())
    }
}

impl HttpFetch {
    pub fn new(addresses: Arc<LocalAddressBook>) -> Self {
        crate::updates::ensure_crypto_provider();
        let client = reqwest::Client::builder()
            .user_agent(format!("Hangar/{}", env!("CARGO_PKG_VERSION")))
            .timeout(REQUEST_LIMIT)
            .connect_timeout(REQUEST_LIMIT)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .ok();
        Self { client, addresses }
    }
}

impl Fetch for HttpFetch {
    fn get(&self, server: LocalServer, path: &str) -> Fetched {
        let Some(client) = &self.client else {
            return Fetched::Unreachable;
        };
        let url = format!("{}{path}", self.addresses.current().base(server));
        tauri::async_runtime::block_on(get(client, &url))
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
                    thread::sleep(STOP_CHECK.min(until.saturating_duration_since(Instant::now())));
                }
                if stop.load(Ordering::Relaxed) {
                    return;
                }
            })
            .map(drop)
    }

    /// Probes at once, as `local_llm_refresh` does: the new state and whether it changed (for
    /// the event). Before [`Self::start`] the last state, unchanged. Blocks for up to four
    /// requests (a second round when the address changed meanwhile), so never on the main
    /// thread.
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
    use std::collections::HashMap;
    use std::sync::mpsc;

    use super::*;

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
                models: Vec::new(),
                custom: false,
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
        assert_eq!(
            *lock(&fixtures.asked),
            [
                "Ollama/api/tags",
                "Lmstudio/api/v1/models",
                "Llamaapp/v1/models",
                "Strata/metrics?format=prometheus"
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
                "strata": { "running": false, "custom": false, "models": [] }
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
        fetch.0.store(true, Ordering::Relaxed);
        monitor.stop();
        let (state, changed) = monitor.refresh();
        assert!(changed && state.ollama.running);
    }

    #[test]
    fn battery_slows_the_probe_down() {
        use crate::power::PowerState;
        assert_eq!(interval_for(PowerState::Ac), POLL_INTERVAL);
        assert_eq!(interval_for(PowerState::NoBattery), POLL_INTERVAL);
        assert_eq!(interval_for(PowerState::Battery), SAVING_INTERVAL);
        assert_eq!(interval_for(PowerState::Saver), SAVING_INTERVAL);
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
        let fetch = HttpFetch::new(Arc::clone(&book));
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
