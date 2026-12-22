//! Fixtures are cut from the answers of Magnitude 0.3.48 (measured, wiki page `model-install`).

use super::*;
use serde_json::json;
use std::collections::VecDeque;

const REPO: &str = "LiquidAI/LFM2.5-350M-GGUF";
const ID: &str = "hf:LiquidAI/LFM2.5-350M-GGUF/LFM2.5-350M-Q8_0.gguf";
const COMMIT: &str = "657e078c94084481950a2d555a941481f715536b";

/// Answers in order and records what was asked.
#[derive(Default)]
struct Fake {
    answers: Mutex<VecDeque<Result<Vec<u8>, HubError>>>,
    asked: Mutex<Vec<String>>,
}

impl Fake {
    fn new(answers: Vec<Result<Value, HubError>>) -> Arc<Self> {
        Arc::new(Self {
            answers: Mutex::new(
                answers
                    .into_iter()
                    .map(|answer| answer.map(|value| value.to_string().into_bytes()))
                    .collect(),
            ),
            asked: Mutex::default(),
        })
    }

    fn asked(&self) -> Vec<String> {
        lock(&self.asked).clone()
    }
}

impl Cli for Fake {
    fn run(&self, args: &[&str], _limit: Duration) -> Result<Vec<u8>, HubError> {
        lock(&self.asked).push(args.join(" "));
        lock(&self.answers)
            .pop_front()
            .unwrap_or(Err(HubError::ServerGone))
    }
}

fn listed(state: Value, origin: Value) -> Value {
    json!({ "models": [{ "modelId": ID, "acquisitionState": state, "origin": origin }],
            "hidden": [], "unsupported": [], "warnings": [] })
}

fn added() -> Value {
    json!({ "_tag": "Added", "repository": REPO, "commit": COMMIT })
}

fn installing(done: u64) -> Value {
    listed(
        json!({ "_tag": "Installing", "progress": { "stage": "downloading",
                "completedBytes": done, "totalBytes": 100, "bytesPerSecond": 10 } }),
        added(),
    )
}

fn in_state(tag: &str) -> Value {
    listed(json!({ "_tag": tag }), added())
}

fn started() -> Value {
    json!({ "_tag": "HuggingFace", "added": { "modelId": ID, "outcome": "Started" } })
}

const FAST: Timing = Timing {
    poll: Duration::from_millis(1),
    idle: Duration::from_secs(60),
    tuning: Duration::from_secs(60),
};

fn run(fake: &Arc<Fake>, stop: bool, timing: Timing) -> Vec<Step> {
    let mut steps = Vec::new();
    let cli: Arc<dyn Cli> = fake.clone();
    let stop = AtomicBool::new(stop);
    tauri::async_runtime::block_on(run_install(cli, ID, &stop, timing, &mut |step, _| {
        steps.push(step);
    }));
    steps
}

#[test]
fn a_download_reports_progress_tuning_and_success() {
    let fake = Fake::new(vec![
        Ok(started()),
        Ok(installing(40)),
        Ok(in_state("Optimizing")),
        Ok(in_state("OptimizationPending")),
        Ok(in_state("Installed")),
    ]);
    assert_eq!(
        run(&fake, false, FAST),
        [
            Step::Progress {
                done: 40,
                total: 100
            },
            Step::Finishing,
            Step::Finishing,
            Step::Success { already: false },
        ]
    );
    assert_eq!(fake.asked()[0], format!("models pull --json -- {ID}"));
}

#[test]
fn a_model_that_is_there_needs_no_watching() {
    for answer in [
        json!({ "_tag": "Model", "modelId": ID, "outcome": "AlreadyCurrent" }),
        json!({ "_tag": "HuggingFace", "added": { "outcome": "AlreadyOnThisComputer" } }),
    ] {
        let fake = Fake::new(vec![Ok(answer)]);
        assert_eq!(run(&fake, false, FAST), [Step::Success { already: true }]);
        assert_eq!(fake.asked().len(), 1);
    }
}

