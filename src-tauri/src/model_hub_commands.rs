//! Commands of the "Add model" dialog (wiki page `model-install`): searching Hugging Face,
//! the variants of a repo, installing one in Ollama, LM Studio or Magnitude, removing one from
//! Ollama or Magnitude.
//!
//! Main window only. The commands check the window and the input, then hand over to
//! [`crate::hf_hub`] (search, variants), [`crate::model_install`] (the installation) and
//! [`crate::magnitude_cli`] (everything Magnitude, which judges and downloads through its own
//! command line tool); the logic lives there. Every check that decides what reaches a server is made here again on the
//! trusted side, whatever the window sent: the repo and quantization allowlists, whether the repo
//! is gated, whether the quantization exists in it, whether the server is this computer's own.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{Emitter, Manager};

use crate::hf_hub::{self, HfClient, HfPage, HfVariants, HubError};
use crate::local_address::LocalAddressBook;
use crate::local_llm::{LocalLlmMonitor, LocalLlmState};
use crate::magnitude_cli::{self, Cli, Inspections, Timing, Tool};
use crate::model_install::{self, InstallView, Installs, Step};
use crate::start_model::LocalServer;

/// The Hugging Face client with its cache and the list of installations, as one managed state.
#[derive(Default)]
pub struct ModelHub {
    client: Arc<HfClient>,
    installs: Arc<Installs>,
    /// The tasks of Ollama's pulls: ending one closes the connection, which ends the download.
    pulls: Mutex<HashMap<u64, tauri::async_runtime::JoinHandle<()>>>,
    /// The "Cancel" switch of each Magnitude download.
    stops: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    inspections: Arc<Inspections>,
}

fn check_main(window: &tauri::Window) -> Result<(), HubError> {
    crate::main_store::check_main(window.label()).map_err(|_| HubError::WrongWindow)
}

/// The programs that can download a model by themselves.
fn installable(server: LocalServer) -> bool {
    matches!(
        server,
        LocalServer::Ollama | LocalServer::Lmstudio | LocalServer::Magnitude
    )
}

/// Magnitude's tool, for a server of this computer that runs: everything done with it is checked
/// here.
fn magnitude(app: &tauri::AppHandle) -> Result<Arc<dyn Cli>, HubError> {
    let addresses = app.state::<Arc<LocalAddressBook>>().current();
    // The tool talks to the service of this computer, whatever the address says.
    if addresses.is_custom(LocalServer::Magnitude) {
        return Err(HubError::Remote);
    }
    if !running(
        &app.state::<LocalLlmMonitor>().current(),
        LocalServer::Magnitude,
    ) {
        return Err(HubError::ServerGone);
    }
    let tool = Tool::installed().ok_or(HubError::Invalid)?;
    Ok(Arc::new(tool))
}

/// Runs blocking work off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, HubError> + Send + 'static,
) -> Result<T, HubError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| HubError::BadAnswer)?
}

fn running(state: &LocalLlmState, server: LocalServer) -> bool {
    match server {
        LocalServer::Ollama => state.ollama.running,
        LocalServer::Lmstudio => state.lmstudio.running,
        LocalServer::Llamaapp => state.llamaapp.running,
        LocalServer::Strata => state.strata.running,
        LocalServer::Unsloth => state.unsloth.running,
        LocalServer::Magnitude => state.magnitude.running,
    }
}

/// One page of the search: `query` filters by name, none gives the most downloaded; `cursor` is
/// the `next` of the page before. For Magnitude its own search answers, which leaves out what it
/// cannot run.
#[tauri::command]
pub async fn hf_search(
    window: tauri::Window,
    app: tauri::AppHandle,
    hub: tauri::State<'_, ModelHub>,
    server: LocalServer,
    query: Option<String>,
    cursor: Option<String>,
) -> Result<HfPage, HubError> {
    check_main(&window)?;
    if !installable(server) {
        return Err(HubError::Invalid);
    }
    if server == LocalServer::Magnitude {
        let cli = magnitude(&app)?;
        return blocking(move || {
            magnitude_cli::search(cli.as_ref(), query.as_deref(), cursor.as_deref())
        })
        .await;
    }
    let client = Arc::clone(&hub.client);
    tauri::async_runtime::spawn_blocking(move || client.search(query.as_deref(), cursor.as_deref()))
        .await
        .map_err(|_| HubError::BadAnswer)?
}

