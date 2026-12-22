//! Installing a model from Hugging Face in Ollama or LM Studio (wiki page `model-install`).
//!
//! Hangar never downloads or writes a model file. It asks the program to do it and shows the
//! progress the program reports:
//!
//! - Ollama: `POST /api/pull` with `hf.co/<repo>:<quant>`, answered as a stream of JSON lines
//!   (`status`, `digest`, `total`, `completed`, at the end `success`, or `{"error": ...}`).
//! - LM Studio (0.4 and up): `POST /api/v1/models/download` with the repo's address and the
//!   quantization, then `GET /api/v1/models/download/status/<job_id>` once a second.
//!
//! Ollama has no cancel endpoint, but closing the pull's connection ends the download (measured,
//! wiki page `model-install`); LM Studio has no documented way to cancel, so its download goes on
//! in the program when the dialog closes. This file holds the parsers of those answers, the state of
//! one installation as an enum with legal transitions ([`InstallState`]), the progress bookkeeping
//! (speed, remaining time, batching) and the runners; the commands in
//! [`crate::model_hub_commands`] only check the window and call in here.

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use crate::hf_hub::HubError;
use crate::local_keys::{send_keyed, Keyed};
use crate::lock;
use crate::start_model::{valid_id, LocalServer};

/// Event with an [`InstallView`], sent to the main window.
pub const EVENT: &str = "model-install-progress";
/// Installations that may run at once.
pub const MAX_ACTIVE: usize = 3;
/// Installations kept for the dialog to show again (running ones and the last finished).
const MAX_KEPT: usize = 12;
/// Progress events are batched to at most one per this long (phase changes go out at once).
const EMIT_EVERY: Duration = Duration::from_millis(250);
/// Speed is measured over this window.
const SPEED_WINDOW: Duration = Duration::from_secs(8);
/// A stream that sends nothing for this long counts as broken.
const IDLE_LIMIT: Duration = Duration::from_secs(600);
/// How often LM Studio's job is asked.
const POLL_EVERY: Duration = Duration::from_secs(1);
/// Failed asks in a row before LM Studio counts as gone. An answer that cannot be read, an
/// unknown status and a missing job all count as a failed ask.
const POLL_FAILURES: u32 = 5;
/// An LM Studio download whose byte count has not moved for this long counts as stalled (a
/// paused one, or one that never reports a size, would otherwise be watched for ever).
const LM_IDLE_LIMIT: Duration = Duration::from_secs(600);
/// The most time an error body of a refused request may take to arrive.
const BODY_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest line of a stream and longest error body read.
const LINE_LIMIT: usize = 64 * 1024;
const ERROR_BODY_LIMIT: usize = 16 * 1024;
/// Longest server message shown.
const MESSAGE_CHARS: usize = 200;
/// Prefix of the models this feature installs in Ollama, the only ones Hangar removes.
pub const OLLAMA_PREFIX: &str = "hf.co/";

/// The name Ollama knows the model by.
pub fn ollama_name(repo: &str, quant: &str) -> String {
    format!("{OLLAMA_PREFIX}{repo}:{quant}")
}

/// Whether Hangar may remove `name` from Ollama: one of its own `hf.co/` models.
pub fn removable(name: &str) -> bool {
    valid_id(name) && name.starts_with(OLLAMA_PREFIX) && name.len() > OLLAMA_PREFIX.len()
}

// ---------------------------------------------------------------------------------------------
// The state of one installation

/// Where an installation stands. `Done` and `Failed` are final.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallState {
    /// Asked, nothing reported yet (the manifest is being read).
    Starting,
    Downloading {
        done: u64,
        total: u64,
    },
    /// Downloaded; the program checks and stores the files.
    Finishing,
    Done {
        already: bool,
    },
    Failed(HubError),
}

/// What the program reported.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    Progress {
        done: u64,
        total: u64,
    },
    Finishing,
    Success {
        already: bool,
    },
    Fail(HubError),
    /// A "Cancel" did not take; the installation goes on as it was.
    CancelRefused,
}

impl InstallState {
    pub fn is_final(&self) -> bool {
        matches!(self, Self::Done { .. } | Self::Failed(_))
    }

    /// The state after `step`, or `None` when the step is not legal here: nothing follows a final
    /// state. Progress never claims more done than the total.
    pub fn apply(&self, step: Step) -> Option<Self> {
        if self.is_final() {
            return None;
        }
        Some(match step {
            Step::Progress { done, total } => Self::Downloading {
                done: done.min(total),
                total,
            },
            Step::Finishing => Self::Finishing,
            Step::Success { already } => Self::Done { already },
            Step::Fail(error) => Self::Failed(error),
            Step::CancelRefused => self.clone(),
        })
    }

    fn name(&self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Downloading { .. } => "downloading",
            Self::Finishing => "finishing",
            Self::Done { .. } => "done",
            Self::Failed(_) => "failed",
        }
    }
}

/// Bytes per second over the last [`SPEED_WINDOW`].
#[derive(Debug, Default)]
struct Speed {
    samples: VecDeque<(Instant, u64)>,
}

impl Speed {
    fn push(&mut self, now: Instant, done: u64) -> Option<u64> {
        // A new total can lower the sum (a layer began); start over then.
        if self.samples.back().is_some_and(|(_, last)| done < *last) {
            self.samples.clear();
        }
        self.samples.push_back((now, done));
        while self
            .samples
            .front()
            .is_some_and(|(at, _)| now.duration_since(*at) > SPEED_WINDOW)
        {
            self.samples.pop_front();
        }
        let (first_at, first) = *self.samples.front()?;
        let seconds = now.duration_since(first_at).as_secs_f64();
        if seconds < 1.0 || done <= first {
            return None;
        }
        Some(((done - first) as f64 / seconds) as u64)
    }
}

/// What the window shows of one installation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallView {
    pub job: u64,
    pub server: LocalServer,
    pub repo: String,
    pub quant: String,
    /// `starting`, `downloading`, `finishing`, `done` or `failed`.
    pub phase: &'static str,
    pub done: u64,
    pub total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_per_second: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eta_seconds: Option<u64>,
    /// Done without a download: the program had the model already.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub already: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<HubError>,
    /// How often a "Cancel" did not take, so the window can offer it again.
    #[serde(skip_serializing_if = "is_zero")]
    pub cancel_refused: u32,
}

#[allow(clippy::trivially_copy_pass_by_ref)] // serde hands the field over by reference.
fn is_zero(value: &u32) -> bool {
    *value == 0
}

/// One installation's bookkeeping: state, speed and what goes out as an event.
#[derive(Debug)]
pub struct Tracker {
    job: u64,
    server: LocalServer,
    repo: String,
    quant: String,
    state: InstallState,
    speed: Speed,
    bytes_per_second: Option<u64>,
    last_emit: Option<Instant>,
    cancel_refused: u32,
}

