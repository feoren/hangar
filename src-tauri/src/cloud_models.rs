//! Cloud providers as a model source (ADR 0038): the provider's API key in the OS keychain and
//! the provider's list of models for the start menu. Version 1 knows OpenRouter only
//! ([`CloudProvider`]).
//!
//! The key is entered once in Settings and lives only in the keychain under
//! [`CloudProvider::account`]. The window can store and delete it and ask whether one is stored;
//! it never gets the value back. No key is ever logged or put into an error text.
//!
//! The model list is OpenRouter's public `GET /api/v1/models`: no key, no account data, only the
//! plain user agent `Hangar`. It is fetched only while a key is stored and only when the window
//! asks (the menu's search opens), then kept for [`CACHE_FOR`]; nothing polls. HTTPS only, no
//! redirects, [`REQUEST_LIMIT`], at most [`BODY_LIMIT`]. The answer is untrusted input: parsed into
//! a fixed shape, only models that take tools (an agent cannot work without them), ids that fail
//! [`crate::start_model::valid_id`] dropped, labels cleaned, at most [`MAX_MODELS`].

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::local_llm::Fetched;
use crate::lock;
use crate::secrets::{SecretError, SecretStore, MAX_VALUE_UNITS};
use crate::start_model::{valid_id, CloudProvider};

/// Event sent to the main window after a key was stored or deleted, with the new
/// [`ProviderKeys`].
pub const EVENT: &str = "provider-keys-changed";
/// Time limit of the model list request, connecting included.
pub const REQUEST_LIMIT: Duration = Duration::from_secs(10);
/// Largest model list read; OpenRouter's was 0.9 MB on 2026-11-30.
pub const BODY_LIMIT: usize = 16 * 1024 * 1024;
/// Most models kept; OpenRouter listed 409 with tools on 2026-11-30.
pub const MAX_MODELS: usize = 1000;
/// Longest label kept, in characters.
pub const MAX_LABEL_CHARS: usize = 160;
/// How long a fetched list is used before the next request.
pub const CACHE_FOR: Duration = Duration::from_secs(60 * 60);
/// How long an older list is used after a failed request before the next one.
const RETRY_AFTER: Duration = Duration::from_secs(60);

impl CloudProvider {
    /// The provider's public model list. Fixed here, never from the window.
    pub fn models_url(self) -> &'static str {
        match self {
            Self::Openrouter => "https://openrouter.ai/api/v1/models",
        }
    }
}

/// Whether a key is stored, per provider: all the window ever learns about a key.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderKeys {
    pub openrouter: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum KeyError {
    #[error("The key must not be empty")]
    Empty,
    #[error("The key must not contain spaces or control characters")]
    Invalid,
    #[error("The key is too long for the keychain")]
    TooLong,
    #[error(transparent)]
    Secret(#[from] SecretError),
}

impl Serialize for KeyError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// The key as it is stored: leading and trailing whitespace (from a copy) goes; a key with a
/// space, a line break or another control character inside is refused, since no provider issues
/// one and it would break the variable it goes into.
pub fn checked_key(value: &str) -> Result<&str, KeyError> {
    let value = value.trim();
    if value.is_empty() {
        return Err(KeyError::Empty);
    }
    if value.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(KeyError::Invalid);
    }
    if value.encode_utf16().count() > MAX_VALUE_UNITS {
        return Err(KeyError::TooLong);
    }
    Ok(value)
}

/// Stores the provider's key ([`checked_key`]).
pub fn set_key(
    store: &dyn SecretStore,
    provider: CloudProvider,
    value: &str,
) -> Result<(), KeyError> {
    store.set(provider.account(), checked_key(value)?)?;
    Ok(())
}

/// Deletes the provider's key; deleting what is not there is no error.
pub fn delete_key(store: &dyn SecretStore, provider: CloudProvider) -> Result<(), KeyError> {
    store.delete(provider.account())?;
    Ok(())
}

