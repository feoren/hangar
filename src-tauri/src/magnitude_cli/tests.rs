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

const GIB: u64 = 1 << 30;

const CARD: Hardware = Hardware {
    ram: 64 * GIB,
    vram: 12 * GIB,
    unified: false,
};

/// An assessment as `--json` prints it: (total, system's share), (weights, context, overhead),
/// (device, host, disk, lookup).
fn assessment(
    residency: &str,
    (total, system): (u64, u64),
    (weights, context, overhead): (u64, u64, u64),
    (device, host, disk, lookup): (u64, u64, u64, u64),
) -> Value {
    json!({ "_tag": "Fits", "residency": { "_tag": residency },
        "memory": { "totalRequiredBytes": total, "requiredSystemMemoryBytes": system,
            "breakdown": { "weightsBytes": weights, "contextBytes": context,
                           "overheadBytes": overhead } },
        "placement": { "deviceBytes": device, "hostBytes": host, "diskBytes": disk,
                       "lookupDiskBytes": lookup } })
}

fn split(vram: u64, ram: u64, disk: u64) -> Option<Split> {
    Some(Split { vram, ram, disk })
}

/// LFM2.5-350M on an RTX 4070 with 12 GB: all on the card, buffers in both memories.
fn resident() -> Value {
    assessment(
        "Resident",
        (1_813_867_455, 332_931_339),
        (376_764_736, 730_396_960, 706_705_759),
        (376_830_976, 0, 0, 0),
    )
}

#[test]
fn magnitudes_own_figures_become_the_split() {
    let fit = fit_of(&resident(), Some(CARD));
    assert_eq!(fit.level, FitLevel::Green);
    // Magnitude's own total is 1_813_867_455: the placement counts the stored weights, which are
    // 66_240 bytes more than the loaded ones here.
    assert_eq!(fit.split, split(1_480_936_116, 332_997_579, 0));
    assert_eq!(fit.need, Some(1_813_867_455 + 66_240));

    // Streamed, the cold experts in RAM (measured): Magnitude's total counts only the least it
    // holds, the split all of the model.
    let warm = fit_of(
        &assessment(
            "Streamed",
            (13_373_951_985, 2_059_391_621),
            (10_910_125_184, 1_238_238_560, 1_225_588_241),
            (9_728_137_728, 16_003_104_768, 0, 0),
        ),
        Some(CARD),
    );
    assert_eq!(warm.level, FitLevel::Yellow);
    assert_eq!(warm.split, split(11_314_560_364, 16_880_508_933, 0));
    assert_eq!(warm.need, Some(28_195_069_297));

    // Streamed from the disk as well; table rows on the disk count to it.
    let cold = fit_of(
        &assessment("Streamed", (50, 20), (20, 15, 15), (10, 40, 300, 7)),
        Some(CARD),
    );
    // 30 on the card: 10 of weights and 20 of the 30 beside them; the other 10 go to RAM.
    assert_eq!(cold.split, split(30, 50, 307));
    assert_eq!(cold.need, Some(387));
}

#[test]
fn one_memory_for_all_is_the_cards_on_a_mac_and_ram_elsewhere() {
    let one = assessment("Resident", (100, 100), (60, 30, 10), (60, 0, 5, 0));
    let mac = Hardware {
        unified: true,
        ..CARD
    };
    let fit = fit_of(&one, Some(mac));
    assert_eq!((fit.level, fit.split), (FitLevel::Green, split(100, 0, 5)));
    let fit = fit_of(&one, Some(CARD));
    assert_eq!((fit.level, fit.split), (FitLevel::Yellow, split(0, 100, 5)));
}

#[test]
fn an_assessment_without_a_placement_keeps_its_light_but_names_no_split() {
    let mut bare = resident();
    bare.as_object_mut().unwrap().remove("placement");
    let fit = fit_of(&bare, Some(CARD));
    assert_eq!(
        (fit.level, fit.need),
        (FitLevel::Green, Some(1_813_867_455))
    );
    assert_eq!(fit.split, None);
    assert_eq!(fit_of(&resident(), None), Fit::default());
}

/// `models list --json` with the model in `residency`.
fn list_with(residency: Value) -> Value {
    json!({ "models": [
        { "modelId": ID, "storageBytes": 379_217_632u64,
          "servingState": { "_tag": "Assessed", "assessment": resident() },
          "acquisitionState": { "_tag": "Installed", "residencyState": residency } },
        { "modelId": "hf:other/model/a.gguf", "storageBytes": 1 },
    ], "hidden": [] })
}

