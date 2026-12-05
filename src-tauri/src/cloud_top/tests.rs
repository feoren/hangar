use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Barrier;

use serde_json::json;

use super::*;
use crate::secrets::SecretError;
use crate::test_support::TempDir;

const SECRET: &str = "sk-or-v1-hangar-top-test-marker";
const P: CloudProvider = CloudProvider::Openrouter;
/// 2026-11-30T12:00:00Z.
const NOW: i64 = 1_796_040_000_000;

fn day(text: &str) -> i64 {
    day_of(text).unwrap()
}

fn row(date: &str, slug: &str, tokens: Value) -> Value {
    json!({ "date": date, "model_permaslug": slug, "total_tokens": tokens })
}

fn ranking_body(rows: Vec<Value>, end_date: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "data": rows,
        "meta": {
            "as_of": "2026-11-30T02:00:00.000Z",
            "version": "v1",
            "start_date": "2026-10-31",
            "end_date": end_date,
        }
    }))
    .unwrap()
}

fn listed(id: &str, canonical: Option<&str>) -> ListedModel {
    ListedModel {
        model: CloudModel {
            id: id.into(),
            label: format!("Label {id}"),
            reasoning: id.contains("think"),
        },
        canonical: canonical.map(str::to_owned),
        price: None,
    }
}

/// `count` models `v/m<i>` with canonical slugs `v/m<i>-20261101`, and their ranking rows.
fn catalog_and_rows(count: usize, week: &str) -> (Vec<ListedModel>, Vec<Value>) {
    let catalog = (0..count)
        .map(|i| listed(&format!("v/m{i}"), Some(&format!("v/m{i}-20261101"))))
        .collect();
    let rows = (0..count)
        .map(|i| {
            row(
                week,
                &format!("v/m{i}-20261101"),
                json!(((count - i) * 1000).to_string()),
            )
        })
        .collect();
    (catalog, rows)
}

fn popular_body(count: usize) -> Vec<u8> {
    let data: Vec<Value> = (0..count)
        .map(|i| json!({ "id": format!("p/m{i}"), "name": format!("Popular {i}"), "supported_parameters": ["tools"] }))
        .collect();
    serde_json::to_vec(&json!({ "data": data })).unwrap()
}

fn ok(body: Vec<u8>) -> Fetched {
    Fetched::Answer { status: 200, body }
}

/// Answers the ranking and the popular list from fixtures and records every request with the key
/// it carried.
struct Fake {
    ranking: Fetched,
    popular: Fetched,
    asked: Mutex<Vec<(String, Option<String>)>>,
}

impl Fake {
    fn new(ranking: Fetched, popular: Fetched) -> Self {
        Self {
            ranking,
            popular,
            asked: Mutex::default(),
        }
    }
    fn asked(&self) -> Vec<(String, Option<String>)> {
        lock(&self.asked).clone()
    }
}

impl TopFetch for Fake {
    fn public(&self, url: &str) -> Fetched {
        lock(&self.asked).push((url.to_owned(), None));
        assert_eq!(url, P.popular_url());
        self.popular.clone()
    }
    fn with_key(&self, provider: CloudProvider, url: &str, key: &str) -> Fetched {
        lock(&self.asked).push((url.to_owned(), Some(key.to_owned())));
        assert!(key_may_go_to(provider, url), "{url}");
        assert_eq!(url, provider.ranking_url());
        self.ranking.clone()
    }
}