impl Tracker {
    pub fn new(job: u64, server: LocalServer, repo: &str, quant: &str) -> Self {
        Self {
            job,
            server,
            repo: repo.to_owned(),
            quant: quant.to_owned(),
            state: InstallState::Starting,
            speed: Speed::default(),
            bytes_per_second: None,
            last_emit: None,
            cancel_refused: 0,
        }
    }

    pub fn job(&self) -> u64 {
        self.job
    }

    pub fn state(&self) -> &InstallState {
        &self.state
    }

    pub fn is_final(&self) -> bool {
        self.state.is_final()
    }

    pub fn same_target(&self, server: LocalServer, repo: &str, quant: &str) -> bool {
        self.server == server && self.repo == repo && self.quant == quant
    }

    /// The window's view of the state now.
    pub fn view(&self) -> InstallView {
        let (done, total) = match &self.state {
            InstallState::Downloading { done, total } => (*done, *total),
            InstallState::Done { .. } => (1, 1),
            _ => (0, 0),
        };
        let eta_seconds = match (&self.state, self.bytes_per_second) {
            (InstallState::Downloading { done, total }, Some(speed)) if speed > 0 => {
                Some((total - done).div_ceil(speed))
            }
            _ => None,
        };
        InstallView {
            job: self.job,
            server: self.server,
            repo: self.repo.clone(),
            quant: self.quant.clone(),
            phase: self.state.name(),
            done,
            total,
            bytes_per_second: self.bytes_per_second.filter(|_| eta_seconds.is_some()),
            eta_seconds,
            already: matches!(self.state, InstallState::Done { already: true }),
            error: match &self.state {
                InstallState::Failed(error) => Some(error.clone()),
                _ => None,
            },
            cancel_refused: self.cancel_refused,
        }
    }

    /// Takes a report; returns the view to send when one is due: at once for a change of phase,
    /// at most every [`EMIT_EVERY`] for progress, nothing for an illegal step. `server_speed` is
    /// the speed the program itself reports, when it does.
    pub fn step(
        &mut self,
        step: Step,
        server_speed: Option<u64>,
        now: Instant,
    ) -> Option<InstallView> {
        let before = self.state.name();
        let refused = step == Step::CancelRefused;
        let next = self.state.apply(step)?;
        self.cancel_refused += u32::from(refused);
        if let (InstallState::Downloading { done, .. }, false) = (&next, refused) {
            let done = *done;
            let measured = self.speed.push(now, done);
            self.bytes_per_second = server_speed.filter(|speed| *speed > 0).or(measured);
        }
        self.state = next;
        let due = refused
            || self.state.name() != before
            || self.state.is_final()
            || self
                .last_emit
                .is_none_or(|at| now.duration_since(at) >= EMIT_EVERY);
        if !due {
            return None;
        }
        self.last_emit = Some(now);
        Some(self.view())
    }
}

/// The running and the last finished installations.
#[derive(Default)]
pub struct Installs {
    next: AtomicU64,
    jobs: Mutex<Vec<Tracker>>,
}

impl Installs {
    /// Registers an installation. The same target while one runs gives that job back (`false`:
    /// not new); more than [`MAX_ACTIVE`] at once is [`HubError::Busy`].
    pub fn begin(
        &self,
        server: LocalServer,
        repo: &str,
        quant: &str,
    ) -> Result<(u64, bool), HubError> {
        let mut jobs = lock(&self.jobs);
        if let Some(running) = jobs
            .iter()
            .find(|job| !job.is_final() && job.same_target(server, repo, quant))
        {
            return Ok((running.job(), false));
        }
        if jobs.iter().filter(|job| !job.is_final()).count() >= MAX_ACTIVE {
            return Err(HubError::Busy);
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        jobs.push(Tracker::new(id, server, repo, quant));
        while jobs.len() > MAX_KEPT {
            match jobs.iter().position(Tracker::is_final) {
                Some(oldest) => {
                    jobs.remove(oldest);
                }
                None => break,
            }
        }
        Ok((id, true))
    }

    /// Gives `step` to a job; the view to send, when one is due.
    pub fn step(&self, job: u64, step: Step, server_speed: Option<u64>) -> Option<InstallView> {
        let mut jobs = lock(&self.jobs);
        jobs.iter_mut().find(|tracker| tracker.job() == job)?.step(
            step,
            server_speed,
            Instant::now(),
        )
    }

    pub fn view(&self, job: u64) -> Option<InstallView> {
        lock(&self.jobs)
            .iter()
            .find(|tracker| tracker.job() == job)
            .map(Tracker::view)
    }

    /// Every kept installation, for a dialog that opens while one runs.
    pub fn views(&self) -> Vec<InstallView> {
        lock(&self.jobs).iter().map(Tracker::view).collect()
    }
}

// ---------------------------------------------------------------------------------------------
// Parsers

/// One line of Ollama's pull stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OllamaLine {
    /// A layer with a size: `digest`, `total` and `completed`.
    Layer {
        digest: String,
        total: u64,
        completed: u64,
    },
    /// `verifying sha256 digest`, `writing manifest`, `removing unused layers`: the end is near.
    Finishing,
    Success,
    Error(String),
    /// `pulling manifest` and anything unknown.
    Other,
}

/// One line of the stream. Unknown fields and lines are [`OllamaLine::Other`], so a newer Ollama
/// adding fields does not break it.
pub fn parse_ollama_line(line: &[u8]) -> OllamaLine {
    let Ok(value) = serde_json::from_slice::<Value>(line) else {
        return OllamaLine::Other;
    };
    if let Some(error) = value.get("error") {
        let text = error.as_str().unwrap_or("");
        return OllamaLine::Error(crate::start_model::display_label(text, MESSAGE_CHARS));
    }
    let status = value.get("status").and_then(Value::as_str).unwrap_or("");
    if status == "success" {
        return OllamaLine::Success;
    }
    if let (Some(digest), Some(total)) = (
        value.get("digest").and_then(Value::as_str),
        value.get("total").and_then(Value::as_u64),
    ) {
        if total > 0 && digest.len() <= 128 {
            let completed = value.get("completed").and_then(Value::as_u64).unwrap_or(0);
            return OllamaLine::Layer {
                digest: digest.to_owned(),
                total,
                completed,
            };
        }
    }
    if ["verifying", "writing", "removing"]
        .iter()
        .any(|prefix| status.starts_with(prefix))
    {
        return OllamaLine::Finishing;
    }
    OllamaLine::Other
}

/// The layers of a pull and their sum: Ollama reports each layer on its own.
#[derive(Debug, Default)]
pub struct OllamaProgress {
    layers: BTreeMap<String, (u64, u64)>,
}