/// Whether the provider's key is stored; a failing keychain counts as none and goes to the log.
pub fn key_stored(store: &dyn SecretStore, provider: CloudProvider) -> bool {
    store.exists(provider.account()).unwrap_or_else(|error| {
        eprintln!(
            "hangar: the {} key was not checked: {error}",
            provider.name()
        );
        false
    })
}

/// [`key_stored`] for every provider.
pub fn key_status(store: &dyn SecretStore) -> ProviderKeys {
    ProviderKeys {
        openrouter: key_stored(store, CloudProvider::Openrouter),
    }
}

/// One model of a cloud provider: `id` goes into `{model}`, `label` is shown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudModel {
    pub id: String,
    pub label: String,
    /// `supported_parameters` holds `"reasoning"`: the menu offers reasoning efforts for it
    /// where the program takes them ([`crate::start_model::CLOUD_EFFORTS`]).
    pub reasoning: bool,
}

/// A label for display, at most [`MAX_LABEL_CHARS`] ([`crate::start_model::display_label`]).
fn clean_label(text: &str) -> String {
    crate::start_model::display_label(text, MAX_LABEL_CHARS)
}

/// Longest `canonical_slug` kept; OpenRouter's are an id plus a date (`openai/gpt-4-20240101`).
pub const MAX_SLUG_CHARS: usize = 256;

/// A listed model with OpenRouter's `canonical_slug`, the name its rankings use for the model
/// ([`crate::cloud_top`]); variants of one model (`:free`, `:batch`) share it. Never sent to the
/// window.
#[derive(Debug, Clone, PartialEq)]
pub struct ListedModel {
    pub model: CloudModel,
    pub canonical: Option<String>,
    /// What the list says a token costs, for the cost overview ([`crate::cost_service`]).
    pub price: Option<ListedPrice>,
}

/// A model's prices from the list's `pricing` object, in US dollars per million tokens. OpenRouter
/// lists them per token as strings; `-1` (routers, whose price depends on the model they pick) and
/// anything that is not a finite number of 0 or more give no price at all.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ListedPrice {
    pub input: f64,
    pub output: f64,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
    pub cache_write_1h: Option<f64>,
}

const PER_MILLION: f64 = 1_000_000.0;

/// Where the cost overview names these prices from.
pub const PRICE_SOURCE: &str = "OpenRouter model list (openrouter.ai/api/v1/models)";

/// The listed prices as the cost overview's second layer. A cache price the list does not name is
/// the plain input price (no discount is invented), the 1 hour write price falls back to the
/// 5 minute one.
pub fn remote_prices(listed: &[ListedModel], retrieved: &str) -> crate::model_prices::RemotePrices {
    let mut remote = crate::model_prices::RemotePrices::new(PRICE_SOURCE, retrieved);
    for entry in listed {
        let Some(price) = entry.price else {
            continue;
        };
        let write = price.cache_write.unwrap_or(price.input);
        remote.insert(crate::model_prices::ModelPrice {
            id: entry.model.id.clone(),
            input: price.input,
            output: price.output,
            cache_write_5m: Some(write),
            cache_write_1h: Some(price.cache_write_1h.unwrap_or(write)),
            cache_read: Some(price.cache_read.unwrap_or(price.input)),
            fast_factor: None,
            long_above: None,
            long_input: None,
            long_output: None,
        });
    }
    remote
}

/// One entry of `pricing` as dollars per million tokens.
fn per_million(pricing: &Value, name: &str) -> Option<f64> {
    let per_token: f64 = pricing.get(name)?.as_str()?.trim().parse().ok()?;
    let price = per_token * PER_MILLION;
    (price.is_finite() && price >= 0.0).then_some(price)
}

fn listed_price(entry: &Value) -> Option<ListedPrice> {
    let pricing = entry.get("pricing")?;
    Some(ListedPrice {
        input: per_million(pricing, "prompt")?,
        output: per_million(pricing, "completion")?,
        cache_read: per_million(pricing, "input_cache_read"),
        cache_write: per_million(pricing, "input_cache_write"),
        cache_write_1h: per_million(pricing, "input_cache_write_1h"),
    })
}