#[test]
fn the_ranking_takes_the_newest_complete_week_by_tokens() {
    let rows = vec![
        row("2026-11-16", "old/leader", json!("900000")),
        row("2026-11-23", "a/second", json!("5000")),
        row("2026-11-23", "a/first", json!("70000")),
        row("2026-11-23", "a/tie-b", json!("10")),
        row("2026-11-23", "a/tie-a", json!("10")),
        row("2026-11-23", "other", json!("99999999")),
        // The week that started on the last day is still running.
        row("2026-11-30", "now/running", json!("999999999")),
    ];
    let ranking = parse_ranking(&ranking_body(rows, "2026-11-30")).unwrap();
    assert_eq!(ranking.week, day("2026-11-23"));
    assert_eq!(
        ranking.as_of,
        crate::civil::parse_rfc3339_millis("2026-11-30T02:00:00Z").unwrap()
    );
    assert_eq!(ranking.slugs, ["a/first", "a/second", "a/tie-a", "a/tie-b"]);
    // A week that ends on `end_date` is complete.
    let rows = vec![
        row("2026-11-23", "a/b", json!("1")),
        row("2026-11-16", "c/d", json!("5")),
    ];
    let ranking = parse_ranking(&ranking_body(rows, "2026-11-29")).unwrap();
    assert_eq!(ranking.slugs, ["a/b"]);
    // Without a complete week the newest one counts.
    let rows = vec![row("2026-11-30", "a/b", json!("1"))];
    let ranking = parse_ranking(&ranking_body(rows, "2026-11-30")).unwrap();
    assert_eq!(ranking.week, day("2026-11-30"));
}

#[test]
fn token_counts_are_whole_numbers_and_may_exceed_64_bits() {
    let huge = "9".repeat(30);
    let rows = vec![
        row("2026-11-23", "big/one", json!(huge)),
        row("2026-11-23", "plain/number", json!(12_345)),
        row("2026-11-23", "small/string", json!("100")),
        row("2026-11-23", "too/long", json!("9".repeat(39))),
        row("2026-11-23", "negative/string", json!("-5")),
        row("2026-11-23", "negative/number", json!(-5)),
        row("2026-11-23", "fraction", json!(1.5)),
        row("2026-11-23", "exponent", json!("1e9")),
        row("2026-11-23", "spaces", json!(" 100")),
        row("2026-11-23", "empty", json!("")),
        row("2026-11-23", "null", Value::Null),
    ];
    let ranking = parse_ranking(&ranking_body(rows, "2026-11-29")).unwrap();
    assert_eq!(ranking.slugs, ["big/one", "plain/number", "small/string"]);
}

#[test]
fn hostile_rankings_are_no_ranking_and_bad_rows_cost_only_themselves() {
    for body in [
        "".as_bytes().to_vec(),
        b"<html>".to_vec(),
        b"[]".to_vec(),
        br#"{"data":[]}"#.to_vec(),
        br#"{"meta":{"as_of":"2026-11-30T02:00:00Z","end_date":"2026-11-29"}}"#.to_vec(),
        br#"{"data":{},"meta":{"as_of":"2026-11-30T02:00:00Z","end_date":"2026-11-29"}}"#.to_vec(),
        // Missing or broken meta.
        serde_json::to_vec(&json!({ "data": [row("2026-11-23", "a/b", json!("1"))] })).unwrap(),
        serde_json::to_vec(&json!({
            "data": [row("2026-11-23", "a/b", json!("1"))],
            "meta": { "as_of": "yesterday", "end_date": "2026-11-29" }
        }))
        .unwrap(),
        serde_json::to_vec(&json!({
            "data": [row("2026-11-23", "a/b", json!("1"))],
            "meta": { "as_of": "2026-11-30T02:00:00Z", "end_date": "2026-02-30" }
        }))
        .unwrap(),
        // A time the window cannot show: before 1970.
        serde_json::to_vec(&json!({
            "data": [row("2026-11-23", "a/b", json!("1"))],
            "meta": { "as_of": "1969-12-31T23:59:59Z", "end_date": "2026-11-29" }
        }))
        .unwrap(),
        // No usable row.
        ranking_body(vec![], "2026-11-29"),
        ranking_body(vec![row("2026-11-23", "other", json!("5"))], "2026-11-29"),
    ] {
        assert_eq!(
            parse_ranking(&body),
            None,
            "{}",
            String::from_utf8_lossy(&body)
        );
    }
    // More rows than any real answer.
    let many: Vec<Value> = (0..=MAX_ROWS)
        .map(|i| row("2026-11-23", &format!("m/{i}"), json!("1")))
        .collect();
    assert_eq!(parse_ranking(&ranking_body(many, "2026-11-29")), None);
    // Rows of the wrong shape go, the others stay.
    let rows = vec![
        json!(1),
        json!("x"),
        json!(null),
        json!({ "date": "2026-11-23", "total_tokens": "5" }),
        json!({ "date": 20261123, "model_permaslug": "num/date", "total_tokens": "5" }),
        row("2026-13-01", "bad/month", json!("5")),
        row("2026-11-23 ", "space/date", json!("5")),
        row("2026-11-23", "", json!("5")),
        row("2026-11-23", &"x".repeat(MAX_SLUG_CHARS + 1), json!("5")),
        json!({ "date": "2026-11-23", "model_permaslug": 7, "total_tokens": "5" }),
        row("2026-11-23", "good/one", json!("3")),
        // The same model twice keeps its larger count once.
        row("2026-11-23", "good/two", json!("1")),
        row("2026-11-23", "good/two", json!("4")),
    ];
    let ranking = parse_ranking(&ranking_body(rows, "2026-11-29")).unwrap();
    assert_eq!(ranking.slugs, ["good/two", "good/one"]);
}