#[test]
fn cancel_before_the_start_asks_nothing() {
    let fake = Fake::new(vec![]);
    assert_eq!(run(&fake, true, FAST), [Step::Fail(HubError::Cancelled)]);
    assert!(fake.asked().is_empty());
}

/// "Cancel" while `pull` is still answering.
#[test]
fn cancel_is_passed_on_once_the_download_started() {
    struct Stopping(Arc<Fake>, Arc<AtomicBool>);
    impl Cli for Stopping {
        fn run(&self, args: &[&str], limit: Duration) -> Result<Vec<u8>, HubError> {
            if args[1] == "pull" {
                self.1.store(true, Ordering::Relaxed);
            }
            self.0.run(args, limit)
        }
    }
    let fake = Fake::new(vec![
        Ok(started()),
        Ok(json!({ "modelId": ID })),
        Ok(json!({ "models": [], "hidden": [] })),
    ]);
    let stop = Arc::new(AtomicBool::new(false));
    let cli: Arc<dyn Cli> = Arc::new(Stopping(fake.clone(), Arc::clone(&stop)));
    let mut steps = Vec::new();
    tauri::async_runtime::block_on(run_install(cli, ID, &stop, FAST, &mut |step, _| {
        steps.push(step);
    }));
    assert_eq!(steps, [Step::Fail(HubError::Cancelled)]);
    assert_eq!(fake.asked()[1], format!("models cancel --json -- {ID}"));
}

/// The download ended between two asks: `cancel` reports success, yet the model is there.
#[test]
fn a_cancel_that_came_too_late_ends_in_success() {
    let fake = Fake::new(vec![
        Ok(started()),
        Ok(installing(40)),
        Ok(json!({ "modelId": ID })),
        Ok(in_state("Installed")),
    ]);
    let stop = AtomicBool::new(false);
    let cli: Arc<dyn Cli> = fake.clone();
    let mut steps = Vec::new();
    tauri::async_runtime::block_on(run_install(cli, ID, &stop, FAST, &mut |step, _| {
        if matches!(step, Step::Progress { .. }) {
            stop.store(true, Ordering::Relaxed);
        }
        steps.push(step);
    }));
    assert_eq!(steps.last(), Some(&Step::Success { already: false }));
}

#[test]
fn a_cancel_that_fails_is_reported_and_the_download_watched_on() {
    for refusal in [HubError::Stalled, HubError::ServerGone] {
        let fake = Fake::new(vec![
            Ok(started()),
            Ok(installing(40)),
            Err(refusal),
            Ok(installing(60)),
            Ok(in_state("Installed")),
        ]);
        let stop = AtomicBool::new(false);
        let cli: Arc<dyn Cli> = fake.clone();
        let mut steps = Vec::new();
        tauri::async_runtime::block_on(run_install(cli, ID, &stop, FAST, &mut |step, _| {
            if steps.is_empty() {
                stop.store(true, Ordering::Relaxed);
            }
            steps.push(step);
        }));
        assert_eq!(steps[1], Step::CancelRefused);
        assert_eq!(steps.last(), Some(&Step::Success { already: false }));
    }
}

/// `cancel` said yes, but the download goes on: the window is told, so it can ask again.
#[test]
fn a_cancel_without_effect_is_reported() {
    let mut answers = vec![
        Ok(started()),
        Ok(installing(1)),
        Ok(json!({ "modelId": ID })),
    ];
    answers.extend((2..8).map(|done| Ok(installing(done))));
    answers.push(Ok(in_state("Installed")));
    let fake = Fake::new(answers);
    let stop = AtomicBool::new(false);
    let cli: Arc<dyn Cli> = fake.clone();
    let mut steps = Vec::new();
    tauri::async_runtime::block_on(run_install(cli, ID, &stop, FAST, &mut |step, _| {
        if steps.is_empty() {
            stop.store(true, Ordering::Relaxed);
        }
        steps.push(step);
    }));
    let refused = steps.iter().filter(|step| **step == Step::CancelRefused);
    assert_eq!(refused.count(), 1);
}

