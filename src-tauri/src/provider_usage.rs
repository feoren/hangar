//! What the stored provider key has spent, for the cost overview: OpenRouter's `GET /api/v1/key`
//! (`usage` all time, `usage_daily` for the current UTC day, in credits; that one credit is one US
//! dollar is not verified, so the window says "credits"; see docs/wiki/pages/sources/openrouter-usage-reading.md).
//!
//! It is a sum for the key, not for a session: every program that uses the key counts, Hangar's
//! sessions or not, so the window shows it as its own line and never adds it to a session or to the
//! daily budget. It needs the person's key as a bearer token: the backend reads it from the
//! keychain and sends it only to the provider's fixed HTTPS address ([`key_may_go_to`]); it never
//! reaches the window, a log, an error text or the cache. The answer is untrusted input: a fixed
//! shape, only two finite numbers of 0 or more are kept.
//!
//! Nothing polls. The window asks while the cost dialog is open; an answer is reused for
//! [`FRESH_FOR_MS`], one request runs at a time, and a failed one waits [`FRESH_FOR_MS`] as well,
//! so the provider is asked at most once in that time.

use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::cloud_top::TopFetch;
use crate::lock;
use crate::secrets::SecretStore;
use crate::start_model::CloudProvider;

/// How long an answer, or a failure, is reused: the provider is asked at most this often.
pub const FRESH_FOR_MS: i64 = 5 * 60 * 1000;

impl CloudProvider {
    /// The provider's usage of the calling key.
    pub fn key_usage_url(self) -> &'static str {
        match self {
            Self::Openrouter => "https://openrouter.ai/api/v1/key",
        }
    }
}

/// The key's spending as the window shows it, in the provider's credits.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyUsage {
    /// The current UTC day (the provider's day, not the local one).
    pub today: f64,
    /// All time.
    pub total: f64,
    /// Unix ms of the request.
    pub as_of: i64,
}

fn amount(data: &Value, name: &str) -> Option<f64> {
    let value = data.get(name)?.as_f64()?;
    (value.is_finite() && value >= 0.0).then_some(value)
}

/// `{ "data": { "usage": 1.5, "usage_daily": 0.25, ... } }` as (today, total); `None` for any
/// other shape.
pub fn parse_key_usage(body: &[u8]) -> Option<(f64, f64)> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let data = value.get("data")?;
    Some((amount(data, "usage_daily")?, amount(data, "usage")?))
}

#[derive(Default)]
struct Slot {
    /// The newest answer.
    usage: Option<KeyUsage>,
    /// Unix ms of the newest request, answered or not.
    asked_at: Option<i64>,
    /// SHA-256 of the key the answer belongs to: another key has usage of its own.
    key: Option<[u8; 32]>,
}

/// The newest answer per provider (OpenRouter only so far) and the single flight.
#[derive(Default)]
pub struct UsageCache {
    openrouter: Mutex<Slot>,
    flight: Mutex<()>,
}