#[test]
fn ranked_names_map_to_listed_ids_through_the_canonical_slug() {
    let catalog = vec![
        listed("x/a", Some("x/a-20261101")),
        listed("x/a:free", Some("x/a-20261101")),
        listed("x/think", Some("x/think-20261020")),
        // No canonical slug: only its id matches.
        listed("x/plain", None),
    ];
    let slugs: Vec<String> = [
        "x/a-20261101:free",
        "x/gone-20260101",
        "x/a-20261101",
        // A variant the list does not offer (no tools): left out, not taken as the plain one.
        "x/a-20261101:batch",
        "x/plain",
        "x/think-20261020",
        "x/a-20261101",
    ]
    .map(str::to_owned)
    .to_vec();
    let models = map_ranked(&slugs, &catalog);
    let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, ["x/a:free", "x/a", "x/plain", "x/think"]);
    assert_eq!(models[3].label, "Label x/think");
    assert!(models[3].reasoning);
    // At most 20.
    let (catalog, _) = catalog_and_rows(30, "2026-11-23");
    let slugs: Vec<String> = (0..30).map(|i| format!("v/m{i}-20261101")).collect();
    assert_eq!(map_ranked(&slugs, &catalog).len(), TOP_COUNT);
}

#[test]
fn the_ranking_wins_when_enough_of_its_models_are_listed() {
    let (catalog, rows) = catalog_and_rows(25, "2026-11-23");
    let fake = Fake::new(ok(ranking_body(rows, "2026-11-29")), ok(popular_body(5)));
    let top = fetch_top(P, SECRET, &fake, || Ok(catalog), NOW).unwrap();
    assert_eq!(top.source, TopSource::Ranking);
    assert_eq!(top.models.len(), TOP_COUNT);
    assert_eq!(top.models[0].id, "v/m0");
    assert_eq!(top.fetched_at, NOW);
    assert_eq!(
        top.as_of,
        crate::civil::parse_rfc3339_millis("2026-11-30T02:00:00Z").unwrap()
    );
    // The key went once, to the ranking, and nowhere else.
    assert_eq!(
        fake.asked(),
        [(P.ranking_url().to_owned(), Some(SECRET.to_owned()))]
    );
}