fn placed(residency: Value, hardware: Hardware) -> Placed {
    let ids = HashSet::from([ID.to_owned()]);
    let body = list_with(residency).to_string();
    let mut found = parse_placed(body.as_bytes(), &ids, Some(hardware)).unwrap();
    assert_eq!(found.len(), 1);
    found.remove(ID).unwrap()
}

/// The shape of `ModelInstanceAllocation` as the tool prints it, without domain ids.
fn ready(domains: &[u64], streamed: Option<u64>) -> Value {
    let domains: Vec<Value> = domains
        .iter()
        .map(|bytes| {
            json!({ "modelBytes": bytes, "contextBytes": 10, "computeBytes": 5,
                    "auxiliaryBytes": 1 })
        })
        .collect();
    let mut allocation = json!({ "contextWindowTokens": 131_072, "memoryDomains": domains });
    if let Some(disk) = streamed {
        allocation["streaming"] = json!({ "diskBytes": disk });
    }
    json!({ "_tag": "Ready", "allocation": allocation, "device": { "backend": "cuda" } })
}

#[test]
fn a_loaded_model_says_where_it_lies() {
    let found = placed(ready(&[1000, 2000], Some(300)), CARD);
    assert!(found.loaded);
    assert_eq!(found.size, Some(379_217_632));
    assert_eq!(found.fit.level, FitLevel::Green);
    let memory = found.memory.unwrap();
    assert_eq!(Some(memory.split), split(1016, 2016, 300));
    assert_eq!(memory.context, Some(131_072));
    // One domain: RAM without a card, shared memory on a Mac.
    let memory = placed(ready(&[1000], None), CARD).memory.unwrap();
    assert_eq!(Some(memory.split), split(0, 1016, 0));
    let mac = Hardware {
        unified: true,
        ..CARD
    };
    let memory = placed(ready(&[1000], None), mac).memory.unwrap();
    assert_eq!(Some(memory.split), split(1016, 0, 0));
}

#[test]
fn nothing_is_claimed_about_a_model_that_rests_or_spans_cards() {
    for tag in ["Unloaded", "Stopped", "Loading", "Stopping"] {
        let found = placed(json!({ "_tag": tag }), CARD);
        assert!(!found.loaded && found.memory.is_none(), "{tag}");
        assert!(found.fit.split.is_some());
    }
    let mut spread = ready(&[1000, 1000], None);
    spread["devices"] = json!([{ "backend": "cuda" }, { "backend": "cuda" }]);
    let found = placed(spread, CARD);
    assert!(found.loaded && found.memory.is_none());
    assert_eq!(placed(ready(&[1, 1, 1], None), CARD).memory, None);
}

fn id_set(ids: &[&str]) -> HashSet<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

