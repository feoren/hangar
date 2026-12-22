//! Commands of the "Add model" dialog (wiki page `model-install`): searching Hugging Face,
//! the variants of a repo, installing one in Ollama or LM Studio, removing one from Ollama.
//!
//! Main window only. The commands check the window and the input, then hand over to
//! [`crate::hf_hub`] (search, variants) and [`crate::model_install`] (the installation); the
//! logic lives there. Every check that decides what reaches a server is made here again on the
//! trusted side, whatever the window sent: the repo and quantization allowlists, whether the repo
//! is gated, whether the quantization exists in it, whether the server is this computer's own.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{Emitter, Manager};

use crate::hf_hub::{self, HfClient, HfPage, HfVariants, HubError};
use crate::local_address::LocalAddressBook;
use crate::local_llm::{LocalLlmMonitor, LocalLlmState};
use crate::model_install::{self, InstallView, Installs, Step};
use crate::start_model::LocalServer;

/// The Hugging Face client with its cache and the list of installations, as one managed state.
#[derive(Default)]
pub struct ModelHub {
    client: Arc<HfClient>,
    installs: Arc<Installs>,
    /// The tasks of Ollama's pulls: ending one closes the connection, which ends the download.
    pulls: Mutex<HashMap<u64, tauri::async_runtime::JoinHandle<()>>>,
}

fn check_main(window: &tauri::Window) -> Result<(), HubError> {
    crate::main_store::check_main(window.label()).map_err(|_| HubError::WrongWindow)
}

/// The programs that can download a model by themselves.
fn installable(server: LocalServer) -> bool {
    matches!(server, LocalServer::Ollama | LocalServer::Lmstudio)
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
/// the `next` of the page before.
#[tauri::command]
pub async fn hf_search(
    window: tauri::Window,
    hub: tauri::State<'_, ModelHub>,
    query: Option<String>,
    cursor: Option<String>,
) -> Result<HfPage, HubError> {
    check_main(&window)?;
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
    hub: tauri::State<'_, ModelHub>,
    server: LocalServer,
    repo: String,
) -> Result<HfVariants, HubError> {
    check_main(&window)?;
    if !installable(server) {
        return Err(HubError::Invalid);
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

/// Asks Ollama or LM Studio to install `repo` in the variant `quant`; answers at once with the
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
        let task =
            tauri::async_runtime::spawn(run(app, installs, job, server, (base, key), repo, quant));
        if server == LocalServer::Ollama {
            let mut pulls = crate::lock(&hub.pulls);
            pulls.retain(|_, handle| !handle.inner().is_finished());
            pulls.insert(job, task);
        }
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

/// Runs one installation to its end, sends the progress, then asks the servers what they hold so
/// the new model shows in the menu at once.
async fn run(
    app: tauri::AppHandle,
    installs: Arc<Installs>,
    job: u64,
    server: LocalServer,
    (base, key): (String, Option<zeroize::Zeroizing<String>>),
    repo: String,
    quant: String,
) {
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
    match server {
        LocalServer::Lmstudio => {
            model_install::run_lmstudio(
                &base,
                &repo,
                &quant,
                key.as_deref().map(String::as_str),
                &mut report,
            )
            .await;
        }
        _ => {
            let model = model_install::ollama_name(&repo, &quant);
            model_install::run_ollama(
                &base,
                &model,
                key.as_deref().map(String::as_str),
                &mut report,
            )
            .await;
        }
    }
    if key.is_some()
        && installs
            .view(job)
            .is_some_and(|view| view.error == Some(HubError::KeyRefused))
    {
        note_refused(&app, server, &base);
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

/// Removes a model that was installed from Hugging Face (`hf.co/...`) from Ollama. Only a name
/// Ollama lists itself is accepted.
#[tauri::command]
pub async fn model_install_remove(
    window: tauri::Window,
    app: tauri::AppHandle,
    model: String,
) -> Result<(), HubError> {
    check_main(&window)?;
    if !model_install::removable(&model) {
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

/// Cancels an installation in Ollama by closing its connection (measured: the download stops and
/// what was loaded stays for the next try). LM Studio has no way to cancel.
#[tauri::command]
pub fn model_install_cancel(
    window: tauri::Window,
    app: tauri::AppHandle,
    hub: tauri::State<'_, ModelHub>,
    job: u64,
) -> Result<(), HubError> {
    check_main(&window)?;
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
