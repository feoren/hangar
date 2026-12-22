//! Downloading and removing models in Magnitude through its command line tool (wiki page
//! `model-install`, ADR 0022 addendum). Magnitude's service has no documented HTTP API for this:
//! the same data travels over its internal, versioned `/rpc`, while `magnitude models ... --json`
//! is the documented surface. Hangar runs that tool as an argv array (no shell, no window) and
//! never touches a model file itself; it only looks whether a file is in Magnitude's own store.
//!
//! The tool talks to the running service of this computer by itself and starts none. No key is
//! passed: the service wants none from a local program.
//!
//! Removal is offered for one kind of model only: one Magnitude downloaded itself (origin
//! `Added`) whose file lies in Magnitude's store. `models rm` on any other model (found in the
//! folder of another app) would merely hide it, so Hangar never asks for that.

use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::hf_hub::{self, HfPage, HfRepo, HfVariant, HfVariants, HubError};
use crate::lock;
use crate::model_fit::{bytes_of, Fit, FitLevel, Hardware, Memory, Split};
use crate::model_install::{classify_error, Step};
use crate::start_model::{display_label, hidden, valid_id};

/// The search text used when none is typed: `models search` refuses an empty one.
const DEFAULT_QUERY: &str = "gguf";
/// Repos per page. Magnitude judges every repo of a page before it answers (measured: about 60 s
/// for 44 repos asked the first time), so the page is short.
const PAGE: &str = "10";
/// Longest variant name accepted (`Q4_0 · QAD`).
const MAX_LABEL_CHARS: usize = 64;
/// Most variants read of one repo and most repos of one page.
const MAX_ENTRIES: usize = 100;
/// Largest output read from the tool; `models list --json` carries a lot per model.
const OUTPUT_LIMIT: u64 = 8 * 1024 * 1024;
/// Longest server message shown.
const MESSAGE_CHARS: usize = 200;
/// How long an inspected repo is reused.
const CACHE_TTL: Duration = Duration::from_secs(300);
const CACHE_MAX: usize = 32;

/// Time limits per command. Inspecting a repo takes Magnitude from seconds to over a minute
/// (measured: 70 s), and `pull` inspects before it starts.
const SEARCH_LIMIT: Duration = Duration::from_secs(180);
const SHOW_LIMIT: Duration = Duration::from_secs(180);
const PULL_LIMIT: Duration = Duration::from_secs(600);
const LIST_LIMIT: Duration = Duration::from_secs(30);
/// Limit of the list for the probe ([`Placements`]), which runs in the background. The tool
/// answers in about half a second.
const PLACED_LIMIT: Duration = Duration::from_secs(5);
/// How long that list counts as fresh, and how long to wait after a failed run: every run is a
/// process, and the probe comes every few seconds.
const PLACED_TTL: Duration = Duration::from_secs(25);
const PLACED_RETRY: Duration = Duration::from_secs(120);
/// How long the last good list still says what is loaded. In regular use it is replaced after at
/// most 35 s (the probe's 30 s on battery and [`PLACED_LIMIT`]), so an older one means that a run
/// failed or was missed. Models are loaded and unloaded at any time, so it must not last longer.
const LOADED_FOR: Duration = Duration::from_secs(60);
/// How long it still gives size and expected split. They depend on the file and the computer and
/// hardly change; this covers several failed runs ([`PLACED_RETRY`]).
const PLACED_FOR: Duration = Duration::from_secs(600);
const CHANGE_LIMIT: Duration = Duration::from_secs(120);

/// One run of the tool. A seam: tests answer with measured output.
pub trait Cli: Send + Sync {
    /// Runs `magnitude <args>` and gives its standard output, or what its error says.
    fn run(&self, args: &[&str], limit: Duration) -> Result<Vec<u8>, HubError>;
}

// ---------------------------------------------------------------------------------------------
// The tool and the store

/// The places Magnitude installs its command line tool to, best first. Never a search of
/// `PATH`: a button must not start whatever is called `magnitude` there.
fn tool_candidates(home: Option<&Path>, local_app_data: Option<&Path>) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if cfg!(windows) {
        if let Some(data) = local_app_data {
            let programs = data.join("Programs");
            // The CLI inside the desktop app, then the CLI-only install: beside a desktop
            // install the "Magnitude CLI" folder holds only a launcher.
            found.push(
                programs
                    .join("Magnitude")
                    .join("resources")
                    .join("magnitude.exe"),
            );
            found.push(programs.join("Magnitude CLI").join("magnitude.exe"));
        }
        return found;
    }
    if cfg!(target_os = "macos") {
        let inside = Path::new("Magnitude.app/Contents/Resources/magnitude");
        found.push(Path::new("/Applications").join(inside));
        if let Some(home) = home {
            found.push(home.join("Applications").join(inside));
        }
    } else {
        found.push(PathBuf::from(
            "/usr/lib/magnitude-desktop/resources/magnitude",
        ));
    }
    if let Some(home) = home {
        found.push(home.join(".magnitude").join("bin").join("magnitude"));
    }
    found
}

