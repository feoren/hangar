//! Finding GGUF models on Hugging Face for the "Add model" dialog (wiki page `model-install`).
//!
//! Read-only and anonymous: Hangar asks the public API of exactly [`API`], never sends a token and
//! never downloads a model; the download is always done by Ollama or LM Studio themselves
//! ([`crate::model_install`]). This module holds
//!
//! - the checks every repo id, quantization and search text passes before it reaches a URL or a
//!   server request (allowlists of characters, no path or URL injection),
//! - the parsers of the three answers Hangar reads (search list, file tree, repo details), which
//!   are tolerant: an entry that does not fit is dropped, not guessed,
//! - the grouping of files into variants (quantizations, shards summed, helper files such as
//!   `mmproj` dropped) and their ordering with the traffic light of [`crate::model_fit`],
//! - a small client with a short cache (the anonymous limit is 500 calls per 5 minutes) and bounded
//!   answers. The network sits behind [`HfSource`], so tests run on fixtures.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::lock;
use crate::model_fit::{self, Fit, FitLevel, Hardware};

/// The one host this module asks.
pub const API: &str = "https://huggingface.co";
/// Models per page of the search.
pub const PAGE_SIZE: usize = 20;
/// Most entries read from one answer.
const MAX_ENTRIES: usize = 50;
/// Longest search text, in characters.
pub const MAX_QUERY_CHARS: usize = 100;
/// Longest cursor accepted from the window.
const MAX_CURSOR_CHARS: usize = 1024;
/// Largest answer of each kind; a longer one counts as no answer.
const LIMIT_SEARCH: usize = 2 * 1024 * 1024;
const LIMIT_TREE: usize = 4 * 1024 * 1024;
const LIMIT_DETAIL: usize = 1024 * 1024;
/// How long an answer is reused.
const CACHE_TTL: Duration = Duration::from_secs(300);
/// Most answers kept.
const CACHE_MAX: usize = 48;
/// Time limits of one request.
const REQUEST_LIMIT: Duration = Duration::from_secs(15);
const CONNECT_LIMIT: Duration = Duration::from_secs(8);

/// What went wrong, as a short code the window turns into its own words. Shared by the search
/// and the installation ([`crate::model_install`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(
    tag = "code",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HubError {
    #[error("no connection to Hugging Face")]
    Offline,
    #[error("Hugging Face limits the requests of this computer for now")]
    RateLimited { retry_after: Option<u64> },
    #[error("not found")]
    NotFound,
    #[error("the answer is too large")]
    TooLarge,
    #[error("unexpected answer")]
    BadAnswer,
    #[error("invalid input")]
    Invalid,
    #[error("the model is gated")]
    Gated,
    #[error("the server runs on another computer")]
    Remote,
    #[error("the server does not answer")]
    ServerGone,
    #[error("the server is too old")]
    TooOld,
    #[error("not enough space on the disk")]
    DiskFull,
    #[error("access denied")]
    Denied,
    #[error("the server wants a key it did not get or refused")]
    KeyRefused,
    #[error("too many installations at once")]
    Busy,
    #[error("{message}")]
    Failed { message: String },
    #[error("cancelled")]
    Cancelled,
    #[error("no progress for a long time")]
    Stalled,
    /// Magnitude did not download the model itself, so Hangar does not remove it.
    #[error("not a model Magnitude downloaded")]
    NotOwned,
    /// Magnitude's own download, but it is at work on it or reported a failure.
    #[error("Magnitude is working on this model or reports a failure for it")]
    NotReady,
    #[error("wrong window")]
    WrongWindow,
}

// ---------------------------------------------------------------------------------------------
// Checks

fn name_part_ok(part: &str) -> bool {
    (1..=96).contains(&part.len())
        && part
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
        && !part.starts_with(['-', '.'])
        && !part.ends_with('.')
        && !part.contains("..")
}

/// A repo id `owner/name`: exactly one slash, each part 1 to 96 characters of `A-Z a-z 0-9 . _ -`
/// that neither starts with `-` or `.` nor holds `..`.
pub fn valid_repo(repo: &str) -> bool {
    let mut parts = repo.split('/');
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(owner), Some(name), None) if name_part_ok(owner) && name_part_ok(name)
    )
}

/// A quantization name such as `Q4_K_M` or `UD-IQ2_XXS`: 1 to 32 characters of `A-Z a-z 0-9 _ -`,
/// starting with a letter or digit.
pub fn valid_quant(quant: &str) -> bool {
    (1..=32).contains(&quant.len())
        && quant.starts_with(|c: char| c.is_ascii_alphanumeric())
        && quant
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-".contains(c))
}

/// The search text as it goes into the request: control characters dropped, white space
/// collapsed, at most [`MAX_QUERY_CHARS`]; `None` when nothing is left.
pub fn clean_query(text: &str) -> Option<String> {
    let words: Vec<&str> = text.split_whitespace().collect();
    let joined: String = words
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_QUERY_CHARS)
        .collect();
    let joined = joined.trim().to_owned();
    (!joined.is_empty()).then_some(joined)
}

/// A paging cursor as the window hands it back: what the API's cursors are made of (base64 and
/// URL-safe base64), 1 to [`MAX_CURSOR_CHARS`] characters.
pub fn valid_cursor(cursor: &str) -> bool {
    (1..=MAX_CURSOR_CHARS).contains(&cursor.len())
        && cursor
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+/_=-".contains(c))
}

// ---------------------------------------------------------------------------------------------
// Parsers

/// One repo of the search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HfRepo {
    pub id: String,
    pub downloads: u64,
    /// Needs sign-in and consent at Hugging Face: not installable from here.
    pub gated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
}

/// One page of the search and the cursor of the next one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HfPage {
    pub items: Vec<HfRepo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
}