/// The tool ends, but a process it started keeps its pipe open.
#[test]
fn a_grandchild_holding_the_pipe_does_not_hold_up_the_run() {
    let (shell, args): (PathBuf, &[&str]) = if cfg!(windows) {
        (
            std::env::var_os("ComSpec").unwrap().into(),
            &["/C", "start", "/b", "ping", "-n", "8", "127.0.0.1"],
        )
    } else {
        ("/bin/sh".into(), &["-c", "sleep 8 &"])
    };
    let began = Instant::now();
    let ran = Tool::new(shell).run(args, Duration::from_secs(1));
    assert_eq!(ran, Err(HubError::Stalled));
    assert!(
        began.elapsed() < Duration::from_secs(4),
        "{:?}",
        began.elapsed()
    );
}

#[test]
fn a_variant_name_hides_nothing() {
    assert!(valid_label("Q4_0 · QAD"));
    for label in [
        "Q4\u{202e}0",
        "Q4\u{200b}0",
        "Q4\u{2066}0",
        "Q4\u{feff}",
        "Q4\n",
    ] {
        assert!(!valid_label(label), "{label:?}");
    }
}

/// A directory link that needs no privilege: a junction on Windows.
fn link_folder(to: &Path, at: &Path) {
    #[cfg(windows)]
    {
        let done = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(at.components().collect::<PathBuf>())
            .arg(to.components().collect::<PathBuf>())
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(done.success());
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, at).unwrap();
}

#[test]
fn a_link_out_of_the_store_does_not_count() {
    let folder = store("links");
    let repo = folder.join("store/hub/models--LiquidAI--LFM2.5-350M-GGUF");
    let snapshots = repo.join("snapshots");
    std::fs::create_dir_all(&snapshots).unwrap();
    for (name, target) in [
        ("inside", repo.join("blobs")),
        ("outside", folder.join("elsewhere")),
    ] {
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("LFM2.5-350M-Q8_0.gguf"), b"marker").unwrap();
        link_folder(&target, &snapshots.join(name));
    }
    let stores = [folder.join("store")];
    assert!(in_store(&stores, ID, Some("inside")));
    assert!(!in_store(&stores, ID, Some("outside")));
    // A store moved as a whole stays one.
    link_folder(&stores[0], &folder.join("moved"));
    assert!(in_store(&[folder.join("moved")], ID, Some("inside")));
    std::fs::remove_dir_all(folder).unwrap();
}

#[test]
fn a_failed_download_names_its_cause() {
    for (failure, wanted) in [
        (
            json!({ "_tag": "InsufficientDiskSpace", "requiredBytes": 2, "availableBytes": 1 }),
            HubError::DiskFull,
        ),
        (json!({ "_tag": "NetworkUnavailable" }), HubError::Offline),
        (
            json!({ "_tag": "SourceAccessRefused", "message": "no" }),
            HubError::Denied,
        ),
        (
            json!({ "_tag": "Internal", "message": "broke" }),
            HubError::Failed {
                message: "broke".to_owned(),
            },
        ),
    ] {
        let state = json!({ "_tag": "InstallFailed", "failure": failure });
        let fake = Fake::new(vec![Ok(started()), Ok(listed(state, added()))]);
        assert_eq!(run(&fake, false, FAST), [Step::Fail(wanted)]);
    }
}

#[test]
fn a_download_that_vanishes_stalls_or_loses_the_service_ends() {
    let empty = json!({ "models": [], "hidden": [] });
    let mut answers = vec![Ok(started())];
    answers.extend((0..5).map(|_| Ok(empty.clone())));
    assert_eq!(
        run(&Fake::new(answers), false, FAST),
        [Step::Fail(HubError::Cancelled)]
    );

    // Every ask fails: the fake runs out of answers.
    assert_eq!(
        run(&Fake::new(vec![Ok(started())]), false, FAST),
        [Step::Fail(HubError::ServerGone)]
    );

    let still = Timing {
        idle: Duration::ZERO,
        ..FAST
    };
    let steps = run(
        &Fake::new(vec![Ok(started()), Ok(installing(40)), Ok(installing(40))]),
        false,
        still,
    );
    assert_eq!(steps.last(), Some(&Step::Fail(HubError::Stalled)));
}

