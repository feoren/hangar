//! A cloud provider's top models for the start menu (ADR 0038, amendment "Top models"): the 20
//! models people used most for tool calls on OpenRouter last week, refreshed on their own.
//!
//! Source: OpenRouter's Data API, `GET /api/v1/datasets/rankings-daily` with `period=week` and
//! `modality=tool_calling` ([`CloudProvider::ranking_url`]). It needs the person's key as a bearer
//! token: the backend reads it from the keychain and sends it only to that fixed HTTPS address
//! ([`key_may_go_to`]), with the client of the model list (no redirects, 10 s); it never reaches
//! the window, a log, an error text or the stored file. The answer is untrusted input: a fixed
//! shape, at most [`MAX_ROWS`] rows, `total_tokens` read as a whole number, the newest complete
//! week taken, the aggregated `other` row dropped. Its `model_permaslug` names are matched to the
//! model list through `canonical_slug` (the variant suffix such as `:free` must match too), so only
//! models that take tools and pass [`crate::start_model::valid_id`] are offered.
//!
//! When the Data API fails or fewer than [`MIN_RANKED`] of its models are in the list, the public
//! list sorted by `top-weekly` (tokens processed in the last week, [`CloudProvider::popular_url`],
//! no key) fills in; the result says which source it came from ([`TopSource`]).
//!
//! The result is kept in the config folder ([`CloudProvider::top_file`]), so the menu shows it at
//! once after a start. It is fetched again only when the window asks while a key is stored and the
//! list is older than [`FRESH_FOR_MS`], one request at a time, and not again within
//! [`RETRY_AFTER_MS`] after a failure. A failure never replaces a list. Nothing polls.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::Value;
use zeroize::Zeroizing;

use crate::cloud_models::{
    checked_label, parse_openrouter, CloudModel, HttpModelsFetch, ListError, ListedModel,
    MAX_SLUG_CHARS,
};
use crate::local_llm::Fetched;
use crate::lock;
use crate::secrets::SecretStore;
use crate::start_model::{valid_id, CloudProvider};

/// Event sent to the main window when a refresh brought a new list, with [`TopChanged`].
pub const EVENT: &str = "provider-top-changed";
/// Models in the list.
pub const TOP_COUNT: usize = 20;
/// Fewer models of the ranking in the model list than this: the popular list fills in.
pub const MIN_RANKED: usize = 10;
/// How long a list is shown before the next request (6 hours).
pub const FRESH_FOR_MS: i64 = 6 * 60 * 60 * 1000;
/// How long a failed refresh waits before the next one (30 minutes).
pub const RETRY_AFTER_MS: i64 = 30 * 60 * 1000;
/// Largest answer read; the week ranking of 30 days is about 300 rows, some 25 KB.
pub const BODY_LIMIT: usize = 2 * 1024 * 1024;
/// Most rows a ranking may have; the documented answer has at most 51 per period.
pub const MAX_ROWS: usize = 5000;
/// Largest stored file read.
pub const FILE_LIMIT: usize = 64 * 1024;
/// The aggregate row of every model outside the top 50.
const OTHER: &str = "other";
const FILE_VERSION: u64 = 1;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// `total_tokens` digits read; 38 digits always fit a `u128`.
const MAX_TOKEN_DIGITS: usize = 38;
/// Latest time kept (9999-12-31T23:59:59.999Z): the window turns `asOf` into a date, and a time
/// beyond what a JavaScript `Date` holds would make that throw.
pub const MAX_TIME_MS: i64 = 253_402_300_799_999;

/// `ms` when it is a time the window can show: from 1970 up to [`MAX_TIME_MS`].
fn showable(ms: i64) -> Option<i64> {
    (0..=MAX_TIME_MS).contains(&ms).then_some(ms)
}

impl CloudProvider {
    /// The provider's ranking of the last weeks: tool calls only, one row per model and week.
    pub fn ranking_url(self) -> &'static str {
        match self {
            Self::Openrouter => {
                "https://openrouter.ai/api/v1/datasets/rankings-daily?period=week&modality=tool_calling"
            }
        }
    }

    /// The public list of models that take tools, the most tokens processed in the last week
    /// first (`top-weekly`, defined in the provider's OpenAPI schema); no key.
    pub fn popular_url(self) -> &'static str {
        match self {
            Self::Openrouter => {
                "https://openrouter.ai/api/v1/models?sort=top-weekly&supported_parameters=tools&limit=100"
            }
        }
    }

    /// The only host the provider's key is sent to by this module.
    fn key_host(self) -> &'static str {
        match self {
            Self::Openrouter => "openrouter.ai",
        }
    }

    /// The stored top list's file in the config folder.
    pub fn top_file(self) -> &'static str {
        match self {
            Self::Openrouter => "top-models-openrouter.json",
        }
    }
}