impl OllamaProgress {
    /// The step a line stands for; `None` for a line that changes nothing.
    pub fn step(&mut self, line: OllamaLine) -> Option<Step> {
        match line {
            OllamaLine::Layer {
                digest,
                total,
                completed,
            } => {
                // A stream of a few layers; a hostile one cannot grow this without bound.
                if self.layers.len() >= 64 && !self.layers.contains_key(&digest) {
                    return None;
                }
                self.layers.insert(digest, (completed.min(total), total));
                // Saturating: a hostile or broken stream must not overflow (a panic in debug).
                let done = self
                    .layers
                    .values()
                    .fold(0u64, |sum, (done, _)| sum.saturating_add(*done));
                let total = self
                    .layers
                    .values()
                    .fold(0u64, |sum, (_, total)| sum.saturating_add(*total));
                Some(Step::Progress { done, total })
            }
            OllamaLine::Finishing => Some(Step::Finishing),
            OllamaLine::Success => Some(Step::Success { already: false }),
            OllamaLine::Error(text) => Some(Step::Fail(classify_error(&text))),
            OllamaLine::Other => None,
        }
    }
}

/// Splits a byte stream into lines, however the chunks fall. A line over [`LINE_LIMIT`] is
/// dropped (up to its end), not kept.
#[derive(Debug, Default)]
pub struct LineSplitter {
    buffer: Vec<u8>,
    skipping: bool,
}

impl LineSplitter {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Vec<u8>> {
        let mut lines = Vec::new();
        for byte in chunk {
            if *byte == b'\n' {
                if !self.skipping && !self.buffer.is_empty() {
                    lines.push(std::mem::take(&mut self.buffer));
                }
                self.buffer.clear();
                self.skipping = false;
            } else if !self.skipping {
                if self.buffer.len() >= LINE_LIMIT {
                    self.buffer.clear();
                    self.skipping = true;
                } else if *byte != b'\r' {
                    self.buffer.push(*byte);
                }
            }
        }
        lines
    }

    /// What is left when the stream ends without a final newline.
    pub fn finish(&mut self) -> Option<Vec<u8>> {
        let rest = std::mem::take(&mut self.buffer);
        (!self.skipping && !rest.is_empty()).then_some(rest)
    }
}

/// How an error text of Ollama or LM Studio reads to the person: the cause when it is
/// recognizable, else the program's own words (shortened).
pub fn classify_error(text: &str) -> HubError {
    let lower = text.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| lower.contains(word));
    if has(&[
        "no space left",
        "not enough space",
        "disk full",
        "insufficient disk",
    ]) {
        HubError::DiskFull
    } else if has(&["unauthorized", "forbidden", "gated"]) {
        HubError::Denied
    } else if has(&[
        "not found",
        "manifest unknown",
        "does not exist",
        "realm host",
    ]) {
        HubError::NotFound
    } else if has(&[
        "dial tcp",
        "no such host",
        "lookup ",
        "i/o timeout",
        "connection refused",
        "connection reset",
        "network is unreachable",
        "tls handshake",
    ]) {
        HubError::Offline
    } else if has(&["invalid model name", "unsupported"]) {
        HubError::TooOld
    } else {
        HubError::Failed {
            message: crate::start_model::display_label(text, MESSAGE_CHARS),
        }
    }
}

/// The states of an LM Studio download.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LmStatus {
    Downloading,
    Paused,
    Completed,
    Failed,
    AlreadyDownloaded,
    Other,
}

/// What LM Studio answers to a download request and to a status request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LmReply {
    pub status: LmStatus,
    /// Absent for `already_downloaded`.
    pub job_id: Option<String>,
    pub total: Option<u64>,
    pub downloaded: Option<u64>,
    pub bytes_per_second: Option<u64>,
}

/// A job id as LM Studio hands it out (`job_493c7c9ded`): it goes into a URL path, so only
/// plain characters pass.
pub fn valid_job_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-".contains(c))
}

pub fn parse_lm_reply(body: &[u8]) -> Option<LmReply> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let status = match value.get("status")?.as_str()? {
        "downloading" => LmStatus::Downloading,
        "paused" => LmStatus::Paused,
        "completed" => LmStatus::Completed,
        "failed" => LmStatus::Failed,
        "already_downloaded" => LmStatus::AlreadyDownloaded,
        _ => LmStatus::Other,
    };
    let bytes = |key: &str| value.get(key).and_then(Value::as_u64);
    Some(LmReply {
        status,
        job_id: value
            .get("job_id")
            .and_then(Value::as_str)
            .filter(|id| valid_job_id(id))
            .map(str::to_owned),
        total: bytes("total_size_bytes").filter(|total| *total > 0),
        downloaded: bytes("downloaded_bytes"),
        // A fraction in LM Studio's answer (`2058709.81`, measured), so read as a float.
        bytes_per_second: value
            .get("bytes_per_second")
            .and_then(Value::as_f64)
            .filter(|speed| speed.is_finite() && *speed >= 0.0)
            // Truncating is meant: a speed is shown rounded anyway.
            .map(|speed| speed as u64),
    })
}

/// The step a status stands for; `None` while nothing is known to report.
pub fn lm_step(reply: &LmReply) -> Option<Step> {
    match reply.status {
        LmStatus::Completed => Some(Step::Success { already: false }),
        LmStatus::AlreadyDownloaded => Some(Step::Success { already: true }),
        LmStatus::Failed => Some(Step::Fail(HubError::Failed {
            message: String::new(),
        })),
        LmStatus::Downloading | LmStatus::Paused => {
            let total = reply.total?;
            Some(Step::Progress {
                done: reply.downloaded.unwrap_or(0),
                total,
            })
        }
        LmStatus::Other => None,
    }
}