#[test]
fn a_refused_pull_says_why() {
    let fake = Fake::new(vec![Err(HubError::NotFound)]);
    assert_eq!(run(&fake, false, FAST), [Step::Fail(HubError::NotFound)]);
}

#[test]
fn errors_of_the_tool_are_read_from_its_document() {
    let error = |code: &str, message: &str| {
        cli_error(
            json!({ "error": { "code": code, "message": message } })
                .to_string()
                .as_bytes(),
        )
    };
    assert_eq!(error("no_service_running", "x"), HubError::ServerGone);
    assert_eq!(error("model_repository_not_found", "x"), HubError::NotFound);
    assert_eq!(
        error("model_command_error", "Magnitude can't run Q4_K_M."),
        HubError::Failed {
            message: "Magnitude can't run Q4_K_M.".to_owned()
        }
    );
    assert!(matches!(cli_error(b"boom"), HubError::Failed { .. }));
}

fn version(label: &str, file: &str, verdict: &str, residency: &str) -> Value {
    json!({ "label": label, "modelId": format!("hf:{REPO}/{file}"), "files": [file],
            "downloadBytes": file.len(), "recommended": label == "Q8_0",
            "assessment": { "_tag": verdict, "residency": { "_tag": residency },
                            "memory": { "totalRequiredBytes": 5 } } })
}

#[test]
fn only_variants_magnitude_can_run_are_offered() {
    let body = json!({ "inspection": { "license": "other", "versions": [
        version("Q4_0 · QAD", "a.gguf", "Fits", "Streamed"),
        version("Q8_0", "bb.gguf", "Fits", "Resident"),
        version("F16", "c.gguf", "DoesNotFit", "Resident"),
        version("IQ3_M", "d.gguf", "Unsupported", "Resident"),
        { "label": "Q2", "modelId": "hf:other/repo/x.gguf", "downloadBytes": 1,
          "assessment": { "_tag": "Fits" } },
    ] } });
    let hardware = Hardware {
        ram: 64,
        vram: 12,
        unified: false,
    };
    let found = parse_show(body.to_string().as_bytes(), REPO, Some(hardware)).unwrap();
    let shown: Vec<(&str, FitLevel)> = found
        .variants
        .variants
        .iter()
        .map(|variant| (variant.quant.as_str(), variant.fit.level))
        .collect();
    assert_eq!(
        shown,
        [("Q8_0", FitLevel::Green), ("Q4_0 · QAD", FitLevel::Yellow)]
    );
    assert_eq!(
        found.id_of("Q4_0 · QAD"),
        Some("hf:LiquidAI/LFM2.5-350M-GGUF/a.gguf")
    );
    assert_eq!(found.id_of("F16"), None);
    assert_eq!(found.variants.license.as_deref(), Some("other"));
}

#[test]
fn an_unsupported_architecture_offers_nothing() {
    let body = json!({ "inspection": { "unsupportedArchitecture": [{ "_tag": "X" }],
        "versions": [version("Q8_0", "a.gguf", "Fits", "Resident")] } });
    let found = parse_show(body.to_string().as_bytes(), REPO, None).unwrap();
    assert!(found.variants.variants.is_empty());
}