/// Whether `url` may carry the provider's key: HTTPS to the provider's host, default port, no
/// user info. The URLs are constants; this guards against a future caller passing another.
pub fn key_may_go_to(provider: CloudProvider, url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some(provider.key_host())
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

/// Where a list came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TopSource {
    /// The Data API's week ranking of tool calls.
    Ranking,
    /// The public model list sorted by `top-weekly`: all traffic of the last week, not only
    /// tool calls.
    Popular,
}

/// The top models as the window and the stored file have them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopModels {
    pub source: TopSource,
    /// Unix ms: the ranking's `meta.as_of`, or the fetch for the popular list. The window shows
    /// it in the attribution the license asks for.
    pub as_of: i64,
    /// Unix ms of the fetch; the age check uses it.
    pub fetched_at: i64,
    /// In rank order, at most [`TOP_COUNT`].
    pub models: Vec<CloudModel>,
}

/// [`EVENT`]'s payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TopChanged {
    pub provider: CloudProvider,
    pub top: TopModels,
}

/// The ranked models of one week, best first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ranking {
    /// Unix ms of `meta.as_of`.
    pub as_of: i64,
    /// Day number (days since 1970-01-01) of the week's first day.
    pub week: i64,
    /// `model_permaslug` per model, each once.
    pub slugs: Vec<String>,
}

/// Day number of a `YYYY-MM-DD` date; `None` for anything else, impossible dates included.
fn day_of(text: &str) -> Option<i64> {
    if text.len() != 10 {
        return None;
    }
    crate::civil::parse_rfc3339_millis(&format!("{text}T00:00:00Z")).map(|ms| ms.div_euclid(DAY_MS))
}

/// `total_tokens`: documented as a decimal string (so 64 bits never truncate); a plain JSON
/// number is taken too. Anything else, a sign, a fraction or more than [`MAX_TOKEN_DIGITS`]
/// digits, is no count.
fn tokens(value: &Value) -> Option<u128> {
    match value {
        Value::String(text)
            if (1..=MAX_TOKEN_DIGITS).contains(&text.len())
                && text.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            text.parse().ok()
        }
        Value::Number(number) => number.as_u64().map(u128::from),
        _ => None,
    }
}

/// The Data API's `rankings-daily` answer: `{ "data": [{ "date", "model_permaslug",
/// "total_tokens" }], "meta": { "as_of", "end_date", ... } }`. Takes the newest week that ended
/// by `meta.end_date` (with `period=week` each `date` is the first day of its week, and the
/// newest week is usually still running), or the newest week when none ended. Its models by
/// `total_tokens`, most first, ties by name; `other` dropped; a row of the wrong shape costs only
/// itself. `None` when the answer is not that shape, has more than [`MAX_ROWS`] rows or no row.
pub fn parse_ranking(body: &[u8]) -> Option<Ranking> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let meta = value.get("meta")?;
    let as_of = showable(crate::civil::parse_rfc3339_millis(
        meta.get("as_of")?.as_str()?,
    )?)?;
    let end = day_of(meta.get("end_date")?.as_str()?)?;
    let rows = value.get("data")?.as_array()?;
    if rows.len() > MAX_ROWS {
        return None;
    }
    let rows: Vec<(i64, &str, u128)> = rows
        .iter()
        .filter_map(|row| {
            let day = day_of(row.get("date")?.as_str()?)?;
            let slug = row.get("model_permaslug")?.as_str()?;
            if slug == OTHER || slug.is_empty() || slug.chars().count() > MAX_SLUG_CHARS {
                return None;
            }
            Some((day, slug, tokens(row.get("total_tokens")?)?))
        })
        .collect();
    let week = rows
        .iter()
        .map(|row| row.0)
        .filter(|day| day.saturating_add(6) <= end)
        .max()
        .or_else(|| rows.iter().map(|row| row.0).max())?;
    let mut ranked: Vec<(&str, u128)> = rows
        .iter()
        .filter(|row| row.0 == week)
        .map(|row| (row.1, row.2))
        .collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    let mut seen = HashSet::new();
    let slugs = ranked
        .into_iter()
        .filter(|(slug, _)| seen.insert(*slug))
        .map(|(slug, _)| slug.to_owned())
        .collect();
    Some(Ranking { as_of, week, slugs })
}