/// Magnitude's command line tool on this computer, when it is installed.
pub fn tool_path() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(dirs::data_local_dir);
    tool_candidates(dirs::home_dir().as_deref(), local.as_deref())
        .into_iter()
        .find(|path| path.is_file())
}

/// Magnitude's own model store(s): `.magnitude/models` below the home folder. Magnitude takes
/// `HOME` before `USERPROFILE`, so both are looked at; a store moved elsewhere is not found, and
/// nothing is offered for removal then.
pub fn stores() -> Vec<PathBuf> {
    let mut homes: Vec<PathBuf> = std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .into_iter()
        .chain(dirs::home_dir())
        .collect();
    homes.dedup();
    homes
        .into_iter()
        .map(|home| home.join(".magnitude").join("models"))
        .collect()
}

/// One part of a path that cannot leave the folder it is joined to.
fn plain_part(part: &str) -> bool {
    !part.is_empty()
        && part != "."
        && part != ".."
        && !part.contains(['\\', ':'])
        && !part.chars().any(char::is_control)
}

/// `hf:owner/repo/dir/file.gguf` as (`owner`, `repo`, [`dir`, `file.gguf`]).
fn split_id(id: &str) -> Option<(&str, &str, Vec<&str>)> {
    if !valid_id(id) {
        return None;
    }
    let mut parts = id.strip_prefix("hf:")?.split('/');
    let (owner, repo) = (parts.next()?, parts.next()?);
    let file: Vec<&str> = parts.collect();
    let good = hf_hub::valid_repo(&format!("{owner}/{repo}"))
        && !file.is_empty()
        && file.iter().all(|part| plain_part(part));
    good.then_some((owner, repo, file))
}

/// Whether the model's file lies in one of Magnitude's stores (laid out like the Hugging Face
/// cache): in the snapshot of `commit`, or of any commit when none is given.
pub fn in_store(stores: &[PathBuf], id: &str, commit: Option<&str>) -> bool {
    let Some((owner, repo, file)) = split_id(id) else {
        return false;
    };
    if commit.is_some_and(|commit| !plain_part(commit) || commit.contains('/')) {
        return false;
    }
    stores.iter().any(|store| {
        // A link may move the store or point to its blobs, never lead out of it.
        let Ok(root) = store.canonicalize() else {
            return false;
        };
        let snapshots = store
            .join("hub")
            .join(format!("models--{owner}--{repo}"))
            .join("snapshots");
        let holds = |snapshot: PathBuf| {
            file.iter()
                .fold(snapshot, |path, part| path.join(part))
                .canonicalize()
                .is_ok_and(|path| path.starts_with(&root) && path.is_file())
        };
        match commit {
            Some(commit) => holds(snapshots.join(commit)),
            None => std::fs::read_dir(&snapshots)
                .is_ok_and(|entries| entries.flatten().any(|entry| holds(entry.path()))),
        }
    })
}

/// The installed tool.
pub struct Tool {
    path: PathBuf,
}

impl Tool {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// The tool of this computer, when installed.
    pub fn installed() -> Option<Self> {
        tool_path().map(Self::new)
    }
}

/// Reads a pipe to its end on a thread of its own, so a long output cannot block the tool. The
/// bytes come over a channel: a process the tool started may hold the pipe open for ever.
fn drain(pipe: Option<impl std::io::Read + Send + 'static>) -> mpsc::Receiver<Vec<u8>> {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = (&mut pipe).take(OUTPUT_LIMIT).read_to_end(&mut bytes);
            // The rest is read and dropped: a full pipe would stall the tool.
            let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        }
        let _ = sender.send(bytes);
    });
    receiver
}