#[test]
fn the_search_lists_only_what_can_be_downloaded_here() {
    let entry = |repo: &str, extra: Value| {
        let mut entry = json!({ "repository": repo, "downloads": 7,
                                "gated": false, "private": false });
        entry
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        entry
    };
    let body = json!({ "nextCursor": "eyI9", "results": [
        entry("a/fits", json!({ "recommended": { "assessment": { "_tag": "Fits" } } })),
        entry("a/unsupported", json!({ "unsupported": [{ "_tag": "X" }] })),
        entry("a/big", json!({ "recommended": { "assessment": { "_tag": "DoesNotFit" } } })),
        entry("a/gated", json!({ "gated": true })),
        entry("a/plain", json!({})),
    ] });
    let page = parse_search(body.to_string().as_bytes()).unwrap();
    let ids: Vec<&str> = page.items.iter().map(|item| item.id.as_str()).collect();
    assert_eq!(ids, ["a/fits", "a/plain"]);
    assert_eq!(page.next.as_deref(), Some("eyI9"));
}

#[test]
fn a_typed_text_is_never_an_option() {
    let empty = json!({ "results": [] });
    let fake = Fake::new(vec![Ok(empty.clone()), Ok(empty)]);
    search(fake.as_ref(), Some("--force"), Some("abc=")).unwrap();
    search(fake.as_ref(), None, None).unwrap();
    assert_eq!(
        fake.asked(),
        [
            "models search --limit 10 --json --more=abc= -- --force",
            "models search --limit 10 --json -- gguf",
        ]
    );
    assert_eq!(
        search(fake.as_ref(), None, Some("a b")),
        Err(HubError::Invalid)
    );
}

/// A store holding the model's file, inside the project (`tests/.tmp`), one per test.
fn store(name: &str) -> PathBuf {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join(".tmp")
        .join(format!("magnitude store {name} {}", std::process::id()));
    let snapshot = folder
        .join("hub/models--LiquidAI--LFM2.5-350M-GGUF/snapshots")
        .join(COMMIT);
    std::fs::create_dir_all(&snapshot).unwrap();
    std::fs::write(snapshot.join("LFM2.5-350M-Q8_0.gguf"), b"marker").unwrap();
    folder
}

#[test]
fn the_store_holds_only_what_lies_in_it() {
    let folder = store("holds");
    let stores = [folder.clone()];
    assert!(in_store(&stores, ID, None));
    assert!(in_store(&stores, ID, Some(COMMIT)));
    assert!(!in_store(&stores, ID, Some("0000")));
    assert!(!in_store(&stores, ID, Some("..")));
    for id in [
        "local:lfm:1234",
        "hf:LiquidAI/LFM2.5-350M-GGUF/../x.gguf",
        "hf:LiquidAI/LFM2.5-350M-GGUF",
        "hf:LiquidAI/LFM2.5-350M-GGUF/other.gguf",
    ] {
        assert!(!in_store(&stores, id, None), "{id}");
    }
    std::fs::remove_dir_all(folder).unwrap();
}

#[test]
fn only_an_own_download_is_removed() {
    let folder = store("removal");
    let stores = [folder.clone()];
    let fake = Fake::new(vec![
        Ok(in_state("Installed")),
        Ok(json!({ "modelId": ID })),
    ]);
    remove(fake.as_ref(), &stores, ID).unwrap();
    assert_eq!(fake.asked()[1], format!("models rm --json -- {ID}"));

    // Found in another app's folder, still downloading, or with no file in the store: `rm` is
    // never run.
    let found = json!({ "_tag": "Found", "source": { "_tag": "HuggingFaceCache" } });
    for (answer, held, wanted) in [
        (
            listed(json!({ "_tag": "External" }), found),
            &stores[..],
            HubError::NotOwned,
        ),
        (in_state("Installed"), &[], HubError::NotOwned),
        // Its own download, but Magnitude is at work on it or reported a failure.
        (installing(1), &stores[..], HubError::NotReady),
        (in_state("Updating"), &stores[..], HubError::NotReady),
        (in_state("UpdateFailed"), &stores[..], HubError::NotReady),
        (in_state("RemoveFailed"), &stores[..], HubError::NotReady),
    ] {
        let fake = Fake::new(vec![Ok(answer)]);
        assert_eq!(remove(fake.as_ref(), held, ID), Err(wanted));
        assert_eq!(fake.asked().len(), 1);
    }
    let fake = Fake::new(vec![Ok(json!({ "models": [] }))]);
    assert_eq!(remove(fake.as_ref(), &stores, ID), Err(HubError::NotFound));
    let fake = Fake::new(vec![]);
    assert_eq!(
        remove(fake.as_ref(), &stores, "local:x:1"),
        Err(HubError::Invalid)
    );
    assert!(fake.asked().is_empty());
    std::fs::remove_dir_all(folder).unwrap();
}