/// `gated` is `false` or a string (`"auto"`, `"manual"`); anything else counts as gated, because
/// a repo Hangar cannot read as open is not offered.
fn is_gated(value: Option<&Value>) -> bool {
    !matches!(value, Some(Value::Bool(false)))
}

fn license_of(entry: &Value) -> Option<String> {
    let from_card = entry
        .get("cardData")
        .and_then(|card| card.get("license"))
        .and_then(Value::as_str);
    let from_tags = entry
        .get("tags")
        .and_then(Value::as_array)
        .and_then(|tags| {
            tags.iter()
                .filter_map(Value::as_str)
                .find_map(|tag| tag.strip_prefix("license:"))
        });
    let text = crate::start_model::display_label(from_card.or(from_tags)?, 64);
    (!text.is_empty()).then_some(text)
}

/// The search list: an array of `{ id, gated, downloads, tags }`. `None` when the body is no such
/// array; entries with an invalid id are dropped.
pub fn parse_search(body: &[u8]) -> Option<Vec<HfRepo>> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let entries = value.as_array()?;
    Some(
        entries
            .iter()
            .filter_map(|entry| {
                let id = entry.get("id")?.as_str()?;
                valid_repo(id).then(|| HfRepo {
                    id: id.to_owned(),
                    downloads: entry.get("downloads").and_then(Value::as_u64).unwrap_or(0),
                    gated: is_gated(entry.get("gated")),
                    license: license_of(entry),
                })
            })
            .take(MAX_ENTRIES)
            .collect(),
    )
}

/// The details of one repo (`GET /api/models/<repo>`): whether it is gated and its license.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HfDetail {
    pub gated: bool,
    pub license: Option<String>,
}

pub fn parse_detail(body: &[u8]) -> Option<HfDetail> {
    let value: Value = serde_json::from_slice(body).ok()?;
    value.as_object()?;
    Some(HfDetail {
        gated: is_gated(value.get("gated")),
        license: license_of(&value),
    })
}

/// One file of the tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeFile {
    pub path: String,
    pub size: u64,
}

/// The file tree (`GET /api/models/<repo>/tree/main?recursive=true`): files only, the real size
/// of a LFS file (`lfs.size`) when the entry has one.
pub fn parse_tree(body: &[u8]) -> Option<Vec<TreeFile>> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let entries = value.as_array()?;
    Some(
        entries
            .iter()
            .filter(|entry| entry.get("type").and_then(Value::as_str) == Some("file"))
            .filter_map(|entry| {
                let path = entry.get("path")?.as_str()?;
                let size = entry
                    .get("lfs")
                    .and_then(|lfs| lfs.get("size"))
                    .and_then(Value::as_u64)
                    .or_else(|| entry.get("size").and_then(Value::as_u64))?;
                Some(TreeFile {
                    path: path.to_owned(),
                    size,
                })
            })
            .collect(),
    )
}

/// The cursor of the `rel="next"` entry of a `Link` header; `None` without one or when it is not
/// a cursor of this host.
pub fn next_cursor(link: &str) -> Option<String> {
    let entry = link.split(',').find(|part| part.contains("rel=\"next\""))?;
    let start = entry.find('<')? + 1;
    let end = entry.find('>')?;
    let url = reqwest::Url::parse(entry.get(start..end)?).ok()?;
    if url.scheme() != "https" || url.host_str() != Some("huggingface.co") {
        return None;
    }
    let cursor = url
        .query_pairs()
        .find(|(key, _)| key == "cursor")
        .map(|(_, value)| value.into_owned())?;
    valid_cursor(&cursor).then_some(cursor)
}

// ---------------------------------------------------------------------------------------------
// Variants

/// One quantization of a repo: its files summed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Variant {
    pub quant: String,
    pub size: u64,
    pub files: usize,
}

/// Files that belong to a model but are no variant of it: the vision projector, speculative
/// decoding heads and the importance matrix.
fn is_auxiliary(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("mmproj") || lower.starts_with("mtp-") || lower.starts_with("imatrix")
}

/// `name-00002-of-00005` as `("name", 2, 5)`; a name without that ending as `(name, 1, 1)`.
fn split_shard(stem: &str) -> (&str, u32, u32) {
    let parse = || {
        let (rest, total) = stem.rsplit_once("-of-")?;
        let (base, index) = rest.rsplit_once('-')?;
        if index.len() != 5 || total.len() != 5 {
            return None;
        }
        Some((base, index.parse::<u32>().ok()?, total.parse::<u32>().ok()?))
    };
    parse().unwrap_or((stem, 1, 1))
}