/// Ends the tool; on macOS and Linux with everything it started (its own process group).
fn end(child: &mut Child) {
    #[cfg(unix)]
    if let Ok(group @ 2..) = libc::pid_t::try_from(child.id()) {
        // SAFETY: killpg is a plain system call without memory access. The id is the group of a
        // child started as its leader, never 0 or 1.
        unsafe {
            libc::killpg(group, libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

impl Cli for Tool {
    fn run(&self, args: &[&str], limit: Duration) -> Result<Vec<u8>, HubError> {
        let mut command = Command::new(&self.path);
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::child_env::scrub(&mut command);
        // Its own folder: no project folder stays held open by it.
        if let Some(folder) = self.path.parent() {
            command.current_dir(folder);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt as _;
            // CREATE_NO_WINDOW
            command.creation_flags(0x0800_0000);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt as _;
            command.process_group(0);
        }
        let mut child = command.spawn().map_err(|error| HubError::Failed {
            message: display_label(&error.to_string(), MESSAGE_CHARS),
        })?;
        let out = drain(child.stdout.take());
        let err = drain(child.stderr.take());
        let until = Instant::now() + limit;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if Instant::now() < until => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                _ => {
                    end(&mut child);
                    return Err(HubError::Stalled);
                }
            }
        };
        let pipe = if status.success() { out } else { err };
        let left = until.saturating_duration_since(Instant::now());
        let Ok(bytes) = pipe.recv_timeout(left.max(Duration::from_millis(50))) else {
            end(&mut child);
            return Err(HubError::Stalled);
        };
        if status.success() {
            Ok(bytes)
        } else {
            Err(cli_error(&bytes))
        }
    }
}

/// What a failed command says: `{"error":{"code","message"}}` on standard error.
pub fn cli_error(stderr: &[u8]) -> HubError {
    let value: Value = serde_json::from_slice(stderr).unwrap_or(Value::Null);
    let text = |key: &str| {
        value
            .get("error")
            .and_then(|error| error.get(key))
            .and_then(Value::as_str)
    };
    match text("code") {
        Some("no_service_running") => HubError::ServerGone,
        Some("model_repository_not_found" | "model_not_found") => HubError::NotFound,
        _ => match text("message") {
            Some(message) => classify_error(message),
            None => classify_error(&String::from_utf8_lossy(stderr)),
        },
    }
}

fn document(body: &[u8]) -> Result<Value, HubError> {
    serde_json::from_slice(body).map_err(|_| HubError::BadAnswer)
}

fn tag(value: &Value) -> Option<&str> {
    value.get("_tag").and_then(Value::as_str)
}

// ---------------------------------------------------------------------------------------------
// Search and variants

/// A variant name of Magnitude's: shown and matched only, never part of a command.
pub fn valid_label(label: &str) -> bool {
    label.starts_with(|c: char| c.is_ascii_alphanumeric())
        && label.chars().count() <= MAX_LABEL_CHARS
        && !label.chars().any(hidden)
}

/// `models search --json`: only repos Magnitude can run here and can download without a
/// sign-in. A repo whose recommended version does not fit is left out as well.
pub fn parse_search(body: &[u8]) -> Result<HfPage, HubError> {
    let value = document(body)?;
    let results = value
        .get("results")
        .and_then(Value::as_array)
        .ok_or(HubError::BadAnswer)?;
    let items = results
        .iter()
        .filter_map(|entry| {
            let id = entry.get("repository")?.as_str()?;
            let closed = |key: &str| entry.get(key).and_then(Value::as_bool) != Some(false);
            let too_big = entry
                .get("recommended")
                .and_then(|recommended| recommended.get("assessment"))
                .and_then(tag)
                .is_some_and(|verdict| verdict != "Fits");
            let offered = hf_hub::valid_repo(id)
                && !closed("gated")
                && !closed("private")
                && entry.get("unsupported").is_none()
                && !too_big;
            offered.then(|| HfRepo {
                id: id.to_owned(),
                downloads: entry.get("downloads").and_then(Value::as_u64).unwrap_or(0),
                gated: false,
                license: None,
            })
        })
        .take(MAX_ENTRIES)
        .collect();
    let next = value
        .get("nextCursor")
        .and_then(Value::as_str)
        .filter(|cursor| hf_hub::valid_cursor(cursor))
        .map(str::to_owned);
    Ok(HfPage { items, next })
}

pub fn search(
    cli: &dyn Cli,
    query: Option<&str>,
    cursor: Option<&str>,
) -> Result<HfPage, HubError> {
    let query = query.and_then(hf_hub::clean_query);
    let query = query.as_deref().unwrap_or(DEFAULT_QUERY);
    let more = match cursor {
        Some(cursor) if hf_hub::valid_cursor(cursor) => Some(format!("--more={cursor}")),
        Some(_) => return Err(HubError::Invalid),
        None => None,
    };
    let mut args = vec!["models", "search", "--limit", PAGE, "--json"];
    args.extend(more.as_deref());
    // After `--` a typed text is never read as an option.
    args.extend(["--", query]);
    parse_search(&cli.run(&args, SEARCH_LIMIT)?)
}

/// A repo as Magnitude judged it: the variants it can run here, and the model id of each.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Inspected {
    pub variants: HfVariants,
    ids: HashMap<String, String>,
}

impl Inspected {
    /// The model id `pull` takes for the variant named `label`.
    pub fn id_of(&self, label: &str) -> Option<&str> {
        self.ids.get(label).map(String::as_str)
    }
}

/// Where a model Magnitude has assessed will lie, and whether a graphics card of its own is
/// involved. `placement` counts the weights only, each one once; `memory` counts what the load
/// reserves (weights, context, buffers), but of a streamed model only the least it holds in
/// memory. So the parts are put together (wiki page `local-model-fit`):
///
/// - the card holds what is reserved there, which covers its weights, context and buffers;
/// - RAM holds the weights placed there and the context and buffers the card does not hold;
/// - the disk holds the experts and table rows neither has room for.
///
/// The tool's document names no memory domain, only the system's share of the total. A share that
/// is the whole total means one memory for all: shared memory, or no card.
fn split_of(assessment: &Value, unified: bool) -> Option<(Split, bool)> {
    let number = |object: &str, key: &str| bytes_of(assessment.get(object)?.get(key)?);
    let part = |key: &str| {
        let breakdown = assessment.get("memory")?.get("breakdown")?;
        bytes_of(breakdown.get(key)?)
    };
    let total = number("memory", "totalRequiredBytes")?;
    let system = number("memory", "requiredSystemMemoryBytes")?;
    let beside = part("contextBytes")?.checked_add(part("overheadBytes")?)?;
    let device = number("placement", "deviceBytes")?;
    let host = number("placement", "hostBytes")?;
    let disk =
        number("placement", "diskBytes")?.checked_add(number("placement", "lookupDiskBytes")?)?;
    let card = total.checked_sub(system)?;
    if card == 0 {
        let held = device.checked_add(host)?.checked_add(beside)?.max(total);
        let split = Split {
            vram: 0,
            ram: held,
            disk,
        };
        return Some((if unified { split.unified() } else { split }, false));
    }
    let beside_the_card = beside.saturating_sub(card.saturating_sub(device));
    let split = Split {
        vram: card.max(device),
        ram: host.checked_add(beside_the_card)?.max(system),
        disk,
    };
    Some((if unified { split.unified() } else { split }, true))
}

/// Magnitude's verdict in Hangar's light: in the graphics memory green, streamed from slower
/// memory yellow, as is a model that runs without a graphics card, and one that fits nowhere red.
/// Without known hardware there are no numbers, so no light either.
fn fit_of(assessment: &Value, hardware: Option<Hardware>) -> Fit {
    if tag(assessment) == Some("DoesNotFit") {
        return hardware.map_or_else(Fit::default, |hardware| Fit {
            level: FitLevel::Red,
            need: assessment.get("totalRequiredBytes").and_then(bytes_of),
            vram: Some(hardware.vram),
            ram: Some(hardware.ram),
            unified: hardware.unified,
            split: None,
        });
    }
    let level = match assessment.get("residency").and_then(tag) {
        Some("Resident") => FitLevel::Green,
        Some("Streamed") => FitLevel::Yellow,
        _ => return Fit::default(),
    };
    let required = assessment
        .get("memory")
        .and_then(|memory| memory.get("totalRequiredBytes"))
        .and_then(bytes_of);
    let (Some(required), Some(hardware)) = (required, hardware) else {
        return Fit::default();
    };
    let placed = split_of(assessment, hardware.unified)
        .and_then(|(split, card)| Some((split, split.total()?, card)));
    let (split, need, on_card) = match placed {
        Some((split, need, card)) => (Some(split), need, card || hardware.unified),
        None => (None, required, true),
    };
    Fit {
        level: if on_card { level } else { FitLevel::Yellow },
        need: Some(need),
        vram: Some(hardware.vram),
        ram: Some(hardware.ram),
        unified: hardware.unified,
        split,
    }
}

/// `models show <repo> --json`. Only versions Magnitude says fit are kept: it refuses to run an
/// unsupported one and to download one that does not fit.
pub fn parse_show(
    body: &[u8],
    repo: &str,
    hardware: Option<Hardware>,
) -> Result<Inspected, HubError> {
    let value = document(body)?;
    let inspection = value.get("inspection").ok_or(HubError::BadAnswer)?;
    let versions = inspection
        .get("versions")
        .and_then(Value::as_array)
        .ok_or(HubError::BadAnswer)?;
    let supported = inspection.get("unsupportedArchitecture").is_none();
    let mut ids = HashMap::new();
    let mut variants = Vec::new();
    for version in versions.iter().take(MAX_ENTRIES) {
        let text = |key: &str| version.get(key).and_then(Value::as_str);
        let (Some(label), Some(id), Some(assessment)) =
            (text("label"), text("modelId"), version.get("assessment"))
        else {
            continue;
        };
        let size = version.get("downloadBytes").and_then(bytes_of).unwrap_or(0);
        let from_here =
            split_id(id).is_some_and(|(owner, name, _)| format!("{owner}/{name}") == repo);
        if !supported
            || tag(assessment) != Some("Fits")
            || !valid_label(label)
            || !from_here
            || size == 0
            || ids.contains_key(label)
        {
            continue;
        }
        ids.insert(label.to_owned(), id.to_owned());
        variants.push(HfVariant {
            quant: label.to_owned(),
            size,
            files: version
                .get("files")
                .and_then(Value::as_array)
                .map_or(1, Vec::len),
            fit: fit_of(assessment, hardware),
            recommended: version.get("recommended").and_then(Value::as_bool) == Some(true),
        });
    }
    // Smooth first, the largest (best quality) first inside a light, as for the other programs.
    variants.sort_by_key(|variant| {
        (
            variant.fit.level != FitLevel::Green,
            std::cmp::Reverse(variant.size),
        )
    });
    let license = inspection
        .get("license")
        .and_then(Value::as_str)
        .map(|text| display_label(text, 64))
        .filter(|text| !text.is_empty());
    Ok(Inspected {
        variants: HfVariants {
            repo: repo.to_owned(),
            gated: false,
            license,
            variants,
            multi_file: 0,
        },
        ids,
    })
}

/// Inspected repos of the last minutes: the dialog asks, then an installation asks again.
#[derive(Default)]
pub struct Inspections {
    held: Mutex<HashMap<String, (Instant, Inspected)>>,
}

impl Inspections {
    pub fn get(
        &self,
        cli: &dyn Cli,
        repo: &str,
        hardware: Option<Hardware>,
    ) -> Result<Inspected, HubError> {
        if !hf_hub::valid_repo(repo) {
            return Err(HubError::Invalid);
        }
        if let Some((at, found)) = lock(&self.held).get(repo) {
            if at.elapsed() < CACHE_TTL {
                return Ok(found.clone());
            }
        }
        let body = cli.run(&["models", "show", "--json", "--", repo], SHOW_LIMIT)?;
        let found = parse_show(&body, repo, hardware)?;
        let mut held = lock(&self.held);
        held.retain(|_, (at, _)| at.elapsed() < CACHE_TTL);
        if held.len() >= CACHE_MAX {
            held.clear();
        }
        held.insert(repo.to_owned(), (Instant::now(), found.clone()));
        Ok(found)
    }
}

// ---------------------------------------------------------------------------------------------
// The list

/// One model of `models list --json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    /// The tag of its acquisition state, e.g. `Installing` or `Installed`.
    pub state: String,
    pub done: u64,
    pub total: u64,
    pub speed: Option<u64>,
    /// The tag of a failed download's reason.
    pub failure: Option<String>,
    pub failure_message: String,
    /// The commit Magnitude downloaded, when it downloaded the model itself.
    pub added_commit: Option<String>,
}