/// What `server` can take; see [`hf_hub::Offer`].
fn offer_of(server: LocalServer) -> hf_hub::Offer {
    if server == LocalServer::Lmstudio {
        hf_hub::Offer::LMSTUDIO
    } else {
        hf_hub::Offer::OLLAMA
    }
}

/// The variants of one repo with the traffic light of this computer, for the program that will
/// install them.
#[tauri::command]
pub async fn hf_variants(
    window: tauri::Window,
    app: tauri::AppHandle,
    hub: tauri::State<'_, ModelHub>,
    server: LocalServer,
    repo: String,
) -> Result<HfVariants, HubError> {
    check_main(&window)?;
    if !installable(server) {
        return Err(HubError::Invalid);
    }
    if server == LocalServer::Magnitude {
        let cli = magnitude(&app)?;
        let inspections = Arc::clone(&hub.inspections);
        return blocking(move || {
            inspections
                .get(cli.as_ref(), &repo, crate::hardware::detect())
                .map(|found| found.variants)
        })
        .await;
    }
    let client = Arc::clone(&hub.client);
    let offer = offer_of(server);
    tauri::async_runtime::spawn_blocking(move || {
        client.variants(&repo, crate::hardware::detect(), offer)
    })
    .await
    .map_err(|_| HubError::BadAnswer)?
}

/// The installations that run or finished lately, for a dialog that opens meanwhile.
#[tauri::command]
pub fn model_install_jobs(
    window: tauri::Window,
    hub: tauri::State<'_, ModelHub>,
) -> Result<Vec<InstallView>, HubError> {
    check_main(&window)?;
    Ok(hub.installs.views())
}

/// Asks Ollama, LM Studio or Magnitude to install `repo` in the variant `quant`; answers at once with the
/// first view, the progress follows as `model-install-progress` events.
#[tauri::command]
pub async fn model_install_start(
    window: tauri::Window,
    app: tauri::AppHandle,
    hub: tauri::State<'_, ModelHub>,
    server: LocalServer,
    repo: String,
    quant: String,
) -> Result<InstallView, HubError> {
    check_main(&window)?;
    if server == LocalServer::Magnitude {
        return start_magnitude(app, &hub, repo, quant).await;
    }
    if !installable(server) || !hf_hub::valid_repo(&repo) || !hf_hub::valid_quant(&quant) {
        return Err(HubError::Invalid);
    }
    let (base, key) = {
        let addresses = app.state::<Arc<LocalAddressBook>>().current();
        // The model would land on another computer, and the light judges this one.
        if addresses.is_custom(server) {
            return Err(HubError::Remote);
        }
        let base = addresses.base(server).to_owned();
        let key = server_key(&app, server, &addresses, &base);
        (base, key)
    };
    if !running(&app.state::<LocalLlmMonitor>().current(), server) {
        return Err(HubError::ServerGone);
    }
    let client = Arc::clone(&hub.client);
    let installs = Arc::clone(&hub.installs);
    let registry = Arc::clone(&installs);
    let offer = offer_of(server);
    let (job, new, repo, quant) = tauri::async_runtime::spawn_blocking(move || {
        // The variants are cached from the dialog; this makes sure the repo is open and the
        // variant exists, whatever the window sent.
        // The offer applies here too: a sharded variant is not installable in Ollama even if
        // the window asks for it.
        let found = client.variants(&repo, crate::hardware::detect(), offer)?;
        if found.gated {
            return Err(HubError::Gated);
        }
        if !found.variants.iter().any(|variant| variant.quant == quant) {
            return Err(HubError::NotFound);
        }
        let (job, new) = registry.begin(server, &repo, &quant)?;
        Ok((job, new, repo, quant))
    })
    .await
    .map_err(|_| HubError::BadAnswer)??;
    let first = installs.view(job).ok_or(HubError::BadAnswer)?;
    if new {
        let work = Work::Http {
            server,
            base,
            key,
            repo,
            quant,
        };
        let task = tauri::async_runtime::spawn(run(app, installs, job, work));
        if server == LocalServer::Ollama {
            let mut pulls = crate::lock(&hub.pulls);
            pulls.retain(|_, handle| !handle.inner().is_finished());
            pulls.insert(job, task);
        }
    }
    Ok(first)
}