fn is_quant_token(token: &str) -> bool {
    let upper = token.to_ascii_uppercase();
    if matches!(upper.as_str(), "BF16" | "F16" | "F32") {
        return true;
    }
    if let Some(rest) = upper.strip_prefix("MXFP") {
        return !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit());
    }
    let Some(rest) = upper.strip_prefix("IQ").or_else(|| upper.strip_prefix('Q')) else {
        return false;
    };
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    let tail = &rest[digits..];
    digits > 0
        && (tail.is_empty()
            || (tail.starts_with('_')
                && tail
                    .chars()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')))
}

/// The quantization named by a file's stem: its last quantization token, with a `UD-` prefix
/// (Unsloth's dynamic quants) kept; upper case. `None` for a name without one.
pub fn quant_of(stem: &str) -> Option<String> {
    let tokens: Vec<&str> = stem.split(['-', '.']).collect();
    let at = tokens.iter().rposition(|token| is_quant_token(token))?;
    let token = tokens[at].to_ascii_uppercase();
    let dynamic = at > 0 && tokens[at - 1].eq_ignore_ascii_case("UD");
    Some(if dynamic {
        format!("UD-{token}")
    } else {
        token
    })
}

#[derive(Default)]
struct Group {
    size: u64,
    indices: BTreeSet<u32>,
    expected: u32,
    files: usize,
}

/// The variants of a file tree: `.gguf` files grouped by quantization, shards summed. A group
/// whose shards are not all there is dropped. When one quantization sits in two folders, the first
/// (by path) wins.
pub fn variants(files: &[TreeFile]) -> Vec<Variant> {
    let mut groups: BTreeMap<(String, String), Group> = BTreeMap::new();
    for file in files {
        let (dir, name) = file.path.rsplit_once('/').unwrap_or(("", &file.path));
        let Some(stem) = name
            .len()
            .checked_sub(5)
            .filter(|at| name.is_char_boundary(*at) && name[*at..].eq_ignore_ascii_case(".gguf"))
            .map(|at| &name[..at])
        else {
            continue;
        };
        if is_auxiliary(name) {
            continue;
        }
        let (base, index, expected) = split_shard(stem);
        let Some(quant) = quant_of(base) else {
            continue;
        };
        let group = groups.entry((dir.to_owned(), quant)).or_default();
        if !group.indices.insert(index) {
            continue;
        }
        group.expected = expected;
        group.size = group.size.saturating_add(file.size);
        group.files += 1;
    }
    let mut seen = BTreeSet::new();
    let mut found = Vec::new();
    for ((_, quant), group) in groups {
        let complete = group.indices.len() == usize::try_from(group.expected).unwrap_or(0)
            && group.indices.iter().copied().eq(1..=group.expected);
        if complete && group.size > 0 && seen.insert(quant.clone()) {
            found.push(Variant {
                quant,
                size: group.size,
                files: group.files,
            });
        }
    }
    found
}

/// Roughly how many bits per weight a quantization keeps: the digit after `Q`/`IQ`, 16 for
/// BF16 and F16, 32 for F32; `None` when the name does not say.
fn bits(quant: &str) -> Option<u32> {
    let name = quant.strip_prefix("UD-").unwrap_or(quant);
    match name {
        "BF16" | "F16" => return Some(16),
        "F32" => return Some(32),
        _ => {}
    }
    let rest = name.strip_prefix("IQ").or_else(|| name.strip_prefix('Q'))?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// More bits than this add little quality for a download twice as large; the recommendation stops
/// here.
const RECOMMEND_MAX_BITS: u32 = 6;
/// The quantization most repos offer and most people start with.
const PREFERRED: &str = "Q4_K_M";

/// A variant as the dialog shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HfVariant {
    pub quant: String,
    pub size: u64,
    pub files: usize,
    pub fit: Fit,
    pub recommended: bool,
}

/// The variants of a repo for the dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HfVariants {
    pub repo: String,
    pub gated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    pub variants: Vec<HfVariant>,
    /// Variants left out because the program cannot load files in several parts.
    #[serde(skip_serializing_if = "is_zero")]
    pub multi_file: usize,
}

fn is_zero(count: &usize) -> bool {
    *count == 0
}

/// What the program that will download can take, so only those variants are offered.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Offer {
    /// No variant made of several files: Ollama cannot pull a sharded GGUF through the registry
    /// (ollama/ollama#5245; its manifest answers "This tag is a sharded GGUF").
    pub single_file: bool,
    /// Names without Unsloth's `UD-` prefix: LM Studio lists those variants under the plain
    /// name and answers 404 to `UD-IQ2_XXS`. Where both `X` and `UD-X` exist only `X` is
    /// offered, because "X" can only mean the plain file for sure.
    pub plain_names: bool,
}

impl Offer {
    pub const OLLAMA: Self = Self {
        single_file: true,
        plain_names: false,
    };
    pub const LMSTUDIO: Self = Self {
        single_file: false,
        plain_names: true,
    };
}

/// The name LM Studio knows a quantization by: without the `UD-` prefix.
pub fn plain_quant(quant: &str) -> &str {
    quant.strip_prefix("UD-").unwrap_or(quant)
}

/// The variants a program can take, and how many were left out for being in several parts.
pub fn offerable(found: Vec<Variant>, offer: Offer) -> (Vec<Variant>, usize) {
    let names: BTreeSet<String> = found.iter().map(|variant| variant.quant.clone()).collect();
    let mut multi = 0;
    let kept = found
        .into_iter()
        .filter(|variant| {
            // `UD-X` next to a plain `X`: the plain one stays.
            if offer.plain_names
                && variant.quant.starts_with("UD-")
                && names.contains(plain_quant(&variant.quant))
            {
                return false;
            }
            if offer.single_file && variant.files > 1 {
                multi += 1;
                return false;
            }
            true
        })
        .collect();
    (kept, multi)
}

fn level_rank(level: FitLevel) -> u8 {
    match level {
        FitLevel::Green => 0,
        FitLevel::Yellow => 1,
        FitLevel::Unknown => 2,
        FitLevel::Red => 3,
    }
}

/// Rates every variant with the traffic light of [`model_fit`] and orders them: smooth first, then
/// slow, unknown, too big; inside a stop the largest first (the best quality). The recommended
/// one is chosen among the best stop that exists (never red): the largest with at most
/// [`RECOMMEND_MAX_BITS`] bits, else the smallest; with no hardware known `Q4_K_M` when offered.
pub fn rate(found: Vec<Variant>, hardware: Option<Hardware>) -> Vec<HfVariant> {
    let mut rated: Vec<HfVariant> = found
        .into_iter()
        .map(|variant| HfVariant {
            fit: model_fit::assess(hardware, Some(variant.size)),
            quant: variant.quant,
            size: variant.size,
            files: variant.files,
            recommended: false,
        })
        .collect();
    rated.sort_by(|a, b| {
        level_rank(a.fit.level)
            .cmp(&level_rank(b.fit.level))
            .then(b.size.cmp(&a.size))
            .then(a.quant.cmp(&b.quant))
    });
    let best = rated
        .iter()
        .map(|variant| variant.fit.level)
        .find(|level| *level != FitLevel::Red);
    if let Some(level) = best {
        let pool: Vec<usize> = (0..rated.len())
            .filter(|at| rated[*at].fit.level == level)
            .collect();
        let preferred = (level == FitLevel::Unknown)
            .then(|| {
                pool.iter()
                    .copied()
                    .find(|at| rated[*at].quant == PREFERRED)
            })
            .flatten();
        let pick = preferred
            .or_else(|| {
                pool.iter()
                    .copied()
                    .find(|at| bits(&rated[*at].quant).is_none_or(|b| b <= RECOMMEND_MAX_BITS))
            })
            .or_else(|| pool.last().copied());
        if let Some(at) = pick {
            rated[at].recommended = true;
        }
    }
    rated
}