/// The ranked names as models of the list, in rank order, each once, at most [`TOP_COUNT`]. A
/// name `base:variant` matches the model whose `canonical_slug` is `base` and whose id ends in
/// `:variant`; a plain name the one without a suffix. A name that is a listed id matches it too.
/// Names not in the list (no tools, an invalid id, gone) are left out.
pub fn map_ranked(slugs: &[String], catalog: &[ListedModel]) -> Vec<CloudModel> {
    let mut by_slug: HashMap<(&str, Option<&str>), &CloudModel> = HashMap::new();
    let mut by_id: HashMap<&str, &CloudModel> = HashMap::new();
    for entry in catalog {
        by_id.insert(entry.model.id.as_str(), &entry.model);
        if let Some(canonical) = &entry.canonical {
            let variant = entry.model.id.split_once(':').map(|(_, variant)| variant);
            by_slug
                .entry((canonical.as_str(), variant))
                .or_insert(&entry.model);
        }
    }
    let mut seen = HashSet::new();
    slugs
        .iter()
        .filter_map(|slug| {
            let (base, variant) = match slug.split_once(':') {
                Some((base, variant)) => (base, Some(variant)),
                None => (slug.as_str(), None),
            };
            by_slug
                .get(&(base, variant))
                .or_else(|| by_id.get(slug.as_str()))
                .copied()
        })
        .filter(|model| seen.insert(model.id.clone()))
        .take(TOP_COUNT)
        .cloned()
        .collect()
}

/// How the top lists are fetched; the app's goes over HTTPS ([`HttpModelsFetch`]), tests answer
/// from fixtures.
pub trait TopFetch: Send + Sync {
    /// GET without any credential.
    fn public(&self, url: &str) -> Fetched;
    /// GET with `key` as a bearer token; only for a URL [`key_may_go_to`] allows.
    fn with_key(&self, provider: CloudProvider, url: &str, key: &str) -> Fetched;
}

impl TopFetch for HttpModelsFetch {
    fn public(&self, url: &str) -> Fetched {
        let Some(client) = &self.client else {
            return Fetched::Unreachable;
        };
        tauri::async_runtime::block_on(crate::local_llm::get_bounded(client, url, BODY_LIMIT))
    }

    fn with_key(&self, provider: CloudProvider, url: &str, key: &str) -> Fetched {
        let Some(client) = &self.client else {
            return Fetched::Unreachable;
        };
        if !key_may_go_to(provider, url) {
            return Fetched::Unreachable;
        }
        let bearer = Zeroizing::new(format!("Bearer {key}"));
        let Ok(mut value) = reqwest::header::HeaderValue::from_str(&bearer) else {
            return Fetched::Unreachable;
        };
        // Kept out of reqwest's and hyper's debug output.
        value.set_sensitive(true);
        let request = client
            .get(url)
            .header(reqwest::header::AUTHORIZATION, value);
        tauri::async_runtime::block_on(crate::local_llm::read_bounded(request, BODY_LIMIT))
    }
}

/// Why the ranking was not used, for the log; never holds the key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RankingMiss {
    Status(u16),
    TooLarge,
    Unreachable,
    Shape,
    NoList,
    Few(usize),
}

impl std::fmt::Display for RankingMiss {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Status(status) => write!(f, "HTTP {status}"),
            Self::TooLarge => f.write_str("answer too large"),
            Self::Unreachable => f.write_str("no answer"),
            Self::Shape => f.write_str("unreadable answer"),
            Self::NoList => f.write_str("model list missing"),
            Self::Few(count) => write!(f, "only {count} ranked models in the list"),
        }
    }
}

fn ranked(
    provider: CloudProvider,
    key: &str,
    fetch: &dyn TopFetch,
    catalog: impl FnOnce() -> Result<Vec<ListedModel>, ListError>,
    now: i64,
) -> Result<TopModels, RankingMiss> {
    let body = match fetch.with_key(provider, provider.ranking_url(), key) {
        Fetched::Answer { status, body } if (200..300).contains(&status) => body,
        Fetched::Answer { status, .. } => return Err(RankingMiss::Status(status)),
        Fetched::TooLarge => return Err(RankingMiss::TooLarge),
        Fetched::Unreachable => return Err(RankingMiss::Unreachable),
    };
    let ranking = parse_ranking(&body).ok_or(RankingMiss::Shape)?;
    let catalog = catalog().map_err(|_| RankingMiss::NoList)?;
    let models = map_ranked(&ranking.slugs, &catalog);
    if models.len() < MIN_RANKED {
        return Err(RankingMiss::Few(models.len()));
    }
    Ok(TopModels {
        source: TopSource::Ranking,
        as_of: ranking.as_of,
        fetched_at: now,
        models,
    })
}