#[test]
fn the_popular_list_fills_in_when_the_ranking_fails() {
    let (catalog, rows) = catalog_and_rows(25, "2026-11-23");
    let (_, few_rows) = catalog_and_rows(MIN_RANKED - 1, "2026-11-23");
    for (ranking, catalog_answer, asks_catalog) in [
        (
            Fetched::Answer {
                status: 401,
                body: b"{}".to_vec(),
            },
            Ok(catalog.clone()),
            false,
        ),
        (
            Fetched::Answer {
                status: 403,
                body: Vec::new(),
            },
            Ok(catalog.clone()),
            false,
        ),
        (
            Fetched::Answer {
                status: 429,
                body: Vec::new(),
            },
            Ok(catalog.clone()),
            false,
        ),
        (
            Fetched::Answer {
                status: 500,
                body: Vec::new(),
            },
            Ok(catalog.clone()),
            false,
        ),
        (
            Fetched::Answer {
                status: 302,
                body: Vec::new(),
            },
            Ok(catalog.clone()),
            false,
        ),
        (Fetched::Unreachable, Ok(catalog.clone()), false),
        (Fetched::TooLarge, Ok(catalog.clone()), false),
        (ok(b"<html>".to_vec()), Ok(catalog.clone()), false),
        // Fewer than 10 ranked models in the list.
        (
            ok(ranking_body(few_rows.clone(), "2026-11-29")),
            Ok(catalog.clone()),
            true,
        ),
        // The model list itself failed.
        (
            ok(ranking_body(rows.clone(), "2026-11-29")),
            Err(ListError::Unreachable("OpenRouter")),
            true,
        ),
    ] {
        let fake = Fake::new(ranking, ok(popular_body(25)));
        let asked = AtomicUsize::new(0);
        let top = fetch_top(
            P,
            SECRET,
            &fake,
            || {
                asked.fetch_add(1, Ordering::SeqCst);
                catalog_answer
            },
            NOW,
        )
        .unwrap();
        assert_eq!(top.source, TopSource::Popular);
        assert_eq!(top.as_of, NOW);
        assert_eq!(top.models.len(), TOP_COUNT);
        assert_eq!(top.models[0].id, "p/m0");
        assert_eq!(asked.load(Ordering::SeqCst), usize::from(asks_catalog));
        // The popular list is asked without the key.
        let requests = fake.asked();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[1], (P.popular_url().to_owned(), None));
    }
}

#[test]
fn both_sources_failing_is_an_error() {
    for (popular, expected) in [
        (Fetched::Unreachable, ListError::Unreachable("OpenRouter")),
        (Fetched::TooLarge, ListError::BadAnswer("OpenRouter")),
        (ok(b"<html>".to_vec()), ListError::BadAnswer("OpenRouter")),
        (ok(popular_body(0)), ListError::BadAnswer("OpenRouter")),
        (
            Fetched::Answer {
                status: 503,
                body: Vec::new(),
            },
            ListError::BadAnswer("OpenRouter"),
        ),
    ] {
        let fake = Fake::new(Fetched::Unreachable, popular);
        assert_eq!(
            fetch_top(P, SECRET, &fake, || Ok(Vec::new()), NOW),
            Err(expected)
        );
    }
}

#[test]
fn the_fallback_is_the_public_list_of_last_weeks_tokens_without_a_key() {
    let url = url::Url::parse(P.popular_url()).unwrap();
    assert_eq!(url.scheme(), "https");
    assert_eq!(url.host_str(), Some("openrouter.ai"));
    assert_eq!(url.path(), "/api/v1/models");
    let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(query.get("sort").map(String::as_str), Some("top-weekly"));
    assert_eq!(
        query.get("supported_parameters").map(String::as_str),
        Some("tools")
    );
}

#[test]
fn the_key_goes_only_to_the_providers_host_over_https() {
    assert!(key_may_go_to(P, P.ranking_url()));
    for url in [
        "http://openrouter.ai/api/v1/datasets/rankings-daily",
        "https://openrouter.ai.example.com/x",
        "https://example.com/openrouter.ai",
        "https://user@openrouter.ai/x",
        "https://openrouter.ai:8443/x",
        "https://api.openrouter.ai/x",
        "openrouter.ai/x",
        "",
    ] {
        assert!(!key_may_go_to(P, url), "{url}");
    }
    // The app's client refuses before any connection.
    let fetch = HttpModelsFetch::default();
    assert_eq!(
        fetch.with_key(P, "https://example.com/x", SECRET),
        Fetched::Unreachable
    );
}

fn sample(source: TopSource, fetched_at: i64) -> TopModels {
    TopModels {
        source,
        as_of: fetched_at - 1000,
        fetched_at,
        models: vec![
            CloudModel {
                id: "a/b".into(),
                label: "A B".into(),
                reasoning: true,
            },
            CloudModel {
                id: "c/d:free".into(),
                label: "C D".into(),
                reasoning: false,
            },
        ],
    }
}