// ---------------------------------------------------------------------------------------------
// Client

/// A bounded answer: the body and the cursor of the next page, when the answer named one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HfAnswer {
    pub body: Vec<u8>,
    pub next: Option<String>,
}

/// How the client reaches Hugging Face; the app's goes over HTTPS ([`HfHttp`]), tests answer from
/// fixtures. Blocking, so never called on an async task.
pub trait HfSource: Send + Sync {
    /// GET of `url` (always below [`API`]); the body at most `limit` bytes.
    fn get(&self, url: &str, limit: usize) -> Result<HfAnswer, HubError>;
}

/// [`HfSource`] over reqwest: https only, no redirects, no credentials, time limits.
pub struct HfHttp {
    client: Option<reqwest::Client>,
}

impl Default for HfHttp {
    fn default() -> Self {
        crate::updates::ensure_crypto_provider();
        let client = reqwest::Client::builder()
            .user_agent(format!("Hangar/{}", env!("CARGO_PKG_VERSION")))
            .timeout(REQUEST_LIMIT)
            .connect_timeout(CONNECT_LIMIT)
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok();
        Self { client }
    }
}

impl HfSource for HfHttp {
    fn get(&self, url: &str, limit: usize) -> Result<HfAnswer, HubError> {
        if !url.starts_with(&format!("{API}/")) {
            return Err(HubError::Invalid);
        }
        let client = self.client.as_ref().ok_or(HubError::Offline)?;
        tauri::async_runtime::block_on(fetch(client, url, limit))
    }
}

fn retry_after(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim()
        .parse()
        .ok()
}

async fn fetch(client: &reqwest::Client, url: &str, limit: usize) -> Result<HfAnswer, HubError> {
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| HubError::Offline)?;
    let status = response.status().as_u16();
    match status {
        200..=299 => {}
        401 | 403 => return Err(HubError::Gated),
        404 => return Err(HubError::NotFound),
        429 => {
            return Err(HubError::RateLimited {
                retry_after: retry_after(response.headers()),
            })
        }
        _ => return Err(HubError::BadAnswer),
    }
    let next = response
        .headers()
        .get(reqwest::header::LINK)
        .and_then(|value| value.to_str().ok())
        .and_then(next_cursor);
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(HubError::TooLarge);
    }
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= limit => body.extend_from_slice(&chunk),
            Ok(Some(_)) => return Err(HubError::TooLarge),
            Ok(None) => return Ok(HfAnswer { body, next }),
            Err(_) => return Err(HubError::Offline),
        }
    }
}

/// What the cache keeps: parsed results, small, never the raw answers (a tree of a big repo is
/// megabytes, its variants a few lines).
#[derive(Clone)]
enum Cached {
    Page(HfPage),
    Detail(HfDetail),
    Variants(Vec<Variant>),
}

/// The search and the variants, with a short cache so a dialog that is opened again or a repo
/// opened twice costs no request.
pub struct HfClient {
    source: Arc<dyn HfSource>,
    cache: Mutex<HashMap<String, (Instant, Arc<Cached>)>>,
}

impl Default for HfClient {
    fn default() -> Self {
        Self::new(Arc::new(HfHttp::default()))
    }
}

impl HfClient {
    pub fn new(source: Arc<dyn HfSource>) -> Self {
        Self {
            source,
            cache: Mutex::default(),
        }
    }

    /// The cached result for `url`, else the answer parsed by `parse` and kept.
    fn load(
        &self,
        url: &str,
        limit: usize,
        parse: impl FnOnce(HfAnswer) -> Result<Cached, HubError>,
    ) -> Result<Arc<Cached>, HubError> {
        let now = Instant::now();
        if let Some((at, kept)) = lock(&self.cache).get(url) {
            if now.duration_since(*at) < CACHE_TTL {
                return Ok(Arc::clone(kept));
            }
        }
        let parsed = Arc::new(parse(self.source.get(url, limit)?)?);
        let mut cache = lock(&self.cache);
        cache.retain(|_, (at, _)| now.duration_since(*at) < CACHE_TTL);
        if cache.len() >= CACHE_MAX {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, (at, _))| *at)
                .map(|(key, _)| key.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(url.to_owned(), (now, Arc::clone(&parsed)));
        Ok(parsed)
    }

    fn url(path: &str, params: &[(&str, &str)]) -> Result<String, HubError> {
        let mut url =
            reqwest::Url::parse(&format!("{API}{path}")).map_err(|_| HubError::Invalid)?;
        url.query_pairs_mut().extend_pairs(params);
        Ok(url.into())
    }

    /// One page of GGUF repos, the most downloaded first; `query` filters by name.
    pub fn search(&self, query: Option<&str>, cursor: Option<&str>) -> Result<HfPage, HubError> {
        let limit = PAGE_SIZE.to_string();
        let mut params = vec![
            ("filter", "gguf"),
            ("sort", "downloads"),
            ("direction", "-1"),
            ("limit", limit.as_str()),
            ("expand[]", "gated"),
            ("expand[]", "downloads"),
            ("expand[]", "tags"),
        ];
        let query = query.and_then(clean_query);
        if let Some(query) = &query {
            params.push(("search", query));
        }
        if let Some(cursor) = cursor {
            if !valid_cursor(cursor) {
                return Err(HubError::Invalid);
            }
            params.push(("cursor", cursor));
        }
        let kept = self.load(
            &Self::url("/api/models", &params)?,
            LIMIT_SEARCH,
            |answer| {
                let items = parse_search(&answer.body).ok_or(HubError::BadAnswer)?;
                Ok(Cached::Page(HfPage {
                    items,
                    next: answer.next,
                }))
            },
        )?;
        match &*kept {
            Cached::Page(page) => Ok(page.clone()),
            _ => Err(HubError::BadAnswer),
        }
    }