fn popular(
    provider: CloudProvider,
    fetch: &dyn TopFetch,
    now: i64,
) -> Result<TopModels, ListError> {
    let models = match fetch.public(provider.popular_url()) {
        Fetched::Answer { status, body } if (200..300).contains(&status) => {
            parse_openrouter(&body).ok_or(ListError::BadAnswer(provider.name()))?
        }
        Fetched::Answer { .. } | Fetched::TooLarge => {
            return Err(ListError::BadAnswer(provider.name()))
        }
        Fetched::Unreachable => return Err(ListError::Unreachable(provider.name())),
    };
    let models: Vec<CloudModel> = models.into_iter().take(TOP_COUNT).collect();
    if models.is_empty() {
        return Err(ListError::BadAnswer(provider.name()));
    }
    Ok(TopModels {
        source: TopSource::Popular,
        as_of: now,
        fetched_at: now,
        models,
    })
}

/// The top models: the ranking ([`parse_ranking`], [`map_ranked`]) when it gives at least
/// [`MIN_RANKED`] models of `catalog`, otherwise the popular list. `catalog` is asked only once
/// the ranking was read.
pub fn fetch_top(
    provider: CloudProvider,
    key: &str,
    fetch: &dyn TopFetch,
    catalog: impl FnOnce() -> Result<Vec<ListedModel>, ListError>,
    now: i64,
) -> Result<TopModels, ListError> {
    match ranked(provider, key, fetch, catalog, now) {
        Ok(top) => Ok(top),
        Err(miss) => {
            eprintln!(
                "hangar: the {} ranking was not used ({miss}); taking the popular list",
                provider.name()
            );
            popular(provider, fetch, now)
        }
    }
}