/// OpenRouter `GET /api/v1/models`: `{ "data": [{ "id": ..., "name": ..., "supported_parameters":
/// ["tools", ...] }] }`. Only models that take tools; valid ids, each once, in the provider's
/// order, at most [`MAX_MODELS`]. `None` when the body is not that shape.
pub fn parse_openrouter(body: &[u8]) -> Option<Vec<CloudModel>> {
    parse_listed(body).map(|listed| listed.into_iter().map(|entry| entry.model).collect())
}

/// A label from a source Hangar does not trust (a stored file), cleaned like the list's labels;
/// the id when nothing is left.
pub(crate) fn checked_label(label: &str, id: &str) -> String {
    let label = clean_label(label);
    if label.is_empty() {
        clean_label(id)
    } else {
        label
    }
}

/// [`parse_openrouter`] with each model's `canonical_slug` (a string of at most
/// [`MAX_SLUG_CHARS`], otherwise none).
pub fn parse_listed(body: &[u8]) -> Option<Vec<ListedModel>> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let entries = value.get("data")?.as_array()?;
    let mut seen = HashSet::new();
    Some(
        entries
            .iter()
            .filter_map(|entry| {
                let id = entry.get("id")?.as_str()?;
                let parameters = entry.get("supported_parameters")?.as_array()?;
                let takes = |name: &str| {
                    parameters
                        .iter()
                        .any(|parameter| parameter.as_str() == Some(name))
                };
                let tools = takes("tools");
                if !tools || !valid_id(id) {
                    return None;
                }
                let label = entry
                    .get("name")
                    .and_then(Value::as_str)
                    .map(clean_label)
                    .filter(|label| !label.is_empty())
                    .unwrap_or_else(|| clean_label(id));
                let canonical = entry
                    .get("canonical_slug")
                    .and_then(Value::as_str)
                    .filter(|slug| !slug.is_empty() && slug.chars().count() <= MAX_SLUG_CHARS)
                    .map(str::to_owned);
                Some(ListedModel {
                    model: CloudModel {
                        id: id.to_owned(),
                        label,
                        reasoning: takes("reasoning"),
                    },
                    canonical,
                    price: listed_price(entry),
                })
            })
            .filter(|entry| seen.insert(entry.model.id.clone()))
            .take(MAX_MODELS)
            .collect(),
    )
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ListError {
    #[error("No {0} key is stored")]
    NoKey(&'static str),
    #[error("{0} did not answer")]
    Unreachable(&'static str),
    #[error("{0} sent a model list Hangar cannot read")]
    BadAnswer(&'static str),
}

impl Serialize for ListError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// How the list is fetched; the app's goes over HTTPS ([`HttpModelsFetch`]), tests answer from
/// fixtures.
pub trait ModelsFetch: Send + Sync {
    fn get(&self, url: &str) -> Fetched;
}

/// The app's [`ModelsFetch`]: HTTPS only, no redirects, [`REQUEST_LIMIT`], [`BODY_LIMIT`], the
/// plain user agent `Hangar`. Blocks the calling thread, which must not be an async task.
pub struct HttpModelsFetch {
    pub(crate) client: Option<reqwest::Client>,
}

impl Default for HttpModelsFetch {
    fn default() -> Self {
        crate::updates::ensure_crypto_provider();
        let client = reqwest::Client::builder()
            .user_agent("Hangar")
            .timeout(REQUEST_LIMIT)
            .connect_timeout(REQUEST_LIMIT)
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok();
        Self { client }
    }
}

impl ModelsFetch for HttpModelsFetch {
    fn get(&self, url: &str) -> Fetched {
        let Some(client) = &self.client else {
            return Fetched::Unreachable;
        };
        tauri::async_runtime::block_on(crate::local_llm::get_bounded(client, url, BODY_LIMIT))
    }
}

/// What the app manages: the cache, the HTTPS client that fills it and the top models
/// ([`crate::cloud_top`]).
#[derive(Default)]
pub struct CloudModels {
    pub cache: ModelCache,
    pub fetch: HttpModelsFetch,
    pub top: crate::cloud_top::TopCache,
}

impl CloudModels {
    /// The top models are kept in `config_dir`; without one only in memory.
    pub fn new(config_dir: Option<&std::path::Path>) -> Self {
        Self {
            top: crate::cloud_top::TopCache::new(config_dir),
            ..Self::default()
        }
    }
}

/// The last list per provider and when it came.
#[derive(Default)]
pub struct ModelCache {
    openrouter: Mutex<Option<CachedList>>,
    /// Held while one request runs, so callers that come meanwhile wait for its list instead of
    /// asking again (single flight).
    openrouter_fetch: Mutex<()>,
}

/// A list and until when it is given out without asking again.
struct CachedList {
    until: Instant,
    models: Vec<ListedModel>,
}

impl ModelCache {
    /// The provider's models: from the cache while it is younger than [`CACHE_FOR`], otherwise
    /// fetched anew. Only with a stored key (`has_key`): without one the menu offers nothing, so
    /// nothing is asked. A failed request keeps an older list when there is one.
    pub fn models(
        &self,
        provider: CloudProvider,
        has_key: bool,
        fetch: &dyn ModelsFetch,
        now: Instant,
    ) -> Result<Vec<CloudModel>, ListError> {
        self.listed(provider, has_key, fetch, now)
            .map(|listed| listed.into_iter().map(|entry| entry.model).collect())
    }

    /// [`Self::models`] with each model's `canonical_slug`, for the top models.
    pub fn listed(
        &self,
        provider: CloudProvider,
        has_key: bool,
        fetch: &dyn ModelsFetch,
        now: Instant,
    ) -> Result<Vec<ListedModel>, ListError> {
        if !has_key {
            return Err(ListError::NoKey(provider.name()));
        }
        let (slot, flight) = match provider {
            CloudProvider::Openrouter => (&self.openrouter, &self.openrouter_fetch),
        };
        let fresh_list = || {
            lock(slot)
                .as_ref()
                .filter(|list| now < list.until)
                .map(|list| list.models.clone())
        };
        if let Some(models) = fresh_list() {
            return Ok(models);
        }
        let _flight = lock(flight);
        // Another caller may have fetched while this one waited.
        if let Some(models) = fresh_list() {
            return Ok(models);
        }
        let fresh = match fetch.get(provider.models_url()) {
            Fetched::Answer { status, body } if (200..300).contains(&status) => {
                parse_listed(&body).ok_or(ListError::BadAnswer(provider.name()))
            }
            Fetched::Answer { .. } | Fetched::TooLarge => {
                Err(ListError::BadAnswer(provider.name()))
            }
            Fetched::Unreachable => Err(ListError::Unreachable(provider.name())),
        };
        let mut cached = lock(slot);
        match fresh {
            Ok(models) => {
                *cached = Some(CachedList {
                    until: now + CACHE_FOR,
                    models: models.clone(),
                });
                Ok(models)
            }
            Err(error) => match cached.as_mut() {
                Some(list) => {
                    list.until = now + RETRY_AFTER;
                    Ok(list.models.clone())
                }
                None => Err(error),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use zeroize::Zeroizing;

    use super::*;

    const SECRET: &str = "sk-or-v1-hangar-test-marker";

    /// In-memory keychain; Debug shows no values.
    #[derive(Default)]
    struct MemoryStore {
        values: Mutex<HashMap<String, Zeroizing<String>>>,
        broken: bool,
    }

    impl SecretStore for MemoryStore {
        fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
            if self.broken {
                return Err(SecretError::Unavailable);
            }
            Ok(lock(&self.values).get(account).cloned())
        }
        fn exists(&self, account: &str) -> Result<bool, SecretError> {
            if self.broken {
                return Err(SecretError::Unavailable);
            }
            Ok(lock(&self.values).contains_key(account))
        }
        fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
            lock(&self.values).insert(account.to_owned(), Zeroizing::new(value.to_owned()));
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<(), SecretError> {
            lock(&self.values).remove(account);
            Ok(())
        }
    }

    #[test]
    fn the_key_is_stored_under_its_own_account_and_never_comes_back() {
        let store = MemoryStore::default();
        assert_eq!(key_status(&store), ProviderKeys { openrouter: false });
        set_key(&store, CloudProvider::Openrouter, &format!("  {SECRET}\n")).unwrap();
        // Trimmed, under the provider's account, nowhere else.
        let values = lock(&store.values);
        assert_eq!(values.len(), 1);
        assert_eq!(
            values.get("provider_openrouter").map(|v| v.as_str()),
            Some(SECRET)
        );
        drop(values);
        let status = key_status(&store);
        assert_eq!(status, ProviderKeys { openrouter: true });
        // The window's answer names whether a key is stored, never the key.
        let json = serde_json::to_string(&status).unwrap();
        assert_eq!(json, r#"{"openrouter":true}"#);
        delete_key(&store, CloudProvider::Openrouter).unwrap();
        delete_key(&store, CloudProvider::Openrouter).unwrap();
        assert_eq!(key_status(&store), ProviderKeys { openrouter: false });
    }

    #[test]
    fn bad_keys_are_refused_without_the_value_in_the_error() {
        let store = MemoryStore::default();
        for (value, expected) in [
            ("", "empty"),
            ("   ", "empty"),
            ("sk-or a", "spaces"),
            ("sk-or\u{7}a", "spaces"),
            ("sk-or\0a", "spaces"),
        ] {
            let error = set_key(&store, CloudProvider::Openrouter, value).unwrap_err();
            assert!(error.to_string().contains(expected), "{value:?}: {error}");
        }
        let long = format!("{SECRET}{}", "x".repeat(MAX_VALUE_UNITS));
        let error = set_key(&store, CloudProvider::Openrouter, &long).unwrap_err();
        assert!(matches!(error, KeyError::TooLong));
        let error = set_key(&store, CloudProvider::Openrouter, &format!("{SECRET} x")).unwrap_err();
        for text in [error.to_string(), serde_json::to_string(&error).unwrap()] {
            assert!(!text.contains(SECRET), "{text}");
        }
        assert!(lock(&store.values).is_empty());
        // A broken keychain reads as no key.
        let broken = MemoryStore {
            broken: true,
            ..MemoryStore::default()
        };
        assert_eq!(key_status(&broken), ProviderKeys { openrouter: false });
    }

    const LIST: &str = r#"{"data":[
        {"id":"anthropic/claude-sonnet-4.5","name":"Anthropic: Claude Sonnet 4.5","supported_parameters":["tools","reasoning","temperature"]},
        {"id":"qwen/qwen3-coder:free","name":"Qwen3 Coder\u0007 (free)","supported_parameters":["tool_choice","tools"]},
        {"id":"openai/gpt-image","name":"Image only","supported_parameters":["temperature"]},
        {"id":"~anthropic/claude-opus-latest","name":"Alias","supported_parameters":["tools"]},
        {"id":"bad id","name":"Space","supported_parameters":["tools"]},
        {"id":"-x","supported_parameters":["tools"]},
        {"id":42,"supported_parameters":["tools"]},
        {"id":"no/params","name":"No params"},
        {"id":"wrong/params","supported_parameters":"tools"},
        {"id":"x-ai/grok-code","name":"","supported_parameters":["tools"]},
        {"id":"anthropic/claude-sonnet-4.5","name":"Duplicate","supported_parameters":["tools"]}
    ]}"#;

    #[test]
    fn only_valid_models_with_tools_are_kept() {
        let models = parse_openrouter(LIST.as_bytes()).unwrap();
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "anthropic/claude-sonnet-4.5",
                "qwen/qwen3-coder:free",
                "x-ai/grok-code"
            ]
        );
        assert_eq!(models[0].label, "Anthropic: Claude Sonnet 4.5");
        // Control characters go; an empty name falls back to the id.
        assert_eq!(models[1].label, "Qwen3 Coder (free)");
        assert_eq!(models[2].label, "x-ai/grok-code");
        // Reasoning only where the provider lists it.
        let reasoning: Vec<bool> = models.iter().map(|m| m.reasoning).collect();
        assert_eq!(reasoning, [true, false, false]);
    }

    #[test]
    fn the_canonical_slug_is_read_for_the_rankings_and_bounded() {
        let long = "x".repeat(MAX_SLUG_CHARS + 1);
        let body = format!(
            r#"{{"data":[
                {{"id":"a/b","canonical_slug":"a/b-20261101","supported_parameters":["tools"]}},
                {{"id":"a/b:free","canonical_slug":"a/b-20261101","supported_parameters":["tools"]}},
                {{"id":"c/d","canonical_slug":7,"supported_parameters":["tools"]}},
                {{"id":"e/f","canonical_slug":"","supported_parameters":["tools"]}},
                {{"id":"g/h","canonical_slug":"{long}","supported_parameters":["tools"]}},
                {{"id":"i/j","supported_parameters":["tools"]}}
            ]}}"#
        );
        let listed = parse_listed(body.as_bytes()).unwrap();
        let slugs: Vec<Option<&str>> = listed.iter().map(|m| m.canonical.as_deref()).collect();
        assert_eq!(
            slugs,
            [
                Some("a/b-20261101"),
                Some("a/b-20261101"),
                None,
                None,
                None,
                None
            ]
        );
        // The window's list stays as it was.
        let json = serde_json::to_string(&parse_openrouter(body.as_bytes()).unwrap()).unwrap();
        assert!(!json.contains("canonical"), "{json}");
    }

    #[test]
    fn prices_are_read_per_million_and_sentinels_give_none() {
        let body = r#"{"data":[
            {"id":"a/full","supported_parameters":["tools"],"pricing":{"prompt":"0.000003","completion":"0.000015","input_cache_read":"0.0000003","input_cache_write":"0.00000375","input_cache_write_1h":"0.000006","web_search":"0.01"}},
            {"id":"a/plain","supported_parameters":["tools"],"pricing":{"prompt":"0.00000025","completion":"0.000002"}},
            {"id":"a/free","supported_parameters":["tools"],"pricing":{"prompt":"0","completion":"0"}},
            {"id":"a/router","supported_parameters":["tools"],"pricing":{"prompt":"-1","completion":"-1"}},
            {"id":"a/half","supported_parameters":["tools"],"pricing":{"prompt":"0.000001"}},
            {"id":"a/text","supported_parameters":["tools"],"pricing":{"prompt":"cheap","completion":"1e999"}},
            {"id":"a/number","supported_parameters":["tools"],"pricing":{"prompt":1,"completion":2}},
            {"id":"a/none","supported_parameters":["tools"]}
        ]}"#;
        let listed = parse_listed(body.as_bytes()).unwrap();
        let price = |id: &str| {
            listed
                .iter()
                .find(|entry| entry.model.id == id)
                .unwrap()
                .price
        };
        let full = price("a/full").unwrap();
        assert!((full.input - 3.0).abs() < 1e-9 && (full.output - 15.0).abs() < 1e-9);
        assert!((full.cache_read.unwrap() - 0.3).abs() < 1e-9);
        assert!((full.cache_write.unwrap() - 3.75).abs() < 1e-9);
        assert!((full.cache_write_1h.unwrap() - 6.0).abs() < 1e-9);
        let plain = price("a/plain").unwrap();
        assert!((plain.input - 0.25).abs() < 1e-9 && (plain.output - 2.0).abs() < 1e-9);
        assert_eq!(plain.cache_read, None);
        let free = price("a/free").unwrap();
        assert_eq!((free.input, free.output), (0.0, 0.0));
        for id in ["a/router", "a/half", "a/text", "a/number", "a/none"] {
            assert_eq!(price(id), None, "{id}");
        }
        // The cost overview's layer: no discount is invented where the list names none.
        let mut table = crate::model_prices::PriceTable::default();
        table.set_remote(remote_prices(&listed, "2026-12-05"));
        assert_eq!(table.remote.source, PRICE_SOURCE);
        let used = crate::token_usage::Tokens {
            input: 1_000_000,
            output: 1_000_000,
            cache_write_5m: 0,
            cache_write_1h: 0,
            cache_read: 1_000_000,
        };
        let plain = table.cost("a/plain", &used, false).unwrap();
        assert!((plain - (0.25 + 2.0 + 0.25)).abs() < 1e-9, "{plain}");
        let full = table.cost("a/full", &used, false).unwrap();
        assert!((full - (3.0 + 15.0 + 0.3)).abs() < 1e-9, "{full}");
        assert_eq!(table.cost("a/router", &used, false), None);
    }

    #[test]
    fn labels_lose_characters_that_reorder_or_hide_text() {
        let name = "\u{202E}evil\u{202C} \u{2066}x\u{2069}\u{200B}y\u{200F}\u{FEFF}z";
        let body = format!(
            r#"{{"data":[{{"id":"a/b","name":"{name}","supported_parameters":["tools"]}}]}}"#
        );
        let models = parse_openrouter(body.as_bytes()).unwrap();
        assert_eq!(models[0].label, "evil xyz");
        // A name of hidden characters only falls back to the id.
        let body = r#"{"data":[{"id":"a/b","name":"\u202e\u200b\ufeff","supported_parameters":["tools"]}]}"#;
        assert_eq!(parse_openrouter(body.as_bytes()).unwrap()[0].label, "a/b");
    }

    /// Answers after a pause and counts the requests, for the single flight.
    struct Slow {
        asked: AtomicUsize,
    }

    impl ModelsFetch for Slow {
        fn get(&self, _: &str) -> Fetched {
            self.asked.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(150));
            Fixed::answer(LIST)
        }
    }

    #[test]
    fn callers_at_the_same_time_share_one_request() {
        let cache = std::sync::Arc::new(ModelCache::default());
        let fetch = std::sync::Arc::new(Slow {
            asked: AtomicUsize::new(0),
        });
        let now = Instant::now();
        let callers: Vec<_> = (0..4)
            .map(|_| {
                let cache = std::sync::Arc::clone(&cache);
                let fetch = std::sync::Arc::clone(&fetch);
                std::thread::spawn(move || {
                    cache
                        .models(CloudProvider::Openrouter, true, fetch.as_ref(), now)
                        .map(|models| models.len())
                })
            })
            .collect();
        for caller in callers {
            assert_eq!(caller.join().unwrap(), Ok(3));
        }
        assert_eq!(fetch.asked.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn hostile_answers_are_no_list() {
        for body in [
            "",
            "<html>",
            "[]",
            "null",
            r#"{"data":"x"}"#,
            r#"{"models":[]}"#,
            r#"{"data":{"id":"a"}}"#,
        ] {
            assert_eq!(parse_openrouter(body.as_bytes()), None, "{body:?}");
        }
        // An entry of the wrong type costs only itself.
        assert_eq!(
            parse_openrouter(br#"{"data":[1,"x",null,[]]}"#),
            Some(Vec::new())
        );
        // Bounded in count and label length.
        let many: Vec<String> = (0..1500)
            .map(|i| {
                format!(
                    r#"{{"id":"m/{i}","name":"{}","supported_parameters":["tools"]}}"#,
                    "L".repeat(400)
                )
            })
            .collect();
        let body = format!(r#"{{"data":[{}]}}"#, many.join(","));
        let models = parse_openrouter(body.as_bytes()).unwrap();
        assert_eq!(models.len(), MAX_MODELS);
        assert_eq!(models[0].label.chars().count(), MAX_LABEL_CHARS);
    }

    /// Answers one fixed result and counts the requests.
    struct Fixed {
        fetched: Mutex<Fetched>,
        asked: AtomicUsize,
    }

    impl Fixed {
        fn new(fetched: Fetched) -> Self {
            Self {
                fetched: Mutex::new(fetched),
                asked: AtomicUsize::new(0),
            }
        }
        fn answer(body: &str) -> Fetched {
            Fetched::Answer {
                status: 200,
                body: body.as_bytes().to_vec(),
            }
        }
    }

    impl ModelsFetch for Fixed {
        fn get(&self, url: &str) -> Fetched {
            assert_eq!(url, "https://openrouter.ai/api/v1/models");
            self.asked.fetch_add(1, Ordering::Relaxed);
            lock(&self.fetched).clone()
        }
    }

    #[test]
    fn the_list_is_cached_for_an_hour_and_never_fetched_without_a_key() {
        let cache = ModelCache::default();
        let fetch = Fixed::new(Fixed::answer(LIST));
        let start = Instant::now();
        let provider = CloudProvider::Openrouter;
        assert_eq!(
            cache.models(provider, false, &fetch, start),
            Err(ListError::NoKey("OpenRouter"))
        );
        assert_eq!(fetch.asked.load(Ordering::Relaxed), 0);
        let first = cache.models(provider, true, &fetch, start).unwrap();
        assert_eq!(first.len(), 3);
        let later = start + CACHE_FOR - Duration::from_secs(1);
        assert_eq!(cache.models(provider, true, &fetch, later).unwrap(), first);
        assert_eq!(fetch.asked.load(Ordering::Relaxed), 1);
        // After an hour it asks again; a failure then keeps the older list.
        *lock(&fetch.fetched) = Fetched::Unreachable;
        let stale = start + CACHE_FOR;
        assert_eq!(cache.models(provider, true, &fetch, stale).unwrap(), first);
        assert_eq!(fetch.asked.load(Ordering::Relaxed), 2);
        // For a moment nothing is asked again, so callers do not wait for a dead line in turn.
        let soon = stale + RETRY_AFTER - Duration::from_secs(1);
        assert_eq!(cache.models(provider, true, &fetch, soon).unwrap(), first);
        assert_eq!(fetch.asked.load(Ordering::Relaxed), 2);
        let stale = stale + RETRY_AFTER;
        // A new answer replaces it.
        *lock(&fetch.fetched) =
            Fixed::answer(r#"{"data":[{"id":"a/b","name":"A","supported_parameters":["tools"]}]}"#);
        let fresh = cache.models(provider, true, &fetch, stale).unwrap();
        assert_eq!(
            fresh,
            [CloudModel {
                id: "a/b".into(),
                label: "A".into(),
                reasoning: false,
            }]
        );
    }

    #[test]
    fn a_failure_without_an_older_list_is_an_error() {
        let provider = CloudProvider::Openrouter;
        let now = Instant::now();
        for (fetched, expected) in [
            (Fetched::Unreachable, ListError::Unreachable("OpenRouter")),
            (Fetched::TooLarge, ListError::BadAnswer("OpenRouter")),
            (Fixed::answer("<html>"), ListError::BadAnswer("OpenRouter")),
            (
                Fetched::Answer {
                    status: 302,
                    body: Vec::new(),
                },
                ListError::BadAnswer("OpenRouter"),
            ),
        ] {
            let cache = ModelCache::default();
            let fetch = Fixed::new(fetched);
            assert_eq!(cache.models(provider, true, &fetch, now), Err(expected));
        }
    }

    #[test]
    fn the_models_serialize_as_the_window_reads_them() {
        let json = serde_json::to_value(CloudModel {
            id: "a/b".into(),
            label: "A".into(),
            reasoning: true,
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "id": "a/b", "label": "A", "reasoning": true })
        );
    }
}