impl UsageCache {
    /// The key's usage: from the cache while it is younger than [`FRESH_FOR_MS`], otherwise asked
    /// anew. `None` without a stored key (a cached answer of a deleted key goes) and before the
    /// first answer; a failed request keeps the older answer. Blocks while a request runs.
    pub fn get(
        &self,
        provider: CloudProvider,
        store: &dyn SecretStore,
        fetch: &dyn TopFetch,
        now: i64,
    ) -> Option<KeyUsage> {
        let slot = match provider {
            CloudProvider::Openrouter => &self.openrouter,
        };
        let key = match store.get(provider.account()) {
            Ok(Some(key)) => key,
            _ => {
                *lock(slot) = Slot::default();
                return None;
            }
        };
        let key_hash: [u8; 32] = Sha256::digest(key.as_bytes()).into();
        let current = |slot: &Mutex<Slot>| {
            let mut slot = lock(slot);
            if slot.key != Some(key_hash) {
                *slot = Slot {
                    key: Some(key_hash),
                    ..Slot::default()
                };
            }
            let fresh = slot
                .asked_at
                .is_some_and(|at| (0..FRESH_FOR_MS).contains(&now.saturating_sub(at)));
            (fresh, slot.usage)
        };
        if let (true, usage) = current(slot) {
            return usage;
        }
        let _flight = lock(&self.flight);
        // Another caller may have asked while this one waited.
        if let (true, usage) = current(slot) {
            return usage;
        }
        let answer = match fetch.with_key(provider, provider.key_usage_url(), &key) {
            crate::local_llm::Fetched::Answer { status, body } if (200..300).contains(&status) => {
                parse_key_usage(&body)
            }
            _ => None,
        };
        drop(key);
        let mut slot = lock(slot);
        if slot.key != Some(key_hash) {
            // The key was replaced while this one was asked: the slot is the new key's.
            return None;
        }
        slot.asked_at = Some(now);
        match answer {
            Some((today, total)) => {
                slot.usage = Some(KeyUsage {
                    today,
                    total,
                    as_of: now,
                });
            }
            None => eprintln!(
                "hangar: the {} key usage was not read; the older answer stays",
                provider.name()
            ),
        }
        slot.usage
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use zeroize::Zeroizing;

    use super::*;
    use crate::cloud_top::key_may_go_to;
    use crate::local_llm::Fetched;
    use crate::secrets::SecretError;

    const SECRET: &str = "sk-or-v1-hangar-test-marker";

    #[derive(Default)]
    struct MemoryStore {
        values: Mutex<HashMap<String, Zeroizing<String>>>,
    }

    impl SecretStore for MemoryStore {
        fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
            Ok(lock(&self.values).get(account).cloned())
        }
        fn exists(&self, account: &str) -> Result<bool, SecretError> {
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

    /// Answers from a script and records what it was asked with.
    struct Scripted {
        answers: Mutex<Vec<Fetched>>,
        asked: AtomicUsize,
        seen: Mutex<Vec<(String, String)>>,
    }

    impl Scripted {
        fn new(answers: Vec<Fetched>) -> Self {
            Self {
                answers: Mutex::new(answers),
                asked: AtomicUsize::new(0),
                seen: Mutex::new(Vec::new()),
            }
        }
    }

    impl TopFetch for Scripted {
        fn public(&self, _: &str) -> Fetched {
            panic!("the usage never goes without the key");
        }
        fn with_key(&self, _: CloudProvider, url: &str, key: &str) -> Fetched {
            self.asked.fetch_add(1, Ordering::SeqCst);
            lock(&self.seen).push((url.to_owned(), key.to_owned()));
            lock(&self.answers).remove(0)
        }
    }

    fn answer(body: &str) -> Fetched {
        Fetched::Answer {
            status: 200,
            body: body.as_bytes().to_vec(),
        }
    }

    const BODY: &str = r#"{"data":{"label":"sk-or-v1-abc...xyz","limit":null,"usage":12.5,"usage_daily":0.75,"usage_weekly":3,"usage_monthly":9,"is_free_tier":false}}"#;

    fn stored() -> MemoryStore {
        let store = MemoryStore::default();
        store.set("provider_openrouter", SECRET).unwrap();
        store
    }

    #[test]
    fn the_answer_is_read_to_two_numbers() {
        assert_eq!(parse_key_usage(BODY.as_bytes()), Some((0.75, 12.5)));
        for bad in [
            "",
            "{",
            r#"{"data":{}}"#,
            r#"{"data":{"usage":1}}"#,
            r#"{"data":{"usage":-1,"usage_daily":0}}"#,
            r#"{"data":{"usage":"1","usage_daily":0}}"#,
            r#"{"data":{"usage":1e999,"usage_daily":0}}"#,
            r#"{"usage":1,"usage_daily":0}"#,
        ] {
            assert_eq!(parse_key_usage(bad.as_bytes()), None, "{bad}");
        }
    }

    #[test]
    fn the_provider_is_asked_with_the_key_at_most_every_few_minutes() {
        let cache = UsageCache::default();
        let store = stored();
        let fetch = Scripted::new(vec![answer(BODY), answer(BODY)]);
        let usage = cache
            .get(CloudProvider::Openrouter, &store, &fetch, 1_000)
            .unwrap();
        assert_eq!((usage.today, usage.total, usage.as_of), (0.75, 12.5, 1_000));
        // Only to its own address, with the key from the keychain.
        assert_eq!(
            *lock(&fetch.seen),
            [(
                "https://openrouter.ai/api/v1/key".to_owned(),
                SECRET.to_owned()
            )]
        );
        // Within the time the answer is reused.
        let again = cache.get(
            CloudProvider::Openrouter,
            &store,
            &fetch,
            1_000 + FRESH_FOR_MS - 1,
        );
        assert_eq!(again, Some(usage));
        assert_eq!(fetch.asked.load(Ordering::SeqCst), 1);
        // After it, one new request.
        let later = cache
            .get(
                CloudProvider::Openrouter,
                &store,
                &fetch,
                1_000 + FRESH_FOR_MS,
            )
            .unwrap();
        assert_eq!(later.as_of, 1_000 + FRESH_FOR_MS);
        assert_eq!(fetch.asked.load(Ordering::SeqCst), 2);
        // The answer the window gets holds no key.
        let json = serde_json::to_string(&later).unwrap();
        assert_eq!(
            json,
            format!(r#"{{"today":0.75,"total":12.5,"asOf":{}}}"#, later.as_of)
        );
        assert!(!json.contains(SECRET));
    }

    #[test]
    fn another_key_is_asked_for_at_once() {
        let cache = UsageCache::default();
        let store = stored();
        let fetch = Scripted::new(vec![answer(BODY), Fetched::Unreachable]);
        assert!(cache
            .get(CloudProvider::Openrouter, &store, &fetch, 0)
            .is_some());
        store
            .set("provider_openrouter", "sk-or-v1-hangar-other-marker")
            .unwrap();
        // Never the numbers of the key before, not even when the new one gets no answer.
        assert_eq!(
            cache.get(CloudProvider::Openrouter, &store, &fetch, 1),
            None
        );
        assert_eq!(fetch.asked.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_failure_keeps_the_older_answer_and_waits_as_long() {
        let cache = UsageCache::default();
        let store = stored();
        let fetch = Scripted::new(vec![
            Fetched::Unreachable,
            answer(BODY),
            Fetched::Answer {
                status: 401,
                body: b"{}".to_vec(),
            },
            answer("not json"),
        ]);
        // No answer yet: nothing, and no new request within the time.
        assert_eq!(
            cache.get(CloudProvider::Openrouter, &store, &fetch, 0),
            None
        );
        assert_eq!(
            cache.get(CloudProvider::Openrouter, &store, &fetch, 10),
            None
        );
        assert_eq!(fetch.asked.load(Ordering::SeqCst), 1);
        let first = cache
            .get(CloudProvider::Openrouter, &store, &fetch, FRESH_FOR_MS)
            .unwrap();
        // A refused key and a broken body keep what was known.
        let at = 2 * FRESH_FOR_MS;
        assert_eq!(
            cache.get(CloudProvider::Openrouter, &store, &fetch, at),
            Some(first)
        );
        let at = 3 * FRESH_FOR_MS;
        assert_eq!(
            cache.get(CloudProvider::Openrouter, &store, &fetch, at),
            Some(first)
        );
        assert_eq!(fetch.asked.load(Ordering::SeqCst), 4);
    }

    #[test]
    fn without_a_key_nothing_is_asked_and_the_old_answer_goes() {
        let cache = UsageCache::default();
        let store = MemoryStore::default();
        let fetch = Scripted::new(vec![answer(BODY)]);
        assert_eq!(
            cache.get(CloudProvider::Openrouter, &store, &fetch, 0),
            None
        );
        assert_eq!(fetch.asked.load(Ordering::SeqCst), 0);
        store.set("provider_openrouter", SECRET).unwrap();
        assert!(cache
            .get(CloudProvider::Openrouter, &store, &fetch, 0)
            .is_some());
        store.delete("provider_openrouter").unwrap();
        assert_eq!(
            cache.get(CloudProvider::Openrouter, &store, &fetch, 1),
            None
        );
        assert_eq!(lock(&cache.openrouter).usage, None);
    }

    #[test]
    fn the_key_only_goes_to_the_providers_host() {
        assert!(key_may_go_to(
            CloudProvider::Openrouter,
            CloudProvider::Openrouter.key_usage_url()
        ));
    }
}