/// A stored list: `{ "version": 1, "source", "asOf", "fetchedAt", "models": [{ "id", "label",
/// "reasoning" }] }`, checked like an answer (valid ids, each once, labels cleaned, at most
/// [`TOP_COUNT`], at least one). Anything else is no list.
pub fn parse_stored(bytes: &[u8]) -> Option<TopModels> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    if value.get("version")?.as_u64()? != FILE_VERSION {
        return None;
    }
    let source = match value.get("source")?.as_str()? {
        "ranking" => TopSource::Ranking,
        "popular" => TopSource::Popular,
        _ => return None,
    };
    let time = |name: &str| showable(value.get(name)?.as_i64()?);
    let as_of = time("asOf")?;
    let fetched_at = time("fetchedAt")?;
    let list = value.get("models")?.as_array()?;
    if list.is_empty() || list.len() > TOP_COUNT {
        return None;
    }
    let mut seen = HashSet::new();
    let models = list
        .iter()
        .map(|entry| {
            let id = entry.get("id")?.as_str()?;
            if !valid_id(id) || !seen.insert(id) {
                return None;
            }
            Some(CloudModel {
                id: id.to_owned(),
                label: checked_label(entry.get("label")?.as_str()?, id),
                reasoning: entry.get("reasoning")?.as_bool()?,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    Some(TopModels {
        source,
        as_of,
        fetched_at,
        models,
    })
}

/// The bytes [`parse_stored`] reads.
pub fn stored_bytes(top: &TopModels) -> Vec<u8> {
    let mut value = serde_json::to_value(top).unwrap_or(Value::Null);
    if let Value::Object(map) = &mut value {
        map.insert("version".into(), Value::from(FILE_VERSION));
    }
    serde_json::to_vec_pretty(&value).unwrap_or_default()
}

#[derive(Default)]
struct SlotState {
    /// The file was read (once, on the first ask).
    loaded: bool,
    list: Option<TopModels>,
    /// Unix ms of the last failed refresh.
    failed_at: Option<i64>,
    /// A refresh runs ([`Flight`]).
    running: bool,
}

#[derive(Default)]
struct Slot {
    file: Option<PathBuf>,
    state: Mutex<SlotState>,
}

impl Slot {
    /// The state with the stored list read once; a broken or foreign file is no list.
    fn state(&self) -> std::sync::MutexGuard<'_, SlotState> {
        let mut state = lock(&self.state);
        if !state.loaded {
            state.loaded = true;
            state.list = self.file.as_deref().and_then(read_file);
        }
        state
    }
}

fn read_file(path: &Path) -> Option<TopModels> {
    match crate::persist::read_limited(path, FILE_LIMIT) {
        Ok(Some(bytes)) => parse_stored(&bytes),
        Ok(None) => None,
        Err(error) => {
            eprintln!("hangar: the top models were not read: {error}");
            None
        }
    }
}

/// The top list per provider, its file and whether a refresh runs.
#[derive(Default)]
pub struct TopCache {
    openrouter: Arc<Slot>,
}

impl TopCache {
    /// The lists are kept in `dir` (the app's config folder); without one only in memory.
    pub fn new(dir: Option<&Path>) -> Self {
        Self {
            openrouter: Arc::new(Slot {
                file: dir.map(|dir| dir.join(CloudProvider::Openrouter.top_file())),
                state: Mutex::default(),
            }),
        }
    }

    fn slot(&self, provider: CloudProvider) -> &Arc<Slot> {
        match provider {
            CloudProvider::Openrouter => &self.openrouter,
        }
    }

    /// The list shown now, from memory or the file; no request.
    pub fn stored(&self, provider: CloudProvider) -> Option<TopModels> {
        self.slot(provider).state().list.clone()
    }

    /// A refresh when one is due: a key is stored, no list younger than [`FRESH_FOR_MS`], no
    /// failure within [`RETRY_AFTER_MS`] and no refresh running. The [`Flight`] holds the slot
    /// until it ends, so callers that come meanwhile get `None` (single flight). A time in the
    /// future (the clock went back) counts as old.
    pub fn due(&self, provider: CloudProvider, has_key: bool, now: i64) -> Option<Flight> {
        if !has_key {
            return None;
        }
        let slot = self.slot(provider);
        let mut state = slot.state();
        let within = |at: i64, span: i64| (0..span).contains(&now.saturating_sub(at));
        let fresh = state
            .list
            .as_ref()
            .is_some_and(|list| within(list.fetched_at, FRESH_FOR_MS));
        let waiting = state.failed_at.is_some_and(|at| within(at, RETRY_AFTER_MS));
        if state.running || fresh || waiting {
            return None;
        }
        state.running = true;
        Some(Flight {
            slot: Arc::clone(slot),
        })
    }
}

/// One running refresh; dropping it ends the flight.
pub struct Flight {
    slot: Arc<Slot>,
}

impl Flight {
    /// Keeps a new list (in memory and, atomically, in the file) or notes the failure; a failure
    /// keeps the list there is. The new list, if any.
    pub fn finish(self, result: Result<TopModels, ListError>, now: i64) -> Option<TopModels> {
        let mut state = lock(&self.slot.state);
        match result {
            Ok(top) => {
                state.list = Some(top.clone());
                state.failed_at = None;
                drop(state);
                if let Some(file) = &self.slot.file {
                    if let Err(error) = crate::persist::write_atomic(file, &stored_bytes(&top)) {
                        eprintln!("hangar: the top models were not stored: {error}");
                    }
                }
                Some(top)
            }
            Err(_) => {
                state.failed_at = Some(now);
                None
            }
        }
    }
}

impl Drop for Flight {
    fn drop(&mut self) {
        lock(&self.slot.state).running = false;
    }
}

/// Runs a due refresh: reads the key from `store`, fetches ([`fetch_top`]) and finishes the
/// flight. A key that is gone ends it without a failure; a failing keychain counts as one.
pub fn run(
    flight: Flight,
    provider: CloudProvider,
    store: &dyn SecretStore,
    fetch: &dyn TopFetch,
    catalog: impl FnOnce() -> Result<Vec<ListedModel>, ListError>,
    now: i64,
) -> Option<TopModels> {
    let key = match store.get(provider.account()) {
        Ok(Some(key)) => key,
        Ok(None) => return None,
        Err(error) => {
            log_failure(provider, &error);
            return flight.finish(Err(ListError::NoKey(provider.name())), now);
        }
    };
    let result = fetch_top(provider, &key, fetch, catalog, now);
    drop(key);
    if let Err(error) = &result {
        log_failure(provider, error);
    }
    flight.finish(result, now)
}

fn log_failure(provider: CloudProvider, error: &dyn std::fmt::Display) {
    eprintln!(
        "hangar: the {} top models were not refreshed: {error}",
        provider.name()
    );
}

#[cfg(test)]
mod tests;