#[test]
fn the_list_serializes_as_the_window_reads_it() {
    let json = serde_json::to_value(sample(TopSource::Ranking, NOW)).unwrap();
    assert_eq!(
        json,
        json!({
            "source": "ranking",
            "asOf": NOW - 1000,
            "fetchedAt": NOW,
            "models": [
                { "id": "a/b", "label": "A B", "reasoning": true },
                { "id": "c/d:free", "label": "C D", "reasoning": false },
            ],
        })
    );
    let changed = serde_json::to_value(TopChanged {
        provider: P,
        top: sample(TopSource::Popular, NOW),
    })
    .unwrap();
    assert_eq!(changed["provider"], "openrouter");
    assert_eq!(changed["top"]["source"], "popular");
}

#[test]
fn a_refresh_is_due_only_with_a_key_for_an_old_list_and_after_the_pause() {
    let cache = TopCache::new(None);
    assert!(cache.due(P, false, NOW).is_none());
    let flight = cache.due(P, true, NOW).unwrap();
    // One at a time.
    assert!(cache.due(P, true, NOW).is_none());
    let top = flight
        .finish(Ok(sample(TopSource::Ranking, NOW)), NOW)
        .unwrap();
    assert_eq!(cache.stored(P), Some(top.clone()));
    // Fresh for 6 hours.
    assert!(cache.due(P, true, NOW + FRESH_FOR_MS - 1).is_none());
    let later = NOW + FRESH_FOR_MS;
    let flight = cache.due(P, true, later).unwrap();
    // A failure keeps the list and waits 30 minutes.
    assert_eq!(
        flight.finish(Err(ListError::Unreachable("OpenRouter")), later),
        None
    );
    assert_eq!(cache.stored(P), Some(top));
    assert!(cache.due(P, true, later + RETRY_AFTER_MS - 1).is_none());
    let flight = cache.due(P, true, later + RETRY_AFTER_MS).unwrap();
    // A flight dropped without a result (the key was gone) lets the next one start.
    drop(flight);
    assert!(cache.due(P, true, later + RETRY_AFTER_MS).is_some());
    // A list from the future (the clock went back) counts as old.
    let cache = TopCache::new(None);
    let flight = cache.due(P, true, NOW).unwrap();
    flight.finish(Ok(sample(TopSource::Ranking, NOW + 60_000)), NOW);
    assert!(cache.due(P, true, NOW).is_some());
}

#[test]
fn callers_at_the_same_time_start_one_refresh() {
    let cache = Arc::new(TopCache::new(None));
    let barrier = Arc::new(Barrier::new(8));
    let started = Arc::new(AtomicUsize::new(0));
    let callers: Vec<_> = (0..8)
        .map(|_| {
            let cache = Arc::clone(&cache);
            let barrier = Arc::clone(&barrier);
            let started = Arc::clone(&started);
            std::thread::spawn(move || {
                barrier.wait();
                let flight = cache.due(P, true, NOW);
                if flight.is_some() {
                    started.fetch_add(1, Ordering::SeqCst);
                }
                // Everyone has asked before the winner lets go.
                barrier.wait();
                drop(flight);
            })
        })
        .collect();
    for caller in callers {
        caller.join().unwrap();
    }
    assert_eq!(started.load(Ordering::SeqCst), 1);
}