/// Waits for the run in the background to end.
fn settle(placements: &Placements) {
    let until = Instant::now() + Duration::from_secs(10);
    while lock(&placements.shared.held).running {
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn the_probe_never_waits_for_the_tool() {
    /// Answers only once it is let go.
    struct Blocking(Mutex<mpsc::Receiver<()>>, Mutex<usize>);
    impl Cli for Blocking {
        fn run(&self, _args: &[&str], _limit: Duration) -> Result<Vec<u8>, HubError> {
            *lock(&self.1) += 1;
            let _ = lock(&self.0).recv_timeout(Duration::from_secs(10));
            Ok(list_with(ready(&[1000, 2000], None))
                .to_string()
                .into_bytes())
        }
    }
    let (go, wait) = mpsc::channel();
    let cli = Arc::new(Blocking(Mutex::new(wait), Mutex::default()));
    let placements = Placements::default();
    let get = |ids: &[&str]| placements.get(cli.clone(), id_set(ids), Some(CARD));
    let started = Instant::now();
    assert!(get(&[ID]).is_empty());
    // Also with other models in the list: never a second run beside the first.
    assert!(get(&[ID]).is_empty());
    assert!(get(&[ID, "hf:other/model/a.gguf"]).is_empty());
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(lock(&placements.shared.held).running);
    assert!(!placements.take_news());
    go.send(()).unwrap();
    settle(&placements);
    assert_eq!(*lock(&cli.1), 1);
    assert!(placements.take_news());
    assert!(!placements.take_news());
    assert!(get(&[ID])[ID].loaded);
    assert_eq!(*lock(&cli.1), 1);
}

#[test]
fn a_run_that_panics_does_not_block_the_next() {
    struct Panicking;
    impl Cli for Panicking {
        fn run(&self, _args: &[&str], _limit: Duration) -> Result<Vec<u8>, HubError> {
            panic!("a run that ends badly");
        }
    }
    let placements = Placements::default();
    placements.get(Arc::new(Panicking), id_set(&[ID]), Some(CARD));
    settle(&placements);
    assert!(lock(&placements.shared.held).due(&id_set(&[ID]), Instant::now()));
}

#[test]
fn the_list_is_asked_again_when_it_is_old_or_the_models_change() {
    let list = || Ok(list_with(ready(&[1000, 2000], None)));
    let fake = Fake::new(vec![list(), list(), Err(HubError::ServerGone)]);
    let placements = Placements::default();
    let get = |ids: &[&str]| {
        let found = placements.get(fake.clone(), id_set(ids), Some(CARD));
        settle(&placements);
        found.len()
    };
    let both = [ID, "hf:other/model/a.gguf"];
    assert_eq!((get(&[ID]), get(&[ID])), (0, 1));
    assert_eq!(fake.asked(), ["models list --json"]);
    assert!(placements.take_news());
    // Another model in the service's list: asked at once, the known one stays meanwhile.
    assert_eq!((get(&both), get(&both)), (1, 2));
    assert!(placements.take_news());
    // A failed run keeps the last answer, announces nothing and is not repeated at every probe.
    assert_eq!(
        (get(&[ID]), get(&[ID]), get(&["hf:new/model/a.gguf"])),
        (2, 2, 2)
    );
    assert_eq!(fake.asked().len(), 3);
    assert!(!placements.take_news());

    let held = lock(&placements.shared.held);
    let failed = held.last.as_ref().unwrap().0;
    assert!(!held.due(&id_set(&[ID]), failed + PLACED_TTL));
    assert!(held.due(&id_set(&[ID]), failed + PLACED_RETRY));
    drop(held);
    let at = Instant::now();
    let fresh = Held {
        last: Some((at, id_set(&[ID]), false)),
        ..Held::default()
    };
    assert!(!fresh.due(&id_set(&[ID]), at));
    assert!(fresh.due(&id_set(&both), at));
    assert!(fresh.due(&id_set(&[ID]), at + PLACED_TTL));
}

#[test]
fn an_old_answer_keeps_size_and_split_longer_than_what_is_loaded() {
    let at = Instant::now();
    let model = placed(ready(&[1000, 2000], None), CARD);
    let held = Held {
        good: Some((at, HashMap::from([(ID.to_owned(), model.clone())]))),
        ..Held::default()
    };
    let second = Duration::from_secs(1);
    assert_eq!(held.answer(at + LOADED_FOR - second)[ID], model);
    let later = &held.answer(at + LOADED_FOR)[ID];
    assert!(!later.loaded && later.memory.is_none());
    assert_eq!((later.size, later.fit), (model.size, model.fit));
    assert!(held.answer(at + PLACED_FOR).is_empty());
}

#[test]
fn a_model_magnitude_does_not_fit_is_red_and_an_unjudged_one_grey() {
    let light = |assessment: Value| {
        let body = json!({ "models": [{ "modelId": ID, "storageBytes": 1000,
            "servingState": { "_tag": "Assessed", "assessment": assessment } }] });
        parse_placed(body.to_string().as_bytes(), &id_set(&[ID]), Some(CARD)).unwrap()[ID].fit
    };
    let red = light(
        json!({ "_tag": "DoesNotFit", "totalRequiredBytes": 90 * GIB,
                            "deficitBytes": GIB }),
    );
    assert_eq!((red.level, red.need), (FitLevel::Red, Some(90 * GIB)));
    assert_eq!((red.vram, red.split), (Some(CARD.vram), None));
    assert_eq!(light(json!({ "_tag": "Unsupported" })), Fit::default());
    assert_eq!(light(json!({ "_tag": "Later" })), Fit::default());
}

#[test]
fn figures_no_computer_has_are_dropped() {
    let huge = crate::model_fit::MAX_BYTES + 1;
    let memory = |domains: &[u64], disk| placed(ready(domains, disk), CARD).memory;
    assert_eq!(memory(&[huge, 1], None), None);
    assert_eq!(memory(&[1, 1], Some(huge)), None);
    assert_eq!(memory(&[huge / 2, huge / 2], None), None);
    let split = |placement| {
        fit_of(
            &assessment("Resident", (9, 3), (3, 3, 3), placement),
            Some(CARD),
        )
        .split
    };
    assert!(split((3, 0, 0, 0)).is_some());
    assert_eq!(split((3, 0, huge, 0)), None);
    let body = json!({ "models": [{ "modelId": ID, "storageBytes": huge }] }).to_string();
    let found = parse_placed(body.as_bytes(), &id_set(&[ID]), Some(CARD)).unwrap();
    assert_eq!(found[ID].size, None);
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