    /// The variants of `repo` that `offer` allows, rated for `hardware`. A gated repo is
    /// answered without variants.
    pub fn variants(
        &self,
        repo: &str,
        hardware: Option<Hardware>,
        offer: Offer,
    ) -> Result<HfVariants, HubError> {
        if !valid_repo(repo) {
            return Err(HubError::Invalid);
        }
        let detail_url = Self::url(
            &format!("/api/models/{repo}"),
            &[
                ("expand[]", "cardData"),
                ("expand[]", "gated"),
                ("expand[]", "tags"),
            ],
        )?;
        let detail = self.load(&detail_url, LIMIT_DETAIL, |answer| {
            parse_detail(&answer.body)
                .map(Cached::Detail)
                .ok_or(HubError::BadAnswer)
        })?;
        let Cached::Detail(detail) = &*detail else {
            return Err(HubError::BadAnswer);
        };
        if detail.gated {
            return Ok(HfVariants {
                repo: repo.to_owned(),
                gated: true,
                license: detail.license.clone(),
                variants: Vec::new(),
                multi_file: 0,
            });
        }
        let tree_url = Self::url(
            &format!("/api/models/{repo}/tree/main"),
            &[("recursive", "true")],
        )?;
        let found = self.load(&tree_url, LIMIT_TREE, |answer| {
            let files = parse_tree(&answer.body).ok_or(HubError::BadAnswer)?;
            Ok(Cached::Variants(variants(&files)))
        })?;
        let Cached::Variants(found) = &*found else {
            return Err(HubError::BadAnswer);
        };
        let (offered, multi_file) = offerable(found.clone(), offer);
        Ok(HfVariants {
            repo: repo.to_owned(),
            gated: false,
            license: detail.license.clone(),
            variants: rate(offered, hardware),
            multi_file,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    const GIB: u64 = 1 << 30;

    fn file(path: &str, size: u64) -> TreeFile {
        TreeFile {
            path: path.to_owned(),
            size,
        }
    }

    #[test]
    fn repo_ids_pass_a_strict_allowlist() {
        assert!(valid_repo("unsloth/Qwen3-8B-GGUF"));
        assert!(valid_repo("a/b"));
        assert!(valid_repo("ggml-org/gemma-3-1b-it-GGUF"));
        assert!(valid_repo("user.name/model_v1.5"));
        for bad in [
            "",
            "noslash",
            "a/b/c",
            "/b",
            "a/",
            "../etc",
            "a/..",
            "a/b..c",
            "-a/b",
            "a/.hidden",
            "a/b.",
            "a b/c",
            "a/b?x=1",
            "a/b#frag",
            "a/b%2F",
            "a\\b",
            "http://x/y",
            "a/b\n",
            "ä/b",
        ] {
            assert!(!valid_repo(bad), "{bad:?}");
        }
        assert!(!valid_repo(&format!("a/{}", "x".repeat(97))));
    }

    #[test]
    fn quant_names_pass_a_strict_allowlist() {
        for good in ["Q4_K_M", "UD-IQ2_XXS", "BF16", "q8_0", "4bit"] {
            assert!(valid_quant(good), "{good}");
        }
        for bad in [
            "", "-Q4", "_Q4", "Q4 K", "Q4:K", "Q4/K", "Q4.K", "Q4\n", "Ö",
        ] {
            assert!(!valid_quant(bad), "{bad:?}");
        }
        assert!(!valid_quant(&"Q".repeat(33)));
    }

    #[test]
    fn search_text_is_cleaned_and_bounded() {
        assert_eq!(clean_query("  qwen   coder \t"), Some("qwen coder".into()));
        assert_eq!(clean_query("a\u{7}b"), Some("ab".into()));
        assert_eq!(clean_query("   "), None);
        assert_eq!(clean_query(&"x".repeat(500)).unwrap().chars().count(), 100);
    }

    #[test]
    fn cursors_are_base64_only() {
        assert!(valid_cursor("eyIkb3IiOlt7"));
        assert!(valid_cursor("ab-_=+/9"));
        assert!(!valid_cursor(""));
        assert!(!valid_cursor("a b"));
        assert!(!valid_cursor("a&limit=1000"));
        assert!(!valid_cursor("https://evil.example"));
        assert!(!valid_cursor(&"a".repeat(1025)));
    }

    const SEARCH: &str = r#"[
      {"_id":"1","id":"unsloth/Qwen4-35B-A3B-GGUF","gated":false,"downloads":14430809,
       "tags":["gguf","license:apache-2.0","region:us"]},
      {"id":"meta/Llama-GGUF","gated":"manual","downloads":5,"tags":["license:llama3"]},
      {"id":"../evil","gated":false,"downloads":1},
      {"id":"x/no-gated-field","downloads":2},
      {"id":"x/odd-gated","gated":7,"downloads":2},
      {"downloads":3}
    ]"#;

    #[test]
    fn the_search_list_is_parsed_tolerantly() {
        let repos = parse_search(SEARCH.as_bytes()).unwrap();
        let ids: Vec<&str> = repos.iter().map(|repo| repo.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "unsloth/Qwen4-35B-A3B-GGUF",
                "meta/Llama-GGUF",
                "x/no-gated-field",
                "x/odd-gated"
            ]
        );
        assert_eq!(repos[0].downloads, 14_430_809);
        assert!(!repos[0].gated);
        assert_eq!(repos[0].license.as_deref(), Some("apache-2.0"));
        assert!(repos[1].gated);
        assert_eq!(repos[1].license.as_deref(), Some("llama3"));
        // A repo not shown as open is not offered.
        assert!(repos[2].gated && repos[3].gated);
        assert_eq!(repos[2].downloads, 2);
        assert_eq!(parse_search(b"{}"), None);
        assert_eq!(parse_search(b"not json"), None);
        assert_eq!(parse_search(b"[]"), Some(Vec::new()));
    }

    #[test]
    fn the_detail_names_license_and_gate() {
        let open = br#"{"id":"a/b","cardData":{"license":"mit"},"gated":false,"tags":["license:apache-2.0"]}"#;
        assert_eq!(
            parse_detail(open),
            Some(HfDetail {
                gated: false,
                license: Some("mit".into())
            })
        );
        let tagged = br#"{"gated":false,"tags":["gguf","license:gemma"]}"#;
        assert_eq!(
            parse_detail(tagged).unwrap().license.as_deref(),
            Some("gemma")
        );
        assert!(parse_detail(br#"{"gated":"auto"}"#).unwrap().gated);
        assert_eq!(parse_detail(b"[]"), None);
    }

    #[test]
    fn the_tree_gives_real_sizes_of_files_only() {
        let body = br#"[
          {"type":"directory","path":"Q8_0","size":0},
          {"type":"file","path":"a.gguf","size":134,"lfs":{"size":999,"oid":"x"}},
          {"type":"file","path":"README.md","size":10},
          {"type":"file","path":"nosize"}
        ]"#;
        let files = parse_tree(body).unwrap();
        assert_eq!(files, [file("a.gguf", 999), file("README.md", 10)]);
        assert_eq!(parse_tree(b"{}"), None);
    }

    #[test]
    fn the_next_cursor_comes_from_the_link_header() {
        let link = "<https://huggingface.co/api/models?filter=gguf&limit=3&cursor=eyJhIjoxfQ%3D%3D>; rel=\"next\"";
        assert_eq!(next_cursor(link), Some("eyJhIjoxfQ==".into()));
        let two = "<https://huggingface.co/api/models?cursor=abc>; rel=\"prev\", <https://huggingface.co/api/models?cursor=def>; rel=\"next\"";
        assert_eq!(next_cursor(two), Some("def".into()));
        // Another host, a plain scheme, no cursor, or no next entry: nothing.
        assert_eq!(
            next_cursor("<https://evil.example/api/models?cursor=abc>; rel=\"next\""),
            None
        );
        assert_eq!(
            next_cursor("<http://huggingface.co/api/models?cursor=abc>; rel=\"next\""),
            None
        );
        assert_eq!(
            next_cursor("<https://huggingface.co/api/models?limit=3>; rel=\"next\""),
            None
        );
        assert_eq!(
            next_cursor("<https://huggingface.co/api/models?cursor=abc>; rel=\"prev\""),
            None
        );
        assert_eq!(next_cursor("garbage"), None);
    }

    #[test]
    fn quantizations_come_from_the_file_name() {
        assert_eq!(quant_of("Qwen3-8B-Q4_K_M").as_deref(), Some("Q4_K_M"));
        assert_eq!(
            quant_of("Llama-3.2-1B-Instruct-IQ4_XS").as_deref(),
            Some("IQ4_XS")
        );
        assert_eq!(quant_of("model.q8_0").as_deref(), Some("Q8_0"));
        assert_eq!(
            quant_of("Qwen4-35B-A3B-UD-Q4_K_M").as_deref(),
            Some("UD-Q4_K_M")
        );
        assert_eq!(quant_of("Qwen4-35B-A3B-BF16").as_deref(), Some("BF16"));
        assert_eq!(quant_of("gpt-oss-20b-MXFP4").as_deref(), Some("MXFP4"));
        assert_eq!(quant_of("Qwen3-8B-Q6_K").as_deref(), Some("Q6_K"));
        // Model names that merely start with a Q are not quantizations.
        assert_eq!(quant_of("Qwen3-8B"), None);
        assert_eq!(quant_of("Q-model"), None);
        assert_eq!(quant_of("tinyllama"), None);
    }

    #[test]
    fn shards_are_summed_and_helper_files_dropped() {
        let files = vec![
            file("BF16/M-BF16-00001-of-00003.gguf", 30),
            file("BF16/M-BF16-00002-of-00003.gguf", 30),
            file("BF16/M-BF16-00003-of-00003.gguf", 20),
            file("UD-Q4_K_M/M-UD-Q4_K_M-00001-of-00002.gguf", 10),
            file("UD-Q4_K_M/M-UD-Q4_K_M-00002-of-00002.gguf", 5),
            file("M-Q8_0.gguf", 8),
            file("mmproj-F16.gguf", 2),
            file("MTP/mtp-M-Q4_K.gguf", 1),
            file("imatrix_unsloth.gguf_file", 3),
            file("README.md", 1),
            // A shard missing: the group is dropped.
            file("Q2/M-Q2_K-00001-of-00002.gguf", 4),
            // No quantization in the name.
            file("plain.gguf", 4),
        ];
        let mut found = variants(&files);
        found.sort_by(|a, b| a.quant.cmp(&b.quant));
        assert_eq!(
            found,
            [
                Variant {
                    quant: "BF16".into(),
                    size: 80,
                    files: 3
                },
                Variant {
                    quant: "Q8_0".into(),
                    size: 8,
                    files: 1
                },
                Variant {
                    quant: "UD-Q4_K_M".into(),
                    size: 15,
                    files: 2
                },
            ]
        );
    }

    #[test]
    fn one_quantization_in_two_folders_counts_once() {
        let files = vec![file("a/M-Q4_K_M.gguf", 5), file("b/M-Q4_K_M.gguf", 9)];
        assert_eq!(
            variants(&files),
            [Variant {
                quant: "Q4_K_M".into(),
                size: 5,
                files: 1
            }]
        );
        // The same shard twice is not summed twice.
        let twice = vec![
            file("M-Q4_K_M-00001-of-00002.gguf", 5),
            file("M-Q4_K_M-00001-of-00002.gguf", 5),
        ];
        assert!(variants(&twice).is_empty());
    }

    fn pc(vram_gib: u64, ram_gib: u64) -> Option<Hardware> {
        Some(Hardware {
            ram: ram_gib * GIB,
            vram: vram_gib * GIB,
            unified: false,
        })
    }

    fn variant(quant: &str, gib: u64) -> Variant {
        Variant {
            quant: quant.into(),
            size: gib * GIB,
            files: 1,
        }
    }

    #[test]
    fn variants_are_ordered_by_light_then_quality() {
        let rated = rate(
            vec![
                variant("Q2_K", 3),
                variant("Q4_K_M", 5),
                variant("Q8_0", 9),
                variant("BF16", 17),
                variant("Q6_K", 7),
            ],
            // 12 GiB VRAM: 9 GiB + 1.35 fits, 17 GiB needs RAM.
            pc(12, 32),
        );
        let order: Vec<&str> = rated.iter().map(|v| v.quant.as_str()).collect();
        assert_eq!(order, ["Q8_0", "Q6_K", "Q4_K_M", "Q2_K", "BF16"]);
        assert_eq!(rated[0].fit.level, FitLevel::Green);
        assert_eq!(rated[4].fit.level, FitLevel::Yellow);
        // The largest smooth one with at most 6 bits: Q6_K, not Q8_0.
        let recommended: Vec<&str> = rated
            .iter()
            .filter(|v| v.recommended)
            .map(|v| v.quant.as_str())
            .collect();
        assert_eq!(recommended, ["Q6_K"]);
    }

    #[test]
    fn red_is_ordered_last_and_never_recommended() {
        let rated = rate(vec![variant("Q8_0", 40), variant("BF16", 80)], pc(8, 16));
        assert!(rated.iter().all(|v| v.fit.level == FitLevel::Red));
        assert!(rated.iter().all(|v| !v.recommended));
        // Yellow beats red when nothing is smooth.
        let mixed = rate(vec![variant("Q8_0", 40), variant("Q4_K_M", 10)], pc(8, 16));
        assert_eq!(mixed[0].quant, "Q4_K_M");
        assert!(mixed[0].recommended);
        assert_eq!(mixed[1].fit.level, FitLevel::Red);
    }

    #[test]
    fn without_known_hardware_q4_k_m_is_recommended() {
        let rated = rate(
            vec![variant("Q6_K", 7), variant("Q4_K_M", 5), variant("Q2_K", 3)],
            None,
        );
        assert!(rated.iter().all(|v| v.fit.level == FitLevel::Unknown));
        let pick = rated.iter().find(|v| v.recommended).unwrap();
        assert_eq!(pick.quant, "Q4_K_M");
        // Only large quantizations and all above 6 bits: the smallest is recommended.
        let big = rate(vec![variant("Q8_0", 9), variant("BF16", 17)], pc(32, 32));
        assert_eq!(big.iter().find(|v| v.recommended).unwrap().quant, "Q8_0");
    }

    #[test]
    fn no_variants_no_recommendation() {
        assert!(rate(Vec::new(), pc(8, 8)).is_empty());
    }

    struct Fixtures {
        calls: AtomicUsize,
        gated: bool,
        fail: Option<HubError>,
    }

    impl HfSource for Fixtures {
        fn get(&self, url: &str, limit: usize) -> Result<HfAnswer, HubError> {
            self.calls.fetch_add(1, Ordering::Relaxed);
            assert!(url.starts_with("https://huggingface.co/"));
            assert!(limit > 0);
            if let Some(error) = &self.fail {
                return Err(error.clone());
            }
            let body = if url.contains("/tree/main") {
                r#"[{"type":"file","path":"M-Q4_K_M.gguf","size":5368709120},
                    {"type":"file","path":"mmproj-F16.gguf","size":99}]"#
            } else if url.contains("/api/models/") {
                if self.gated {
                    r#"{"gated":"manual","tags":["license:llama3"]}"#
                } else {
                    r#"{"gated":false,"cardData":{"license":"mit"}}"#
                }
            } else {
                SEARCH
            };
            Ok(HfAnswer {
                body: body.as_bytes().to_vec(),
                next: Some("abc".into()),
            })
        }
    }

    fn client(gated: bool, fail: Option<HubError>) -> (HfClient, Arc<Fixtures>) {
        let source = Arc::new(Fixtures {
            calls: AtomicUsize::new(0),
            gated,
            fail,
        });
        (HfClient::new(source.clone()), source)
    }

    #[test]
    fn the_client_searches_and_caches() {
        let (client, source) = client(false, None);
        let page = client.search(Some("  qwen "), None).unwrap();
        assert_eq!(page.items.len(), 4);
        assert_eq!(page.next.as_deref(), Some("abc"));
        client.search(Some("qwen"), None).unwrap();
        assert_eq!(source.calls.load(Ordering::Relaxed), 1, "second one cached");
        client.search(Some("qwen"), Some("abc")).unwrap();
        assert_eq!(source.calls.load(Ordering::Relaxed), 2);
        assert_eq!(
            client.search(None, Some("a&b")).unwrap_err(),
            HubError::Invalid
        );
    }

    #[test]
    fn the_search_url_is_built_with_the_parameters_encoded() {
        let url = HfClient::url(
            "/api/models",
            &[("search", "a&b=c d"), ("expand[]", "tags")],
        )
        .unwrap();
        assert!(url.starts_with("https://huggingface.co/api/models?"));
        assert!(url.contains("search=a%26b%3Dc+d"), "{url}");
        assert!(url.contains("expand%5B%5D=tags"), "{url}");
    }

    #[test]
    fn the_client_rates_the_variants() {
        let (client, _) = client(false, None);
        let result = client
            .variants("a/b-GGUF", pc(12, 32), Offer::default())
            .unwrap();
        assert!(!result.gated);
        assert_eq!(result.license.as_deref(), Some("mit"));
        assert_eq!(result.variants.len(), 1);
        assert_eq!(result.variants[0].quant, "Q4_K_M");
        assert!(result.variants[0].recommended);
        assert_eq!(result.variants[0].fit.level, FitLevel::Green);
    }

    #[test]
    fn a_gated_repo_gets_no_tree_request() {
        let (client, source) = client(true, None);
        let result = client
            .variants("a/b-GGUF", pc(12, 32), Offer::default())
            .unwrap();
        assert!(result.gated && result.variants.is_empty());
        assert_eq!(result.license.as_deref(), Some("llama3"));
        assert_eq!(source.calls.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn invalid_repos_never_reach_the_network() {
        let (client, source) = client(false, None);
        assert_eq!(
            client.variants("../x", None, Offer::default()).unwrap_err(),
            HubError::Invalid
        );
        assert_eq!(source.calls.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn errors_pass_through_uncached() {
        let (client, source) = client(
            false,
            Some(HubError::RateLimited {
                retry_after: Some(60),
            }),
        );
        for _ in 0..2 {
            assert_eq!(
                client.search(None, None).unwrap_err(),
                HubError::RateLimited {
                    retry_after: Some(60)
                }
            );
        }
        assert_eq!(source.calls.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn errors_serialize_as_a_code() {
        assert_eq!(
            serde_json::to_value(HubError::Offline).unwrap(),
            serde_json::json!({ "code": "offline" })
        );
        assert_eq!(
            serde_json::to_value(HubError::RateLimited {
                retry_after: Some(5)
            })
            .unwrap(),
            serde_json::json!({ "code": "rateLimited", "retryAfter": 5 })
        );
        assert_eq!(
            serde_json::to_value(HubError::Failed {
                message: "x".into()
            })
            .unwrap(),
            serde_json::json!({ "code": "failed", "message": "x" })
        );
    }

    #[test]
    fn ollama_is_offered_no_sharded_variant_and_told_how_many() {
        let found = vec![
            Variant {
                quant: "Q8_0".into(),
                size: 9 * GIB,
                files: 2,
            },
            Variant {
                quant: "Q4_K_M".into(),
                size: 5 * GIB,
                files: 1,
            },
            Variant {
                quant: "Q6_K".into(),
                size: 7 * GIB,
                files: 3,
            },
        ];
        let (kept, multi) = offerable(found.clone(), Offer::OLLAMA);
        assert_eq!(
            kept.iter().map(|v| v.quant.as_str()).collect::<Vec<_>>(),
            ["Q4_K_M"]
        );
        assert_eq!(multi, 2);
        // LM Studio loads them all.
        let (kept, multi) = offerable(found, Offer::LMSTUDIO);
        assert_eq!(kept.len(), 3);
        assert_eq!(multi, 0);
    }

    #[test]
    fn the_recommendation_never_lands_on_a_variant_ollama_cannot_load() {
        // The best variant (largest that is smooth, up to 6 bits) is in several parts.
        let found = vec![
            Variant {
                quant: "Q6_K".into(),
                size: 7 * GIB,
                files: 2,
            },
            Variant {
                quant: "Q4_K_M".into(),
                size: 5 * GIB,
                files: 1,
            },
        ];
        let (offered, _) = offerable(found, Offer::OLLAMA);
        let rated = rate(offered, pc(12, 32));
        assert_eq!(rated.len(), 1);
        assert!(rated[0].recommended);
        assert_eq!(rated[0].quant, "Q4_K_M");
    }

    #[test]
    fn lm_studio_names_lose_their_prefix_and_a_plain_twin_wins() {
        assert_eq!(plain_quant("UD-IQ2_XXS"), "IQ2_XXS");
        assert_eq!(plain_quant("Q4_K_M"), "Q4_K_M");
        let found = vec![
            Variant {
                quant: "UD-Q4_K_M".into(),
                size: 6 * GIB,
                files: 1,
            },
            Variant {
                quant: "Q4_K_M".into(),
                size: 5 * GIB,
                files: 1,
            },
            Variant {
                quant: "UD-IQ2_XXS".into(),
                size: 3 * GIB,
                files: 1,
            },
        ];
        let (kept, _) = offerable(found.clone(), Offer::LMSTUDIO);
        let names: Vec<&str> = kept.iter().map(|v| v.quant.as_str()).collect();
        assert_eq!(names, ["Q4_K_M", "UD-IQ2_XXS"]);
        // Ollama keeps both (its tags carry the prefix).
        assert_eq!(offerable(found, Offer::OLLAMA).0.len(), 3);
    }

    #[test]
    fn the_client_leaves_sharded_variants_out_for_ollama() {
        let (client, _) = client(false, None);
        // The fixture's one variant has a single file.
        let result = client
            .variants("a/b-GGUF", pc(12, 32), Offer::OLLAMA)
            .unwrap();
        assert_eq!(result.variants.len(), 1);
        assert_eq!(result.multi_file, 0);
    }

    #[test]
    fn the_cache_keeps_parsed_results_not_raw_answers() {
        let (client, source) = client(false, None);
        client
            .variants("a/b-GGUF", pc(12, 32), Offer::OLLAMA)
            .unwrap();
        client
            .variants("a/b-GGUF", pc(12, 32), Offer::LMSTUDIO)
            .unwrap();
        // Detail and tree once each, for both programs.
        assert_eq!(source.calls.load(Ordering::Relaxed), 2);
    }
}