#[test]
fn the_list_survives_a_restart_and_a_broken_file_is_no_list() {
    let temp = TempDir::new("cloud-top");
    let cache = TopCache::new(Some(temp.path()));
    assert_eq!(cache.stored(P), None);
    let top = sample(TopSource::Popular, NOW);
    cache
        .due(P, true, NOW)
        .unwrap()
        .finish(Ok(top.clone()), NOW);
    let file = temp.path().join(P.top_file());
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains("\"version\": 1"), "{text}");
    // Read back after a restart; still fresh, so no request.
    let restarted = TopCache::new(Some(temp.path()));
    assert_eq!(restarted.stored(P), Some(top.clone()));
    assert!(restarted.due(P, true, NOW + 1).is_none());

    let valid = serde_json::from_str::<Value>(&text).unwrap();
    let with = |change: &dyn Fn(&mut Value)| {
        let mut value = valid.clone();
        change(&mut value);
        serde_json::to_vec(&value).unwrap()
    };
    let broken: Vec<Vec<u8>> = vec![
        b"".to_vec(),
        b"{".to_vec(),
        b"[]".to_vec(),
        with(&|v| v["version"] = json!(2)),
        with(&|v| v["source"] = json!("rumor")),
        with(&|v| v["asOf"] = json!(-1)),
        // Beyond what the window's `Date` holds.
        with(&|v| v["asOf"] = json!(i64::MAX)),
        with(&|v| v["asOf"] = json!(MAX_TIME_MS + 1)),
        with(&|v| v["fetchedAt"] = json!(i64::MAX)),
        with(&|v| v["fetchedAt"] = json!("soon")),
        with(&|v| v["models"] = json!([])),
        with(&|v| v["models"][0]["id"] = json!("~alias/latest")),
        with(&|v| v["models"][0]["id"] = json!("-flag")),
        with(&|v| v["models"][1]["id"] = json!("a/b")),
        with(&|v| v["models"][0]["reasoning"] = json!("yes")),
        with(&|v| {
            v["models"] = json!((0..=TOP_COUNT)
                .map(|i| json!({ "id": format!("m/{i}"), "label": "M", "reasoning": false }))
                .collect::<Vec<_>>());
        }),
        vec![b' '; FILE_LIMIT + 1],
    ];
    for bytes in broken {
        std::fs::write(&file, &bytes).unwrap();
        let cache = TopCache::new(Some(temp.path()));
        assert_eq!(cache.stored(P), None, "{}", String::from_utf8_lossy(&bytes));
        // A broken file asks for a new list.
        assert!(cache.due(P, true, NOW).is_some());
    }
    // A stored label is cleaned like an answer's.
    std::fs::write(
        &file,
        with(&|v| v["models"][0]["label"] = json!("\u{202E}evil\u{200B}")),
    )
    .unwrap();
    assert_eq!(
        TopCache::new(Some(temp.path())).stored(P).unwrap().models[0].label,
        "evil"
    );
}

/// In-memory keychain.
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
fn a_refresh_reads_the_key_and_keeps_it_out_of_the_result_and_the_file() {
    let temp = TempDir::new("cloud-top-run");
    let cache = TopCache::new(Some(temp.path()));
    let store = MemoryStore::default();
    store.set(P.account(), SECRET).unwrap();
    let (catalog, rows) = catalog_and_rows(12, "2026-11-23");
    let fake = Fake::new(ok(ranking_body(rows, "2026-11-29")), ok(popular_body(3)));
    let flight = cache.due(P, true, NOW).unwrap();
    let top = run(flight, P, &store, &fake, || Ok(catalog), NOW).unwrap();
    assert_eq!(top.source, TopSource::Ranking);
    assert_eq!(top.models.len(), 12);
    let json = serde_json::to_string(&top).unwrap();
    let file = std::fs::read_to_string(temp.path().join(P.top_file())).unwrap();
    for text in [json, file] {
        assert!(!text.contains(SECRET), "{text}");
        assert!(!text.contains("sk-or"), "{text}");
    }
    assert_eq!(fake.asked()[0].1.as_deref(), Some(SECRET));
}

#[test]
fn a_refresh_without_a_readable_key_fetches_nothing() {
    let fake = Fake::new(Fetched::Unreachable, ok(popular_body(3)));
    // The key was removed meanwhile: no request, no pause.
    let cache = TopCache::new(None);
    let flight = cache.due(P, true, NOW).unwrap();
    assert_eq!(
        run(
            flight,
            P,
            &MemoryStore::default(),
            &fake,
            || Ok(Vec::new()),
            NOW
        ),
        None
    );
    assert!(fake.asked().is_empty());
    assert!(cache.due(P, true, NOW).is_some());
    // A failing keychain counts as a failure and waits.
    let cache = TopCache::new(None);
    let broken = MemoryStore {
        broken: true,
        ..MemoryStore::default()
    };
    let flight = cache.due(P, true, NOW).unwrap();
    assert_eq!(run(flight, P, &broken, &fake, || Ok(Vec::new()), NOW), None);
    assert!(fake.asked().is_empty());
    assert!(cache.due(P, true, NOW + 1).is_none());
}