#[test]
fn the_tool_is_looked_for_in_its_install_places_only() {
    let places = tool_candidates(Some(Path::new("home")), Some(Path::new("data")));
    assert!(!places.is_empty());
    assert!(places
        .iter()
        .all(|path| path.file_stem().is_some_and(|name| name == "magnitude")));
    // The "Magnitude CLI" folder of a desktop install only holds a launcher.
    if cfg!(windows) {
        assert!(places[0].ends_with("Magnitude/resources/magnitude.exe"));
    }
}

/// Against a real Magnitude, never in CI: set `HANGAR_TEST_MAGNITUDE_CLI` to a tool whose
/// service runs in a throwaway profile, `HANGAR_TEST_MAGNITUDE_STORE` to that profile's model
/// store, and `HOME`/`USERPROFILE` to the profile so the tool finds its service. Downloads a
/// model of a few hundred megabytes, cancels once, downloads again and removes it.
#[test]
#[ignore = "needs a running Magnitude in a throwaway profile"]
fn real_magnitude() {
    let tool: Arc<dyn Cli> = Arc::new(Tool::new(
        std::env::var_os("HANGAR_TEST_MAGNITUDE_CLI")
            .unwrap()
            .into(),
    ));
    let stores = [PathBuf::from(
        std::env::var_os("HANGAR_TEST_MAGNITUDE_STORE").unwrap(),
    )];
    let page = search(tool.as_ref(), Some("lfm2.5"), None).unwrap();
    println!(
        "search: {} repos, next {}",
        page.items.len(),
        page.next.is_some()
    );
    assert!(!page.items.is_empty() && page.next.is_some());
    let more = search(tool.as_ref(), Some("lfm2.5"), page.next.as_deref()).unwrap();
    println!("more: {} repos", more.items.len());
    assert!(!more.items.is_empty());
    let found = Inspections::default()
        .get(tool.as_ref(), REPO, crate::hardware::detect())
        .unwrap();
    for variant in &found.variants.variants {
        println!(
            "variant {} {} {:?}",
            variant.quant, variant.size, variant.fit.level
        );
    }
    assert!(!found.variants.variants.is_empty());
    let id = found.id_of("Q4_0").unwrap().to_owned();
    for cancel in [true, false] {
        let stop = AtomicBool::new(false);
        let began = Instant::now();
        let mut steps = 0;
        let mut last = None;
        tauri::async_runtime::block_on(run_install(
            Arc::clone(&tool),
            &id,
            &stop,
            Timing::default(),
            &mut |step, _| {
                steps += 1;
                last = Some(step.clone());
                if cancel && matches!(step, Step::Progress { done, .. } if done > 0) {
                    stop.store(true, Ordering::Relaxed);
                }
                if steps % 10 == 1 || matches!(step, Step::Success { .. } | Step::Fail(_)) {
                    println!("{:5.1} {step:?}", began.elapsed().as_secs_f32());
                }
            },
        ));
        if cancel {
            assert_eq!(last, Some(Step::Fail(HubError::Cancelled)));
        } else {
            assert!(matches!(last, Some(Step::Success { .. })), "{last:?}");
        }
        assert_eq!(in_store(&stores, &id, None), !cancel);
    }
    assert_eq!(remove(tool.as_ref(), &stores, &id), Ok(()));
    assert!(!in_store(&stores, &id, None));
    assert_eq!(remove(tool.as_ref(), &stores, &id), Err(HubError::NotFound));
}