/// The message of an error body such as `{"error":{"message":"..."}}` or `{"error":"..."}`.
pub fn error_message(body: &[u8]) -> String {
    let Ok(value) = serde_json::from_slice::<Value>(body) else {
        return String::new();
    };
    let error = value.get("error").unwrap_or(&value);
    error
        .get("message")
        .or(Some(error))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

// ---------------------------------------------------------------------------------------------
// Runners (the network; covered by the parsers' tests and, for Ollama, by a measurement)

/// The client for the local servers: no proxy, no redirects, no total time limit (a download is
/// long), a limit for connecting.
pub fn server_client() -> Result<reqwest::Client, HubError> {
    crate::updates::ensure_crypto_provider();
    reqwest::Client::builder()
        .user_agent(format!("Hangar/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|_| HubError::ServerGone)
}

/// The start of a body, at most [`ERROR_BODY_LIMIT`] bytes and at most [`BODY_TIMEOUT`] long: a
/// server that sends its error slowly or never must not hold an installation.
async fn read_body(mut response: reqwest::Response) -> Vec<u8> {
    let mut body = Vec::new();
    let _ = tokio::time::timeout(BODY_TIMEOUT, async {
        while let Ok(Some(chunk)) = response.chunk().await {
            if body.len() + chunk.len() > ERROR_BODY_LIMIT {
                break;
            }
            body.extend_from_slice(&chunk);
        }
    })
    .await;
    body
}

/// What a refused request means: the server's own message when it names a cause, else the status.
fn refused(status: u16, body: &[u8]) -> HubError {
    let message = error_message(body);
    match classify_error(&message) {
        HubError::Failed { .. } if (400..500).contains(&status) && message.is_empty() => {
            if status == 404 {
                HubError::NotFound
            } else {
                HubError::TooOld
            }
        }
        other => other,
    }
}

/// Sends the request `build` makes the way every local server is asked ([`send_keyed`]): without
/// the key first, with it only after a 401 or 403. A refusal that stays is [`HubError::KeyRefused`],
/// not "too old" or "denied".
async fn send_to_server(
    build: impl Fn() -> reqwest::RequestBuilder,
    key: Option<&str>,
) -> Result<reqwest::Response, HubError> {
    match send_keyed(build, key).await {
        Keyed::Response(response) => Ok(response),
        Keyed::Refused => Err(HubError::KeyRefused),
        Keyed::Failed => Err(HubError::ServerGone),
    }
}

/// Pulls `model` through Ollama and reports every step to `report` until a final one. `key`: the
/// key bound to `base`, if one is stored.
pub async fn run_ollama(
    base: &str,
    model: &str,
    key: Option<&str>,
    report: &mut (dyn FnMut(Step, Option<u64>) + Send),
) {
    let outcome = ollama_stream(base, model, key, report).await;
    if let Err(error) = outcome {
        report(Step::Fail(error), None);
    }
}

async fn ollama_stream(
    base: &str,
    model: &str,
    key: Option<&str>,
    report: &mut (dyn FnMut(Step, Option<u64>) + Send),
) -> Result<(), HubError> {
    let client = server_client()?;
    let body = json!({ "model": model, "stream": true }).to_string();
    let mut response = send_to_server(
        || {
            client
                .post(format!("{base}/api/pull"))
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(body.clone())
        },
        key,
    )
    .await?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(refused(status, &read_body(response).await));
    }
    let mut splitter = LineSplitter::default();
    let mut progress = OllamaProgress::default();
    loop {
        let chunk = match tokio::time::timeout(IDLE_LIMIT, response.chunk()).await {
            Ok(Ok(Some(chunk))) => chunk,
            Ok(Ok(None)) => break,
            Ok(Err(_)) | Err(_) => return Err(HubError::ServerGone),
        };
        for line in splitter.push(&chunk) {
            if let Some(step) = progress.step(parse_ollama_line(&line)) {
                let done = matches!(step, Step::Success { .. } | Step::Fail(_));
                report(step, None);
                if done {
                    return Ok(());
                }
            }
        }
    }
    if let Some(line) = splitter.finish() {
        if let Some(step) = progress.step(parse_ollama_line(&line)) {
            let done = matches!(step, Step::Success { .. } | Step::Fail(_));
            report(step, None);
            if done {
                return Ok(());
            }
        }
    }
    // The stream ended without `success` or an error: the server went away.
    Err(HubError::ServerGone)
}

/// Downloads through LM Studio and reports every step to `report` until a final one. `key`: the
/// key bound to `base`, if one is stored.
pub async fn run_lmstudio(
    base: &str,
    repo: &str,
    quant: &str,
    key: Option<&str>,
    report: &mut (dyn FnMut(Step, Option<u64>) + Send),
) {
    if let Err(error) = lmstudio_job(base, repo, quant, key, report).await {
        report(Step::Fail(error), None);
    }
}

async fn lmstudio_job(
    base: &str,
    repo: &str,
    quant: &str,
    key: Option<&str>,
    report: &mut (dyn FnMut(Step, Option<u64>) + Send),
) -> Result<(), HubError> {
    let client = server_client()?;
    let body = json!({
        "model": format!("{}/{repo}", crate::hf_hub::API),
        "quantization": crate::hf_hub::plain_quant(quant),
    })
    .to_string();
    let response = send_to_server(
        || {
            client
                .post(format!("{base}/api/v1/models/download"))
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .timeout(Duration::from_secs(60))
                .body(body.clone())
        },
        key,
    )
    .await?;
    let status = response.status().as_u16();
    let answer = read_body(response).await;
    if !(200..300).contains(&status) {
        return Err(refused(status, &answer));
    }
    let reply = parse_lm_reply(&answer).ok_or(HubError::BadAnswer)?;
    if let Some(step) = lm_step(&reply) {
        let finished = matches!(step, Step::Success { .. } | Step::Fail(_));
        report(step, reply.bytes_per_second);
        if finished {
            return Ok(());
        }
    }
    let job = reply.job_id.ok_or(HubError::BadAnswer)?;
    let url = format!("{base}/api/v1/models/download/status/{job}");
    let mut watch = PollWatch::new(Instant::now());
    loop {
        tokio::time::sleep(POLL_EVERY).await;
        let asked = send_keyed(|| client.get(&url).timeout(Duration::from_secs(10)), key).await;
        let reply = match asked {
            Keyed::Refused => return Err(HubError::KeyRefused),
            Keyed::Response(response) => {
                let status = response.status().as_u16();
                let body = read_body(response).await;
                if status == 404 {
                    return Err(HubError::NotFound);
                }
                if (200..300).contains(&status) {
                    parse_lm_reply(&body)
                } else {
                    None
                }
            }
            Keyed::Failed => None,
        };
        if let Some(error) = watch.observe(reply.as_ref(), Instant::now()) {
            return Err(error);
        }
        let Some(reply) = reply else { continue };
        if let Some(step) = lm_step(&reply) {
            let finished = matches!(step, Step::Success { .. } | Step::Fail(_));
            report(step, reply.bytes_per_second);
            if finished {
                return Ok(());
            }
        }
    }
}

/// Decides when watching an LM Studio job has to end without a result: too many failed asks in a
/// row, or no progress for too long. Pure, so the clock is an argument.
#[derive(Debug)]
pub struct PollWatch {
    failures: u32,
    downloaded: u64,
    moved_at: Instant,
}

impl PollWatch {
    pub fn new(now: Instant) -> Self {
        Self {
            failures: 0,
            downloaded: 0,
            moved_at: now,
        }
    }

    /// Takes one ask: `None` for an ask that failed or an answer that could not be read. Gives
    /// the error to end with, if any.
    pub fn observe(&mut self, reply: Option<&LmReply>, now: Instant) -> Option<HubError> {
        // An unknown status says nothing about the job, so it counts like a failed ask.
        let Some(reply) = reply.filter(|reply| reply.status != LmStatus::Other) else {
            self.failures += 1;
            return (self.failures >= POLL_FAILURES).then_some(HubError::ServerGone);
        };
        self.failures = 0;
        let downloaded = reply.downloaded.unwrap_or(0);
        if downloaded != self.downloaded {
            self.downloaded = downloaded;
            self.moved_at = now;
        }
        let ending = matches!(
            reply.status,
            LmStatus::Completed | LmStatus::AlreadyDownloaded | LmStatus::Failed
        );
        (!ending && now.duration_since(self.moved_at) >= LM_IDLE_LIMIT).then_some(HubError::Stalled)
    }
}

/// Removes `model` from Ollama (`DELETE /api/delete`). A model that is already gone counts as
/// removed. `key`: the key bound to `base`, if one is stored.
pub async fn delete_ollama(base: &str, model: &str, key: Option<&str>) -> Result<(), HubError> {
    if !removable(model) {
        return Err(HubError::Invalid);
    }
    let client = server_client()?;
    let body = json!({ "model": model }).to_string();
    let response = send_to_server(
        || {
            client
                .delete(format!("{base}/api/delete"))
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .timeout(Duration::from_secs(60))
                .body(body.clone())
        },
        key,
    )
    .await?;
    let status = response.status().as_u16();
    match status {
        200..=299 | 404 => Ok(()),
        _ => Err(refused(status, &read_body(response).await)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t0() -> Instant {
        Instant::now()
    }

    #[test]
    fn a_refused_cancel_changes_no_phase_and_goes_out_at_once() {
        let mut tracker = Tracker::new(1, LocalServer::Magnitude, "a/b", "Q8_0");
        let now = Instant::now();
        tracker.step(Step::Progress { done: 1, total: 2 }, None, now);
        let view = tracker.step(Step::CancelRefused, None, now).expect("sent");
        assert_eq!(
            (view.phase, view.done, view.cancel_refused),
            ("downloading", 1, 1)
        );
    }

    #[test]
    fn names_for_ollama_and_what_may_be_removed() {
        assert_eq!(
            ollama_name("unsloth/Qwen3-GGUF", "UD-Q4_K_M"),
            "hf.co/unsloth/Qwen3-GGUF:UD-Q4_K_M"
        );
        assert!(removable("hf.co/unsloth/Qwen3-GGUF:Q4_K_M"));
        assert!(!removable("qwen3:8b"));
        assert!(!removable("hf.co/"));
        assert!(!removable("hf.co/a b"));
        assert!(!removable("-hf.co/a/b"));
    }

    #[test]
    fn the_state_only_moves_forward() {
        let start = InstallState::Starting;
        let down = start.apply(Step::Progress { done: 5, total: 10 }).unwrap();
        assert_eq!(down, InstallState::Downloading { done: 5, total: 10 });
        // Done never exceeds the total.
        assert_eq!(
            down.apply(Step::Progress {
                done: 99,
                total: 10
            }),
            Some(InstallState::Downloading {
                done: 10,
                total: 10
            })
        );
        let finishing = down.apply(Step::Finishing).unwrap();
        assert_eq!(finishing, InstallState::Finishing);
        let done = finishing.apply(Step::Success { already: false }).unwrap();
        assert!(done.is_final());
        // Nothing follows a final state.
        for step in [
            Step::Progress { done: 1, total: 2 },
            Step::Finishing,
            Step::Success { already: true },
            Step::Fail(HubError::Offline),
        ] {
            assert_eq!(done.apply(step.clone()), None);
        }
        let failed = start.apply(Step::Fail(HubError::DiskFull)).unwrap();
        assert_eq!(failed, InstallState::Failed(HubError::DiskFull));
        assert_eq!(failed.apply(Step::Finishing), None);
        // A program that has the model already finishes straight from the start.
        assert_eq!(
            start.apply(Step::Success { already: true }),
            Some(InstallState::Done { already: true })
        );
    }

    #[test]
    fn ollama_lines_are_read_tolerantly() {
        assert_eq!(
            parse_ollama_line(br#"{"status":"pulling manifest"}"#),
            OllamaLine::Other
        );
        assert_eq!(
            parse_ollama_line(
                br#"{"status":"pulling abc123","digest":"sha256:abc123","total":1000,"completed":250,"new":"field"}"#
            ),
            OllamaLine::Layer {
                digest: "sha256:abc123".into(),
                total: 1000,
                completed: 250
            }
        );
        // A layer line that has not begun has no completed.
        assert_eq!(
            parse_ollama_line(br#"{"status":"pulling x","digest":"d","total":5}"#),
            OllamaLine::Layer {
                digest: "d".into(),
                total: 5,
                completed: 0
            }
        );
        assert_eq!(
            parse_ollama_line(br#"{"status":"verifying sha256 digest"}"#),
            OllamaLine::Finishing
        );
        assert_eq!(
            parse_ollama_line(br#"{"status":"writing manifest"}"#),
            OllamaLine::Finishing
        );
        assert_eq!(
            parse_ollama_line(br#"{"status":"success"}"#),
            OllamaLine::Success
        );
        assert_eq!(
            parse_ollama_line(br#"{"error":"pull model manifest: file does not exist"}"#),
            OllamaLine::Error("pull model manifest: file does not exist".into())
        );
        for junk in [&b"not json"[..], b"[]", b"", b"{}", b"42"] {
            assert_eq!(parse_ollama_line(junk), OllamaLine::Other);
        }
        // A zero total is no layer.
        assert_eq!(
            parse_ollama_line(br#"{"digest":"d","total":0}"#),
            OllamaLine::Other
        );
    }

    #[test]
    fn layers_are_summed() {
        let mut progress = OllamaProgress::default();
        let layer = |digest: &str, total, completed| OllamaLine::Layer {
            digest: digest.into(),
            total,
            completed,
        };
        assert_eq!(progress.step(OllamaLine::Other), None);
        assert_eq!(
            progress.step(layer("a", 1000, 100)),
            Some(Step::Progress {
                done: 100,
                total: 1000
            })
        );
        assert_eq!(
            progress.step(layer("b", 50, 50)),
            Some(Step::Progress {
                done: 150,
                total: 1050
            })
        );
        // The same layer again replaces its own figure.
        assert_eq!(
            progress.step(layer("a", 1000, 600)),
            Some(Step::Progress {
                done: 650,
                total: 1050
            })
        );
        // More completed than total is clamped.
        assert_eq!(
            progress.step(layer("b", 50, 80)),
            Some(Step::Progress {
                done: 650,
                total: 1050
            })
        );
        assert_eq!(progress.step(OllamaLine::Finishing), Some(Step::Finishing));
        assert_eq!(
            progress.step(OllamaLine::Success),
            Some(Step::Success { already: false })
        );
        assert_eq!(
            progress.step(OllamaLine::Error("no space left on device".into())),
            Some(Step::Fail(HubError::DiskFull))
        );
    }

    #[test]
    fn huge_layers_saturate_instead_of_overflowing() {
        let mut progress = OllamaProgress::default();
        for digest in ["a", "b"] {
            let step = progress.step(OllamaLine::Layer {
                digest: digest.into(),
                total: u64::MAX,
                completed: u64::MAX,
            });
            assert!(step.is_some());
        }
        assert_eq!(
            progress.step(OllamaLine::Layer {
                digest: "a".into(),
                total: u64::MAX,
                completed: u64::MAX,
            }),
            Some(Step::Progress {
                done: u64::MAX,
                total: u64::MAX
            })
        );
    }

    fn lm(status: LmStatus, downloaded: Option<u64>) -> LmReply {
        LmReply {
            status,
            job_id: None,
            total: None,
            downloaded,
            bytes_per_second: None,
        }
    }

    #[test]
    fn an_unknown_status_counts_as_a_failed_ask() {
        let start = t0();
        let mut watch = PollWatch::new(start);
        let other = lm(LmStatus::Other, None);
        for _ in 0..POLL_FAILURES - 1 {
            assert_eq!(watch.observe(Some(&other), start), None);
        }
        assert_eq!(
            watch.observe(Some(&other), start),
            Some(HubError::ServerGone)
        );
    }

    #[test]
    fn a_good_answer_resets_the_failed_asks() {
        let start = t0();
        let mut watch = PollWatch::new(start);
        for _ in 0..POLL_FAILURES - 1 {
            assert_eq!(watch.observe(None, start), None);
        }
        assert_eq!(
            watch.observe(Some(&lm(LmStatus::Downloading, Some(1))), start),
            None
        );
        assert_eq!(watch.observe(None, start), None);
    }

    #[test]
    fn a_job_without_progress_ends_as_stalled() {
        let start = t0();
        let mut watch = PollWatch::new(start);
        let paused = lm(LmStatus::Paused, Some(5));
        assert_eq!(watch.observe(Some(&paused), start), None);
        let almost = start + LM_IDLE_LIMIT - Duration::from_secs(1);
        assert_eq!(watch.observe(Some(&paused), almost), None);
        assert_eq!(
            watch.observe(Some(&paused), start + LM_IDLE_LIMIT),
            Some(HubError::Stalled)
        );
    }

    #[test]
    fn moving_bytes_keep_a_job_alive_and_a_missing_size_does_not_matter() {
        let start = t0();
        let mut watch = PollWatch::new(start);
        let mut now = start;
        for bytes in 1..=30u64 {
            now += LM_IDLE_LIMIT / 2;
            let reply = lm(LmStatus::Downloading, Some(bytes));
            assert_eq!(watch.observe(Some(&reply), now), None);
        }
        // The same count for the whole limit: stalled, though the answers are fine.
        let still = lm(LmStatus::Downloading, Some(30));
        assert_eq!(
            watch.observe(Some(&still), now + LM_IDLE_LIMIT),
            Some(HubError::Stalled)
        );
    }

    #[test]
    fn a_finished_job_is_never_stalled() {
        let start = t0();
        let mut watch = PollWatch::new(start);
        let done = lm(LmStatus::Completed, None);
        assert_eq!(watch.observe(Some(&done), start + LM_IDLE_LIMIT * 2), None);
    }

    #[test]
    fn a_hostile_stream_cannot_grow_the_layers() {
        let mut progress = OllamaProgress::default();
        for at in 0..200 {
            progress.step(OllamaLine::Layer {
                digest: format!("d{at}"),
                total: 1,
                completed: 0,
            });
        }
        assert_eq!(progress.layers.len(), 64);
    }

    #[test]
    fn lines_are_split_however_the_chunks_fall() {
        let mut splitter = LineSplitter::default();
        assert!(splitter.push(b"{\"a\":").is_empty());
        let lines = splitter.push(b"1}\r\n{\"b\":2}\n\n{\"c\"");
        assert_eq!(lines, [b"{\"a\":1}".to_vec(), b"{\"b\":2}".to_vec()]);
        assert_eq!(splitter.finish(), Some(b"{\"c\"".to_vec()));
        assert_eq!(splitter.finish(), None);
    }

    #[test]
    fn an_overlong_line_is_dropped_and_the_next_one_read() {
        let mut splitter = LineSplitter::default();
        let long = vec![b'x'; LINE_LIMIT + 10];
        assert!(splitter.push(&long).is_empty());
        let lines = splitter.push(b"tail\nok\n");
        assert_eq!(lines, [b"ok".to_vec()]);
    }

    #[test]
    fn errors_are_recognized_by_their_cause() {
        let kind = |text: &str| classify_error(text);
        assert_eq!(
            kind("write /x: no space left on device"),
            HubError::DiskFull
        );
        assert_eq!(
            kind("There is not enough space on the disk."),
            HubError::DiskFull
        );
        assert_eq!(
            kind("pull model manifest: 401 Unauthorized"),
            HubError::Denied
        );
        assert_eq!(kind("repo is gated"), HubError::Denied);
        assert_eq!(
            kind("pull model manifest: file does not exist"),
            HubError::NotFound
        );
        assert_eq!(
            kind("Get \"https://huggingface.co/v2/x\": dial tcp: lookup huggingface.co: no such host"),
            HubError::Offline
        );
        // What Ollama 0.40 answers (inside a stream that says 200) for a repo that does not exist.
        assert_eq!(
            kind("pull model manifest: realm host \"huggingface.co\" does not match original host \"hf.co\""),
            HubError::NotFound
        );
        assert_eq!(kind("invalid model name"), HubError::TooOld);
        assert_eq!(
            kind("something odd happened"),
            HubError::Failed {
                message: "something odd happened".into()
            }
        );
        assert_eq!(
            kind(""),
            HubError::Failed {
                message: String::new()
            }
        );
    }

    #[test]
    fn a_refusal_without_words_reads_by_its_status() {
        assert_eq!(refused(404, b""), HubError::NotFound);
        assert_eq!(refused(400, b""), HubError::TooOld);
        assert_eq!(
            refused(500, br#"{"error":"boom"}"#),
            HubError::Failed {
                message: "boom".into()
            }
        );
        assert_eq!(
            refused(500, br#"{"error":{"message":"no space left"}}"#),
            HubError::DiskFull
        );
    }

    #[test]
    fn lm_studio_answers_are_parsed() {
        let started = parse_lm_reply(
            br#"{"job_id":"job_493c7c9ded","status":"downloading","total_size_bytes":2279145003,"started_at":"2025-10-03T15:33:23.496Z"}"#,
        )
        .unwrap();
        assert_eq!(started.status, LmStatus::Downloading);
        assert_eq!(started.job_id.as_deref(), Some("job_493c7c9ded"));
        assert_eq!(started.total, Some(2_279_145_003));
        assert_eq!(
            lm_step(&started),
            Some(Step::Progress {
                done: 0,
                total: 2_279_145_003
            })
        );
        let already = parse_lm_reply(br#"{"status":"already_downloaded"}"#).unwrap();
        assert_eq!(already.job_id, None);
        assert_eq!(lm_step(&already), Some(Step::Success { already: true }));
        let running = parse_lm_reply(
            br#"{"job_id":"j1","status":"downloading","total_size_bytes":100,"downloaded_bytes":40,"bytes_per_second":5,"estimated_completion":"x"}"#,
        )
        .unwrap();
        assert_eq!(running.bytes_per_second, Some(5));
        // LM Studio sends the speed as a fraction (measured 2026-12-08); a negative or absent one
        // is no speed.
        let fraction = parse_lm_reply(
            br#"{"job_id":"j1","status":"downloading","total_size_bytes":100,"downloaded_bytes":40,"bytes_per_second":2058709.81}"#,
        )
        .unwrap();
        assert_eq!(fraction.bytes_per_second, Some(2_058_709));
        let negative =
            parse_lm_reply(br#"{"status":"downloading","bytes_per_second":-3.5}"#).unwrap();
        assert_eq!(negative.bytes_per_second, None);
        assert_eq!(
            lm_step(&running),
            Some(Step::Progress {
                done: 40,
                total: 100
            })
        );
        let done = parse_lm_reply(
            br#"{"job_id":"j1","status":"completed","total_size_bytes":100,"downloaded_bytes":100}"#,
        )
        .unwrap();
        assert_eq!(lm_step(&done), Some(Step::Success { already: false }));
        let failed = parse_lm_reply(br#"{"job_id":"j1","status":"failed"}"#).unwrap();
        assert!(matches!(lm_step(&failed), Some(Step::Fail(_))));
        // Paused keeps the figures; an unknown status or no total says nothing.
        let paused =
            parse_lm_reply(br#"{"status":"paused","total_size_bytes":100,"downloaded_bytes":10}"#)
                .unwrap();
        assert_eq!(
            lm_step(&paused),
            Some(Step::Progress {
                done: 10,
                total: 100
            })
        );
        let strange = parse_lm_reply(br#"{"status":"teleporting"}"#).unwrap();
        assert_eq!(lm_step(&strange), None);
        let unsized_ = parse_lm_reply(br#"{"status":"downloading"}"#).unwrap();
        assert_eq!(lm_step(&unsized_), None);
        assert_eq!(parse_lm_reply(b"{}"), None);
        assert_eq!(parse_lm_reply(b"nope"), None);
    }

    #[test]
    fn a_job_id_stays_a_plain_word() {
        assert!(valid_job_id("job_493c7c9ded"));
        assert!(!valid_job_id(""));
        assert!(!valid_job_id("../../x"));
        assert!(!valid_job_id("a?b"));
        assert!(!valid_job_id("a/b"));
        let reply = parse_lm_reply(br#"{"job_id":"../x","status":"downloading"}"#).unwrap();
        assert_eq!(reply.job_id, None);
    }

    #[test]
    fn progress_events_are_batched_and_phases_go_out_at_once() {
        let start = t0();
        let mut tracker = Tracker::new(1, LocalServer::Ollama, "a/b", "Q4_K_M");
        let at = |ms| start + Duration::from_millis(ms);
        // The first progress goes out (the phase changed), the next ones wait.
        let first = tracker
            .step(
                Step::Progress {
                    done: 1,
                    total: 100,
                },
                None,
                at(0),
            )
            .unwrap();
        assert_eq!(first.phase, "downloading");
        assert!(tracker
            .step(
                Step::Progress {
                    done: 2,
                    total: 100
                },
                None,
                at(100)
            )
            .is_none());
        assert!(tracker
            .step(
                Step::Progress {
                    done: 3,
                    total: 100
                },
                None,
                at(260)
            )
            .is_some());
        // A change of phase and the end are never held back.
        assert_eq!(
            tracker.step(Step::Finishing, None, at(261)).unwrap().phase,
            "finishing"
        );
        let done = tracker
            .step(Step::Success { already: false }, None, at(262))
            .unwrap();
        assert_eq!(done.phase, "done");
        // Nothing after the end.
        assert!(tracker.step(Step::Finishing, None, at(900)).is_none());
        assert_eq!(tracker.view().phase, "done");
    }

    #[test]
    fn speed_and_remaining_time_follow_the_progress() {
        let start = t0();
        let mut tracker = Tracker::new(1, LocalServer::Ollama, "a/b", "Q4_K_M");
        let at = |ms| start + Duration::from_millis(ms);
        tracker.step(
            Step::Progress {
                done: 0,
                total: 10_000,
            },
            None,
            at(0),
        );
        let view = tracker
            .step(
                Step::Progress {
                    done: 2_000,
                    total: 10_000,
                },
                None,
                at(2_000),
            )
            .unwrap();
        assert_eq!(view.bytes_per_second, Some(1_000));
        assert_eq!(view.eta_seconds, Some(8));
        // A speed the program reports wins over the measured one.
        let view = tracker
            .step(
                Step::Progress {
                    done: 3_000,
                    total: 10_000,
                },
                Some(500),
                at(3_000),
            )
            .unwrap();
        assert_eq!(view.bytes_per_second, Some(500));
        assert_eq!(view.eta_seconds, Some(14));
    }

    #[test]
    fn no_speed_before_a_second_has_passed() {
        let start = t0();
        let mut tracker = Tracker::new(1, LocalServer::Ollama, "a/b", "Q4_K_M");
        let view = tracker
            .step(
                Step::Progress {
                    done: 10,
                    total: 100,
                },
                None,
                start,
            )
            .unwrap();
        assert_eq!(view.eta_seconds, None);
        assert_eq!(view.bytes_per_second, None);
    }

    #[test]
    fn a_falling_sum_restarts_the_speed() {
        let mut speed = Speed::default();
        let start = t0();
        speed.push(start, 5_000);
        assert!(speed.push(start + Duration::from_secs(2), 9_000).is_some());
        // A new layer began: the sum fell.
        assert_eq!(speed.push(start + Duration::from_secs(3), 100), None);
    }

    #[test]
    fn views_serialize_for_the_window() {
        let mut tracker = Tracker::new(7, LocalServer::Lmstudio, "a/b", "Q8_0");
        let value = serde_json::to_value(tracker.view()).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "job": 7, "server": "lmstudio", "repo": "a/b", "quant": "Q8_0",
                "phase": "starting", "done": 0, "total": 0
            })
        );
        tracker.step(Step::Fail(HubError::DiskFull), None, t0());
        let value = serde_json::to_value(tracker.view()).unwrap();
        assert_eq!(value["phase"], "failed");
        assert_eq!(value["error"], serde_json::json!({ "code": "diskFull" }));
        let mut already = Tracker::new(8, LocalServer::Ollama, "a/b", "Q8_0");
        already.step(Step::Success { already: true }, None, t0());
        assert_eq!(
            serde_json::to_value(already.view()).unwrap()["already"],
            true
        );
    }

    #[test]
    fn the_registry_joins_the_same_target_and_limits_the_rest() {
        let installs = Installs::default();
        let (first, new) = installs
            .begin(LocalServer::Ollama, "a/b", "Q4_K_M")
            .unwrap();
        assert!(new);
        // The same target while it runs is the same job.
        assert_eq!(
            installs
                .begin(LocalServer::Ollama, "a/b", "Q4_K_M")
                .unwrap(),
            (first, false)
        );
        // The same repo in the other program is a job of its own.
        assert!(
            installs
                .begin(LocalServer::Lmstudio, "a/b", "Q4_K_M")
                .unwrap()
                .1
        );
        assert!(
            installs
                .begin(LocalServer::Ollama, "a/b", "Q8_0")
                .unwrap()
                .1
        );
        assert_eq!(
            installs
                .begin(LocalServer::Ollama, "a/c", "Q8_0")
                .unwrap_err(),
            HubError::Busy
        );
        // A finished one frees its place and may be started again.
        installs.step(first, Step::Success { already: false }, None);
        let (again, new) = installs
            .begin(LocalServer::Ollama, "a/b", "Q4_K_M")
            .unwrap();
        assert!(new && again != first);
        assert_eq!(installs.view(first).unwrap().phase, "done");
        assert_eq!(installs.views().len(), 4);
    }

    #[test]
    fn finished_jobs_are_dropped_first_when_the_list_is_full() {
        let installs = Installs::default();
        for at in 0..30 {
            let (job, _) = installs
                .begin(LocalServer::Ollama, "a/b", &format!("Q{at}"))
                .unwrap();
            installs.step(job, Step::Success { already: false }, None);
        }
        assert_eq!(installs.views().len(), MAX_KEPT);
        assert!(installs.view(1).is_none());
    }

    /// A server of the test's own: answers each connection with the next reply and reports the
    /// requests it got (lower case). Returns its address.
    fn serve(replies: &'static [&'static [u8]]) -> (String, std::sync::mpsc::Receiver<String>) {
        use std::io::{Read as _, Write as _};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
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
        (base, rx)
    }

    const DENIED: &[u8] =
        b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
    const FORBIDDEN: &[u8] =
        b"HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
    const GONE_OK: &[u8] = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
    const PULLED: &[u8] = b"HTTP/1.1 200 OK\r\nContent-Length: 20\r\nConnection: close\r\n\r\n{\"status\":\"success\"}\n";
    const MODEL: &str = "hf.co/owner/model:Q4_K_M";

    #[test]
    fn a_server_behind_a_key_gets_the_key_only_after_a_refusal() {
        // Without a refusal the key never leaves.
        let (base, asked) = serve(&[GONE_OK]);
        tauri::async_runtime::block_on(delete_ollama(&base, MODEL, Some("MARKER-key"))).unwrap();
        let request = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(request.starts_with("delete /api/delete"), "{request}");
        assert!(!request.contains("authorization") && !request.contains("marker"));
        assert!(asked.recv_timeout(Duration::from_millis(200)).is_err());
        // A 401 or a 403 repeats the request with the bearer key.
        for refusal in [DENIED, FORBIDDEN] {
            let replies: &'static [&'static [u8]] = Box::leak(Box::new([refusal, GONE_OK]));
            let (base, asked) = serve(replies);
            tauri::async_runtime::block_on(delete_ollama(&base, MODEL, Some("MARKER-key")))
                .unwrap();
            let plain = asked.recv_timeout(Duration::from_secs(5)).unwrap();
            let keyed = asked.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(!plain.contains("authorization") && !plain.contains("marker"));
            assert!(
                keyed.contains("authorization: bearer marker-key"),
                "{keyed}"
            );
            // The body went with the second request too.
            assert!(
                keyed.contains(MODEL.to_ascii_lowercase().as_str()),
                "{keyed}"
            );
        }
    }

    #[test]
    fn a_refusal_that_stays_is_the_key_refused_not_too_old_or_denied() {
        // A key that is refused as well.
        let (base, asked) = serve(&[DENIED, DENIED]);
        let result = tauri::async_runtime::block_on(delete_ollama(&base, MODEL, Some("MARKER")));
        assert_eq!(result, Err(HubError::KeyRefused));
        assert_eq!(
            [asked.recv().unwrap(), asked.recv().unwrap()].len(),
            2,
            "one plain request and one with the key"
        );
        // No key to send (none stored, or bound to another address): one request, no key.
        let (base, asked) = serve(&[FORBIDDEN]);
        let result = tauri::async_runtime::block_on(delete_ollama(&base, MODEL, None));
        assert_eq!(result, Err(HubError::KeyRefused));
        let request = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(!request.contains("authorization"));
        assert!(asked.recv_timeout(Duration::from_millis(200)).is_err());
        // The download of both programs reports it as the final step.
        let (base, _) = serve(&[DENIED]);
        let mut seen = Vec::new();
        tauri::async_runtime::block_on(run_ollama(&base, MODEL, None, &mut |step, _| {
            seen.push(step);
        }));
        assert_eq!(seen, [Step::Fail(HubError::KeyRefused)]);
        let (base, _) = serve(&[DENIED]);
        let mut seen = Vec::new();
        tauri::async_runtime::block_on(run_lmstudio(
            &base,
            "owner/model",
            "Q4_K_M",
            None,
            &mut |step, _| seen.push(step),
        ));
        assert_eq!(seen, [Step::Fail(HubError::KeyRefused)]);
    }

    #[test]
    fn a_pull_behind_a_key_succeeds_with_the_bound_key() {
        let (base, asked) = serve(&[DENIED, PULLED]);
        let mut seen = Vec::new();
        tauri::async_runtime::block_on(run_ollama(
            &base,
            MODEL,
            Some("MARKER-key"),
            &mut |step, _| seen.push(step),
        ));
        assert!(
            matches!(seen.last(), Some(Step::Success { .. })),
            "{seen:?}"
        );
        let plain = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        let keyed = asked.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(plain.starts_with("post /api/pull") && !plain.contains("authorization"));
        assert!(
            keyed.contains("authorization: bearer marker-key"),
            "{keyed}"
        );
    }
}