/// The Magnitude half of [`model_install_start`]. `variant` is the name from Magnitude's own
/// list, which is asked again here; the model id that reaches the tool is its answer, never the
/// window's text.
async fn start_magnitude(
    app: tauri::AppHandle,
    hub: &ModelHub,
    repo: String,
    variant: String,
) -> Result<InstallView, HubError> {
    if !hf_hub::valid_repo(&repo) || !magnitude_cli::valid_label(&variant) {
        return Err(HubError::Invalid);
    }
    let cli = magnitude(&app)?;
    let installs = Arc::clone(&hub.installs);
    let inspections = Arc::clone(&hub.inspections);
    let registry = Arc::clone(&installs);
    let asking = Arc::clone(&cli);
    let (job, new, id) = blocking(move || {
        let found = inspections.get(asking.as_ref(), &repo, crate::hardware::detect())?;
        let id = found.id_of(&variant).ok_or(HubError::NotFound)?.to_owned();
        let (job, new) = registry.begin(LocalServer::Magnitude, &repo, &variant)?;
        Ok((job, new, id))
    })
    .await?;
    let first = installs.view(job).ok_or(HubError::BadAnswer)?;
    if new {
        let stop = Arc::new(AtomicBool::new(false));
        {
            let mut stops = crate::lock(&hub.stops);
            stops.retain(|_, stop| Arc::strong_count(stop) > 1);
            stops.insert(job, Arc::clone(&stop));
        }
        tauri::async_runtime::spawn(run(app, installs, job, Work::Magnitude { cli, id, stop }));
    }
    Ok(first)
}

/// The server's key for requests to `base`: only the stored one that is bound to exactly that
/// address ([`crate::local_keys::LocalKeys::for_address`]); it is sent after a 401 or 403 only.
/// None for a service that refused the key before ([`LocalAddressBook::key_refused`], the same
/// note the probe keeps): a refresh does not clear it, a new key or address does.
fn server_key(
    app: &tauri::AppHandle,
    server: LocalServer,
    addresses: &crate::local_address::LocalAddresses,
    base: &str,
) -> Option<zeroize::Zeroizing<String>> {
    if app
        .state::<Arc<LocalAddressBook>>()
        .key_refused(server, base)
    {
        return None;
    }
    app.try_state::<Arc<crate::local_keys::LocalKeys>>()
        .and_then(|keys| keys.for_address(server, addresses, base))
}

/// Notes that the server at `base` refused the key it was sent, so nothing sends it there again.
fn note_refused(app: &tauri::AppHandle, server: LocalServer, base: &str) {
    app.state::<Arc<LocalAddressBook>>()
        .note_key_refused(server, base);
}

/// Ends the job as failed when its task unwinds from a panic.
struct PanicNet {
    app: tauri::AppHandle,
    installs: Arc<Installs>,
    job: u64,
}

impl Drop for PanicNet {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            return;
        }
        if let Some(view) = self
            .installs
            .step(self.job, Step::Fail(HubError::BadAnswer), None)
        {
            let _ = self
                .app
                .emit_to(crate::panel_window::MAIN_LABEL, model_install::EVENT, &view);
        }
    }
}

/// What [`run`] has to do.
enum Work {
    Http {
        server: LocalServer,
        base: String,
        key: Option<zeroize::Zeroizing<String>>,
        repo: String,
        quant: String,
    },
    Magnitude {
        cli: Arc<dyn Cli>,
        id: String,
        stop: Arc<AtomicBool>,
    },
}

/// Runs one installation to its end, sends the progress, then asks the servers what they hold so
/// the new model shows in the menu at once.
async fn run(app: tauri::AppHandle, installs: Arc<Installs>, job: u64, work: Work) {
    // A panic in a runner must not leave the job "running" and its slot taken.
    let _net = PanicNet {
        app: app.clone(),
        installs: Arc::clone(&installs),
        job,
    };
    let mut report = {
        let app = app.clone();
        let installs = Arc::clone(&installs);
        move |step: Step, speed: Option<u64>| {
            if let Some(view) = installs.step(job, step, speed) {
                let _ = app.emit_to(crate::panel_window::MAIN_LABEL, model_install::EVENT, &view);
            }
        }
    };
    match work {
        Work::Magnitude { cli, id, stop } => {
            magnitude_cli::run_install(cli, &id, &stop, Timing::default(), &mut report).await;
        }
        Work::Http {
            server,
            base,
            key,
            repo,
            quant,
        } => {
            let secret = key.as_deref().map(String::as_str);
            if server == LocalServer::Lmstudio {
                model_install::run_lmstudio(&base, &repo, &quant, secret, &mut report).await;
            } else {
                let model = model_install::ollama_name(&repo, &quant);
                model_install::run_ollama(&base, &model, secret, &mut report).await;
            }
            if key.is_some()
                && installs
                    .view(job)
                    .is_some_and(|view| view.error == Some(HubError::KeyRefused))
            {
                note_refused(&app, server, &base);
            }
        }
    }
    // A runner always ends with a final step; this is the net under it.
    if installs
        .view(job)
        .is_some_and(|view| view.phase != "done" && view.phase != "failed")
    {
        report(Step::Fail(HubError::ServerGone), None);
    }
    refresh_servers(&app).await;
    // LM Studio lists a finished download a moment later.
    tokio::time::sleep(Duration::from_secs(3)).await;
    refresh_servers(&app).await;
}