/// The model `id` in the list, hidden ones included; `None` when it is not there. `Err` when the
/// answer is no list.
pub fn parse_listed(body: &[u8], id: &str) -> Result<Option<Listed>, HubError> {
    let value = document(body)?;
    let models = value
        .get("models")
        .and_then(Value::as_array)
        .ok_or(HubError::BadAnswer)?;
    let hidden = value.get("hidden").and_then(Value::as_array);
    let Some(model) = models
        .iter()
        .chain(hidden.into_iter().flatten())
        .find(|model| model.get("modelId").and_then(Value::as_str) == Some(id))
    else {
        return Ok(None);
    };
    let acquisition = model.get("acquisitionState").ok_or(HubError::BadAnswer)?;
    let progress = acquisition.get("progress");
    let bytes = |key: &str| progress.and_then(|p| p.get(key)).and_then(Value::as_u64);
    let failure = acquisition.get("failure");
    let added_commit = model
        .get("origin")
        .filter(|origin| tag(origin) == Some("Added"))
        .and_then(|origin| origin.get("commit"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    Ok(Some(Listed {
        state: tag(acquisition).ok_or(HubError::BadAnswer)?.to_owned(),
        done: bytes("completedBytes").unwrap_or(0),
        total: bytes("totalBytes").unwrap_or(0),
        speed: bytes("bytesPerSecond"),
        failure: failure.and_then(tag).map(str::to_owned),
        failure_message: failure
            .and_then(|f| f.get("message"))
            .and_then(Value::as_str)
            .map(|text| display_label(text, MESSAGE_CHARS))
            .unwrap_or_default(),
        added_commit,
    }))
}

/// What Magnitude says about one of its models beyond its HTTP list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placed {
    pub size: Option<u64>,
    pub loaded: bool,
    pub fit: Fit,
    /// Only of a loaded model, from its running engine.
    pub memory: Option<Memory>,
}

/// What a loaded model holds (`residencyState.allocation`): the bytes its engine has allocated
/// per memory domain, and the experts it reads from the file. The document drops the names of the
/// domains but keeps the engine's order: the card first, then the system's memory; one domain is
/// the memory CPU and GPU share, or a run without a card. A model spread over several cards has
/// another order, so nothing is said about it.
fn memory_of(residency: &Value, unified: bool) -> Option<Memory> {
    let listed = |key: &str| {
        residency
            .get(key)
            .is_some_and(|value| value.as_array().is_none_or(|entries| entries.len() > 1))
    };
    if listed("devices") || residency.get("mesh").is_some() {
        return None;
    }
    let allocation = residency.get("allocation")?;
    let held = |domain: &Value| {
        [
            "modelBytes",
            "contextBytes",
            "computeBytes",
            "auxiliaryBytes",
        ]
        .iter()
        .try_fold(0u64, |sum, key| {
            sum.checked_add(bytes_of(domain.get(*key)?)?)
        })
    };
    let (vram, ram) = match allocation.get("memoryDomains")?.as_array()?.as_slice() {
        [card, system] => (held(card)?, held(system)?),
        [only] => (0, held(only)?),
        _ => return None,
    };
    let disk = match allocation.get("streaming") {
        Some(streaming) => bytes_of(streaming.get("diskBytes")?)?,
        None => 0,
    };
    let split = Split { vram, ram, disk };
    split.total()?;
    Some(Memory {
        split: if unified { split.unified() } else { split },
        context: allocation.get("contextWindowTokens").and_then(bytes_of),
    })
}

/// The models `ids` of `models list --json`, by id.
pub fn parse_placed(
    body: &[u8],
    ids: &HashSet<String>,
    hardware: Option<Hardware>,
) -> Result<HashMap<String, Placed>, HubError> {
    let value = document(body)?;
    let models = value
        .get("models")
        .and_then(Value::as_array)
        .ok_or(HubError::BadAnswer)?;
    let unified = hardware.is_some_and(|hardware| hardware.unified);
    Ok(models
        .iter()
        .filter_map(|model| {
            let id = model.get("modelId")?.as_str()?;
            if !ids.contains(id) {
                return None;
            }
            let fit = model
                .get("servingState")
                .and_then(|state| state.get("assessment"))
                .map(|assessment| fit_of(assessment, hardware))
                .unwrap_or_default();
            let ready = model
                .get("acquisitionState")
                .and_then(|state| state.get("residencyState"))
                .filter(|residency| tag(residency) == Some("Ready"));
            let placed = Placed {
                size: model
                    .get("storageBytes")
                    .and_then(bytes_of)
                    .filter(|size| *size > 0),
                loaded: ready.is_some(),
                fit,
                memory: ready.and_then(|residency| memory_of(residency, unified)),
            };
            Some((id.to_owned(), placed))
        })
        .collect())
}

/// `models list --json` for the probe, which must not wait for a process: [`Self::get`] gives the
/// last answer at once and starts a run in the background when it is due, never two at a time. A
/// new answer is announced by [`Self::take_news`].
#[derive(Default)]
pub struct Placements {
    shared: Arc<Shared>,
}

#[derive(Default)]
struct Shared {
    /// Held only to read or store, never during a run.
    held: Mutex<Held>,
    news: AtomicBool,
}

#[derive(Default)]
struct Held {
    running: bool,
    /// The last run: when it ended, for which models, whether it failed.
    last: Option<(Instant, HashSet<String>, bool)>,
    /// The last good answer and when it came.
    good: Option<(Instant, HashMap<String, Placed>)>,
}

impl Held {
    /// Asked again after [`PLACED_TTL`] or at once when the service lists other models; after a
    /// failure not before [`PLACED_RETRY`], whatever it lists.
    fn due(&self, ids: &HashSet<String>, now: Instant) -> bool {
        !self.running
            && self.last.as_ref().is_none_or(|(at, asked, failed)| {
                let age = now.saturating_duration_since(*at);
                if *failed {
                    age >= PLACED_RETRY
                } else {
                    age >= PLACED_TTL || asked != ids
                }
            })
    }

    /// What the last good answer still says at `now`.
    fn answer(&self, now: Instant) -> HashMap<String, Placed> {
        let Some((at, models)) = &self.good else {
            return HashMap::new();
        };
        let age = now.saturating_duration_since(*at);
        if age >= PLACED_FOR {
            return HashMap::new();
        }
        let mut models = models.clone();
        if age >= LOADED_FOR {
            for model in models.values_mut() {
                model.loaded = false;
                model.memory = None;
            }
        }
        models
    }
}

/// Marks a run; dropping it, also after a panic or when the thread did not start, allows the next.
struct Run(Arc<Shared>);

impl Drop for Run {
    fn drop(&mut self) {
        lock(&self.0.held).running = false;
    }
}

impl Run {
    fn finish(&self, ids: HashSet<String>, models: Option<HashMap<String, Placed>>) {
        let now = Instant::now();
        let mut held = lock(&self.0.held);
        held.last = Some((now, ids, models.is_none()));
        if let Some(models) = models {
            // Only what the window does not show yet is worth another probe.
            let changed = held.answer(now) != models;
            held.good = Some((now, models));
            if changed {
                self.0.news.store(true, Ordering::Relaxed);
            }
        }
    }
}

impl Placements {
    /// The last known answer, empty before the first one and once it is too old: the list then
    /// says as little as Magnitude's HTTP list alone. Never waits for the tool.
    pub fn get(
        &self,
        cli: Arc<dyn Cli>,
        ids: HashSet<String>,
        hardware: Option<Hardware>,
    ) -> HashMap<String, Placed> {
        let now = Instant::now();
        let (answer, due) = {
            let mut held = lock(&self.shared.held);
            let due = held.due(&ids, now);
            held.running |= due;
            (held.answer(now), due)
        };
        if due {
            let run = Run(Arc::clone(&self.shared));
            // A thread that cannot be started drops `run`: the next probe tries again.
            let _ = std::thread::Builder::new()
                .name("magnitude-list".into())
                .spawn(move || {
                    let models = cli
                        .run(&["models", "list", "--json"], PLACED_LIMIT)
                        .and_then(|body| parse_placed(&body, &ids, hardware))
                        .ok();
                    run.finish(ids, models);
                });
        }
        answer
    }

    /// Whether a run brought something new since the last call.
    pub fn take_news(&self) -> bool {
        self.shared.news.swap(false, Ordering::Relaxed)
    }
}

fn failure_of(listed: &Listed) -> HubError {
    match listed.failure.as_deref() {
        Some("InsufficientDiskSpace") => HubError::DiskFull,
        Some("NetworkUnavailable" | "SourceUnavailable" | "ProxyAuthenticationRequired") => {
            HubError::Offline
        }
        Some("HuggingFaceAccessRequired" | "SourceAccessRefused") => HubError::Denied,
        _ => HubError::Failed {
            message: listed.failure_message.clone(),
        },
    }
}

// ---------------------------------------------------------------------------------------------
// The installation

/// How `pull` answered: whether the model was there already.
pub fn parse_pull(body: &[u8]) -> Result<bool, HubError> {
    let value = document(body)?;
    let outcome = value
        .get("added")
        .unwrap_or(&value)
        .get("outcome")
        .and_then(Value::as_str)
        .ok_or(HubError::BadAnswer)?;
    Ok(matches!(
        outcome,
        "AlreadyOnThisComputer" | "AlreadyCurrent"
    ))
}

/// The pace of watching a download.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub poll: Duration,
    /// A download whose byte count stands still this long counts as stalled.
    pub idle: Duration,
    /// After the download Magnitude tunes the model for this computer (measured: 100 s for a
    /// small one); longer than this it is reported as installed anyway, since it is.
    pub tuning: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            poll: Duration::from_secs(1),
            idle: Duration::from_secs(600),
            tuning: Duration::from_secs(1800),
        }
    }
}

/// Failed asks in a row before the service counts as gone, and missing entries in a row before
/// the download counts as removed elsewhere.
const FAILURES: u32 = 5;

async fn ask(cli: &Arc<dyn Cli>, args: &[&str], limit: Duration) -> Result<Vec<u8>, HubError> {
    let cli = Arc::clone(cli);
    let args: Vec<String> = args.iter().map(|&arg| arg.to_owned()).collect();
    tauri::async_runtime::spawn_blocking(move || {
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        cli.run(&args, limit)
    })
    .await
    .map_err(|_| HubError::BadAnswer)?
}

/// Downloads the model `id` and reports every step until a final one. `stop` is the person's
/// "Cancel": the runner passes it on as `models cancel`, after `pull` has answered, because a
/// download that was not started yet cannot be cancelled. Magnitude drops what was downloaded
/// (measured).
pub async fn run_install(
    cli: Arc<dyn Cli>,
    id: &str,
    stop: &AtomicBool,
    timing: Timing,
    report: &mut (dyn FnMut(Step, Option<u64>) + Send),
) {
    if let Err(error) = install(&cli, id, stop, timing, report).await {
        report(Step::Fail(error), None);
    }
}

async fn install(
    cli: &Arc<dyn Cli>,
    id: &str,
    stop: &AtomicBool,
    timing: Timing,
    report: &mut (dyn FnMut(Step, Option<u64>) + Send),
) -> Result<(), HubError> {
    if split_id(id).is_none() {
        return Err(HubError::Invalid);
    }
    if stop.load(Ordering::Relaxed) {
        return Err(HubError::Cancelled);
    }
    let already =
        parse_pull(&ask(cli, &["models", "pull", "--json", "--", id], PULL_LIMIT).await?)?;
    if already {
        report(Step::Success { already: true }, None);
        return Ok(());
    }
    let (mut failures, mut missing) = (0, 0);
    let (mut done, mut moved) = (0, Instant::now());
    let mut tuning_since: Option<Instant> = None;
    // A `cancel` that was accepted, and the asks since that still showed a download.
    let mut cancelling: Option<u32> = None;
    loop {
        // Nothing to cancel once the download is over.
        if tuning_since.is_none() && stop.swap(false, Ordering::Relaxed) {
            // Accepted does not mean cancelled: the download may have ended meanwhile, so the
            // list decides. A refused cancel leaves the download running; it is watched on.
            match ask(cli, &["models", "cancel", "--json", "--", id], CHANGE_LIMIT).await {
                Ok(_) => cancelling = Some(0),
                Err(_) => report(Step::CancelRefused, None),
            }
        }
        let listed = ask(cli, &["models", "list", "--json"], LIST_LIMIT)
            .await
            .and_then(|body| parse_listed(&body, id));
        let listed = match listed {
            Ok(listed) => {
                failures = 0;
                listed
            }
            Err(error) => {
                failures += 1;
                if failures >= FAILURES {
                    return Err(error);
                }
                tokio::time::sleep(timing.poll).await;
                continue;
            }
        };
        match listed.as_ref().map(|model| model.state.as_str()) {
            None | Some("NotInstalled") if cancelling.is_some() => {
                return Err(HubError::Cancelled);
            }
            None | Some("NotInstalled" | "Removing") => {
                missing += 1;
                if missing >= FAILURES {
                    return Err(HubError::Cancelled);
                }
            }
            Some("Installing" | "Updating") => {
                missing = 0;
                if let Some(model) = &listed {
                    if model.done != done {
                        (done, moved) = (model.done, Instant::now());
                    } else if moved.elapsed() >= timing.idle {
                        return Err(HubError::Stalled);
                    }
                    report(
                        Step::Progress {
                            done: model.done,
                            total: model.total,
                        },
                        model.speed,
                    );
                }
                if let Some(asks) = &mut cancelling {
                    *asks += 1;
                    if *asks >= FAILURES {
                        cancelling = None;
                        report(Step::CancelRefused, None);
                    }
                }
            }
            Some("Optimizing" | "OptimizationPending") => {
                missing = 0;
                let since = *tuning_since.get_or_insert_with(Instant::now);
                if since.elapsed() >= timing.tuning {
                    break;
                }
                report(Step::Finishing, None);
            }
            Some("InstallFailed" | "UpdateFailed") => {
                return Err(listed.as_ref().map_or(HubError::BadAnswer, failure_of));
            }
            Some("Unavailable" | "RemoveFailed") => {
                return Err(HubError::Failed {
                    message: String::new(),
                });
            }
            Some(_) => break,
        }
        tokio::time::sleep(timing.poll).await;
    }
    report(Step::Success { already: false }, None);
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Removal

/// Removes a model Magnitude downloaded itself. Asks Magnitude right before: anything that is
/// not a download of its own, with its file in its own store, is [`HubError::NotOwned`]; an own
/// one that is not installed right now is [`HubError::NotReady`].
pub fn remove(cli: &dyn Cli, stores: &[PathBuf], id: &str) -> Result<(), HubError> {
    if split_id(id).is_none() {
        return Err(HubError::Invalid);
    }
    let listed = parse_listed(&cli.run(&["models", "list", "--json"], LIST_LIMIT)?, id)?
        .ok_or(HubError::NotFound)?;
    let installed = matches!(
        listed.state.as_str(),
        "Installed" | "UpdateAvailable" | "Optimizing" | "OptimizationPending"
    );
    let commit = listed.added_commit.as_deref().ok_or(HubError::NotOwned)?;
    if !installed {
        return Err(HubError::NotReady);
    }
    if !in_store(stores, id, Some(commit)) {
        return Err(HubError::NotOwned);
    }
    cli.run(&["models", "rm", "--json", "--", id], CHANGE_LIMIT)?;
    Ok(())
}

#[cfg(test)]
mod tests;