/// Probes the servers at once; a change goes out as `local-llm-changed`.
async fn refresh_servers(app: &tauri::AppHandle) {
    let app = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let (state, changed) = app.state::<LocalLlmMonitor>().refresh();
        if changed {
            let _ = app.emit_to(
                crate::panel_window::MAIN_LABEL,
                crate::local_llm::EVENT,
                &state,
            );
        }
    })
    .await;
}

/// Removes a model: from Ollama one it installed from Hugging Face (`hf.co/...`), from Magnitude
/// one Magnitude downloaded itself. Only a name the server lists itself is accepted.
#[tauri::command]
pub async fn model_install_remove(
    window: tauri::Window,
    app: tauri::AppHandle,
    server: LocalServer,
    model: String,
) -> Result<(), HubError> {
    check_main(&window)?;
    if server == LocalServer::Magnitude {
        let cli = magnitude(&app)?;
        let state = app.state::<LocalLlmMonitor>().current();
        if !state
            .magnitude
            .models
            .iter()
            .any(|listed| listed.id == model)
        {
            return Err(HubError::NotFound);
        }
        blocking(move || magnitude_cli::remove(cli.as_ref(), &magnitude_cli::stores(), &model))
            .await?;
        refresh_servers(&app).await;
        return Ok(());
    }
    if server != LocalServer::Ollama || !model_install::removable(&model) {
        return Err(HubError::Invalid);
    }
    let (base, key) = {
        let addresses = app.state::<Arc<LocalAddressBook>>().current();
        if addresses.is_custom(LocalServer::Ollama) {
            return Err(HubError::Remote);
        }
        let base = addresses.base(LocalServer::Ollama).to_owned();
        let key = server_key(&app, LocalServer::Ollama, &addresses, &base);
        (base, key)
    };
    let state = app.state::<LocalLlmMonitor>().current();
    if !state.ollama.running {
        return Err(HubError::ServerGone);
    }
    if !state.ollama.models.iter().any(|listed| listed.id == model) {
        return Err(HubError::NotFound);
    }
    let removed =
        model_install::delete_ollama(&base, &model, key.as_deref().map(String::as_str)).await;
    if key.is_some() && removed == Err(HubError::KeyRefused) {
        note_refused(&app, LocalServer::Ollama, &base);
    }
    removed?;
    refresh_servers(&app).await;
    Ok(())
}

/// Cancels an installation: in Ollama by closing its connection (measured: the download stops and
/// what was loaded stays for the next try), in Magnitude by asking it (measured: what was loaded
/// is dropped; the job ends once Magnitude confirmed). LM Studio has no way to cancel.
#[tauri::command]
pub fn model_install_cancel(
    window: tauri::Window,
    app: tauri::AppHandle,
    hub: tauri::State<'_, ModelHub>,
    job: u64,
) -> Result<(), HubError> {
    check_main(&window)?;
    if let Some(stop) = crate::lock(&hub.stops).get(&job) {
        stop.store(true, Ordering::Relaxed);
        return Ok(());
    }
    let handle = crate::lock(&hub.pulls)
        .remove(&job)
        .ok_or(HubError::Invalid)?;
    handle.abort();
    if let Some(view) = hub
        .installs
        .step(job, Step::Fail(HubError::Cancelled), None)
    {
        let _ = app.emit_to(crate::panel_window::MAIN_LABEL, model_install::EVENT, &view);
    }
    Ok(())
}
