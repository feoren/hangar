//! Thin Tauri commands. They only forward to the [`SessionManager`].

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use crate::kimi_hook::{EntryProblem, EntryView};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{Emitter as _, Manager as _, State};

use crate::account::{AccountError, AccountPage, AccountView, Project};
use crate::account_service::AccountService;
use crate::agent_catalog::ProfileView;
use crate::agent_defs::{self, AgentDef, DefError, Library};
use crate::agent_figures::{FigureError, FigureInput, FigureStore, FigureView};
use crate::agent_models::{DefProgram, ModelChoice};
use crate::agent_provision;
use crate::app_location;
use crate::arena::{self, ArenaError};
use crate::brain::{self, BrainError, BrainGraph};
use crate::bundled_agents;
use crate::claims::ClaimsSnapshot;
use crate::claims_service::ClaimsService;
use crate::clipboard_image;
use crate::closed_scrollback::{self, ClosedScrollback, ClosedScrollbackError};
use crate::codex_agents;
use crate::daily_review::{self, DailyReview, ReviewError};
use crate::desktop;
use crate::dictation::model::ModelId;
use crate::dictation::whisper::Language;
use crate::dictation::{self, DictationError, DictationService, DictationStatus, DictationText};
use crate::exit_marker::{ExitMarker, LastExit};
use crate::export::{self, ExportError, Format};
use crate::family::{FamilyApp, FamilyError};
use crate::file_tree::{self, FileTree, FileTreeError, FolderListing, PathIndex};
use crate::file_viewer::{
    self, Claim, FileContent, FileStamp, FileViewerError, HeadDiff, Target, Viewers,
};
use crate::gate::{Answer, GateSnapshot};
use crate::gate_rules::GateRule;
use crate::gate_service::{GateService, GuardInfo};
use crate::git::{self, Git, GitDiff, GitError};
use crate::git_actions::{self, ActionError, CommitOutcome};
use crate::git_activity::{self, ActivityError, GitActivity};
use crate::git_history::{self, GitCommitDiff, GitLog};
use crate::git_snapshots::{
    self, Neighbours, RestoreOutcome, SnapshotEnv, SnapshotError, SnapshotList, Snapshots,
    TakeOutcome,
};
use crate::gpu::GpuMonitor;
use crate::hangar_drive::{self, DriveError, DriveStatus};
use crate::hangar_note::{self, HangarNoteError};
use crate::hangar_note_routing::{self, RouteError, Routed};
use crate::icon::{self, IconCache};
use crate::install_source::{self, SystemProbe};
use crate::instructions::{self, StartPrompt};
use crate::link_memory;
use crate::link_service::{
    GroupView, HistoryView, LinkRequest, LinkService, LinkServiceError, LinkSnapshot, MemberFacts,
    MemberName,
};
use crate::links::GroupId;
use crate::main_store::{
    self, ClosedSession, MainPrefs, MainStore, MainStoreError, ProtectedSettings, QueuedMessages,
    SecuritySwitches, SubAgentSettings, WorkspaceTemplate,
};
use crate::manager::{
    EventSink, ManagerError, SessionEvent, SessionManager, StartRequest, TermSize,
};
use crate::note_sends::{self, NoteSend, NoteSendError, NoteSends};
use crate::notes::{
    FolderInfo, NoteDelete, NoteFolder, NoteInfo, NoteRename, NoteText, NoteWrite, NotesError,
    NotesStore, SearchHit, TrashInfo,
};
use crate::notices;
use crate::notify::{self, Notifier};
use crate::panel_window::{self, PanelMessage, PanelScope, PanelWindowError};
use crate::partner_service::{
    self, PartnerInbox, PartnerServiceError, PartnerTargets, WaitingView,
};
use crate::partners::PartnerBook;
use crate::paste_image::{self, PasteGate, PasteImageError, PasteOutcome};
use crate::path_links::{self, Opened, PathKind, PathLinkError};
use crate::persist::{PersistError, Store, Workspace};
use crate::profile::{self, ProfileProblem};
use crate::profile_edit::{self, EditError, ProfileInput};
use crate::project_notes::{self, ProjectNotes, ProjectNotesError, SharedStatus};
use crate::project_setup;
use crate::push::{self, PushError, PushEvent, PushInput, PushService, PushView};
use crate::report::{self, ReportError};
use crate::resource_limits::{LimitsError, LimitsService, LimitsView, ResourceLimits};
use crate::resources::{ResourceMonitor, SessionResources};
use crate::secrets::{self, SecretError, SecretStatus};
use crate::server_check::ServerCheck;
use crate::session::{SessionId, SessionInfo, SessionKind, SessionMode, Status};
use crate::subagents::{self, SubAgentError, SubAgentEvent, Watchers};
use crate::system_usage::{SystemMonitor, SystemUsage};
use crate::team::{PendingConfirmation, TeamError, TeamStatus};
use crate::team_service::TeamService;
use crate::team_share::SessionState;
use crate::telemetry::{self, SettingsInput};
use crate::telemetry_catalog::{self, Feature};
use crate::telemetry_service::TelemetryService;
use crate::tray::{self, TrayError, TrayLabels};
use crate::turn_failures::SessionFailure;
use crate::unattended;
use crate::updates::{self, UpdateCache, UpdateInfo};
use crate::version::{self, VersionCache};
use crate::work_log::{self, WorkLog, WorkLogError};
use crate::worktree::{self, Removal, Worktree, WorktreeError};
use crate::worktree_cleanup;
use crate::{skill_groups, skill_switch, skills};

/// Result of loading the profiles at startup. A broken profile file must not keep the app from
/// starting; it shows up as an error in the window instead. A successful reload
/// ([`reload_profiles`]) clears the error.
pub struct ProfileLoad {
    pub error: Mutex<Option<String>>,
    /// Config folder that holds `profiles.toml`.
    pub dir: PathBuf,
    pub path: PathBuf,
    /// Held while Settings reads, changes and writes the file, so two saves do not lose each
    /// other's change. Held together with no other lock but that of the gallery's record
    /// ([`crate::gallery_install`]), which is taken inside it, never the other way round.
    pub edit: Mutex<()>,
}

/// Cache for versions and icons, for the lifetime of the app.
#[derive(Default)]
pub struct ProbeCaches {
    versions: VersionCache,
    icons: IconCache,
}

type Manager<'a> = State<'a, SessionManager>;

fn channel_sink(channel: Channel<SessionEvent>) -> impl EventSink {
    move |event| {
        // A send error means the window is gone. Then there is nobody left to tell.
        let _ = channel.send(event);
    }
}

/// Passes every event on and writes the work log's end record when the process exits.
/// `session` is set once the start returned the id.
fn work_log_sink(
    log: WorkLog,
    session: Arc<OnceLock<SessionId>>,
    inner: impl EventSink,
) -> impl EventSink {
    move |event: SessionEvent| {
        if matches!(event, SessionEvent::Exit { .. }) {
            if let Some(id) = session.get() {
                log.ended(*id, work_log::now_ms());
            }
        }
        inner.emit(event);
    }
}

/// The work log's start record of a session that just started (ADR 0011).
fn log_started(log: &WorkLog, manager: &SessionManager, info: &SessionInfo) {
    let names = manager.profile_names();
    let program = names
        .get(&info.profile_id)
        .map_or(info.profile_id.as_str(), String::as_str);
    let now = work_log::now_ms();
    log.started(info, program, now);
    // A process that exited before its id was known reported the exit to nobody.
    let exited = manager
        .list()
        .iter()
        .any(|session| session.id == info.id && session.status == Status::Exited);
    if exited {
        log.ended(info.id, now);
    }
}

/// Signal without payload: an update session's result ([`updates::UpdateOutcome`]) waits in
/// [`UpdateResults`] for the main window's `take_update_results`.
pub const UPDATE_RESULT_EVENT: &str = "program-update-result";

/// Update results not yet taken by the main window, oldest first. Bounded: a window that never
/// asks keeps only the newest ones.
#[derive(Default)]
pub struct UpdateResults(Mutex<std::collections::VecDeque<updates::UpdateOutcome>>);

impl UpdateResults {
    /// More results than programs updated at once is no realistic number.
    const MAX: usize = 32;

    pub fn push(&self, outcome: updates::UpdateOutcome) {
        let mut queue = crate::lock(&self.0);
        if queue.len() == Self::MAX {
            queue.pop_front();
        }
        queue.push_back(outcome);
    }

    /// Every waiting result, each handed out once.
    pub fn take(&self) -> Vec<updates::UpdateOutcome> {
        crate::lock(&self.0).drain(..).collect()
    }
}

/// What an update session needs to report its result: the program, the version before the
/// update (if already known) and the session id once the start returned.
#[derive(Clone)]
struct UpdateWatch {
    profile_id: String,
    before: Option<String>,
    session: Arc<OnceLock<SessionId>>,
}

impl UpdateWatch {
    /// The remembered version only; nothing is started on the calling (main) thread.
    fn new(app: &tauri::AppHandle, profile_id: &str) -> Self {
        let before = app
            .state::<SessionManager>()
            .installed_one(profile_id)
            .and_then(|(agent, program)| {
                version::remembered(&agent, &program, &app.state::<ProbeCaches>().versions)
            })
            .flatten();
        Self {
            profile_id: profile_id.to_owned(),
            before,
            session: Arc::default(),
        }
    }
}

/// Reads the version again after an update session and emits [`UPDATE_RESULT_EVENT`]. On a
/// thread of its own: the version query may take seconds and must not hold up the session's
/// batch thread.
fn report_update(app: tauri::AppHandle, watch: UpdateWatch, code: Option<u32>) {
    let spawned = std::thread::Builder::new()
        .name("update-result".to_owned())
        .spawn(move || {
            let manager = app.state::<SessionManager>();
            let found = manager.installed_one(&watch.profile_id);
            let after = found.as_ref().and_then(|(agent, program)| {
                query_versions(&app, &[(agent.clone(), program.clone())], false)
                    .remove(agent.id())
                    .flatten()
            });
            let copies = found.map_or_else(Vec::new, |(agent, _)| {
                install_source::copies(&agent.candidates, &SystemProbe)
            });
            let running = manager.running_profiles().contains(&watch.profile_id);
            let outcome = updates::outcome(
                &watch.profile_id,
                watch.session.get().copied(),
                code,
                watch.before,
                after,
                running,
                copies,
            );
            // A signal only: listeners of other windows receive events emitted to the main one,
            // and the outcome names program paths. The main window takes it through
            // `take_update_results`.
            app.state::<UpdateResults>().push(outcome);
            let _ = app.emit_to(panel_window::MAIN_LABEL, UPDATE_RESULT_EVENT, ());
        });
    if let Err(error) = spawned {
        eprintln!("hangar: update result not checked: {error}");
    }
}

/// For update sessions: forget the remembered versions before sending `exit` to the window. The
/// frontend checks again once the session ends and should then see the new version, even if the
/// launcher script's file stamp stayed the same (npm swaps the package, not `gemini.cmd`). Then
/// the version is read once more and the result goes out as [`UPDATE_RESULT_EVENT`].
fn update_sink(
    app: tauri::AppHandle,
    channel: Channel<SessionEvent>,
    watch: UpdateWatch,
) -> impl EventSink {
    move |event| {
        let exit = match event {
            SessionEvent::Exit { code } => Some(code),
            _ => None,
        };
        if exit.is_some() {
            app.state::<ProbeCaches>().versions.clear();
        }
        let _ = channel.send(event);
        if let Some(code) = exit {
            report_update(app.clone(), watch.clone(), code);
        }
    }
}

/// Async because the PATH search runs on every call and grows with the number of entries times
/// the number of PATH folders. Synchronous commands run on the main thread and would make the
/// window stutter.
/// The first call may also wait for the WSL detection (a few hundred milliseconds), hence on a
/// blocking thread.
#[tauri::command]
pub async fn list_profiles(app: tauri::AppHandle) -> Result<Vec<ProfileView>, String> {
    let error = crate::lock(&app.state::<ProfileLoad>().error).clone();
    if let Some(error) = error {
        return Err(error);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<SessionManager>();
        manager.ensure_wsl();
        manager.profiles()
    })
    .await
    .map_err(|error| error.to_string())
}

/// Rereads profiles.toml and returns the new list like [`list_profiles`]. Running sessions
/// stay untouched; on an error the previous state remains in effect, and the error names
/// the location in the file ([`ProfileProblem`]).
#[tauri::command]
pub async fn reload_profiles(app: tauri::AppHandle) -> Result<Vec<ProfileView>, ProfileProblem> {
    tauri::async_runtime::spawn_blocking(move || {
        let load = app.state::<ProfileLoad>();
        let profiles = profile::reload(&load.dir)?;
        let manager = app.state::<SessionManager>();
        manager.set_profiles(profiles);
        // Detected again per reload: a distribution installed meanwhile shows up.
        manager.refresh_wsl();
        *crate::lock(&load.error) = None;
        Ok(manager.profiles())
    })
    .await
    .map_err(|error| ProfileProblem {
        message: error.to_string(),
        line: None,
        column: None,
    })?
}

/// Reads, changes and writes profiles.toml under the edit lock, then loads the file again like
/// [`reload_profiles`]: reading the file afterwards (instead of using the edited list) keeps the
/// app on the newest state even when two edits finish in a different order than they started.
fn edit_profiles(
    app: &tauri::AppHandle,
    change: impl FnOnce(&str) -> Result<profile_edit::Edited, EditError>,
) -> Result<profile_edit::Edited, EditError> {
    let load = app.state::<ProfileLoad>();
    let edited = {
        let _edit = crate::lock(&load.edit);
        profile_edit::edit_file(&load.dir, change)?
    };
    load_edited(app, &load)?;
    Ok(edited)
}

/// Loads profiles.toml again after an edit, once the edit lock is free.
fn load_edited(app: &tauri::AppHandle, load: &ProfileLoad) -> Result<(), profile::ProfileError> {
    let profiles = profile::load_or_init(&load.dir)?;
    app.state::<SessionManager>().set_profiles(profiles);
    *crate::lock(&load.error) = None;
    Ok(())
}

/// Adds the profile of a gallery entry (ADR 0049) to profiles.toml as a new one, under the same
/// edit lock as Settings, and answers the id it got (a taken id gets a number). Never replaces;
/// the note in `record_dir` comes first ([`crate::gallery_install::add_profile`]).
pub(crate) fn add_gallery_profile(
    app: &tauri::AppHandle,
    record_dir: &std::path::Path,
    table: &str,
    entry: &crate::gallery_install::Installed,
) -> Result<String, crate::gallery::GalleryError> {
    let manager = app.state::<SessionManager>();
    manager.ensure_wsl();
    let known = manager.ids();
    // An id whose keychain entries survived an earlier profile would hand those keys to this one.
    let store = manager.secret_store();
    let names = profile::parse(table)
        .ok()
        .and_then(|profiles| profiles.into_iter().next())
        .map(|profile| profile.secret_env)
        .unwrap_or_default();
    let occupied = |id: &str| {
        names.iter().any(|name| {
            secrets::account(id, name)
                .ok()
                .is_some_and(|account| store.exists(&account).unwrap_or(true))
        })
    };
    let load = app.state::<ProfileLoad>();
    let id = {
        let _edit = crate::lock(&load.edit);
        crate::gallery_install::add_profile(record_dir, &load.dir, table, entry, &known, &occupied)?
    };
    load_edited(app, &load).map_err(|error| crate::gallery::GalleryError::Io(error.to_string()))?;
    Ok(id)
}

/// Keychain entries of names a profile no longer lists; best effort.
fn drop_secrets(app: &tauri::AppHandle, profile_id: &str, names: &[String]) {
    if !names.is_empty() {
        let store = app.state::<SessionManager>().secret_store();
        secrets::delete_all(store.as_ref(), profile_id, names);
    }
}

/// Inserts or replaces a profile in profiles.toml (Settings) and returns the new list.
#[tauri::command]
pub async fn save_profile(
    app: tauri::AppHandle,
    profile: ProfileInput,
) -> Result<Vec<ProfileView>, EditError> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<SessionManager>();
        manager.ensure_wsl();
        let known = manager.ids();
        let edited = edit_profiles(&app, |source| {
            profile_edit::upsert(source, &profile, &known)
        })?;
        drop_secrets(&app, &profile.id, &edited.dropped_secrets);
        Ok(app.state::<SessionManager>().profiles())
    })
    .await
    .map_err(|error| EditError::Task(error.to_string()))?
}

/// Removes a user profile together with its keychain entries; catalog entries cannot be deleted.
#[tauri::command]
pub async fn delete_profile(
    app: tauri::AppHandle,
    id: String,
) -> Result<Vec<ProfileView>, EditError> {
    tauri::async_runtime::spawn_blocking(move || {
        let edited = edit_profiles(&app, |source| profile_edit::delete(source, &id))?;
        drop_secrets(&app, &id, &edited.dropped_secrets);
        Ok(app.state::<SessionManager>().profiles())
    })
    .await
    .map_err(|error| EditError::Task(error.to_string()))?
}

/// Values of a profile's plain `env`, only for the edit form; empty for catalog entries.
#[tauri::command]
pub fn profile_env(
    manager: Manager<'_>,
    id: String,
) -> Result<BTreeMap<String, String>, ManagerError> {
    if manager.secret_names(&id).is_none() {
        return Err(ManagerError::UnknownProfile(id));
    }
    Ok(manager.user_profile(&id).map(|p| p.env).unwrap_or_default())
}

/// The keychain may take a moment or ask the user (macOS, Linux), hence on a blocking thread.
async fn secrets_blocking<T: Send + 'static>(
    manager: Manager<'_>,
    work: impl FnOnce(&dyn secrets::SecretStore) -> Result<T, SecretError> + Send + 'static,
) -> Result<T, SecretError> {
    let store = manager.secret_store();
    tauri::async_runtime::spawn_blocking(move || work(store.as_ref()))
        .await
        .map_err(|error| SecretError::Task(error.to_string()))?
}

/// Stores a secret variable of a profile in the OS keychain. The value goes nowhere else. Only
/// for a name in the profile's `secret_env`, so the profile must be saved first.
#[tauri::command]
pub async fn set_profile_secret(
    manager: Manager<'_>,
    profile_id: String,
    name: String,
    value: String,
) -> Result<(), SecretError> {
    let value = zeroize::Zeroizing::new(value);
    let listed = manager.secret_names(&profile_id);
    secrets_blocking(manager, move |store| {
        secrets::check_listed(listed.as_deref(), &profile_id, &name)?;
        secrets::set(store, &profile_id, &name, &value)
    })
    .await
}

#[tauri::command]
pub async fn delete_profile_secret(
    manager: Manager<'_>,
    profile_id: String,
    name: String,
) -> Result<(), SecretError> {
    secrets_blocking(manager, move |store| {
        secrets::delete(store, &profile_id, &name)
    })
    .await
}

/// Whether a key is stored per cloud provider (ADR 0038); never a value.
#[tauri::command]
pub async fn provider_keys(
    manager: Manager<'_>,
) -> Result<crate::cloud_models::ProviderKeys, SecretError> {
    let store = manager.secret_store();
    tauri::async_runtime::spawn_blocking(move || crate::cloud_models::key_status(store.as_ref()))
        .await
        .map_err(|error| SecretError::Task(error.to_string()))
}

/// Stores a cloud provider's key in the OS keychain only, and tells the main window that the
/// stored keys changed. Answers whether a key is stored, never the key.
#[tauri::command]
pub async fn set_provider_key(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    provider: crate::start_model::CloudProvider,
    value: String,
) -> Result<crate::cloud_models::ProviderKeys, crate::cloud_models::KeyError> {
    let value = zeroize::Zeroizing::new(value);
    let store = manager.secret_store();
    let keys = tauri::async_runtime::spawn_blocking(move || {
        crate::cloud_models::set_key(store.as_ref(), provider, &value)?;
        Ok::<_, crate::cloud_models::KeyError>(crate::cloud_models::key_status(store.as_ref()))
    })
    .await
    .map_err(|error| SecretError::Task(error.to_string()))??;
    let _ = app.emit_to(
        crate::panel_window::MAIN_LABEL,
        crate::cloud_models::EVENT,
        keys,
    );
    Ok(keys)
}

/// Deletes a cloud provider's key from the keychain and tells the main window.
#[tauri::command]
pub async fn delete_provider_key(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    provider: crate::start_model::CloudProvider,
) -> Result<crate::cloud_models::ProviderKeys, crate::cloud_models::KeyError> {
    let store = manager.secret_store();
    let keys = tauri::async_runtime::spawn_blocking(move || {
        crate::cloud_models::delete_key(store.as_ref(), provider)?;
        Ok::<_, crate::cloud_models::KeyError>(crate::cloud_models::key_status(store.as_ref()))
    })
    .await
    .map_err(|error| SecretError::Task(error.to_string()))??;
    let _ = app.emit_to(
        crate::panel_window::MAIN_LABEL,
        crate::cloud_models::EVENT,
        keys,
    );
    Ok(keys)
}

/// A cloud provider's models that take tools, for the start menu's search (cloud_models.rs):
/// cached for an hour, fetched only while a key is stored. The request carries no key and no
/// account data; it can take up to 10 s, hence on a blocking thread.
#[tauri::command]
pub async fn provider_models(
    app: tauri::AppHandle,
    provider: crate::start_model::CloudProvider,
) -> Result<Vec<crate::cloud_models::CloudModel>, crate::cloud_models::ListError> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SessionManager>().secret_store();
        let has_key = crate::cloud_models::key_stored(store.as_ref(), provider);
        let models = app.state::<crate::cloud_models::CloudModels>();
        models
            .cache
            .models(provider, has_key, &models.fetch, std::time::Instant::now())
    })
    .await
    .unwrap_or(Err(crate::cloud_models::ListError::Unreachable(
        provider.name(),
    )))
}

/// A cloud provider's top models for the start menu (cloud_top.rs): the stored list at once,
/// `None` before the first. While a key is stored and the list is older than six hours, one
/// refresh starts on its own thread (single flight, a pause after a failure); a new list then
/// comes as `provider-top-changed` to the main window. The key is read there from the keychain
/// and goes only to the provider's ranking; the answer never holds it.
#[tauri::command]
pub async fn provider_top_models(
    app: tauri::AppHandle,
    provider: crate::start_model::CloudProvider,
) -> Option<crate::cloud_top::TopModels> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SessionManager>().secret_store();
        let has_key = crate::cloud_models::key_stored(store.as_ref(), provider);
        let cloud = app.state::<crate::cloud_models::CloudModels>();
        let stored = cloud.top.stored(provider);
        let now = crate::work_log::now_ms();
        if let Some(flight) = cloud.top.due(provider, has_key, now) {
            let app = app.clone();
            let spawned = std::thread::Builder::new()
                .name("hangar-top-models".into())
                .spawn(move || {
                    let cloud = app.state::<crate::cloud_models::CloudModels>();
                    let fresh = crate::cloud_top::run(
                        flight,
                        provider,
                        store.as_ref(),
                        &cloud.fetch,
                        || {
                            cloud.cache.listed(
                                provider,
                                true,
                                &cloud.fetch,
                                std::time::Instant::now(),
                            )
                        },
                        now,
                    );
                    if let Some(top) = fresh {
                        let _ = app.emit_to(
                            crate::panel_window::MAIN_LABEL,
                            crate::cloud_top::EVENT,
                            crate::cloud_top::TopChanged { provider, top },
                        );
                    }
                });
            // The flight went down with the closure, so the next ask tries again.
            if let Err(error) = spawned {
                eprintln!("hangar: the top models were not refreshed: {error}");
            }
        }
        stored
    })
    .await
    .unwrap_or(None)
}

/// What the stored provider key has spent (provider_usage.rs): today (the provider's UTC day) and
/// all time, for the cost overview's own line. `None` without a key and before the first answer.
/// The key is read from the keychain on the backend and goes only to the provider's fixed address;
/// the answer is cached for five minutes, so asking often costs nothing.
#[tauri::command]
pub async fn provider_usage(
    app: tauri::AppHandle,
    provider: crate::start_model::CloudProvider,
) -> Option<crate::provider_usage::KeyUsage> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<SessionManager>().secret_store();
        let cloud = app.state::<crate::cloud_models::CloudModels>();
        app.state::<crate::provider_usage::UsageCache>().get(
            provider,
            store.as_ref(),
            &cloud.fetch,
            crate::work_log::now_ms(),
        )
    })
    .await
    .unwrap_or(None)
}

/// Per `secret_env` name of the profile whether a value is stored; never the value.
#[tauri::command]
pub async fn profile_secrets(
    manager: Manager<'_>,
    profile_id: String,
) -> Result<Vec<SecretStatus>, SecretError> {
    let names = manager
        .secret_names(&profile_id)
        .ok_or_else(|| SecretError::InvalidProfile(profile_id.clone()))?;
    secrets_blocking(manager, move |store| {
        secrets::statuses(store, &profile_id, &names)
    })
    .await
}

/// Opens exactly this machine's profiles.toml in the default editor; if it is missing, it is
/// created from the commented template. Deliberately takes no path argument: the frontend cannot
/// open any other file with it.
#[tauri::command]
pub async fn open_profile_file(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let load = app.state::<ProfileLoad>();
        let path = profile::ensure_file(&load.dir).map_err(|error| error.to_string())?;
        desktop::open_text_file(&path)
            .map_err(|error| format!("{} cannot be opened: {error}", path.display()))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `installed` without the gallery profiles the person has not started yet (ADR 0049): running
/// a program for its version or icon would start code an entry brought before anyone chose it.
fn without_unstarted(
    app: &tauri::AppHandle,
    installed: &[(crate::agent_catalog::Agent, PathBuf)],
) -> Vec<(crate::agent_catalog::Agent, PathBuf)> {
    let held = app
        .state::<crate::gallery_service::GalleryService>()
        .held_profiles();
    crate::gallery_install::without_held(installed, |(agent, _)| agent.id(), &held)
}

/// The version query, run in Hangar's own probe folder in the app data folder
/// ([`version::probe_folder`]). Without that folder nothing is started and every version is
/// unknown. `refresh` asks the programs again even when a version is remembered, except those an
/// update session is replacing right now.
fn query_versions(
    app: &tauri::AppHandle,
    installed: &[(crate::agent_catalog::Agent, PathBuf)],
    refresh: bool,
) -> HashMap<String, Option<String>> {
    let cache = &app.state::<ProbeCaches>().versions;
    // A profile taken from the gallery is asked nothing before the person started it.
    let installed = &without_unstarted(app, installed);
    match version::probe_folder(app.state::<Store>().dir()) {
        Ok(cwd) if refresh => {
            let updating = app.state::<SessionManager>().updating_profiles();
            version::redetect(installed, cache, &cwd, &updating)
        }
        Ok(cwd) => version::detect(installed, cache, &cwd),
        Err(error) => {
            eprintln!("hangar: no folder for the version query: {error}");
            installed
                .iter()
                .map(|(agent, _)| (agent.id().to_owned(), None))
                .collect()
        }
    }
}

/// The version query (with its cache) for the agent gate's minimum versions
/// ([`crate::manager::VersionSource`]).
pub struct AppVersions(pub tauri::AppHandle);

impl crate::manager::VersionSource for AppVersions {
    fn versions(
        &self,
        installed: &[(crate::agent_catalog::Agent, PathBuf)],
    ) -> HashMap<String, Option<String>> {
        query_versions(&self.0, installed, false)
    }
}

/// profileId → version or `null`, only for installed entries (ADR 0003). Starts each
/// program at most once per file state, in parallel and with a time limit; hence on a
/// blocking thread, not on the async runtime thread.
#[tauri::command]
pub async fn detect_versions(
    app: tauri::AppHandle,
) -> Result<HashMap<String, Option<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let installed = app.state::<SessionManager>().installed();
        query_versions(&app, &installed, false)
    })
    .await
    .map_err(|error| error.to_string())
}

/// profileId → `data:image/png;base64,...` or `null`, only for installed entries.
#[tauri::command]
pub async fn program_icons(
    app: tauri::AppHandle,
) -> Result<HashMap<String, Option<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let installed = app.state::<SessionManager>().installed();
        let installed = without_unstarted(&app, &installed);
        icon::icons(&installed, &app.state::<ProbeCaches>().icons)
    })
    .await
    .map_err(|error| error.to_string())
}

/// profileId → version state, only for installed entries with `latest`. The installed
/// version comes from the `detect_versions` cache, the newest from the disk cache (25 min) or
/// the network; `force` bypasses the disk cache (not a rate limit). `redetect` asks these
/// programs for their version again, so an update made outside Hangar (an agent updating
/// itself) is seen; the periodic check sets it. Errors per entry yield `latest: null`.
#[tauri::command]
pub async fn check_program_updates(
    app: tauri::AppHandle,
    force: Option<bool>,
    redetect: Option<bool>,
) -> Result<HashMap<String, UpdateInfo>, String> {
    let handle = app.clone();
    let (items, mut cache, dir) = tauri::async_runtime::spawn_blocking(move || {
        let manager = handle.state::<SessionManager>();
        let installed: Vec<_> = manager
            .installed()
            .into_iter()
            .filter(|(agent, _)| agent.profile.latest.is_some())
            .collect();
        let versions = query_versions(&handle, &installed, redetect.unwrap_or(false));
        let running = manager.running_profiles();
        let items = updates::items(&installed, &versions, &running, &SystemProbe);
        let dir = handle.state::<Store>().dir().to_path_buf();
        let cache = UpdateCache::load(&dir);
        (items, cache, dir)
    })
    .await
    .map_err(|error| error.to_string())?;

    let before = cache.clone();
    let result = updates::check(
        &items,
        &mut cache,
        updates::now_millis(),
        force.unwrap_or(false),
    )
    .await;
    if cache != before {
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = cache.save(&dir) {
                eprintln!("hangar: update cache not saved: {error}");
            }
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    Ok(result)
}

/// Full path of profiles.toml, for the About dialog.
#[tauri::command]
pub fn profile_path(load: State<'_, ProfileLoad>) -> String {
    load.path.display().to_string()
}

#[tauri::command]
pub fn default_cwd(manager: Manager<'_>) -> PathBuf {
    manager.home().to_path_buf()
}

#[tauri::command]
pub fn list_sessions(manager: Manager<'_>) -> Vec<SessionInfo> {
    manager.list()
}

/// `mode`: private or team session (ADR 0008); without one, a private session, which never
/// gets the agent gate and never reaches the team. `instructions`: hand the agent `HANGAR.md`
/// (Settings); `start_prompt`: a first prompt by name, whose text comes from the catalog, never
/// from the window. Both apply only where the program takes them ([`crate::instructions`]).
/// `skill`: the skill a skill prompt is about (ADR 0039), checked against the catalog.
/// `model`: `{ source: "provider" | "ollama" | "lmstudio" | "llamaapp" | "strata" | "unsloth" | "magnitude", id }`, one of the program's vendor
/// models or a model of a local server it can run against (ADR 0022); checked before anything
/// starts, an error rather than the program's default when it does not fit.
///
/// Async on a blocking thread: the start searches the PATH, may wait for the WSL detection and
/// the version query of the gate, and spawns a process; on the main thread that would freeze
/// the window.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // One Tauri command, one argument per field of the call.
pub async fn create_session(
    app: tauri::AppHandle,
    profile_id: String,
    cwd: Option<PathBuf>,
    size: TermSize,
    on_event: Channel<SessionEvent>,
    resume: Option<bool>,
    cli_session_id: Option<String>,
    mode: Option<SessionMode>,
    instructions: Option<bool>,
    start_prompt: Option<StartPrompt>,
    sub_agent: Option<String>,
    skill: Option<skills::SkillRef>,
    model: Option<crate::start_model::StartModel>,
) -> Result<SessionInfo, ManagerError> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<SessionManager>();
        // The person's own start: from now on the gallery profile is asked for version and icon.
        app.state::<crate::gallery_service::GalleryService>()
            .mark_started(&profile_id);
        let work_log = app.state::<WorkLog>();
        let session = Arc::new(OnceLock::new());
        let sink = work_log_sink(
            work_log.inner().clone(),
            Arc::clone(&session),
            channel_sink(on_event),
        );
        // Optional, so existing calls without the later arguments stay valid.
        let info = manager.create_requested(
            &profile_id,
            cwd,
            size,
            resume.unwrap_or(false),
            cli_session_id.as_deref(),
            mode.unwrap_or_default(),
            StartRequest {
                instructions: instructions.unwrap_or(false),
                prompt: start_prompt,
                sub_agent,
                skill,
                model,
            },
            sink,
        )?;
        let _ = session.set(info.id);
        log_started(&work_log, &manager, &info);
        // A restored session is no new start.
        if !resume.unwrap_or(false) {
            app.state::<TelemetryService>()
                .session_started(manager.usage_program(&info.profile_id), info.mode);
        }
        Ok(info)
    })
    .await
    .map_err(|error| ManagerError::Task(error.to_string()))?
}

/// Opens exactly this machine's `HANGAR.md` in the default editor; if it is missing, it is
/// created from the commented template ([`crate::instructions::DEFAULT_TEXT`]). Takes no path:
/// the window cannot open any other file with it.
#[tauri::command]
pub async fn open_hangar_md(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let load = app.state::<ProfileLoad>();
        let path = instructions::ensure_file(&load.dir)
            .map_err(|error| format!("{} cannot be created: {error}", load.dir.display()))?;
        desktop::open_text_file(&path)
            .map_err(|error| format!("{} cannot be opened: {error}", path.display()))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The project folder `folder` names, checked: one the backend knows ([`known_folders`]) and on
/// this machine; the setup goes to its repository root ([`project_setup::checked_root`]).
fn setup_root(
    folder: &std::path::Path,
    manager: &SessionManager,
    store: &MainStore,
    data: &Store,
) -> Result<PathBuf, project_setup::SetupError> {
    let known = known_folders(session_folders(manager), &worktrees_dir(data), store);
    if agent_provision::permitted(&[folder.to_path_buf()], &known).is_empty() {
        return Err(project_setup::SetupError::UnknownFolder(
            folder.to_path_buf(),
        ));
    }
    project_setup::checked_root(folder)
}

/// Whether the project of a known folder shows an agent setup (ADR 0033), for the quiet offer.
#[tauri::command]
pub async fn project_setup_status(
    app: tauri::AppHandle,
    folder: PathBuf,
) -> Result<project_setup::Status, project_setup::SetupError> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = setup_root(
            &folder,
            &app.state::<SessionManager>(),
            &app.state::<MainStore>(),
            &app.state::<Store>(),
        )?;
        let dir = &app.state::<ProfileLoad>().dir;
        let (template, _) = project_setup::load_template(dir);
        Ok(project_setup::status(&root, &template).with_instructions(dir))
    })
    .await
    .map_err(|error| project_setup::SetupError::Task(error.to_string()))?
}

/// What "Set up project" would write for a known folder: every file with its action and
/// preview. Writes nothing.
#[tauri::command]
pub async fn project_setup_plan(
    app: tauri::AppHandle,
    folder: PathBuf,
) -> Result<project_setup::Plan, project_setup::SetupError> {
    tauri::async_runtime::spawn_blocking(move || setup_plan(&app, &folder))
        .await
        .map_err(|error| project_setup::SetupError::Task(error.to_string()))?
}

fn setup_plan(
    app: &tauri::AppHandle,
    folder: &std::path::Path,
) -> Result<project_setup::Plan, project_setup::SetupError> {
    let manager = app.state::<SessionManager>();
    let root = setup_root(
        folder,
        &manager,
        &app.state::<MainStore>(),
        &app.state::<Store>(),
    )?;
    let dir = &app.state::<ProfileLoad>().dir;
    let (template, info) = project_setup::load_template(dir);
    let available = project_setup::available_roles(manager.home());
    let mut plan = project_setup::plan(&root, &template, info, &available);
    plan.status = plan.status.with_instructions(dir);
    Ok(plan)
}

/// Writes the files the person chose in the dialog, each only when a fresh plan still shows the
/// preview it saw. Only from the main window.
#[tauri::command]
pub async fn project_setup_apply(
    window: tauri::Window,
    folder: PathBuf,
    choices: Vec<project_setup::Choice>,
) -> Result<Vec<project_setup::Written>, project_setup::SetupError> {
    main_store::check_main(window.label()).map_err(|_| project_setup::SetupError::WrongWindow)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let plan = setup_plan(&app, &folder)?;
        let written = project_setup::apply(&plan, &choices)?;
        // The files are written either way; a text not allowed shows its review offer instead.
        if let Err(error) =
            project_setup::allow_written(&plan, &written, &app.state::<ProfileLoad>().dir)
        {
            eprintln!("hangar: the new HANGAR.md cannot be marked as allowed: {error}");
        }
        Ok(written)
    })
    .await
    .map_err(|error| project_setup::SetupError::Task(error.to_string()))?
}

/// The project's `HANGAR.md` of a known folder as the agents would get it, for the review dialog
/// (ADR 0033, `project_trust.rs`). Reads only the file [`project_setup::review`] finds, never a
/// path from the window.
#[tauri::command]
pub async fn project_instructions_review(
    app: tauri::AppHandle,
    folder: PathBuf,
) -> Result<project_setup::Review, project_setup::SetupError> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = setup_root(
            &folder,
            &app.state::<SessionManager>(),
            &app.state::<MainStore>(),
            &app.state::<Store>(),
        )?;
        project_setup::review(&root, &app.state::<ProfileLoad>().dir)
    })
    .await
    .map_err(|error| project_setup::SetupError::Task(error.to_string()))?
}

/// Lets the text the review dialog showed reach the agents: only when the file still has the
/// fingerprint the person saw. Only from the main window.
#[tauri::command]
pub async fn project_instructions_allow(
    window: tauri::Window,
    folder: PathBuf,
    fingerprint: String,
) -> Result<(), project_setup::SetupError> {
    main_store::check_main(window.label()).map_err(|_| project_setup::SetupError::WrongWindow)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = setup_root(
            &folder,
            &app.state::<SessionManager>(),
            &app.state::<MainStore>(),
            &app.state::<Store>(),
        )?;
        project_setup::allow_reviewed(&root, &app.state::<ProfileLoad>().dir, &fingerprint)
    })
    .await
    .map_err(|error| project_setup::SetupError::Task(error.to_string()))?
}

/// Opens the setup template (`project-setup.toml` in the config folder) in the default editor,
/// written from the bundled one when missing. Takes no path.
#[tauri::command]
pub async fn open_project_setup_template(window: tauri::Window) -> Result<(), String> {
    main_store::check_main(window.label()).map_err(|error| error.to_string())?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let load = app.state::<ProfileLoad>();
        let path = project_setup::ensure_template(&load.dir)
            .map_err(|error| format!("{} cannot be created: {error}", load.dir.display()))?;
        desktop::open_text_file(&path)
            .map_err(|error| format!("{} cannot be opened: {error}", path.display()))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Starts a program update as a session of its own. The frontend only names the profile; the
/// command comes solely from the update plan: the profile's `update_hint`, the program's
/// self-updater or its installer's update with the catalog's package name (contract:
/// docs/wiki/pages/syntheses/program-updates.md). Async so the detection (file checks and the
/// uninstall keys) does not run on the main thread.
///
/// `expected_plan`: the `planId` from `check_program_updates` the user saw; if the plan changed
/// since, the start is refused ([`ManagerError::PlanChanged`]). Optional for older frontends.
#[tauri::command]
pub async fn create_update_session(
    app: tauri::AppHandle,
    profile_id: String,
    size: TermSize,
    on_event: Channel<SessionEvent>,
    expected_plan: Option<String>,
) -> Result<SessionInfo, ManagerError> {
    tauri::async_runtime::spawn_blocking(move || {
        let watch = UpdateWatch::new(&app, &profile_id);
        let session = Arc::clone(&watch.session);
        let manager = app.state::<SessionManager>();
        let info = manager.create_update_checked(
            &profile_id,
            expected_plan.as_deref(),
            size,
            update_sink(app.clone(), on_event, watch),
        )?;
        let _ = session.set(info.id);
        Ok(info)
    })
    .await
    .map_err(|error| ManagerError::Task(error.to_string()))?
}

/// Starts the install of a missing program as a session of its own (ADR 0045). The frontend
/// only names the profile; the command comes from the catalog's install command for this
/// platform, run as an argv list ([`crate::install_run`]), and the session shows it first. Async
/// for the same reason as [`create_update_session`].
#[tauri::command]
pub async fn create_install_session(
    app: tauri::AppHandle,
    profile_id: String,
    size: TermSize,
    on_event: Channel<SessionEvent>,
) -> Result<SessionInfo, ManagerError> {
    tauri::async_runtime::spawn_blocking(move || {
        let watch = UpdateWatch::new(&app, &profile_id);
        let session = Arc::clone(&watch.session);
        let manager = app.state::<SessionManager>();
        let info =
            manager.create_install(&profile_id, size, update_sink(app.clone(), on_event, watch))?;
        let _ = session.set(info.id);
        Ok(info)
    })
    .await
    .map_err(|error| ManagerError::Task(error.to_string()))?
}

/// `false` when the session's input queue is full (its program does not read right now); the
/// window sends the same text again a moment later. At most [`crate::manager::MAX_WRITE`] bytes
/// per call: the window splits a larger paste.
#[tauri::command]
pub fn write_session(
    manager: Manager<'_>,
    id: SessionId,
    data: String,
) -> Result<bool, ManagerError> {
    match manager.write(id, &data) {
        Ok(()) => Ok(true),
        Err(ManagerError::Busy(_)) => Ok(false),
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub fn resize_session(
    manager: Manager<'_>,
    id: SessionId,
    size: TermSize,
) -> Result<(), ManagerError> {
    manager.resize(id, size)
}

#[tauri::command]
pub fn ack_session(manager: Manager<'_>, id: SessionId, bytes: usize) -> Result<(), ManagerError> {
    manager.ack(id, bytes)
}

/// On a blocking thread: ending a tree terminates a Job Object, which may wait on the processes.
#[tauri::command]
pub async fn kill_session(app: tauri::AppHandle, id: SessionId) -> Result<(), ManagerError> {
    tauri::async_runtime::spawn_blocking(move || app.state::<SessionManager>().kill(id))
        .await
        .map_err(|error| ManagerError::Task(error.to_string()))?
}

/// Async on a blocking thread, like [`create_session`].
#[tauri::command]
pub async fn restart_session(
    app: tauri::AppHandle,
    id: SessionId,
    size: TermSize,
    on_event: Channel<SessionEvent>,
) -> Result<SessionInfo, ManagerError> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<SessionManager>();
        let work_log = app.state::<WorkLog>();
        let before = manager.list().into_iter().find(|info| info.id == id);
        let previous = before.as_ref().and_then(|info| info.cli_session_id.clone());
        // Restarting an update session repeats the update; after that it behaves like a start.
        let update_profile = before
            .filter(|info| info.kind == SessionKind::Update)
            .map(|info| info.profile_id);
        let info = if let Some(profile_id) = update_profile {
            let watch = UpdateWatch::new(&app, &profile_id);
            let _ = watch.session.set(id);
            manager.restart(id, size, update_sink(app.clone(), on_event, watch))
        } else {
            let session = Arc::new(OnceLock::from(id));
            let sink = work_log_sink(work_log.inner().clone(), session, channel_sink(on_event));
            manager.restart(id, size, sink)
        }?;
        log_started(&work_log, &manager, &info);
        app.state::<Watchers>()
            .restarted(id, previous.as_deref(), info.cli_session_id.as_deref());
        Ok(info)
    })
    .await
    .map_err(|error| ManagerError::Task(error.to_string()))?
}

#[tauri::command]
pub fn rename_session(
    manager: Manager<'_>,
    work_log: State<'_, WorkLog>,
    id: SessionId,
    title: String,
) -> Result<SessionInfo, ManagerError> {
    let info = manager.rename(id, &title)?;
    work_log.renamed(id, &info.title);
    Ok(info)
}

/// Also withdraws the session's desktop notification and ends its sub-agent watch. All on a
/// blocking thread: ending the tree and closing the pseudo console may wait.
#[tauri::command]
pub async fn close_session(app: tauri::AppHandle, id: SessionId) -> Result<(), ManagerError> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SessionManager>().close(id)?;
        app.state::<WorkLog>().ended(id, work_log::now_ms());
        app.state::<Watchers>().stop(id);
        app.state::<Notifier>().forget(id);
        app.state::<crate::agent_seen::SeenService>().forget(id);
        Ok(())
    })
    .await
    .map_err(|error| ManagerError::Task(error.to_string()))?
}

// Sub-agent view (subagents/). Contract: docs/wiki/pages/syntheses/agent-workflow-features.md, item 23.

/// Streams snapshots of the session's sub-agents on `on_event` until [`unwatch_sub_agents`], the
/// session closes or the window drops the channel. A second call for the same session replaces
/// the first watch. `excerpts: false` (the frontend setting) sends no assistant text at all;
/// missing means `true`. `focus` names the one sub-agent whose activity log is streamed too
/// (missing: none); later changes go through [`focus_sub_agent`].
#[tauri::command]
pub fn watch_sub_agents(
    manager: Manager<'_>,
    watchers: State<'_, Watchers>,
    costs: State<'_, crate::cost_service::CostService>,
    session_id: SessionId,
    on_event: Channel<SubAgentEvent>,
    excerpts: Option<bool>,
    focus: Option<String>,
) -> Result<(), SubAgentError> {
    let focus = subagents::checked_focus(focus)?;
    let target = manager.sub_agent_target(session_id)?;
    // Each sub-agent's cost comes from the cost overview, which prices the same transcripts.
    let mut source = subagents::with_costs(
        subagents::source_for(&target, excerpts.unwrap_or(true)),
        costs.agent_costs_of(session_id),
    );
    source.focus(focus);
    watchers.start(session_id, source, move |event| {
        on_event.send(event).is_ok()
    })
}

/// Switches the running watch's activity log to `agentId` (`null`: no log). `false` if no
/// watch runs for the session; an invalid id is refused.
#[tauri::command]
pub fn focus_sub_agent(
    watchers: State<'_, Watchers>,
    session_id: SessionId,
    agent_id: Option<String>,
) -> Result<bool, SubAgentError> {
    let agent = subagents::checked_focus(agent_id)?;
    Ok(watchers.focus(session_id, agent))
}

/// `false` if no watch was running for the session.
#[tauri::command]
pub fn unwatch_sub_agents(watchers: State<'_, Watchers>, session_id: SessionId) -> bool {
    watchers.stop(session_id)
}

/// The running sub-agents of the sessions (subagent_counts.rs); later changes arrive as
/// `sub-agent-counts-changed` events with the same shape.
#[tauri::command]
pub fn sub_agent_counts(
    counts: State<'_, crate::subagent_counts::SubAgentCounts>,
) -> crate::subagent_counts::CountSnapshot {
    counts.snapshot()
}

/// The newest context use of the sessions (context_usage.rs); later changes arrive as
/// `context-usage-changed` events with the same shape.
#[tauri::command]
pub fn context_usage(
    usage: State<'_, crate::context_usage::ContextUsage>,
) -> crate::context_usage::ContextSnapshot {
    usage.snapshot()
}

/// Claude Code's usage limits per session as its status line left them (limit_usage.rs,
/// ADR 0029); the window asks again every 30 s. A few small files, read off the main thread.
#[tauri::command]
pub async fn session_limits(
    app: tauri::AppHandle,
) -> Result<Vec<crate::limit_usage::SessionLimits>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let targets = app.state::<SessionManager>().context_targets();
        crate::limit_usage::snapshot(
            app.state::<crate::limit_usage::LimitUsage>().dir(),
            &targets,
        )
    })
    .await
    .map_err(|error| error.to_string())
}

/// Tokens and estimated cost per running session and per local day (cost_service.rs); the
/// payload-free `cost-usage-changed` signal says when to read it again. Other features read one
/// session's numbers from `sessions` (or through `CostService::session` in the backend).
#[tauri::command]
pub fn cost_report(
    costs: State<'_, crate::cost_service::CostService>,
) -> crate::cost_service::CostReport {
    costs.report()
}

/// What the session's agent sent to its provider: the files, folders, commands and web pages of
/// its Claude Code conversation, with marks for secrets and paths outside the folder
/// (agent_seen.rs). Reads the transcripts on a blocking thread; only sessions with readable
/// transcripts are answered (`ReportError::Unsupported` otherwise).
#[tauri::command]
pub async fn session_seen(
    manager: Manager<'_>,
    seen: State<'_, crate::agent_seen::SeenService>,
    session_id: SessionId,
) -> Result<crate::agent_seen::SeenReport, ReportError> {
    let (target, _) = manager.report_target(session_id)?;
    let service = seen.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.report(session_id, &target))
        .await
        .map_err(|error| ReportError::Task(error.to_string()))
}

// Sub-agent definitions and their figures (agent_defs.rs, agent_figures.rs), their models
// (agent_models.rs) and the copies in other programs (agent_provision.rs). Contract:
// docs/wiki/pages/syntheses/sub-agent-library.md. File access on a blocking thread.

async fn defs_blocking<T: Send + 'static>(
    manager: Manager<'_>,
    work: impl FnOnce(&std::path::Path) -> Result<T, DefError> + Send + 'static,
) -> Result<T, DefError> {
    let home = manager.home().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || work(&home))
        .await
        .map_err(|error| DefError::Task(error.to_string()))?
}

/// [`SessionManager::installed_programs`] on a blocking thread, as it may start programs for
/// their version (ADR 0003, up to [`crate::version::TIMEOUT`] each while not cached).
async fn installed_programs(app: tauri::AppHandle) -> Result<Vec<DefProgram>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<SessionManager>().installed_programs())
        .await
        .map_err(|error| error.to_string())
}

/// [`agent_defs::Library`] with what Settings needs besides: the installed programs that read
/// sub-agent definitions, those that get copies of the user's (with their switch) and model
/// suggestions for Codex CLI (the main model of its config).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryView {
    #[serde(flatten)]
    library: Library,
    /// The installed programs that take a default model for their sub-agents (Claude Code,
    /// Codex CLI); the ones that only get copies show up in `targets`.
    installed: Vec<DefProgram>,
    targets: Vec<agent_provision::TargetView>,
    codex_models: Vec<String>,
    /// What the newest copy runs left alone, and why.
    sync_issues: Vec<agent_provision::Issue>,
    /// Hangar's copies in the Markdown programs' global folders, with their backups.
    md_copies: Vec<agent_provision::MdCopy>,
    /// Global definitions that are Hangar's unchanged bundled copies.
    bundled: Vec<String>,
    /// The named project folders whose definitions open and take a model change: those the
    /// backend knows ([`known_folders`]), spelled as the window named them. A folder chosen for
    /// the next start but not started yet is listed, not editable.
    editable: Vec<PathBuf>,
}

/// The global sub-agent definitions and those of the named project folders (at most 32,
/// absolute; only their `.claude/agents` and `.codex/agents` are read). Broken files come back as
/// problems.
#[tauri::command]
pub async fn sub_agent_library(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    folders: Vec<PathBuf>,
) -> Result<LibraryView, DefError> {
    let installed = installed_programs(app).await.map_err(DefError::Task)?;
    let off = store.inner().clone();
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    defs_blocking(manager, move |home| {
        let editable = known_of(&folders, &known_folders(sessions, &worktrees, &off));
        let bundled = bundled_agents::unchanged(home, &off.bundled_manifest());
        let off = off.load_sub_agents().provide_off;
        let targets = agent_provision::targets(&installed, &off);
        let target_programs: Vec<DefProgram> =
            targets.iter().map(|target| target.program).collect();
        Ok(LibraryView {
            bundled,
            library: agent_defs::library(home, &folders),
            md_copies: agent_provision::md_copies(home, &target_programs),
            targets,
            codex_models: codex_agents::main_model(home).into_iter().collect(),
            installed: installed
                .into_iter()
                .filter(|program| program.takes_model())
                .collect(),
            sync_issues: agent_provision::last_issues(),
            editable,
        })
    })
    .await
}

/// What the skills area shows: every skill found and the person's own groups.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsView {
    #[serde(flatten)]
    library: skills::Library,
    groups: skill_groups::Groups,
    /// The groups file was damaged: the next save sets it aside (`skill-groups.json.broken`).
    groups_damaged: bool,
}

fn check_skills_window(label: &str) -> Result<(), skill_groups::GroupError> {
    if label == crate::panel_window::MAIN_LABEL {
        Ok(())
    } else {
        Err(skill_groups::GroupError::WrongWindow)
    }
}

/// The agent skills on this computer (ADR 0039): the global folders of the catalog's programs,
/// those of the named project folders (at most 32, absolute) and the Claude Code plugins', each
/// name once with its places, readers, switches and usage. Reads only; broken entries come back as
/// problems.
#[tauri::command]
pub async fn skills_library(
    window: tauri::Window,
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    folders: Vec<PathBuf>,
) -> Result<SkillsView, skill_groups::GroupError> {
    check_skills_window(window.label())?;
    let sources = manager.skill_sources();
    let home = manager.home().to_path_buf();
    let dir = store.dir().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let loaded = skill_groups::load(&dir);
        SkillsView {
            library: skills::library(
                &home,
                &skill_switch::Dirs::from_env(&home),
                &folders,
                &sources,
            ),
            groups: loaded.groups,
            groups_damaged: loaded.damaged,
        }
    })
    .await
    .map_err(|error| skill_groups::GroupError::Task(error.to_string()))
}

/// The person's own `/` commands for a running Claude Code session (user_commands.rs): its
/// skills and command files from the global folders, the session's project folder and the
/// plugins, best first and at most six. The backend finds the folder from the session's id;
/// any other session gets none. Reads only frontmatter.
#[tauri::command]
pub async fn session_user_commands(
    window: tauri::Window,
    manager: Manager<'_>,
    id: SessionId,
) -> Result<Vec<crate::user_commands::UserCommand>, skill_groups::GroupError> {
    check_skills_window(window.label())?;
    let Some(folder) = manager.claude_session_folder(id) else {
        return Ok(Vec::new());
    };
    let sources = manager.skill_sources();
    let home = manager.home().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        crate::user_commands::list(
            &home,
            &skill_switch::Dirs::from_env(&home),
            Some(&folder),
            &sources,
        )
    })
    .await
    .map_err(|error| skill_groups::GroupError::Task(error.to_string()))
}

/// Switches skills on or off in one program's own settings (the catalog's `skill_switch`): only
/// the entries of the named skills change, in one write. A program without a switch is an error.
#[tauri::command]
pub async fn set_skills_enabled(
    window: tauri::Window,
    manager: Manager<'_>,
    program: String,
    names: Vec<String>,
    enabled: bool,
) -> Result<(), skill_switch::SwitchError> {
    check_skills_window(window.label()).map_err(|_| skill_switch::SwitchError::WrongWindow)?;
    let switch = manager
        .skill_sources()
        .into_iter()
        .find(|source| source.program == program)
        .and_then(|source| source.switch)
        .ok_or(skill_switch::SwitchError::NoSwitch(program))?;
    let home = manager.home().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        skill_switch::set(
            &skill_switch::Dirs::from_env(&home),
            switch,
            &names,
            enabled,
        )
    })
    .await
    .map_err(|error| skill_switch::SwitchError::Task(error.to_string()))?
}

/// Stores the person's skill groups (the whole list); the skill files are never touched.
#[tauri::command]
pub async fn save_skill_groups(
    window: tauri::Window,
    store: State<'_, MainStore>,
    groups: skill_groups::Groups,
) -> Result<skill_groups::Saved, skill_groups::GroupError> {
    check_skills_window(window.label())?;
    let dir = store.dir().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || skill_groups::save(&dir, groups))
        .await
        .map_err(|error| skill_groups::GroupError::Task(error.to_string()))?
}

/// The project folders the backend knows itself: the sessions' working folders, the main
/// repository of each session in one of Hangar's worktrees (`worktrees`, the window shows that
/// one as the session's project) and the stored start places (favorites, recent). Copies and
/// model changes reach no other project.
fn known_folders(
    sessions: Vec<PathBuf>,
    worktrees: &std::path::Path,
    store: &MainStore,
) -> Vec<PathBuf> {
    let prefs = store.load_prefs().unwrap_or_default();
    let roots = worktree_roots(&sessions, worktrees);
    sessions
        .into_iter()
        .chain(roots)
        .chain(
            prefs
                .favorites
                .iter()
                .chain(&prefs.recent)
                .map(PathBuf::from),
        )
        .collect()
}

/// The main repositories of the sessions working in Hangar's worktrees, read from each worktree's
/// `.git` file. Only a folder in the worktrees layout counts, and only when its repo dir name is
/// that repository's ([`worktree::repo_dir_name`]): a session elsewhere, or a `.git` file turned
/// towards another repository, adds nothing.
fn worktree_roots(sessions: &[PathBuf], worktrees: &std::path::Path) -> Vec<PathBuf> {
    sessions
        .iter()
        .filter_map(|cwd| {
            let (repo_dir, _slug) = worktree::check_layout(worktrees, cwd).ok()?;
            let root = worktree_cleanup::root_from_dot_git(cwd)?;
            (worktree::repo_dir_name(&root) == repo_dir).then_some(root)
        })
        .collect()
}

/// The folders of `requested` that are in `known`, as the window spelled them, compared the way
/// [`agent_provision::permitted`] does.
fn known_of(requested: &[PathBuf], known: &[PathBuf]) -> Vec<PathBuf> {
    let known: std::collections::HashSet<String> = known.iter().map(|p| git::path_key(p)).collect();
    requested
        .iter()
        .filter(|path| known.contains(&git::path_key(path)))
        .cloned()
        .collect()
}

/// Whether a definition's project folder named by the window is one the backend knows
/// ([`known_folders`]); `None` (the global definition) always is.
fn folder_permitted(
    folder: Option<&std::path::Path>,
    sessions: Vec<PathBuf>,
    worktrees: &std::path::Path,
    store: &MainStore,
) -> bool {
    folder.is_none_or(|folder| {
        let known = known_folders(sessions, worktrees, store);
        !agent_provision::permitted(&[folder.to_path_buf()], &known).is_empty()
    })
}

fn session_folders(manager: &SessionManager) -> Vec<PathBuf> {
    manager.list().into_iter().map(|info| info.cwd).collect()
}

/// The folders the channel's team routes answer for (ADR 0036), beside the team links' folders
/// the notes add: the list agent provisioning trusts ([`known_folders`]). Empty while a state is
/// not managed yet.
pub fn channel_known_folders(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let (Some(manager), Some(data), Some(store)) = (
        app.try_state::<SessionManager>(),
        app.try_state::<Store>(),
        app.try_state::<MainStore>(),
    ) else {
        return Vec::new();
    };
    known_folders(session_folders(&manager), &worktrees_dir(&data), &store)
}

/// Brings the copies of the user's definitions in the other installed programs up to date: the
/// global folders and the agents folders of `folders` that the backend knows as well, whose
/// untracked files of the user's names are replaced after a backup. Answers with what was left
/// alone.
#[tauri::command]
pub async fn sync_sub_agents(
    window: tauri::Window,
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    folders: Vec<PathBuf>,
) -> Result<Vec<agent_provision::Issue>, DefError> {
    main_store::check_main(window.label()).map_err(|_| DefError::WrongWindow)?;
    let installed = installed_programs(window.app_handle().clone())
        .await
        .map_err(DefError::Task)?;
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    let store = store.inner().clone();
    defs_blocking(manager, move |home| {
        let known = known_folders(sessions, &worktrees, &store);
        let folders = agent_provision::permitted(&folders, &known);
        Ok(sync_all(home, &folders, &installed, &store))
    })
    .await
}

/// Hangar's bundled definitions brought up to date first, as they are copied on like the
/// user's; then one run for every installed target, with its issues.
fn sync_all(
    home: &std::path::Path,
    folders: &[PathBuf],
    installed: &[DefProgram],
    store: &MainStore,
) -> Vec<agent_provision::Issue> {
    bundled_agents::provide_for(home, installed, store);
    let off = store.load_sub_agents().provide_off;
    let bundled = bundled_agents::unchanged(home, &store.bundled_manifest());
    agent_provision::sync_installed(home, folders, installed, &off, &bundled)
        .into_iter()
        .flat_map(|summary| summary.issues)
        .collect()
}

/// Saves a pasted or loaded definition as a global one (`~/.claude/agents/<name>.md`); an
/// existing one of that name only with `replace`. The copies in other programs follow; what
/// they left alone shows in the next listing.
#[tauri::command]
pub async fn create_sub_agent(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    text: String,
    replace: bool,
) -> Result<AgentDef, DefError> {
    let installed = installed_programs(app).await.map_err(DefError::Task)?;
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    let store = store.inner().clone();
    defs_blocking(manager, move |home| {
        let def = agent_defs::create(home, &text, replace)?;
        sync_all(
            home,
            &known_folders(sessions, &worktrees, &store),
            &installed,
            &store,
        );
        Ok(def)
    })
    .await
}

/// Deletes a global definition by name; project definitions stay. Its copies in other programs
/// go, and a file they replaced comes back.
#[tauri::command]
pub async fn delete_sub_agent(
    app: tauri::AppHandle,
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    name: String,
) -> Result<(), DefError> {
    let installed = installed_programs(app).await.map_err(DefError::Task)?;
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    let store = store.inner().clone();
    defs_blocking(manager, move |home| {
        agent_defs::delete(home, &name)?;
        sync_all(
            home,
            &known_folders(sessions, &worktrees, &store),
            &installed,
            &store,
        );
        Ok(())
    })
    .await
}

/// Sets the model (and for Codex CLI the reasoning effort) of one definition; `null` removes
/// the field. A project's file only with `confirmed`, and only in a folder the backend knows.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // One definition and its one change.
pub async fn set_sub_agent_model(
    window: tauri::Window,
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    program: DefProgram,
    name: String,
    folder: Option<PathBuf>,
    model: Option<String>,
    effort: Option<String>,
    confirmed: bool,
) -> Result<(), DefError> {
    main_store::check_main(window.label()).map_err(|_| DefError::WrongWindow)?;
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    let store = store.inner().clone();
    defs_blocking(manager, move |home| {
        if !folder_permitted(folder.as_deref(), sessions, &worktrees, &store) {
            return Err(DefError::NotFound(name));
        }
        let choice = ModelChoice { model, effort };
        agent_defs::set_model(home, program, &name, folder.as_deref(), &choice, confirmed)
    })
    .await
}

/// The default model per program and the programs switched off for copies.
#[tauri::command]
pub async fn sub_agent_settings(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<SubAgentSettings, MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_sub_agents())
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))
}

/// Saves them; every later session start takes the models, and the copies follow the switches.
#[tauri::command]
pub async fn save_sub_agent_settings(
    window: tauri::Window,
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    settings: SubAgentSettings,
) -> Result<(), MainStoreError> {
    main_store::check_main(window.label())?;
    let settings = main_store::validate_sub_agents(settings)?;
    let store = store.inner().clone();
    let home = manager.home().to_path_buf();
    let installed = installed_programs(window.app_handle().clone())
        .await
        .map_err(MainStoreError::Task)?;
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    let saved = settings.clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.save_sub_agents(saved)?;
        sync_all(
            &home,
            &known_folders(sessions, &worktrees, &store),
            &installed,
            &store,
        );
        Ok::<(), MainStoreError>(())
    })
    .await
    .map_err(|error| MainStoreError::Task(error.to_string()))??;
    manager.set_sub_agent_models(settings.models);
    Ok(())
}

/// Opens a definition's file in the default editor: the global one without `folder`, else that
/// project's, and only in a folder the backend knows, as for a model change. The path comes from
/// the backend's own listing, never from the window.
#[tauri::command]
pub async fn open_sub_agent(
    window: tauri::Window,
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    name: String,
    folder: Option<PathBuf>,
) -> Result<(), DefError> {
    main_store::check_main(window.label()).map_err(|_| DefError::WrongWindow)?;
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    let store = store.inner().clone();
    defs_blocking(manager, move |home| {
        if !folder_permitted(folder.as_deref(), sessions, &worktrees, &store) {
            return Err(DefError::NotFound(name));
        }
        let path = agent_defs::def_path(home, &name, folder.as_deref())?;
        desktop::open_text_file(&path).map_err(|source| DefError::Io { path, source })
    })
    .await
}

async fn figures_blocking<T: Send + 'static>(
    store: State<'_, Arc<FigureStore>>,
    work: impl FnOnce(&FigureStore) -> Result<T, FigureError> + Send + 'static,
) -> Result<T, FigureError> {
    let store = Arc::clone(store.inner());
    tauri::async_runtime::spawn_blocking(move || work(&store))
        .await
        .map_err(|error| FigureError::Task(error.to_string()))?
}

/// The chosen figure per sub-agent name; own images as checked `data:` URLs.
#[tauri::command]
pub async fn sub_agent_figures(
    store: State<'_, Arc<FigureStore>>,
) -> Result<BTreeMap<String, FigureView>, FigureError> {
    figures_blocking(store, |store| Ok(store.views())).await
}

/// Chooses a built-in figure, an own image (Base64 of the file, at most 2 MiB, PNG, GIF, WebP
/// or JPEG by its bytes) or the default for `name`; answers with every figure.
#[tauri::command]
pub async fn set_sub_agent_figure(
    store: State<'_, Arc<FigureStore>>,
    name: String,
    figure: FigureInput,
) -> Result<BTreeMap<String, FigureView>, FigureError> {
    figures_blocking(store, move |store| store.set(&name, figure)).await
}

/// The clipboard's image as the figure of `name`, scaled down and saved as PNG. Off the main
/// thread: reading the clipboard there may deadlock on Linux.
#[tauri::command]
pub async fn paste_sub_agent_figure(
    store: State<'_, Arc<FigureStore>>,
    name: String,
) -> Result<BTreeMap<String, FigureView>, FigureError> {
    figures_blocking(store, move |store| {
        let image = clipboard_image::read()
            .map_err(|error| FigureError::Clipboard(error.to_string()))?
            .ok_or(FigureError::NoImage)?;
        store.set_pasted(&name, image)
    })
    .await
}

// Workspace and scrollback (persist.rs). File access runs on a blocking thread because
// synchronous commands run on the main thread and 2 MiB of scrollback would make the window stutter.

async fn blocking<T: Send + 'static>(
    store: State<'_, Store>,
    work: impl FnOnce(&Store) -> Result<T, PersistError> + Send + 'static,
) -> Result<T, PersistError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || work(&store))
        .await
        .map_err(|error| PersistError::Task(error.to_string()))?
}

/// The workspace holds the queued messages Hangar pastes into agent sessions, so only the main
/// window may write or read it, like the main store (`main_store::check_main`).
fn check_workspace_window(window: &tauri::Window) -> Result<(), PersistError> {
    main_store::check_main(window.label()).map_err(|_| PersistError::WrongWindow)
}

#[tauri::command]
pub async fn save_workspace(
    window: tauri::Window,
    store: State<'_, Store>,
    state: Workspace,
) -> Result<(), PersistError> {
    check_workspace_window(&window)?;
    blocking(store, move |s| s.save_workspace(&state)).await
}

/// Whether the run before this one ended cleanly (exit_marker.rs): `false` after a crash, a kill
/// or a power loss, so the window can say why it restored the sessions. Main window only.
#[tauri::command]
pub fn last_exit_was_clean(
    window: tauri::Window,
    marker: State<'_, Arc<ExitMarker>>,
) -> Result<bool, MainStoreError> {
    main_store::check_main(window.label())?;
    Ok(marker.last_exit() == LastExit::Clean)
}

/// `null` if nothing is stored or the file is unusable (reason in the log).
#[tauri::command]
pub async fn load_workspace(
    window: tauri::Window,
    store: State<'_, Store>,
) -> Result<Option<Workspace>, PersistError> {
    check_workspace_window(&window)?;
    blocking(store, |s| Ok(s.load_workspace())).await
}

#[tauri::command]
pub async fn save_scrollback(
    store: State<'_, Store>,
    key: String,
    data: String,
) -> Result<(), PersistError> {
    blocking(store, move |s| s.save_scrollback(&key, &data)).await
}

#[tauri::command]
pub async fn load_scrollback(
    store: State<'_, Store>,
    key: String,
) -> Result<Option<String>, PersistError> {
    blocking(store, move |s| s.load_scrollback(&key)).await
}

#[tauri::command]
pub async fn delete_scrollback(store: State<'_, Store>, key: String) -> Result<(), PersistError> {
    blocking(store, move |s| s.delete_scrollback(&key)).await
}

#[tauri::command]
pub async fn clear_scrollbacks(store: State<'_, Store>) -> Result<(), PersistError> {
    blocking(store, Store::clear_scrollbacks).await
}

// The text of closed sessions (closed_scrollback.rs, ADR 0034). Main window only, like the
// workspace: the text is the person's terminal output. File access and the search run on a
// blocking thread.

async fn closed_blocking<T: Send + 'static>(
    window: &tauri::Window,
    store: State<'_, ClosedScrollback>,
    work: impl FnOnce(&ClosedScrollback) -> Result<T, ClosedScrollbackError> + Send + 'static,
) -> Result<T, ClosedScrollbackError> {
    main_store::check_main(window.label()).map_err(|_| ClosedScrollbackError::WrongWindow)?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || work(&store))
        .await
        .map_err(|error| ClosedScrollbackError::Task(error.to_string()))?
}

#[tauri::command]
pub async fn closed_scrollback_enabled(
    window: tauri::Window,
    store: State<'_, ClosedScrollback>,
) -> Result<bool, ClosedScrollbackError> {
    closed_blocking(&window, store, |s| Ok(s.enabled())).await
}

/// Off deletes every kept history.
#[tauri::command]
pub async fn closed_scrollback_set_enabled(
    window: tauri::Window,
    store: State<'_, ClosedScrollback>,
    enabled: bool,
) -> Result<(), ClosedScrollbackError> {
    closed_blocking(&window, store, move |s| s.set_enabled(enabled)).await
}

/// `kept` is `false` when the switch is off; `notice` is `true` once, after the first kept history.
#[tauri::command]
pub async fn closed_scrollback_save(
    window: tauri::Window,
    store: State<'_, ClosedScrollback>,
    entry: closed_scrollback::EntryInput,
    text: String,
) -> Result<closed_scrollback::SaveOutcome, ClosedScrollbackError> {
    closed_blocking(&window, store, move |s| {
        let kept = s.save(&entry, &text, std::time::SystemTime::now())?;
        // After a kept history, until the person answered: the window tells what is kept.
        let notice = kept && s.notice_pending();
        Ok(closed_scrollback::SaveOutcome { kept, notice })
    })
    .await
}

/// A newer call stops this one; `skip` names the keys of the open sessions.
#[tauri::command]
pub async fn closed_scrollback_search(
    window: tauri::Window,
    store: State<'_, ClosedScrollback>,
    query: String,
    case_sensitive: bool,
    skip: Vec<String>,
    limit: usize,
) -> Result<closed_scrollback::SearchResult, ClosedScrollbackError> {
    // Taken before the blocking thread starts, so the order of the calls decides.
    let generation = store.begin_search();
    closed_blocking(&window, store, move |s| {
        s.search(&query, case_sensitive, &skip, limit, generation)
    })
    .await
}

#[tauri::command]
pub async fn closed_scrollback_load(
    window: tauri::Window,
    store: State<'_, ClosedScrollback>,
    key: String,
) -> Result<Option<closed_scrollback::Entry>, ClosedScrollbackError> {
    closed_blocking(&window, store, move |s| s.load(&key)).await
}

#[tauri::command]
pub async fn closed_scrollback_clear(
    window: tauri::Window,
    store: State<'_, ClosedScrollback>,
) -> Result<(), ClosedScrollbackError> {
    closed_blocking(&window, store, ClosedScrollback::clear).await
}

// Notes per working folder (notes.rs, ADR 0004) and shared project notes (project_notes.rs,
// ADR 0006). `folder.shared` picks the store; both run on a blocking thread.

/// Both note stores, for one blocking call.
#[derive(Clone)]
pub struct Notes {
    pub private: NotesStore,
    pub shared: ProjectNotes,
}

impl Notes {
    fn dispatch<T>(
        &self,
        folder: &NoteFolder,
        private: impl FnOnce(&NotesStore) -> Result<T, NotesError>,
        shared: impl FnOnce(&ProjectNotes) -> Result<T, ProjectNotesError>,
    ) -> Result<T, NotesError> {
        if folder.shared {
            Ok(shared(&self.shared)?)
        } else {
            private(&self.private)
        }
    }
}

async fn notes_blocking<T: Send + 'static>(
    private: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    work: impl FnOnce(&Notes) -> Result<T, NotesError> + Send + 'static,
) -> Result<T, NotesError> {
    let notes = Notes {
        private: private.inner().clone(),
        shared: shared.inner().clone(),
    };
    tauri::async_runtime::spawn_blocking(move || work(&notes))
        .await
        .map_err(|error| NotesError::Task(error.to_string()))?
}

/// The panel window reaches the shared notes of its session's working folder only
/// ([`PanelScope::allows_folder`]); any other folder is answered as if it were no repository,
/// before anything touches it.
fn notes_in_scope(
    label: &str,
    scope: &PanelScope,
    folder: &NoteFolder,
) -> Result<(), ProjectNotesError> {
    if scope.allows_folder(label, folder) {
        Ok(())
    } else {
        Err(ProjectNotesError::NotRepository)
    }
}

#[tauri::command]
pub async fn list_note_folders(
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
) -> Result<Vec<FolderInfo>, NotesError> {
    notes_blocking(store, shared, |n| n.private.list_folders()).await
}

#[tauri::command]
pub async fn list_notes(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
) -> Result<Vec<NoteInfo>, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.list_notes(&folder),
            |p| p.list_notes(&folder),
        )
    })
    .await
}

#[tauri::command]
pub async fn read_note(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    id: String,
) -> Result<NoteText, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.read_note_versioned(&folder, &id),
            |p| p.read_note_versioned(&folder, &id),
        )
    })
    .await
}

/// Why the window gave up saving a note's text (ADR 0025): a fixed word, nothing of the note.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SaveGivenUp {
    /// The notes stayed busy in the other app through every try.
    Busy,
    /// The store refused the save with a code that trying again does not change.
    Refused,
    /// Any other failure.
    Failed,
}

/// The window could not save a note's text even after every try and a copy into the General
/// area. Only the reason is logged: no title, no path, no content.
#[tauri::command]
pub fn note_save_given_up(reason: SaveGivenUp) {
    eprintln!("hangar: a note's text could not be saved after every try ({reason:?})");
}

#[allow(clippy::too_many_arguments)] // One Tauri command: its states and one argument per field.
#[tauri::command]
pub async fn write_note(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    id: String,
    content: String,
    expected: Option<String>,
) -> Result<NoteWrite, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.write_note_checked(&folder, &id, &content, expected.as_deref()),
            // A shared note changed elsewhere is kept: the text becomes a copy (ADR 0036).
            |p| p.write_note_checked(&folder, &id, &content, expected.as_deref()),
        )
    })
    .await
}

#[tauri::command]
pub async fn create_note(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    telemetry: State<'_, TelemetryService>,
    folder: NoteFolder,
    title: String,
) -> Result<String, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    let created = notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.create_note(&folder, &title),
            |p| p.create_note(&folder, &title),
        )
    })
    .await?;
    count_feature(&telemetry, Feature::NotesCreated);
    Ok(created)
}

#[allow(clippy::too_many_arguments)] // One Tauri command: its states and one argument per field.
#[tauri::command]
pub async fn rename_note(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    id: String,
    title: String,
    expected: Option<String>,
) -> Result<NoteRename, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            // A private note's title lives in its folder's index, not in its file.
            |s| {
                s.rename_note(&folder, &id, &title)
                    .map(|()| NoteRename::Renamed { version: None })
            },
            |p| p.rename_note_checked(&folder, &id, &title, expected.as_deref()),
        )
    })
    .await
}

#[tauri::command]
pub async fn delete_note(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    id: String,
    expected: Option<String>,
) -> Result<NoteDelete, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.delete_note_checked(&folder, &id, expected.as_deref()),
            |p| p.delete_note_checked(&folder, &id, expected.as_deref()),
        )
    })
    .await
}

/// Shared notes sort by their last change and have no manual order: a no-op for them.
#[tauri::command]
pub async fn reorder_notes(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    ids: Vec<String>,
) -> Result<(), NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(&folder, |s| s.reorder_notes(&folder, &ids), |_| Ok(()))
    })
    .await
}

#[tauri::command]
pub async fn reveal_notes_folder(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
) -> Result<(), NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.reveal(&folder),
            |_| Err(ProjectNotesError::NoFile),
        )
    })
    .await
}

/// Case-insensitive substring search across all scopes (no regex), at most
/// [`crate::notes::MAX_SEARCH_RESULTS`] hits; shared notes of every project unlocked in this
/// run are decrypted in memory and included.
#[tauri::command]
pub async fn search_notes(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    query: String,
) -> Result<Vec<SearchHit>, NotesError> {
    let hits = notes_blocking(store, shared, move |n| {
        let private = n.private.search(&query)?;
        let shared = n.shared.search(&query)?;
        Ok(crate::notes::merge_hits(&query, private, shared))
    })
    .await?;
    // The panel sees the shared notes of its session's folder only (`notes_in_scope`).
    let label = window.label();
    Ok(hits
        .into_iter()
        .filter(|hit| scope.allows_hit(label, hit))
        .collect())
}

#[tauri::command]
pub async fn list_trash(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
) -> Result<Vec<TrashInfo>, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.list_trash(&folder),
            |p| p.list_trash(&folder),
        )
    })
    .await
}

/// Returns the restored note's ID (the old one unless it is taken again).
#[tauri::command]
pub async fn restore_note(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    id: String,
) -> Result<String, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.restore_note(&folder, &id),
            |p| p.restore_note(&folder, &id),
        )
    })
    .await
}

/// Moves a note between the private notes of a folder and its shared notes. Returns the new ID.
#[tauri::command]
pub async fn move_note(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    from: NoteFolder,
    id: String,
    to: NoteFolder,
) -> Result<String, NotesError> {
    notes_in_scope(window.label(), &scope, &from)?;
    notes_in_scope(window.label(), &scope, &to)?;
    notes_blocking(store, shared, move |n| {
        project_notes::move_note(&n.private, &n.shared, &from, &id, &to)
    })
    .await
}

/// Saves a note as `.md`: the backend opens the save dialog, so the window never chooses a path.
/// `None` when the dialog was cancelled, otherwise the path written.
#[tauri::command]
pub async fn export_note(
    scope: State<'_, PanelScope>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    id: String,
) -> Result<Option<String>, NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        let (title, content) = n.dispatch(
            &folder,
            |s| s.note_for_export(&folder, &id),
            |p| p.note_for_export(&folder, &id),
        )?;
        save_text(
            &app,
            &window,
            &export::note_file_name(&title),
            (export::NOTE_FILTER, export::NOTE_EXTENSION),
            &content,
        )
    })
    .await
}

/// Opens the save dialog for a file named `name` of type `filter` (label, extension) and writes
/// `content` there.
fn save_text(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    name: &str,
    filter: (&str, &str),
    content: &str,
) -> Result<Option<String>, NotesError> {
    use tauri_plugin_dialog::DialogExt as _;
    let chosen = app
        .dialog()
        .file()
        .set_parent(window)
        .set_file_name(name)
        .add_filter(filter.0, &[filter.1])
        .blocking_save_file();
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    let path = chosen.into_path().map_err(|_| ExportError::NotAPath)?;
    export::write(&path, content)?;
    Ok(Some(path.display().to_string()))
}

// Shared project notes: state, setup and unlocking (project_notes.rs, ADR 0006).

async fn shared_blocking<T: Send + 'static>(
    shared: State<'_, ProjectNotes>,
    work: impl FnOnce(&ProjectNotes) -> Result<T, ProjectNotesError> + Send + 'static,
) -> Result<T, ProjectNotesError> {
    let shared = shared.inner().clone();
    tauri::async_runtime::spawn_blocking(move || work(&shared))
        .await
        .map_err(|error| ProjectNotesError::Task(error.to_string()))?
}

/// State of the Shared group for the working folder `folder`. Resolves conflicted note files
/// first; `label` names the copies ("Title (label, Name)").
#[tauri::command]
pub async fn shared_notes_status(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    label: String,
    untitled: String,
) -> Result<SharedStatus, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    shared_blocking(shared, move |p| p.status(&folder, &label, &untitled)).await
}

/// First step of turning shared notes on: returns the notes recovery code to show once.
#[tauri::command]
pub async fn shared_notes_prepare(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
) -> Result<String, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    shared_blocking(shared, move |p| {
        p.prepare(&folder).map(|code| code.to_string())
    })
    .await
}

/// Saves the prepared recovery code as a text file. The backend opens the save dialog in
/// Documents (else Desktop) and refuses a place inside the repository or any other Git work tree,
/// where the code could be committed. `heading` is the first line, in the window's language.
#[tauri::command]
pub async fn shared_notes_save_code(
    scope: State<'_, PanelScope>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    heading: String,
) -> Result<project_notes::SaveCode, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    use tauri_plugin_dialog::DialogExt as _;
    let heading: String = heading
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect();
    let start = app
        .path()
        .document_dir()
        .or_else(|_| app.path().desktop_dir())
        .ok();
    shared_blocking(shared, move |p| {
        let code = p.pending_code(&folder)?;
        let root = p.root(&folder)?;
        let mut dialog = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(project_notes::CODE_FILE_NAME)
            .add_filter(
                project_notes::CODE_FILE_FILTER.0,
                &[project_notes::CODE_FILE_FILTER.1],
            );
        if let Some(start) = start {
            dialog = dialog.set_directory(start);
        }
        let Some(chosen) = dialog.blocking_save_file() else {
            return Ok(project_notes::SaveCode::Cancelled);
        };
        let Ok(path) = chosen.into_path() else {
            return Ok(project_notes::SaveCode::Cancelled);
        };
        if !project_notes::code_path_allowed(&root, &path) {
            return Ok(project_notes::SaveCode::InsideRepository);
        }
        let text = zeroize::Zeroizing::new(format!("{heading}\n\n{}\n", *code));
        export::write(&path, &text).map_err(|error| ProjectNotesError::Io {
            path: path.clone(),
            source: std::io::Error::other(error.to_string()),
        })?;
        Ok(project_notes::SaveCode::Saved {
            path: path.display().to_string(),
        })
    })
    .await
}

/// Copies the prepared recovery code, marked as secret for clipboard histories, and clears the
/// clipboard after a minute if it still holds the code.
#[tauri::command]
pub async fn shared_notes_copy_code(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    app: tauri::AppHandle,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
) -> Result<(), ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    use tauri_plugin_clipboard_manager::ClipboardExt as _;
    let code = shared_blocking(shared, move |p| p.pending_code(&folder)).await?;
    app.clipboard()
        .write_secret(code.as_str())
        .map_err(|error| ProjectNotesError::Task(error.to_string()))?;
    let spawned = std::thread::Builder::new()
        .name("notes-code-clipboard".to_owned())
        .spawn(move || {
            std::thread::sleep(project_notes::CODE_CLIPBOARD_TTL);
            let clipboard = app.clipboard();
            if let Ok(text) = clipboard.read_text() {
                let text = zeroize::Zeroizing::new(text);
                if text.trim() == code.as_str() {
                    let _ = clipboard.clear();
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("hangar: the clipboard will not be cleared: {error}");
    }
    Ok(())
}

/// The team this folder's shared notes belong to (ADR 0006, phase 2), for the window's team
/// lines; `null` without one.
#[tauri::command]
pub async fn shared_notes_team(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
) -> Result<Option<project_notes::TeamNotes>, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    shared_blocking(shared, move |p| p.team_notes(&folder)).await
}

/// Turns shared notes on for the team project this clone is linked to (owner or admin): the
/// relay stores the team's key ring first, then the files are written. No recovery code.
#[tauri::command]
pub async fn shared_notes_team_enable(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    label: String,
    untitled: String,
) -> Result<SharedStatus, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    shared_blocking(shared, move |p| p.enable_team(&folder, &label, &untitled)).await
}

/// Shares an unlocked solo vault with the team project this clone is linked to (owner or
/// admin); `vault.json` changes only after the relay stored the ring.
#[tauri::command]
pub async fn shared_notes_to_team(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    label: String,
    untitled: String,
) -> Result<SharedStatus, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    shared_blocking(shared, move |p| p.to_team(&folder, &label, &untitled)).await
}

/// Links this clone's main worktree to the team its shared notes belong to.
#[tauri::command]
pub async fn shared_notes_link(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    label: String,
    untitled: String,
) -> Result<SharedStatus, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    shared_blocking(shared, move |p| p.link_team(&folder, &label, &untitled)).await
}

/// The setup dialog closed without turning shared notes on: the prepared key and code go.
#[tauri::command]
pub async fn shared_notes_cancel(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
) -> Result<(), ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    shared_blocking(shared, move |p| p.cancel(&folder)).await
}

/// Second step, after "I saved it": writes the vault and stores the key; nothing is staged.
#[tauri::command]
pub async fn shared_notes_enable(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    label: String,
    untitled: String,
) -> Result<SharedStatus, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    shared_blocking(shared, move |p| p.enable(&folder, &label, &untitled)).await
}

/// Unlocks the shared notes on this computer with the notes recovery code.
#[tauri::command]
pub async fn shared_notes_unlock(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    code: String,
    label: String,
    untitled: String,
) -> Result<project_notes::Unlock, ProjectNotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    let code = zeroize::Zeroizing::new(code);
    shared_blocking(shared, move |p| p.unlock(&folder, &code, &label, &untitled)).await
}

// Detached side panel window (panel_window.rs, ADR 0007).

/// Opens the panel window with its fixed label and URL, at the remembered size and place when
/// that is still on a monitor, or brings it to the front if it is already open. Async: creating
/// a window from a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn open_panel_window(
    app: tauri::AppHandle,
    always_on_top: bool,
    bounds: Option<panel_window::Bounds>,
) -> Result<(), PanelWindowError> {
    let focus = |window: tauri::WebviewWindow| -> Result<(), PanelWindowError> {
        let _ = window.unminimize();
        window.show()?;
        window.set_focus()?;
        Ok(())
    };
    if let Some(window) = app.get_webview_window(panel_window::LABEL) {
        return focus(window);
    }
    let monitors: Vec<panel_window::Area> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor().max(0.1);
            let position = monitor.position();
            let size = monitor.size();
            panel_window::Area {
                x: f64::from(position.x) / scale,
                y: f64::from(position.y) / scale,
                width: f64::from(size.width) / scale,
                height: f64::from(size.height) / scale,
            }
        })
        .collect();
    let placement = panel_window::placement(bounds, &monitors);
    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        panel_window::LABEL,
        tauri::WebviewUrl::App(panel_window::URL.into()),
    )
    .title("Hangar")
    .inner_size(placement.width, placement.height)
    .min_inner_size(panel_window::MIN_WIDTH, panel_window::MIN_HEIGHT)
    .always_on_top(always_on_top);
    if let Some((x, y)) = placement.position {
        builder = builder.position(x, y);
    }
    match builder.build() {
        Ok(_) => Ok(()),
        // Two quick clicks: the other call created it meanwhile.
        Err(error) => match app.get_webview_window(panel_window::LABEL) {
            Some(window) => focus(window),
            None => Err(error.into()),
        },
    }
}

/// Keeps the panel window above other windows or not. Only the panel window calls it, for
/// itself: it holds this command instead of the general `set_always_on_top` permission.
#[tauri::command]
pub fn set_panel_on_top(
    window: tauri::WebviewWindow,
    on_top: bool,
) -> Result<(), PanelWindowError> {
    panel_window::check_sender(window.label())?;
    window.set_always_on_top(on_top)?;
    Ok(())
}

/// Closes the panel window: the calling window itself, never another one. The close runs the
/// window's own close handler, which saves pending input and then calls
/// [`destroy_panel_window`]. Instead of `core:window:allow-close`, whose command takes any
/// window's label.
#[tauri::command]
pub fn close_panel_window(window: tauri::WebviewWindow) -> Result<(), PanelWindowError> {
    panel_window::check_sender(window.label())?;
    window.close()?;
    Ok(())
}

/// Ends the panel window once its close handler saved pending input: the calling window itself,
/// never another one. Instead of `core:window:allow-destroy`.
#[tauri::command]
pub fn destroy_panel_window(window: tauri::WebviewWindow) -> Result<(), PanelWindowError> {
    panel_window::check_sender(window.label())?;
    window.destroy()?;
    Ok(())
}

/// The only way from the panel window to the main window: a validated [`PanelMessage`],
/// delivered as event `panel-message` to `main` alone. The panel window may not emit events
/// itself, so it cannot fake events such as `tray-quit`. Text goes to the session the main
/// window handed the panel only ([`PanelMessage::scoped`]).
#[tauri::command]
pub fn panel_to_main(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    scope: State<'_, PanelScope>,
    message: PanelMessage,
) -> Result<(), PanelWindowError> {
    panel_window::check_sender(window.label())?;
    message.validate()?;
    let message = message.scoped(&scope)?;
    if message.shows_main() {
        tray::show_main_window(&app);
    }
    app.emit_to(
        panel_window::MAIN_LABEL,
        panel_window::MESSAGE_EVENT,
        &message,
    )?;
    Ok(())
}

/// Shows the note's file selected in Explorer or Finder (Linux: its folder).
#[tauri::command]
pub async fn reveal_note(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    store: State<'_, NotesStore>,
    shared: State<'_, ProjectNotes>,
    folder: NoteFolder,
    id: String,
) -> Result<(), NotesError> {
    notes_in_scope(window.label(), &scope, &folder)?;
    notes_blocking(store, shared, move |n| {
        n.dispatch(
            &folder,
            |s| s.reveal_note(&folder, &id),
            |_| Err(ProjectNotesError::NoFile),
        )
    })
    .await
}

// Desktop notifications (notify.rs).

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NotificationActivated {
    session_id: SessionId,
}

/// Mirrors tauri-plugin-notification: see [`notify::app_id`].
fn notification_app_id(app: &tauri::AppHandle) -> String {
    let identifier = &app.config().identifier;
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(PathBuf::from))
        .unwrap_or_default();
    notify::app_id(identifier, &exe_dir).to_owned()
}

/// Brings the main window to the front and tells the frontend which session was meant.
fn activate_session(app: &tauri::AppHandle, id: SessionId) {
    tray::show_main_window(app);
    let _ = app.emit_to(
        panel_window::MAIN_LABEL,
        "notification-activated",
        NotificationActivated { session_id: id },
    );
}

/// `false` when the platform has no support or the toast failed; the reason goes to the log,
/// the texts do not.
#[tauri::command]
pub async fn notify_session(
    app: tauri::AppHandle,
    id: SessionId,
    title: String,
    body: String,
) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        let app_id = notification_app_id(&app);
        let handle = app.clone();
        let shown = app
            .state::<Notifier>()
            .show(&app_id, id, &title, &body, move || {
                activate_session(&handle, id);
            });
        shown.unwrap_or_else(|error| {
            eprintln!("hangar: notification not shown: {error}");
            false
        })
    })
    .await
    .unwrap_or(false)
}

// Session resources (resources.rs) and push to the phone (push.rs).

/// CPU, memory and GPU of every running session's process tree. The window asks every few seconds
/// while it is visible and the setting is on; nothing samples in between, and an answer younger
/// than a second is repeated.
#[tauri::command]
pub async fn session_resources(app: tauri::AppHandle) -> Vec<SessionResources> {
    tauri::async_runtime::spawn_blocking(move || {
        let now = std::time::Instant::now();
        app.state::<ResourceMonitor>().sample(
            now,
            || app.state::<SessionManager>().tree_usages(),
            || app.state::<GpuMonitor>().snapshot(now),
        )
    })
    .await
    .unwrap_or_default()
}

/// The limits of all sessions together (resource_limits.rs) and what this computer can offer.
#[tauri::command]
pub async fn resource_limits(
    window: tauri::Window,
    limits: State<'_, LimitsService>,
    manager: State<'_, SessionManager>,
) -> Result<LimitsView, LimitsError> {
    main_store::check_main(window.label())?;
    Ok(LimitsView {
        limits: limits.current(),
        cpu_supported: manager.cpu_limit_supported(),
        memory_total: crate::system_usage::total_memory(),
    })
}

/// Applies the limits to every running and future session and stores them.
#[tauri::command]
pub async fn save_resource_limits(
    window: tauri::Window,
    app: tauri::AppHandle,
    limits: ResourceLimits,
) -> Result<(), LimitsError> {
    main_store::check_main(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<LimitsService>().save(limits, |percent| {
            app.state::<SessionManager>().set_cpu_limit(percent)
        })
    })
    .await
    .map_err(|error| MainStoreError::Task(error.to_string()))?
}

/// Load of the whole machine (CPU, memory, GPU) for the sidebar's system bar. Asked like
/// `session_resources`: only while the window is visible and the setting is on.
#[tauri::command]
pub async fn system_usage(app: tauri::AppHandle) -> SystemUsage {
    tauri::async_runtime::spawn_blocking(move || {
        let now = std::time::Instant::now();
        app.state::<SystemMonitor>()
            .sample(now, || app.state::<GpuMonitor>().snapshot(now))
    })
    .await
    .unwrap_or_default()
}

/// Whether the machine runs on battery, read afresh (power.rs); later changes arrive as
/// `power-changed` events with the same shape. One system call, a few small sysfs files or, on
/// macOS, one `pmset` run of at most 2 s, hence on a blocking thread.
#[tauri::command]
pub async fn power_state(app: tauri::AppHandle) -> crate::power::PowerState {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<crate::power::PowerMonitor>()
            .refresh(crate::power::read())
    })
    .await
    .unwrap_or_default()
}

/// Whether the window is drawn without a graphics processor, where only the backend can tell
/// (Linux: the DRM drivers, `graphics.rs`); the window then saves energy as on battery. A few
/// sysfs links, read once at start.
#[tauri::command]
pub fn software_rendering() -> bool {
    crate::graphics::software_rendering()
}

/// The local LLM servers as last probed (local_llm.rs); later changes arrive as
/// `local-llm-changed` events with the same shape.
#[tauri::command]
pub fn local_llm_status(
    monitor: State<'_, crate::local_llm::LocalLlmMonitor>,
) -> crate::local_llm::LocalLlmState {
    monitor.current()
}

/// Probes both local LLM servers at once (the window calls it when it gains focus) and returns
/// the new state; a change also goes out as `local-llm-changed`. Up to four loopback requests of
/// at most 800 ms each, hence on a blocking thread.
#[tauri::command]
pub async fn local_llm_refresh(app: tauri::AppHandle) -> crate::local_llm::LocalLlmState {
    tauri::async_runtime::spawn_blocking(move || {
        let (state, changed) = app.state::<crate::local_llm::LocalLlmMonitor>().refresh();
        if changed {
            let _ = app.emit_to(
                crate::panel_window::MAIN_LABEL,
                crate::local_llm::EVENT,
                &state,
            );
        }
        state
    })
    .await
    .unwrap_or_default()
}

/// Stores a local server's API key in the OS keychain only, binds it to the address in effect and
/// probes at once with it. Main window only. Answers the new state of the servers, never the key.
#[tauri::command]
pub async fn set_local_server_key(
    window: tauri::Window,
    app: tauri::AppHandle,
    server: crate::start_model::LocalServer,
    value: String,
) -> Result<crate::local_llm::LocalLlmState, crate::cloud_models::KeyError> {
    main_store::check_main(window.label()).map_err(|_| SecretError::Denied("window".into()))?;
    let value = zeroize::Zeroizing::new(value);
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<std::sync::Arc<crate::local_keys::LocalKeys>>()
            .set(server, &value)?;
        // The key is bound to the address in effect now; at another address it is not sent.
        let book = app.state::<std::sync::Arc<crate::local_address::LocalAddressBook>>();
        // A new key is tried again at a service that refused the old one.
        book.forget_refusals();
        if let Err(error) = book.bind_key(server) {
            // Not bound means not usable: do not leave a key behind that nothing can place.
            let _ = app
                .state::<std::sync::Arc<crate::local_keys::LocalKeys>>()
                .delete(server);
            eprintln!("hangar: the {} key was not bound: {error}", server.name());
            return Err(crate::cloud_models::KeyError::Secret(SecretError::Task(
                "binding".into(),
            )));
        }
        Ok::<_, crate::cloud_models::KeyError>(refreshed(&app))
    })
    .await
    .map_err(|error| SecretError::Task(error.to_string()))?
}

/// Deletes a local server's API key from the keychain, then probes at once.
#[tauri::command]
pub async fn delete_local_server_key(
    window: tauri::Window,
    app: tauri::AppHandle,
    server: crate::start_model::LocalServer,
) -> Result<crate::local_llm::LocalLlmState, crate::cloud_models::KeyError> {
    main_store::check_main(window.label()).map_err(|_| SecretError::Denied("window".into()))?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<std::sync::Arc<crate::local_keys::LocalKeys>>()
            .delete(server)?;
        // Nothing to bind any more; a failed write here only leaves a binding without a key.
        let book = app.state::<std::sync::Arc<crate::local_address::LocalAddressBook>>();
        book.forget_refusals();
        let _ = book.unbind_key(server);
        Ok::<_, crate::cloud_models::KeyError>(refreshed(&app))
    })
    .await
    .map_err(|error| SecretError::Task(error.to_string()))?
}

/// Whether a server answers, with its models or with a question for its key.
fn answers(state: &crate::local_llm::ServerState) -> bool {
    use crate::local_llm::Hint;
    state.running || !matches!(state.hint, None | Some(Hint::AppOnly))
}

/// Starts a local server where that is safe and documented (local_start.rs) and waits until it
/// answers. Which program runs is decided here, never by the window. Main window only. Answers the
/// new state.
#[tauri::command]
pub async fn start_local_server(
    window: tauri::Window,
    app: tauri::AppHandle,
    gate: State<'_, std::sync::Arc<crate::local_start::StartGate>>,
    server: crate::start_model::LocalServer,
) -> Result<crate::local_llm::LocalLlmState, crate::local_start::StartError> {
    use crate::local_start::{self, StartError};
    main_store::check_main(window.label()).map_err(|_| StartError::Unsupported)?;
    let gate = std::sync::Arc::clone(&gate);
    tauri::async_runtime::spawn_blocking(move || {
        // One start per server at a time: a second one answers `busy` at once.
        gate.run(server, || {
            let state = refreshed(&app);
            if answers(state.server(server)) {
                return Ok(state);
            }
            if !state.server(server).startable {
                return Err(StartError::Unsupported);
            }
            let launch = local_start::start_launch(server, &local_start::Places::current())
                .ok_or(StartError::NoTool)?;
            local_start::start(&launch, local_start::LIMITS, || {
                answers(refreshed(&app).server(server))
            })?;
            Ok(refreshed(&app))
        })
    })
    .await
    .map_err(|_| StartError::Failed)?
}

/// Opens the app of a local server whose models Hangar cannot manage (local_start.rs). Main
/// window only.
#[tauri::command]
pub async fn open_local_app(
    window: tauri::Window,
    server: crate::start_model::LocalServer,
) -> Result<(), crate::local_start::StartError> {
    use crate::local_start::{self, StartError};
    main_store::check_main(window.label()).map_err(|_| StartError::Unsupported)?;
    tauri::async_runtime::spawn_blocking(move || {
        let launch = local_start::app_launch(server, &local_start::Places::current())
            .ok_or(StartError::NoTool)?;
        local_start::open(&launch)
    })
    .await
    .map_err(|_| StartError::Failed)?
}

/// Probes the local servers and sends the new state when it changed.
fn refreshed(app: &tauri::AppHandle) -> crate::local_llm::LocalLlmState {
    let (state, changed) = app.state::<crate::local_llm::LocalLlmMonitor>().refresh();
    if changed {
        let _ = app.emit_to(
            crate::panel_window::MAIN_LABEL,
            crate::local_llm::EVENT,
            &state,
        );
    }
    state
}

/// The local servers' addresses for Settings (local_address.rs): the one set or the default.
/// Main window only: an address decides where the prompts of local sessions go.
#[tauri::command]
pub fn local_servers(
    window: tauri::Window,
    book: State<'_, std::sync::Arc<crate::local_address::LocalAddressBook>>,
) -> Result<crate::local_address::AddressesView, crate::local_address::LocalServersError> {
    main_store::check_main(window.label())
        .map_err(|_| crate::local_address::LocalServersError::WrongWindow)?;
    Ok(book.current().view())
}

/// Sets a local server's address (`None` or blank: the default), then probes at once with it.
/// Answers the addresses and the new probe; a change of the servers' state also goes out as
/// `local-llm-changed`, so the top bar and the start menu follow without a restart.
#[tauri::command]
pub async fn set_local_server_address(
    window: tauri::Window,
    app: tauri::AppHandle,
    server: crate::start_model::LocalServer,
    address: Option<String>,
) -> Result<crate::local_address::LocalServersSaved, crate::local_address::LocalServersError> {
    main_store::check_main(window.label())
        .map_err(|_| crate::local_address::LocalServersError::WrongWindow)?;
    tauri::async_runtime::spawn_blocking(move || {
        let book = app.state::<std::sync::Arc<crate::local_address::LocalAddressBook>>();
        let addresses = book.set(server, address.as_deref())?;
        book.forget_refusals();
        let (state, changed) = app.state::<crate::local_llm::LocalLlmMonitor>().refresh();
        if changed {
            let _ = app.emit_to(
                crate::panel_window::MAIN_LABEL,
                crate::local_llm::EVENT,
                &state,
            );
        }
        Ok(crate::local_address::LocalServersSaved {
            addresses: addresses.view(),
            state,
        })
    })
    .await
    .map_err(|error| crate::local_address::LocalServersError::Task(error.to_string()))?
}

/// Whether Hangar's website answers right now (website_status.rs; the top bar asks every few
/// minutes). One request to the fixed address with a time limit; the window cannot name another.
#[tauri::command]
pub async fn website_status() -> crate::website_status::WebsiteStatus {
    crate::website_status::check(crate::website_status::TIMEOUT).await
}

/// The waiting sessions on the Linux launcher icon (launcher_badge.rs); `false` elsewhere and
/// when the session bus cannot be reached. On a blocking thread: the first call connects.
#[tauri::command]
pub async fn set_launcher_count(app: tauri::AppHandle, count: u32) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<crate::launcher_badge::LauncherBadge>()
            .set(count)
    })
    .await
    .unwrap_or(false)
}

/// How this copy gets its updates; see [`update_channel`].
#[derive(serde::Serialize)]
pub struct UpdateSource {
    channel: &'static str,
    /// The entry of latest.json to ask for; `None`: the plugin picks it by itself.
    target: Option<&'static str>,
}

/// How this copy gets its updates (package_update.rs): `plugin` everywhere but in a Linux package.
#[tauri::command]
pub async fn update_channel() -> UpdateSource {
    #[cfg(target_os = "linux")]
    {
        use crate::package_update::{bundle_format, detect_channel, Format, UpdateChannel};
        // An unknown channel must not replace anything, hence `managed` on failure.
        let channel = tauri::async_runtime::spawn_blocking(detect_channel)
            .await
            .unwrap_or(UpdateChannel::Managed);
        UpdateSource {
            channel: match channel {
                UpdateChannel::Plugin => "plugin",
                UpdateChannel::Package => "package",
                UpdateChannel::Managed => "managed",
            },
            target: bundle_format().map(Format::update_target),
        }
    }
    #[cfg(not(target_os = "linux"))]
    UpdateSource {
        channel: "plugin",
        target: None,
    }
}

/// Progress of a package download; `total` is `None` when the server names no size.
#[derive(Clone, serde::Serialize)]
pub struct PackageProgress {
    received: u64,
    total: Option<u64>,
}

/// Downloads the update `rid` (a tauri-plugin-updater resource of this window, from `check`) and
/// installs it as a `.deb` or `.rpm` (package_update.rs). The plugin checks the signature after
/// the download, the root part again before it installs. Answers `installed`, `cancelled`, `denied`
/// or `manual`. Only from the main window.
#[tauri::command]
pub async fn install_package_update(
    webview: tauri::WebviewWindow,
    rid: tauri::ResourceId,
    on_progress: Channel<PackageProgress>,
) -> Result<&'static str, String> {
    crate::main_store::check_main(webview.label()).map_err(|error| error.to_string())?;
    #[cfg(target_os = "linux")]
    {
        use crate::package_update::{self, Outcome};
        if !package_update::can_ask() {
            return Ok("manual");
        }
        let update = webview
            .resources_table()
            .get::<tauri_plugin_updater::Update>(rid)
            .map_err(|error| error.to_string())?;
        let mut received = 0_u64;
        let package = update
            .download(
                |chunk, total| {
                    received += chunk as u64;
                    let _ = on_progress.send(PackageProgress { received, total });
                },
                || {},
            )
            .await
            .map_err(|error| error.to_string())?;
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            package_update::install(&package, &update.version, &update.signature)
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
        Ok(match outcome {
            Outcome::Installed => "installed",
            Outcome::Cancelled => "cancelled",
            Outcome::Denied => "denied",
            Outcome::Manual => "manual",
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (rid, on_progress);
        Err("Hangar is not installed from a Linux package".to_owned())
    }
}

/// The keychain may take a moment or ask the user, hence on a blocking thread.
async fn push_blocking<T: Send + 'static>(
    app: tauri::AppHandle,
    work: impl FnOnce(&PushService) -> Result<T, PushError> + Send + 'static,
) -> Result<T, PushError> {
    tauri::async_runtime::spawn_blocking(move || work(&app.state::<PushService>()))
        .await
        .map_err(|_| PushError::Task)?
}

/// The push settings and which secrets are stored (never their values).
#[tauri::command]
pub async fn push_settings(app: tauri::AppHandle) -> Result<PushView, PushError> {
    push_blocking(app, PushService::view).await
}

/// Saves the push settings; secrets go to the keychain only.
#[tauri::command]
pub async fn push_save(app: tauri::AppHandle, input: PushInput) -> Result<PushView, PushError> {
    push_blocking(app, move |push| push.save(input)).await
}

/// Sends `text` once with the saved settings; at most one test every few seconds.
#[tauri::command]
pub async fn push_test(app: tauri::AppHandle, text: String) -> Result<(), PushError> {
    let (client, request) = push_blocking(app, move |push| {
        let request = push.for_test(&text, std::time::Instant::now())?;
        Ok((push.client()?, request))
    })
    .await?;
    push::deliver(&client, request).await
}

/// A push for a session's new state; `false` when none was due (see
/// [`PushService::for_session`]). `template` is the window's translated sentence with one
/// `{name}`; the backend fills in the session's program and number (or its name, if allowed).
#[tauri::command]
pub async fn push_session(
    app: tauri::AppHandle,
    id: SessionId,
    event: PushEvent,
    template: String,
) -> Result<bool, PushError> {
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<SessionManager>();
        let sessions: Vec<(SessionId, String, String)> = manager
            .list()
            .into_iter()
            .map(|info| (info.id, info.profile_id, info.title))
            .collect();
        let names = push::session_names(&sessions, &manager.profile_names(), id)
            .ok_or(PushError::UnknownSession)?;
        let push = app.state::<PushService>();
        match push.for_session(id, event, &template, &names, std::time::Instant::now())? {
            Some(request) => Ok::<_, PushError>(Some((push.client()?, request))),
            None => Ok(None),
        }
    })
    .await
    .map_err(|_| PushError::Task)??;
    let Some((client, request)) = prepared else {
        return Ok(false);
    };
    push::deliver(&client, request).await?;
    Ok(true)
}

// Git and worktrees (git.rs, worktree.rs), on a blocking thread because git may take seconds.

/// Whether git and Node.js are installed (tools.rs). The window hides what needs a missing tool;
/// `refresh` looks a missing one up again (the window regained focus, git may be installed now).
#[tauri::command]
pub async fn tool_availability(
    refresh: bool,
) -> Result<crate::tools::Availability, crate::git::GitError> {
    tauri::async_runtime::spawn_blocking(move || crate::tools::availability(refresh))
        .await
        .map_err(|error| GitError::Task(error.to_string()))
}

/// Branch per folder, read from the files under `.git`; no process.
#[tauri::command]
pub async fn git_branches(paths: Vec<String>) -> Result<HashMap<String, Option<String>>, GitError> {
    tauri::async_runtime::spawn_blocking(move || git::branches(&paths))
        .await
        .map_err(|error| GitError::Task(error.to_string()))?
}

/// Repository place per folder for the project overview (`git::RepoPlace`): the work tree and
/// the repository's main folder, read from `.git` files without a process, like `git_branches`.
#[tauri::command]
pub async fn git_repo_places(
    paths: Vec<String>,
) -> Result<HashMap<String, Option<git::RepoPlace>>, GitError> {
    tauri::async_runtime::spawn_blocking(move || git::repo_places(&paths))
        .await
        .map_err(|error| GitError::Task(error.to_string()))?
}

/// A git read of a session's folder failed: the session is unknown, or git itself failed.
#[derive(Debug, thiserror::Error)]
pub enum SessionGitError {
    #[error("Unknown session {0}")]
    UnknownSession(SessionId),
    #[error(transparent)]
    Git(#[from] GitError),
}

impl Serialize for SessionGitError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Git(error) => error.serialize(serializer),
            Self::UnknownSession(_) => serializer.serialize_str(&self.to_string()),
        }
    }
}

/// The working folder of session `id`. The git reads name a session, never a folder: git runs
/// programs a repository's config names (fsmonitor, filters), so a window must not be able to
/// point it at any folder it likes, and the side panel cannot start sessions at all.
pub fn session_folder(manager: &SessionManager, id: SessionId) -> Result<PathBuf, SessionGitError> {
    manager
        .list()
        .into_iter()
        .find(|info| info.id == id)
        .map(|info| info.cwd)
        .ok_or(SessionGitError::UnknownSession(id))
}

/// Runs one git read in the folder of session `id` (with `root`: the main folder of its
/// repository, as `git_repo_places` names it) on a blocking thread.
async fn session_git<T: Send + 'static>(
    manager: &SessionManager,
    id: SessionId,
    root: bool,
    work: impl FnOnce(&Git, &std::path::Path) -> Result<T, GitError> + Send + 'static,
) -> Result<T, SessionGitError> {
    let cwd = session_folder(manager, id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let folder = if root {
            let key = cwd.to_string_lossy().into_owned();
            git::repo_places(std::slice::from_ref(&key))?
                .remove(&key)
                .flatten()
                .map_or(cwd, |place| PathBuf::from(place.root))
        } else {
            cwd
        };
        Ok(work(&Git::locate()?, &folder)?)
    })
    .await
    .map_err(|error| SessionGitError::Git(GitError::Task(error.to_string())))?
}

/// The panel window reaches only the session the main window handed it ([`PanelScope`]); any
/// other id is answered like an unknown session.
fn in_scope(window: &tauri::Window, scope: &PanelScope, id: SessionId) -> bool {
    scope.allows(window.label(), id)
}

#[tauri::command]
pub async fn git_diff(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    id: SessionId,
) -> Result<GitDiff, SessionGitError> {
    if !in_scope(&window, &scope, id) {
        return Err(SessionGitError::UnknownSession(id));
    }
    session_git(&manager, id, false, git::diff).await
}

/// How many files `git_diff` would list for the session's folder (`None`: no repository), for
/// the notice when a session is done; costs one `git status` instead of the whole diff.
#[tauri::command]
pub async fn git_changed_count(
    manager: Manager<'_>,
    id: SessionId,
) -> Result<Option<u32>, SessionGitError> {
    session_git(&manager, id, false, git::changed_count).await
}

/// The user's own commits in the repositories of `folders`, for the activity calendar
/// (git_activity.rs). Folders that are no repository are skipped, not reported. No session
/// names these folders, so only those the backend knows itself count ([`known_folders`]: the
/// sessions' folders and the main repositories of worktree sessions, favorites and recent
/// folders, exactly what the calendar asks for); the
/// window can narrow the folders git runs in, never point it at another one.
#[tauri::command]
pub async fn git_activity(
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    folders: Vec<PathBuf>,
) -> Result<GitActivity, ActivityError> {
    if folders.len() > git_activity::MAX_FOLDERS {
        return Err(ActivityError::TooManyFolders);
    }
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let folders = activity_folders(&folders, sessions, &worktrees, &store);
        git_activity::activity(&Git::locate()?, &folders)
    })
    .await
    .map_err(|error| ActivityError::Git(GitError::Task(error.to_string())))?
}

/// The folders of `requested` the calendar may read: those the backend knows itself.
fn activity_folders(
    requested: &[PathBuf],
    sessions: Vec<PathBuf>,
    worktrees: &std::path::Path,
    store: &MainStore,
) -> Vec<PathBuf> {
    agent_provision::permitted(requested, &known_folders(sessions, worktrees, store))
}

/// A working phase of a session ended (`from`, `to` in Unix ms); the window reports one event
/// per phase, never per output chunk. Only times: the backend adds the session's details.
#[tauri::command]
pub async fn log_work_phase(
    work_log: State<'_, WorkLog>,
    id: SessionId,
    from: i64,
    to: i64,
) -> Result<(), WorkLogError> {
    let log = work_log.inner().clone();
    tauri::async_runtime::spawn_blocking(move || log.phase(id, from, to, work_log::now_ms()))
        .await
        .map_err(|error| WorkLogError::Task(error.to_string()))?
}

/// The daily review of one local day, `[start, end)` in Unix ms as the window computed it
/// (daily_review.rs, ADR 0011). `open_changes`: also what is uncommitted right now when the day
/// is a past one (the morning summary of yesterday).
#[tauri::command]
pub async fn daily_review(
    work_log: State<'_, WorkLog>,
    start: i64,
    end: i64,
    open_changes: Option<bool>,
) -> Result<DailyReview, ReviewError> {
    let log = work_log.inner().clone();
    let open_now = open_changes.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let git = Git::locate().ok();
        daily_review::review(&log, git.as_ref(), start, end, work_log::now_ms(), open_now)
    })
    .await
    .map_err(|error| ReviewError::Task(error.to_string()))?
}

/// One page of the commits reachable from HEAD of the session's folder (git_history.rs); with
/// `root`, of its repository's main folder (the project overview). `limit` is clamped to 1..=100.
#[tauri::command]
pub async fn git_log(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    id: SessionId,
    skip: u32,
    limit: u32,
    root: Option<bool>,
) -> Result<GitLog, SessionGitError> {
    if !in_scope(&window, &scope, id) {
        return Err(SessionGitError::UnknownSession(id));
    }
    session_git(&manager, id, root.unwrap_or(false), move |git, cwd| {
        git_history::log(git, cwd, skip, limit)
    })
    .await
}

/// The changes of one commit against its first parent, in the shape of `git_diff`'s answer plus
/// the commit's header. `sha` must be 7 to 64 hex characters.
#[tauri::command]
pub async fn git_commit_diff(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    id: SessionId,
    sha: String,
) -> Result<GitCommitDiff, SessionGitError> {
    if !in_scope(&window, &scope, id) {
        return Err(SessionGitError::UnknownSession(id));
    }
    session_git(&manager, id, false, move |git, cwd| {
        git_history::commit_diff(git, cwd, &sha)
    })
    .await
}

/// The working folder of a session, for the git actions: the window names only the session.
fn action_folder(manager: &SessionManager, id: SessionId) -> Result<PathBuf, ActionError> {
    manager
        .list()
        .into_iter()
        .find(|info| info.id == id)
        .map(|info| info.cwd)
        .ok_or(ActionError::UnknownSession(id))
}

/// Runs one git action (git_actions.rs) on a blocking thread, in the session's folder.
async fn git_action<T: Send + 'static>(
    window: &tauri::Window,
    scope: &PanelScope,
    manager: &SessionManager,
    id: SessionId,
    work: impl FnOnce(&Git, &std::path::Path) -> Result<T, ActionError> + Send + 'static,
) -> Result<T, ActionError> {
    if !in_scope(window, scope, id) {
        return Err(ActionError::UnknownSession(id));
    }
    let cwd = action_folder(manager, id)?;
    tauri::async_runtime::spawn_blocking(move || work(&Git::locate()?, &cwd))
        .await
        .map_err(|error| ActionError::Task(error.to_string()))?
}

/// Stages files of the session's repository; `paths` relative to its root, as `git_diff` lists
/// them. The repository's hooks do not run.
#[tauri::command]
pub async fn git_stage(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    id: SessionId,
    paths: Vec<String>,
) -> Result<(), ActionError> {
    git_action(&window, &scope, &manager, id, move |git, cwd| {
        git_actions::stage(git, cwd, &paths)
    })
    .await
}

/// Takes files of the session's repository out of the index again; the work tree stays. The
/// repository's hooks do not run.
#[tauri::command]
pub async fn git_unstage(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    id: SessionId,
    paths: Vec<String>,
) -> Result<(), ActionError> {
    git_action(&window, &scope, &manager, id, move |git, cwd| {
        git_actions::unstage(git, cwd, &paths)
    })
    .await
}

/// Throws away the changes of files (untracked ones are deleted); the window asks first. Paths
/// through links are refused, the repository's hooks do not run.
#[tauri::command]
pub async fn git_discard(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    id: SessionId,
    paths: Vec<String>,
) -> Result<(), ActionError> {
    git_action(&window, &scope, &manager, id, move |git, cwd| {
        git_actions::discard(git, cwd, &paths)
    })
    .await
}

/// Commits what is staged in the session's repository; hooks run as configured. Nothing is
/// committed when the staged changes seem to hold a secret: the answer names the files and kinds
/// and the index's tree (ADR 0015), and the person may commit anyway by handing that tree back as
/// `allow_tree`.
#[tauri::command]
pub async fn git_commit(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    id: SessionId,
    message: String,
    allow_tree: Option<String>,
) -> Result<CommitOutcome, ActionError> {
    git_action(&window, &scope, &manager, id, move |git, cwd| {
        git_actions::commit_checked(git, cwd, &message, allow_tree.as_deref())
    })
    .await
}

// Timeline of a session's work tree (git_snapshots.rs). Windows name the session by ID only: its
// folder comes from the session manager and its workspace key from the binding the main window
// sets with `snapshot_bind`, so the panel window can reach no other session's snapshots.

/// Emitted to the main and the panel window with the session ID whenever its snapshots change.
pub const SNAPSHOTS_CHANGED: &str = "snapshots-changed";

/// Runs one snapshot call on a blocking thread, with the side repositories below Hangar's local
/// data folder.
async fn snapshot_call<T: Send + 'static>(
    app: tauri::AppHandle,
    work: impl FnOnce(&Snapshots, &SnapshotEnv<'_>) -> Result<T, SnapshotError> + Send + 'static,
) -> Result<T, SnapshotError> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = app
            .path()
            .app_local_data_dir()
            .map_err(|error| SnapshotError::DataFolder(error.to_string()))?
            .join(git_snapshots::FOLDER);
        let git = Git::locate()?;
        work(
            app.state::<Snapshots>().inner(),
            &SnapshotEnv::new(&git, &folder),
        )
    })
    .await
    .map_err(|error| SnapshotError::Task(error.to_string()))?
}

/// The running sessions with their folders, and which of them the window reports as working.
fn snapshot_neighbours(manager: &SessionManager, team: &TeamService) -> Neighbours {
    Neighbours {
        sessions: manager
            .list()
            .into_iter()
            .map(|info| (info.id, info.cwd))
            .collect(),
        working: team.working_sessions(),
    }
}

fn snapshots_changed(app: &tauri::AppHandle, id: SessionId) {
    // Only the windows that show a timeline; one that misses it reads it again on its next
    // refresh.
    for label in [panel_window::MAIN_LABEL, panel_window::LABEL] {
        let _ = app.emit_to(label, SNAPSHOTS_CHANGED, id);
    }
}

/// Binds the session's workspace key, which names its snapshots across restarts; the main window
/// calls it once it knows both. A session keeps its key, and a key of another running session is
/// refused.
#[tauri::command]
pub fn snapshot_bind(
    snapshots: State<'_, Snapshots>,
    manager: Manager<'_>,
    id: SessionId,
    key: String,
) -> Result<(), SnapshotError> {
    let sessions = manager.list();
    let cwd = sessions
        .iter()
        .find(|info| info.id == id)
        .map(|info| info.cwd.clone())
        .ok_or(SnapshotError::UnknownSession(id))?;
    snapshots.bind(id, &key, &cwd, &|other| {
        sessions.iter().any(|info| info.id == other)
    })
}

/// Takes a snapshot of the session's work tree after an agent step (the window calls it when the
/// session stops working). `prompt`: the agent's last prompt, kept cut with the snapshot.
#[tauri::command]
pub async fn snapshot_take(
    app: tauri::AppHandle,
    id: SessionId,
    prompt: Option<String>,
) -> Result<TakeOutcome, SnapshotError> {
    let notify = app.clone();
    let outcome = snapshot_call(app, move |snapshots, env| {
        snapshots.take(env, id, prompt.as_deref().unwrap_or_default())
    })
    .await;
    // A skipped or failed step changes the timeline's note too.
    if !matches!(
        outcome,
        Ok(TakeOutcome::Unchanged | TakeOutcome::NotARepository)
    ) {
        snapshots_changed(&notify, id);
    }
    outcome
}

/// The session's snapshots, newest first, why its newest step was not saved, and the other
/// sessions in its work tree.
#[tauri::command]
pub async fn snapshot_list(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    app: tauri::AppHandle,
    manager: Manager<'_>,
    team: State<'_, TeamService>,
    id: SessionId,
) -> Result<SnapshotList, SnapshotError> {
    if !in_scope(&window, &scope, id) {
        return Err(SnapshotError::UnknownSession(id));
    }
    let neighbours = snapshot_neighbours(&manager, &team);
    snapshot_call(app, move |snapshots, env| {
        snapshots.list(env, id, &neighbours)
    })
    .await
}

/// What one step changed, in the shape of `git_diff`'s answer.
#[tauri::command]
pub async fn snapshot_diff(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    app: tauri::AppHandle,
    id: SessionId,
    number: u64,
) -> Result<GitDiff, SnapshotError> {
    if !in_scope(&window, &scope, id) {
        return Err(SnapshotError::UnknownSession(id));
    }
    snapshot_call(app, move |snapshots, env| snapshots.diff(env, id, number)).await
}

/// Makes the session's work tree match a snapshot after saving the current state; the window
/// asks first. Refused while a session in the same work tree is working; paths through links,
/// files that need a filter and folders in the way are refused, hooks and filters do not run.
#[tauri::command]
pub async fn snapshot_restore(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    app: tauri::AppHandle,
    id: SessionId,
    number: u64,
) -> Result<RestoreOutcome, SnapshotError> {
    if !in_scope(&window, &scope, id) {
        return Err(SnapshotError::UnknownSession(id));
    }
    let notify = app.clone();
    let states = app.clone();
    let outcome = snapshot_call(app, move |snapshots, env| {
        // Read again for the last look right before the first write.
        let neighbours = || {
            snapshot_neighbours(
                &states.state::<SessionManager>(),
                &states.state::<TeamService>(),
            )
        };
        snapshots.restore(env, id, number, &neighbours)
    })
    .await;
    // Even a failed jump may have saved the current state as its undo point.
    snapshots_changed(&notify, id);
    outcome
}

/// Deletes the session's snapshots and its key; the window calls it once the session is closed,
/// or on quit when sessions are not restored. Works after the session ended: the binding keeps
/// its folder. Scoped like [`snapshot_restore`]: a window may forget only a session it may address.
#[tauri::command]
pub async fn snapshot_forget(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    app: tauri::AppHandle,
    id: SessionId,
) -> Result<(), SnapshotError> {
    if !in_scope(&window, &scope, id) {
        return Err(SnapshotError::UnknownSession(id));
    }
    let notify = app.clone();
    snapshot_call(app, move |snapshots, env| snapshots.forget(env, id)).await?;
    snapshots_changed(&notify, id);
    Ok(())
}

/// One folder of a session's file tree (file_tree.rs). The window names only the session and a
/// `/` separated path below its folder; the folder itself comes from the session manager. A
/// folder that does not answer within [`file_tree::COMMAND_TIMEOUT`] is reported as an error;
/// its thread keeps the folder claimed until it ends.
#[tauri::command]
pub async fn list_session_folder(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    tree: State<'_, FileTree>,
    id: SessionId,
    relative: String,
) -> Result<FolderListing, FileTreeError> {
    if !in_scope(&window, &scope, id) {
        return Err(FileTreeError::UnknownSession(id));
    }
    let cwd = manager
        .list()
        .into_iter()
        .find(|info| info.id == id)
        .map(|info| info.cwd)
        .ok_or(FileTreeError::UnknownSession(id))?;
    let claim = tree.in_flight.claim(id, &relative)?;
    let tree = tree.inner().clone();
    let task = tauri::async_runtime::spawn_blocking(move || {
        let _claim = claim;
        // Without git the tree still lists; only the ignored marks are missing.
        let git = Git::locate().ok();
        tree.list(&cwd, &relative, git.as_ref())
    });
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| FileTreeError::Task(error.to_string()))?,
        Err(_) => Err(FileTreeError::TimedOut),
    }
}

/// Opens a local dev server address a session printed in the default browser. Only loopback
/// http(s) addresses with an explicit port pass (`desktop::local_dev_url`), so the frontend cannot
/// open arbitrary pages or programs through it.
#[tauri::command]
pub async fn open_local_url(url: String) -> Result<(), String> {
    let url = crate::desktop::local_dev_url(&url)
        .ok_or_else(|| "not a local dev server address".to_string())?;
    tauri::async_runtime::spawn_blocking(move || crate::desktop::open_url(&url))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

// Paths and addresses clicked in the terminal (path_links.rs).

/// File, folder or nothing for each of at most 64 local absolute paths a session printed, so the
/// terminal underlines only paths that exist. Never reads a file.
#[tauri::command]
pub async fn stat_paths(paths: Vec<String>) -> Result<Vec<Option<PathKind>>, PathLinkError> {
    if paths.len() > path_links::MAX_PATHS {
        return Err(PathLinkError::TooMany);
    }
    let task = tauri::async_runtime::spawn_blocking(move || path_links::kinds(&paths));
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| PathLinkError::Task(error.to_string()))?,
        Err(_) => Err(PathLinkError::TimedOut),
    }
}

/// Opens a path clicked in the terminal: a folder in the file manager, a file in its default
/// program when it is plainly harmless (path_links.rs), anything else selected in the file
/// manager. Only from the focused window, since it follows a click.
#[tauri::command]
pub async fn open_path(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<Opened, PathLinkError> {
    if !window.is_focused().unwrap_or(false) {
        return Err(PathLinkError::NotFocused);
    }
    let task = tauri::async_runtime::spawn_blocking(move || path_links::open(&path));
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| PathLinkError::Task(error.to_string()))?,
        Err(_) => Err(PathLinkError::TimedOut),
    }
}

/// Opens a plain http(s) address clicked in the terminal in the default browser; only from the
/// focused window.
#[tauri::command]
pub async fn open_web_url(window: tauri::WebviewWindow, url: String) -> Result<(), PathLinkError> {
    if !window.is_focused().unwrap_or(false) {
        return Err(PathLinkError::NotFocused);
    }
    let url = path_links::web_url(&url).ok_or(PathLinkError::NotWeb)?;
    tauri::async_runtime::spawn_blocking(move || desktop::open_url(&url))
        .await
        .map_err(|error| PathLinkError::Task(error.to_string()))?
        .map_err(PathLinkError::Open)
}

/// Every path below a session's folder for the file tree's filter (file_tree.rs, `PathIndex`):
/// bounded in number, depth and time, ignored files left out. Takes only the session's ID.
#[tauri::command]
pub async fn list_session_paths(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    tree: State<'_, FileTree>,
    id: SessionId,
) -> Result<PathIndex, FileTreeError> {
    if !in_scope(&window, &scope, id) {
        return Err(FileTreeError::UnknownSession(id));
    }
    let cwd = manager
        .list()
        .into_iter()
        .find(|info| info.id == id)
        .map(|info| info.cwd)
        .ok_or(FileTreeError::UnknownSession(id))?;
    let claim = tree.in_flight.claim(id, file_tree::INDEX_FLIGHT_KEY)?;
    let tree = tree.inner().clone();
    let task = tauri::async_runtime::spawn_blocking(move || {
        let _claim = claim;
        let git = Git::locate().ok();
        tree.index(&cwd, git.as_ref())
    });
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| FileTreeError::Task(error.to_string()))?,
        Err(_) => Err(FileTreeError::TimedOut),
    }
}

/// The second brain of a folder (brain.rs, ADR 0040): its folders, files and notes with the
/// notes' links and the files git saw changed together, bounded in number, depth, bytes read and
/// time. The main window names a folder, but only one the backend knows itself is read (a
/// session's, a favorite or a recent one, [`brain_folder`]); `check_folder` then refuses shares,
/// devices, drive roots and the home folder. No file content reaches the window, only paths and
/// links between them.
#[tauri::command]
pub async fn project_brain(
    manager: Manager<'_>,
    store: State<'_, MainStore>,
    data: State<'_, Store>,
    tree: State<'_, FileTree>,
    folder: String,
) -> Result<BrainGraph, BrainError> {
    let sessions = session_folders(&manager);
    let worktrees = worktrees_dir(&data);
    let store = store.inner().clone();
    let tree = tree.inner().clone();
    let task = tauri::async_runtime::spawn_blocking(move || {
        let known = brain_folder(Path::new(&folder), sessions, &worktrees, &store)
            .ok_or(BrainError::UnknownFolder)?;
        let root = brain::check_folder(&known)?;
        let _flight = brain::Flight::claim(&root)?;
        let git = Git::locate().ok();
        let index = tree.index(&root, git.as_ref())?;
        Ok(brain::build(&root, index, git.as_ref()))
    });
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| BrainError::Task(error.to_string()))?,
        Err(_) => Err(BrainError::TimedOut),
    }
}

/// The folder the second brain may read for `requested`: one the backend knows itself (a
/// session's, its worktree's repository, a favorite or a recent one), in the backend's spelling;
/// `None` for any other, so a window can never list an arbitrary folder.
fn brain_folder(
    requested: &Path,
    sessions: Vec<PathBuf>,
    worktrees: &Path,
    store: &MainStore,
) -> Option<PathBuf> {
    agent_provision::permitted(
        &[requested.to_path_buf()],
        &known_folders(sessions, worktrees, store),
    )
    .into_iter()
    .next()
}

/// Opens the session's folder (the root of its file tree) in Explorer, Finder or the Linux file
/// manager. Takes only the session's ID: the backend looks up the folder itself, so the frontend
/// can never name a path to open.
#[tauri::command]
pub async fn reveal_session_folder(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    telemetry: State<'_, TelemetryService>,
    id: SessionId,
) -> Result<(), FileTreeError> {
    if !in_scope(&window, &scope, id) {
        return Err(FileTreeError::UnknownSession(id));
    }
    let cwd = manager
        .list()
        .into_iter()
        .find(|info| info.id == id)
        .map(|info| info.cwd)
        .ok_or(FileTreeError::UnknownSession(id))?;
    let task = tauri::async_runtime::spawn_blocking(move || {
        if !cwd.is_dir() {
            return Err(FileTreeError::NotAFolder);
        }
        crate::desktop::open_folder(&cwd).map_err(FileTreeError::Io)
    });
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => {
            joined.map_err(|error| FileTreeError::Task(error.to_string()))??;
            count_feature(&telemetry, Feature::FolderRevealed);
            Ok(())
        }
        Err(_) => Err(FileTreeError::TimedOut),
    }
}

// Read-only file viewer windows (file_viewer.rs).

/// Opens a viewer for one file of a session's tree, or brings the open one to the front. The
/// main window names the session and the file's `/` separated path as `list_session_folder`
/// takes it; the window gets a fresh label and is bound to that file in [`Viewers`]. Async:
/// creating a window from a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn open_file_viewer(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    viewers: State<'_, Viewers>,
    session_id: SessionId,
    path: String,
) -> Result<(), FileViewerError> {
    file_viewer::check_opener(window.label())?;
    if !scope.allows(window.label(), session_id) {
        return Err(FileViewerError::UnknownSession(session_id));
    }
    let cwd = manager
        .list()
        .into_iter()
        .find(|info| info.id == session_id)
        .map(|info| info.cwd)
        .ok_or(FileViewerError::UnknownSession(session_id))?;
    let task = tauri::async_runtime::spawn_blocking(move || {
        file_viewer::resolve_file(&cwd, &path).map(|(root, absolute)| Target {
            session_id,
            root,
            path: absolute,
            relative: path,
        })
    });
    let target = match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| FileViewerError::Task(error.to_string()))??,
        Err(_) => return Err(FileViewerError::TimedOut),
    };
    let title = target.name();
    let label = match viewers.claim(target) {
        Claim::Existing(label) => {
            // Missing only while the other call is still creating it.
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.unminimize();
                window.show()?;
                window.set_focus()?;
            }
            return Ok(());
        }
        Claim::New(label) => label,
        Claim::Full => return Err(FileViewerError::TooManyWindows),
    };
    let built = tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::App(file_viewer::URL.into()),
    )
    .title(title)
    .inner_size(file_viewer::WIDTH, file_viewer::HEIGHT)
    .min_inner_size(file_viewer::MIN_WIDTH, file_viewer::MIN_HEIGHT)
    .resizable(true)
    .build();
    match built {
        Ok(window) => {
            let viewers = viewers.inner().clone();
            let closed = label.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::Destroyed = event {
                    viewers.remove(&closed);
                }
            });
            count_feature(&app.state::<TelemetryService>(), Feature::FileViewerOpened);
            Ok(())
        }
        Err(error) => {
            viewers.remove(&label);
            Err(error.into())
        }
    }
}

/// The content of the file the calling viewer window was opened for, read again on every call.
/// The window names no path: its label alone selects the file.
#[tauri::command]
pub async fn file_viewer_content(
    window: tauri::WebviewWindow,
    viewers: State<'_, Viewers>,
) -> Result<FileContent, FileViewerError> {
    file_viewer::check_sender(window.label())?;
    let target = viewers
        .target(window.label())
        .ok_or(FileViewerError::UnknownWindow)?;
    let task = tauri::async_runtime::spawn_blocking(move || file_viewer::read_target(&target));
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| FileViewerError::Task(error.to_string()))?,
        Err(_) => Err(FileViewerError::TimedOut),
    }
}

/// The calling viewer's target, looked up by its label only.
fn viewer_target(
    window: &tauri::WebviewWindow,
    viewers: &Viewers,
) -> Result<Target, FileViewerError> {
    file_viewer::check_sender(window.label())?;
    viewers
        .target(window.label())
        .ok_or(FileViewerError::UnknownWindow)
}

/// Size and time of the last change of the calling viewer's file; the window asks every second
/// while it is visible and reads the file again when the stamp changed (live refresh).
#[tauri::command]
pub async fn file_viewer_stamp(
    window: tauri::WebviewWindow,
    viewers: State<'_, Viewers>,
) -> Result<FileStamp, FileViewerError> {
    let target = viewer_target(&window, &viewers)?;
    let task = tauri::async_runtime::spawn_blocking(move || file_viewer::stamp_target(&target));
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| FileViewerError::Task(error.to_string()))?,
        Err(_) => Err(FileViewerError::TimedOut),
    }
}

/// The calling viewer's file against the last commit (`git diff HEAD -- <file>`).
#[tauri::command]
pub async fn file_viewer_diff(
    window: tauri::WebviewWindow,
    viewers: State<'_, Viewers>,
) -> Result<HeadDiff, FileViewerError> {
    let target = viewer_target(&window, &viewers)?;
    let task = tauri::async_runtime::spawn_blocking(move || {
        file_viewer::head_diff(&Git::locate()?, &target)
    });
    match tokio::time::timeout(file_tree::COMMAND_TIMEOUT, task).await {
        Ok(joined) => joined.map_err(|error| FileViewerError::Task(error.to_string()))?,
        Err(_) => Err(FileViewerError::TimedOut),
    }
}

/// Opens a link of the Markdown preview in the default browser: only from a viewer window that
/// still has its file, and only plain http(s) addresses ([`file_viewer::checked_link`]).
#[tauri::command]
pub async fn file_viewer_open_link(
    window: tauri::WebviewWindow,
    viewers: State<'_, Viewers>,
    url: String,
) -> Result<(), FileViewerError> {
    viewer_target(&window, &viewers)?;
    let url = file_viewer::checked_link(&url)?;
    // A link follows a click in the viewer, so the viewer has the focus; a page that opens
    // links on its own (in the background, in a loop) gets nothing.
    if !window.is_focused()? || !viewers.allow_link(window.label(), std::time::Instant::now()) {
        return Err(FileViewerError::LinkRefused);
    }
    tauri::async_runtime::spawn_blocking(move || desktop::open_url(&url))
        .await
        .map_err(|error| FileViewerError::Task(error.to_string()))?
        .map_err(FileViewerError::Open)
}

fn worktrees_dir(store: &Store) -> PathBuf {
    store.dir().join(worktree::DIR_NAME)
}

/// The new worktree counts as in use for the cleanup until a session works in it.
#[tauri::command]
pub async fn create_worktree(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    cwd: PathBuf,
    label: String,
) -> Result<Worktree, WorktreeError> {
    // No session exists yet, so the folder comes from the window; at least never a share, a
    // device or a link to one, which git would contact before any other check
    // (no_links::folder_place).
    if crate::no_links::folder_place(&cwd) == crate::no_links::FolderPlace::Remote {
        return Err(GitError::InvalidPath("a network share or device path").into());
    }
    let base = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let created = worktree::create(&Git::locate()?, &base, &cwd, &label)?;
        app.state::<worktree_cleanup::PendingWorktrees>()
            .add(&created.path, std::time::Instant::now());
        Ok(created)
    })
    .await
    .map_err(|error| GitError::Task(error.to_string()))?
}

/// Never forces: what stays is reported in `reason`. The claims let go of the worktree first
/// (watcher closed, running git call finished), since Windows keeps a watched folder open, and
/// take it back when it stays.
#[tauri::command]
pub async fn remove_worktree(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    worktree: Worktree,
) -> Result<Removal, WorktreeError> {
    let base = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        worktree::check_shape(&worktree)?;
        worktree::check_managed(&base, &worktree.path, &worktree.repo_root)?;
        app.state::<worktree_cleanup::PendingWorktrees>()
            .remove(&worktree.path);
        let claims = app.state::<ClaimsService>();
        let released = claims.release(&worktree.path);
        let removal = Git::locate()
            .map_err(WorktreeError::from)
            .and_then(|git| worktree::remove(&git, &base, &worktree));
        // The worktree stays: its sessions keep their overlap warnings.
        if !removal.as_ref().is_ok_and(|removal| removal.removed) {
            claims.unrelease(released);
        }
        removal
    })
    .await
    .map_err(|error| GitError::Task(error.to_string()))?
}

// GitHub issues and pull requests through the GitHub CLI (github.rs, ADR 0032). gh and git run
// on a blocking thread; nothing is pushed except by `github_create_pr`.

/// Whether the GitHub functions work for `cwd`: a GitHub remote, gh installed and signed in.
#[tauri::command]
pub async fn github_status(
    store: State<'_, Store>,
    cwd: PathBuf,
) -> Result<crate::github::Readiness, crate::github::GithubError> {
    use crate::github;
    let data = store.dir().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(git) = Git::locate() else {
            return Ok(github::Readiness::NotARepository);
        };
        let facts = github::repo_facts(&git, &cwd);
        let dir = github::work_dir(&data)?;
        Ok(github::readiness(&facts, github::Gh::locate(), |gh| {
            github::signed_in(&gh, &dir)
        }))
    })
    .await
    .map_err(|error| crate::github::GithubError::Task(error.to_string()))?
}

/// The open issues of the repository of `cwd`, optionally searched.
#[tauri::command]
pub async fn github_issues(
    store: State<'_, Store>,
    cwd: PathBuf,
    search: Option<String>,
) -> Result<Vec<crate::github::Issue>, crate::github::GithubError> {
    use crate::github::{self, GithubError};
    let data = store.dir().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let gh = github::Gh::locate().ok_or(GithubError::NotInstalled)?;
        let dir = github::work_dir(&data)?;
        github::list_issues(&gh, &Git::locate()?, &dir, &cwd, search.as_deref())
    })
    .await
    .map_err(|error| crate::github::GithubError::Task(error.to_string()))?
}

/// What a Hangar worktree's branch offers for a pull request (session menu, Changes tab).
#[tauri::command]
pub async fn github_pr_offer(
    store: State<'_, Store>,
    worktree: Worktree,
) -> Result<crate::github::PrOffer, crate::github::GithubError> {
    use crate::github;
    let data = store.dir().to_path_buf();
    let worktrees = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let state = github::pr_target(&Git::locate()?, &worktrees, &worktree)?;
        let dir = github::work_dir(&data)?;
        Ok(github::pr_offer(state, github::Gh::locate(), |gh| {
            github::signed_in(&gh, &dir)
        }))
    })
    .await
    .map_err(|error| crate::github::GithubError::Task(error.to_string()))?
}

/// The suggested pull request of a worktree's branch: its commits and, for a branch made from an
/// issue, the issue.
#[tauri::command]
pub async fn github_pr_draft(
    store: State<'_, Store>,
    worktree: Worktree,
) -> Result<crate::github::PrDraft, crate::github::GithubError> {
    use crate::github::{self, GithubError};
    let data = store.dir().to_path_buf();
    let worktrees = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let gh = github::Gh::locate().ok_or(GithubError::NotInstalled)?;
        let dir = github::work_dir(&data)?;
        github::pr_draft(&gh, &Git::locate()?, &dir, &worktrees, &worktree)
    })
    .await
    .map_err(|error| crate::github::GithubError::Task(error.to_string()))?
}

/// The one call that pushes: after the click in the pull request dialog, the branch goes to its
/// GitHub remote (never forced) and gh creates the pull request.
#[tauri::command]
pub async fn github_create_pr(
    store: State<'_, Store>,
    worktree: Worktree,
    title: String,
    body: String,
) -> Result<crate::github::PrCreated, crate::github::GithubError> {
    use crate::github::{self, GithubError};
    let data = store.dir().to_path_buf();
    let worktrees = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let gh = github::Gh::locate().ok_or(GithubError::NotInstalled)?;
        let dir = github::work_dir(&data)?;
        github::create_pull_request(
            &gh,
            &Git::locate()?,
            &dir,
            &worktrees,
            &worktree,
            &title,
            &body,
            github::GITHUB_PUSH,
        )
    })
    .await
    .map_err(|error| crate::github::GithubError::Task(error.to_string()))?
}

// Worktree cleanup (worktree_cleanup.rs). Contract: agent-workflow-features.md, "Worktree
// cleanup".

/// Folders that occupy a worktree: every session's folder (running or ended, still in the
/// list), every saved session's folder and worktree, which a restart brings back, and the
/// worktrees created for a session that has not started yet ([`worktree_cleanup::PendingWorktrees`]).
fn occupied_folders(app: &tauri::AppHandle, store: &Store) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut occupied: Vec<PathBuf> = app
        .state::<SessionManager>()
        .list()
        .into_iter()
        .map(|info| info.cwd)
        .collect();
    let mut roots = Vec::new();
    if let Some(workspace) = store.load_workspace() {
        for session in workspace.sessions {
            occupied.push(session.cwd);
            if let Some(worktree) = session.worktree {
                occupied.push(worktree.path);
                roots.push(worktree.repo_root);
            }
        }
    }
    let occupied = app
        .state::<worktree_cleanup::PendingWorktrees>()
        .with_pending(
            occupied,
            std::time::Instant::now(),
            worktree_cleanup::PENDING_TIMEOUT,
        );
    (occupied, roots)
}

/// The worktrees Hangar created, each with its state. `folders` are the window's folders whose
/// repositories count too (recent folders, favorites, sessions' repositories), at most
/// [`worktree_cleanup::MAX_FOLDERS`]; a missing worktree folder is only found through them.
#[tauri::command]
pub async fn list_hangar_worktrees(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    folders: Vec<PathBuf>,
) -> Result<Vec<worktree_cleanup::CleanupEntry>, WorktreeError> {
    if folders.len() > worktree_cleanup::MAX_FOLDERS {
        return Err(GitError::TooManyPaths.into());
    }
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let git = Git::locate()?;
        let base = worktrees_dir(&store);
        let (occupied, roots) = occupied_folders(&app, &store);
        let cx = worktree_cleanup::Context {
            git: &git,
            base: &base,
            occupied: &occupied,
        };
        Ok(worktree_cleanup::list(&cx, &folders, &roots))
    })
    .await
    .map_err(|error| GitError::Task(error.to_string()))?
}

/// Size of one worktree folder below Hangar's worktrees folder, bounded in files and time.
#[tauri::command]
pub async fn hangar_worktree_size(
    store: State<'_, Store>,
    path: PathBuf,
) -> Result<worktree_cleanup::WorktreeSize, WorktreeError> {
    let base = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        worktree_cleanup::check_measurable(&base, &path)?;
        Ok(worktree_cleanup::measure(
            &path,
            worktree_cleanup::SIZE_MAX_FILES,
            worktree_cleanup::SIZE_BUDGET,
        ))
    })
    .await
    .map_err(|error| GitError::Task(error.to_string()))?
}

/// Checks the state again and removes the worktree only when it is still merged or clean.
#[tauri::command]
pub async fn remove_hangar_worktree(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    path: PathBuf,
    repo_root: PathBuf,
) -> Result<worktree_cleanup::CleanupOutcome, WorktreeError> {
    clean_up_worktree(
        app,
        &store,
        path,
        repo_root,
        worktree_cleanup::Action::Remove,
    )
    .await
}

/// Checks the state again and drops git's record only when the folder is still missing.
#[tauri::command]
pub async fn prune_hangar_worktree(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    path: PathBuf,
    repo_root: PathBuf,
) -> Result<worktree_cleanup::CleanupOutcome, WorktreeError> {
    clean_up_worktree(
        app,
        &store,
        path,
        repo_root,
        worktree_cleanup::Action::Prune,
    )
    .await
}

/// Like [`remove_worktree`], the claims let go of the folder first and take it back when it
/// stays.
async fn clean_up_worktree(
    app: tauri::AppHandle,
    store: &Store,
    path: PathBuf,
    repo_root: PathBuf,
    action: worktree_cleanup::Action,
) -> Result<worktree_cleanup::CleanupOutcome, WorktreeError> {
    let store = store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let git = Git::locate()?;
        let base = worktrees_dir(&store);
        worktree::check_managed(&base, &path, &repo_root)?;
        let (occupied, _roots) = occupied_folders(&app, &store);
        let cx = worktree_cleanup::Context {
            git: &git,
            base: &base,
            occupied: &occupied,
        };
        let claims = app.state::<ClaimsService>();
        let released = claims.release(&path);
        let outcome = worktree_cleanup::clean_up(&cx, &path, &repo_root, action);
        if !outcome.as_ref().is_ok_and(|outcome| outcome.done) {
            claims.unrelease(released);
        }
        outcome
    })
    .await
    .map_err(|error| GitError::Task(error.to_string()))?
}

// Agent arena (arena.rs), on a blocking thread because git and the test command take time.

/// One worktree per agent label from the current commit of the repository around `cwd`. Like
/// `create_worktree`, never on a share or a device, and each new worktree counts as in use for
/// the cleanup until its contestant's session works in it.
#[tauri::command]
pub async fn arena_create(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    cwd: PathBuf,
    labels: Vec<String>,
) -> Result<arena::Arena, ArenaError> {
    if crate::no_links::folder_place(&cwd) == crate::no_links::FolderPlace::Remote {
        return Err(GitError::InvalidPath("a network share or device path").into());
    }
    let base = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let created = arena::create(&Git::locate()?, &base, &cwd, &labels)?;
        let pending = app.state::<worktree_cleanup::PendingWorktrees>();
        let now = std::time::Instant::now();
        for worktree in &created.worktrees {
            pending.add(&worktree.path, now);
        }
        Ok(created)
    })
    .await
    .map_err(|error| ArenaError::from(GitError::Task(error.to_string())))?
}

/// A contestant's changed files and lines against the arena's base commit.
#[tauri::command]
pub async fn arena_diff_stat(
    store: State<'_, Store>,
    worktree: Worktree,
    base_commit: String,
) -> Result<arena::DiffStat, ArenaError> {
    let base = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        arena::diff_stat(&Git::locate()?, &base, &worktree, &base_commit)
    })
    .await
    .map_err(|error| ArenaError::from(GitError::Task(error.to_string())))?
}

/// Takes the winner's changes over into the project folder, uncommitted; refuses shared files.
/// `files` is the list the user confirmed; changes that differ from it by now are refused.
#[tauri::command]
pub async fn arena_apply(
    store: State<'_, Store>,
    worktree: Worktree,
    base_commit: String,
    files: Vec<String>,
) -> Result<arena::ApplyOutcome, ArenaError> {
    let base = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        arena::apply(&Git::locate()?, &base, &worktree, &base_commit, &files)
    })
    .await
    .map_err(|error| ArenaError::from(GitError::Task(error.to_string())))?
}

/// Removes a contestant's worktree and branch with its changes, after the user confirmed it.
/// The claims let go of the folder first, as for `remove_worktree`.
#[tauri::command]
pub async fn arena_discard(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    worktree: Worktree,
) -> Result<(), ArenaError> {
    let base = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        worktree::check_shape(&worktree)?;
        worktree::check_managed(&base, &worktree.path, &worktree.repo_root)?;
        app.state::<worktree_cleanup::PendingWorktrees>()
            .remove(&worktree.path);
        let claims = app.state::<ClaimsService>();
        let released = claims.release(&worktree.path);
        let result = Git::locate()
            .map_err(ArenaError::from)
            .and_then(|git| arena::discard(&git, &base, &worktree));
        if result.is_err() {
            claims.unrelease(released);
        }
        result
    })
    .await
    .map_err(|error| ArenaError::from(GitError::Task(error.to_string())))?
}

/// The user's test command in a contestant's worktree (argv without a shell, with a time limit).
#[tauri::command]
pub async fn arena_run_tests(
    store: State<'_, Store>,
    worktree: Worktree,
    command: String,
) -> Result<arena::TestRun, ArenaError> {
    let base = worktrees_dir(&store);
    tauri::async_runtime::spawn_blocking(move || {
        arena::run_tests(&base, &worktree, &command, arena::TEST_TIMEOUT)
    })
    .await
    .map_err(|error| ArenaError::from(GitError::Task(error.to_string())))?
}

// Local claims (claims.rs, claims_service.rs). Contract: team-service-v1.md, step A.

/// Turns the observation of the sessions' changed files on or off. While on, the backend emits
/// `claims-changed` to the main window with every new [`ClaimsSnapshot`].
#[tauri::command]
pub fn configure_claims(claims: State<'_, ClaimsService>, enabled: bool) {
    claims.configure(enabled);
}

/// The newest snapshot, for a window that starts listening late.
#[tauri::command]
pub fn claims_snapshot(claims: State<'_, ClaimsService>) -> ClaimsSnapshot {
    claims.snapshot()
}

// Agent gate (gate.rs, gate_service.rs). Contract: team-service-v1.md, step B.

/// Turns the agent gate on or off (the window's setting). Only agents started while it is on get
/// the hook; turning it off lets every waiting edit through. Emits the payload-free `gate-changed`
/// signal whenever the waiting edits change; the window then reads `gate_snapshot`.
#[tauri::command]
pub fn configure_gate(gate: State<'_, GateService>, enabled: bool) {
    gate.configure(enabled);
}

#[tauri::command]
pub fn gate_snapshot(gate: State<'_, GateService>) -> GateSnapshot {
    gate.snapshot()
}

/// The sessions whose agent shows a permission or input dialog right now, as its notice hooks
/// reported it (ADR 0016). Main window only; the payload-free `permission-waits-changed` signal
/// says when to read it again.
#[tauri::command]
pub fn permission_waiting(
    window: tauri::Window,
    gate: State<'_, GateService>,
) -> Result<Vec<SessionId>, PanelWindowError> {
    panel_window::check_main(window.label())?;
    Ok(gate.permission_waiting())
}

/// The person pressed a key in session `id` that answers a dialog (Enter, Esc, a digit) while its
/// agent's hooks reported one: the signal goes (ADR 0016). Main window only.
#[tauri::command]
pub fn permission_answered(
    window: tauri::Window,
    gate: State<'_, GateService>,
    id: SessionId,
) -> Result<(), PanelWindowError> {
    panel_window::check_main(window.label())?;
    gate.permission_answered(id);
    Ok(())
}

/// The sessions whose agent ended its turn and waits at its prompt, as its notice hooks reported
/// it (ADR 0014, ADR 0016). Main window only; read again on the same `permission-waits-changed`
/// signal as `permission_waiting`.
#[tauri::command]
pub fn agents_at_prompt(
    window: tauri::Window,
    gate: State<'_, GateService>,
) -> Result<Vec<SessionId>, PanelWindowError> {
    panel_window::check_main(window.label())?;
    Ok(gate.agents_at_prompt())
}

/// The sessions whose agent's last turn ended on an API error, with its kind and the server's
/// words, cleaned and cut (ADR 0016). Main window only: the text never reaches another window.
/// Read again on the same `permission-waits-changed` signal as `permission_waiting`.
#[tauri::command]
pub fn turn_failures(
    window: tauri::Window,
    gate: State<'_, GateService>,
) -> Result<Vec<SessionFailure>, PanelWindowError> {
    panel_window::check_main(window.label())?;
    Ok(gate.turn_failures())
}

/// The person closed the failure notice of session `id` (ADR 0016). Main window only.
#[tauri::command]
pub fn dismiss_turn_failure(
    window: tauri::Window,
    gate: State<'_, GateService>,
    id: SessionId,
) -> Result<(), PanelWindowError> {
    panel_window::check_main(window.label())?;
    gate.dismiss_failure(id);
    Ok(())
}

/// The person's answer to a waiting edit; `false` when it no longer waits (answered, timed out,
/// session ended). On a blocking thread: an "always" answer writes the rules file.
#[tauri::command]
pub async fn answer_gate(
    gate: State<'_, GateService>,
    id: u64,
    answer: Answer,
) -> Result<bool, ()> {
    let gate = gate.inner().clone();
    Ok(
        tauri::async_runtime::spawn_blocking(move || gate.answer(id, answer))
            .await
            .unwrap_or(false),
    )
}

/// The person's gate rules, per project (`gate_rules.rs`).
#[tauri::command]
pub fn gate_rules(gate: State<'_, GateService>) -> Vec<GateRule> {
    gate.rules()
}

/// Deletes a gate rule; `false` when no rule has that id. On a blocking thread: it rewrites the
/// rules file.
#[tauri::command]
pub async fn delete_gate_rule(gate: State<'_, GateService>, id: u64) -> Result<bool, ()> {
    let gate = gate.inner().clone();
    Ok(
        tauri::async_runtime::spawn_blocking(move || gate.delete_rule(id))
            .await
            .unwrap_or(false),
    )
}

/// Turns the command guard on or off (the window's setting; on by default). It applies at once,
/// also to running team sessions; turning it off lets every held shell command go on.
#[tauri::command]
pub fn configure_command_guard(gate: State<'_, GateService>, enabled: bool) {
    gate.configure_command_guard(enabled);
}

/// The command guard's rules file, its rules and what could not be read in it. On a blocking
/// thread: it reads the rules file.
#[tauri::command]
pub async fn command_guard_info(gate: State<'_, GateService>) -> Result<GuardInfo, String> {
    let gate = gate.inner().clone();
    tauri::async_runtime::spawn_blocking(move || gate.command_guard_info())
        .await
        .map_err(|error| error.to_string())
}

/// Hangar's entry in Kimi Code's configuration (`kimi_hook.rs`). On a blocking thread: it reads
/// the file and searches the PATH.
#[tauri::command]
pub async fn kimi_hook(app: tauri::AppHandle) -> Result<EntryView, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<SessionManager>().kimi_hook())
        .await
        .map_err(|error| error.to_string())
}

/// The person's switch for that entry. The error is a kind the window has a text for.
#[tauri::command]
pub async fn set_kimi_hook(app: tauri::AppHandle, on: bool) -> Result<EntryView, EntryProblem> {
    tauri::async_runtime::spawn_blocking(move || app.state::<SessionManager>().set_kimi_hook(on))
        .await
        .unwrap_or(Err(EntryProblem::WriteFailed))
}

// Hangar account (account.rs, account_service.rs). Contract: hangar-account-api.md. Every change
// of the state is signalled as the payload-free `account-changed`; the window then reads
// `account_status`.

/// The sign-in state; reads a stored sign-in from the keychain on the first call.
#[tauri::command]
pub async fn account_status(
    account: State<'_, AccountService>,
) -> Result<AccountView, AccountError> {
    Ok(account.status().await)
}

/// Starts the device flow: shows a code and opens the confirmation page in the browser.
#[tauri::command]
pub async fn account_sign_in(
    account: State<'_, AccountService>,
) -> Result<AccountView, AccountError> {
    account.sign_in().await
}

#[tauri::command]
pub fn account_cancel_sign_in(account: State<'_, AccountService>) -> AccountView {
    account.cancel_sign_in()
}

/// Drops the tokens on this device only (the server has no revoke endpoint).
#[tauri::command]
pub async fn account_sign_out(
    account: State<'_, AccountService>,
) -> Result<AccountView, AccountError> {
    account.sign_out().await
}

/// The signed-in person's profile picture as a `data:` URL, `null` without one. Separate from
/// the view, which carries only `user.avatarVersion`, so every status and event stays small.
#[tauri::command]
pub fn account_avatar(account: State<'_, AccountService>) -> Option<String> {
    account.avatar()
}

#[tauri::command]
pub async fn account_projects(
    account: State<'_, AccountService>,
) -> Result<Vec<Project>, AccountError> {
    account.projects().await
}

/// Changes the server for self-hosting; `null` or empty: the official service.
#[tauri::command]
pub async fn account_set_base_url(
    account: State<'_, AccountService>,
    base_url: Option<String>,
) -> Result<AccountView, AccountError> {
    account.set_base_url(base_url).await
}

/// Tests the connection to the chosen server: account API, relay health check and the live
/// channel's upgrade, each with its own result. Network only (async), with a time limit per step.
#[tauri::command]
pub async fn account_check_server(
    account: State<'_, AccountService>,
) -> Result<ServerCheck, AccountError> {
    account.check_server().await
}

/// Opens one of the account's pages; the window names the page, never a URL. On a blocking
/// thread: starting the browser may take a while.
#[tauri::command]
pub async fn account_open(
    account: State<'_, AccountService>,
    page: AccountPage,
) -> Result<(), AccountError> {
    let account = account.inner().clone();
    tauri::async_runtime::spawn_blocking(move || account.open(page))
        .await
        .map_err(|error| AccountError::Open(error.to_string()))?
}

// Team connection (team.rs, team_engine.rs, team_service.rs; step F part 2a). Every change is
// signalled as the payload-free `team-changed`; the main window reads `team_snapshot`.

/// The connection state of one project ("Share with team" off when never turned on).
#[tauri::command]
pub fn team_status(team: State<'_, TeamService>, project_id: String) -> TeamStatus {
    team.status(&project_id)
}

/// Turns "Share with team" on for a project of the signed-in account.
#[tauri::command]
pub async fn team_enable(
    team: State<'_, TeamService>,
    project_id: String,
) -> Result<TeamStatus, TeamError> {
    team.enable(&project_id).await
}

#[tauri::command]
pub async fn team_disable(
    team: State<'_, TeamService>,
    project_id: String,
) -> Result<TeamStatus, TeamError> {
    team.disable(&project_id).await
}

/// Devices that wait for this device's confirmation, in every shared project.
#[tauri::command]
pub fn team_pending_confirmations(team: State<'_, TeamService>) -> Vec<PendingConfirmation> {
    team.pending()
}

/// Confirms a waiting device after the person compared its safety number.
#[tauri::command]
pub async fn team_confirm(team: State<'_, TeamService>, request: String) -> Result<(), TeamError> {
    team.confirm(&request).await
}

#[tauri::command]
pub async fn team_reject(team: State<'_, TeamService>, request: String) -> Result<(), TeamError> {
    team.reject(&request).await
}

/// Every team's connection, the pending confirmations and the repositories to link: what the
/// payload-free `team-changed` signal asks the main window to fetch.
#[tauri::command]
pub fn team_snapshot(team: State<'_, TeamService>) -> crate::team::TeamSnapshot {
    team.snapshot()
}

/// This device joined the team the person expected: they compared the admitting device's and
/// the log's safety numbers. Only then does the device share anything. `log_index` and
/// `safety_number` are the numbers the window showed; a team that moved on refuses them.
#[tauri::command]
pub async fn team_confirm_admission(
    team: State<'_, TeamService>,
    project_id: String,
    log_index: u64,
    safety_number: Vec<String>,
) -> Result<(), TeamError> {
    team.confirm_admission(&project_id, log_index, safety_number)
        .await
}

/// Removes another device of the signed-in person from the team (a lost one, for example).
#[tauri::command]
pub async fn team_remove_device(
    team: State<'_, TeamService>,
    project_id: String,
    device: String,
) -> Result<(), TeamError> {
    team.remove_device(&project_id, &device).await
}

/// What a session is doing, as the window's attention logic says.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStateEntry {
    session_id: SessionId,
    state: SessionState,
}

/// The window's states of its sessions, for the team's presence (only sessions in repositories
/// linked to a shared project leave the device).
#[tauri::command]
pub fn team_session_states(team: State<'_, TeamService>, states: Vec<SessionStateEntry>) {
    team.set_session_states(
        states
            .into_iter()
            .map(|entry| (entry.session_id, entry.state))
            .collect(),
    );
}

/// Links or unlinks a repository folder (its root commit and clone folder, from `team_snapshot`'s
/// `repos`) to a shared project: its sessions' presence and changed files go to the team from
/// now on. `folder: null` names a link from before folders were bound, which can only be
/// removed (`on: false`).
/// On a blocking thread: it writes the team settings.
#[tauri::command]
pub async fn team_link_repo(
    team: State<'_, TeamService>,
    project_id: String,
    root: String,
    folder: Option<String>,
    on: bool,
) -> Result<(), TeamError> {
    let team = team.inner().clone();
    tauri::async_runtime::spawn_blocking(move || match (folder, on) {
        (Some(folder), on) => team.link_repo(&project_id, &root, &folder, on),
        (None, false) => team.unlink_legacy_repo(&project_id, &root),
        (None, true) => Err(TeamError::UnknownRepository),
    })
    .await
    // A task that could not finish: nothing was linked, the window may try again.
    .map_err(|_| TeamError::Busy)?
}

/// Reserves a task in a shared project ("I'm working on ..."): a short title, optionally linked
/// to a running session in a shared repository and a folder of it. The relay decides who holds
/// the task (first wins); `team-changed` shows the outcome.
#[tauri::command]
pub async fn team_reserve_task(
    team: State<'_, TeamService>,
    project_id: String,
    title: String,
    session_id: Option<SessionId>,
    area: Option<String>,
) -> Result<(), TeamError> {
    let task = crate::team_service::Task {
        title,
        session: session_id,
        area,
    };
    team.reserve_task(&project_id, task).await
}

/// Releases a task this device holds, or gives up an attempt someone else's hold blocks. `task`
/// is the task's keyed hash from `team_snapshot`.
#[tauri::command]
pub async fn team_release_task(
    team: State<'_, TeamService>,
    project_id: String,
    task: String,
) -> Result<(), TeamError> {
    team.release_task(&project_id, &task).await
}

/// Records a decision for the team of a shared project (ADR 0021): what was decided and why,
/// read by the team's agents. Resolves once the team server stored it, so the window keeps the
/// text when it refuses (`decisionLimit`, `invalidDecision`, `decisionsUnsupported`).
#[tauri::command]
pub async fn team_record_decision(
    team: State<'_, TeamService>,
    project_id: String,
    decision: String,
    reason: String,
) -> Result<(), TeamError> {
    let input = crate::team_service::DecisionInput { decision, reason };
    team.record_decision(&project_id, input).await
}

/// Withdraws a decision by its blob id from `team_snapshot` (unique in the team, unlike the
/// decision's own id): its writer, an owner or an admin.
#[tauri::command]
pub async fn team_withdraw_decision(
    team: State<'_, TeamService>,
    project_id: String,
    blob: String,
) -> Result<(), TeamError> {
    team.withdraw_decision(&project_id, &blob).await
}

/// Asks the holder of a task to hand it over.
#[tauri::command]
pub async fn team_ask_release(
    team: State<'_, TeamService>,
    project_id: String,
    task: String,
) -> Result<(), TeamError> {
    team.ask_release(&project_id, &task).await
}

/// The holder's answer to a release request: `requester` is the member the card showed (a
/// request of anyone else is refused with `unknownTask`), `accept` hands the task over.
#[tauri::command]
pub async fn team_answer_release(
    team: State<'_, TeamService>,
    project_id: String,
    task: String,
    requester: String,
    accept: bool,
) -> Result<(), TeamError> {
    team.answer_release(&project_id, &task, &requester, accept)
        .await
}

// Export (export.rs) and notification area icon (tray.rs).

/// Saves a session's content: the backend opens the save dialog itself, so the window never
/// chooses a path. `None` when the dialog was cancelled.
#[tauri::command]
pub async fn export_session(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    format: Format,
    content: String,
    suggested_name: String,
) -> Result<Option<String>, ExportError> {
    use tauri_plugin_dialog::DialogExt as _;
    export::check_size(&content)?;
    let name = export::file_name(&suggested_name, format);
    tauri::async_runtime::spawn_blocking(move || {
        let chosen = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(name)
            .add_filter(format.filter_name(), &[format.extension()])
            .blocking_save_file();
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let path = chosen.into_path().map_err(|_| ExportError::NotAPath)?;
        export::write(&path, &content)?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|error| ExportError::Task(error.to_string()))?
}

/// Saves the conversation of a session as a Markdown report read from the agent's own
/// transcript (report/). The backend renders it, then opens the save dialog itself. `None` when
/// the dialog was cancelled. `utcOffsetMinutes`: the window's offset from UTC for the times shown;
/// `labels`: the report's headings in the window's language.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn export_report(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    manager: Manager<'_>,
    session_id: SessionId,
    title: String,
    suggested_name: String,
    utc_offset_minutes: i32,
    labels: report::Labels,
) -> Result<Option<String>, ReportError> {
    use tauri_plugin_dialog::DialogExt as _;
    let (target, program) = manager.report_target(session_id)?;
    let source = report::Source {
        target,
        program,
        title,
    };
    let labels = labels.cleaned();
    let name = export::report_file_name(&suggested_name);
    tauri::async_runtime::spawn_blocking(move || {
        let content = report::build(&source, &labels, utc_offset_minutes)?;
        let chosen = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(name)
            .add_filter(export::NOTE_FILTER, &[export::NOTE_EXTENSION])
            .blocking_save_file();
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let path = chosen.into_path().map_err(|_| ExportError::NotAPath)?;
        export::write(&path, &content)?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|error| ReportError::Task(error.to_string()))?
}

/// Saves the clipboard's image as a PNG in the app's cache folder and returns its path, for the
/// window to paste like a dropped file. One paste at a time: while one runs, another answers
/// `Busy`. Off the main thread: reading the clipboard there may deadlock on Linux.
#[tauri::command]
pub async fn paste_clipboard_image(
    app: tauri::AppHandle,
    gate: State<'_, PasteGate>,
) -> Result<PasteOutcome, PasteImageError> {
    let Some(ticket) = gate.try_start() else {
        return Ok(PasteOutcome::Busy);
    };
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| PasteImageError::CacheDir(error.to_string()))?
        .join(paste_image::FOLDER);
    tauri::async_runtime::spawn_blocking(move || {
        let _ticket = ticket;
        let Some(image) = clipboard_image::read()? else {
            return Ok(PasteOutcome::NoImage);
        };
        let path = paste_image::save(&dir, image, std::time::SystemTime::now())?;
        Ok(PasteOutcome::Saved {
            path: path.display().to_string(),
        })
    })
    .await
    .map_err(|error| PasteImageError::Task(error.to_string()))?
}

/// Adds, updates or removes the notification area icon. Async so the menu is built while the
/// main thread is free (Tauri hands that work to it).
#[tauri::command]
pub async fn configure_tray(
    app: tauri::AppHandle,
    enabled: bool,
    labels: TrayLabels,
) -> Result<(), TrayError> {
    tray::configure(&app, enabled, &labels)
}

// Main window only (main_store.rs, panel_window.rs): state the panel and file viewer windows,
// which share the main window's origin and storage, must not be able to write or read.

/// The security switches as stored; `null` when nothing was stored yet (the window then migrates
/// its old values once).
#[tauri::command]
pub async fn security_switches(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<Option<SecuritySwitches>, MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_switches())
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))
}

#[tauri::command]
pub async fn save_security_switches(
    window: tauri::Window,
    store: State<'_, MainStore>,
    switches: SecuritySwitches,
) -> Result<(), MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_switches(switches))
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))?
}

/// The queued messages per session key; `null` when nothing was stored yet.
#[tauri::command]
pub async fn load_message_queue(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<Option<QueuedMessages>, MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_queue())
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))
}

/// Replaces the stored queued messages; an empty map removes them all.
#[tauri::command]
pub async fn save_message_queue(
    window: tauri::Window,
    store: State<'_, MainStore>,
    entries: QueuedMessages,
) -> Result<(), MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_queue(entries))
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))?
}

/// The settings that decide what reaches an agent or the machine (paste warning, automatic
/// updates, HANGAR.md, snippets); `null` when nothing was stored yet.
#[tauri::command]
pub async fn protected_settings(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<Option<ProtectedSettings>, MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_settings())
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))
}

#[tauri::command]
pub async fn save_protected_settings(
    window: tauri::Window,
    store: State<'_, MainStore>,
    gate: State<'_, GateService>,
    settings: ProtectedSettings,
) -> Result<(), MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    let status_line = settings.status_line;
    tauri::async_runtime::spawn_blocking(move || store.save_settings(settings))
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))??;
    // Only what is stored applies: the next agent start takes it (ADR 0023).
    gate.set_status_line(status_line);
    Ok(())
}

/// Where and how the next session starts and whether a waiting session shows itself (start
/// mode, last program, folders, session restore, notices); `null` when nothing was stored yet.
#[tauri::command]
pub async fn main_prefs(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<Option<MainPrefs>, MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_prefs())
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))
}

#[tauri::command]
pub async fn save_main_prefs(
    window: tauri::Window,
    store: State<'_, MainStore>,
    prefs: MainPrefs,
) -> Result<(), MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_prefs(prefs))
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))?
}

/// The workspace templates; `null` when nothing was stored yet.
#[tauri::command]
pub async fn load_templates(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<Option<Vec<WorkspaceTemplate>>, MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_templates())
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))
}

/// Replaces the stored workspace templates; an empty list removes them all.
#[tauri::command]
pub async fn save_templates(
    window: tauri::Window,
    store: State<'_, MainStore>,
    templates: Vec<WorkspaceTemplate>,
) -> Result<(), MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_templates(templates))
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))?
}

/// The recently closed sessions, most recent first; none when nothing valid is stored.
#[tauri::command]
pub async fn load_recently_closed(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<Vec<ClosedSession>, MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_recently_closed())
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))
}

/// The model each stored recently opened Claude Code conversation last ran with, by conversation
/// id, for the entries that do not carry one yet (written before Hangar kept it). Read from the
/// end of each transcript off the main thread; only model ids leave the backend.
#[tauri::command]
pub async fn recent_seen_models(
    window: tauri::Window,
    app: tauri::AppHandle,
) -> Result<std::collections::BTreeMap<String, String>, MainStoreError> {
    main_store::check_main(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let entries = app.state::<MainStore>().load_recently_closed();
        let manager = app.state::<SessionManager>();
        crate::seen_models::missing_models(&entries, |entry, id| {
            manager.transcript_target(&entry.profile_id, &entry.cwd, id)
        })
    })
    .await
    .map_err(|error| MainStoreError::Task(error.to_string()))
}

/// Replaces the stored recently closed sessions; an empty list forgets them all.
#[tauri::command]
pub async fn save_recently_closed(
    window: tauri::Window,
    store: State<'_, MainStore>,
    entries: Vec<ClosedSession>,
) -> Result<(), MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_recently_closed(entries))
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))?
}

/// The remembered work states (ADR 0046), most recent first; none when nothing valid is stored.
#[tauri::command]
pub async fn load_work_states(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<Vec<crate::work_states::WorkState>, MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_work_states())
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))
}

/// Replaces the stored work states; an empty list forgets them all.
#[tauri::command]
pub async fn save_work_states(
    window: tauri::Window,
    store: State<'_, MainStore>,
    entries: Vec<crate::work_states::WorkState>,
) -> Result<(), MainStoreError> {
    main_store::check_main(window.label())?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_work_states(entries))
        .await
        .map_err(|error| MainStoreError::Task(error.to_string()))?
}

/// The partner projects (ADR 0012); none when nothing valid is stored.
#[tauri::command]
pub async fn partner_projects(
    window: tauri::Window,
    store: State<'_, MainStore>,
) -> Result<PartnerBook, PartnerServiceError> {
    main_store::check_main(window.label()).map_err(PartnerServiceError::Store)?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.load_partners())
        .await
        .map_err(|error| PartnerServiceError::Task(error.to_string()))
}

/// Makes the projects at the two folders partners, each under its short name; answers the new
/// list. The folders must exist; each is taken as its project's root folder.
#[tauri::command]
pub async fn link_partner(
    window: tauri::Window,
    store: State<'_, MainStore>,
    this_folder: String,
    this_name: String,
    partner_folder: String,
    partner_name: String,
) -> Result<PartnerBook, PartnerServiceError> {
    main_store::check_main(window.label()).map_err(PartnerServiceError::Store)?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        partner_service::link(
            &store,
            &this_folder,
            &this_name,
            &partner_folder,
            &partner_name,
        )
    })
    .await
    .map_err(|error| PartnerServiceError::Task(error.to_string()))?
}

/// Ends the partnership of the projects named `a` and `b`; answers the new list.
#[tauri::command]
pub async fn unlink_partner(
    window: tauri::Window,
    store: State<'_, MainStore>,
    a: String,
    b: String,
) -> Result<PartnerBook, PartnerServiceError> {
    main_store::check_main(window.label()).map_err(PartnerServiceError::Store)?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || partner_service::unlink(&store, &a, &b))
        .await
        .map_err(|error| PartnerServiceError::Task(error.to_string()))?
}

/// The partner `partner` of session `from`'s project and the sessions there, so the window can
/// choose where a cross-project message goes.
#[tauri::command]
pub async fn partner_targets(
    window: tauri::Window,
    store: State<'_, MainStore>,
    manager: Manager<'_>,
    from: SessionId,
    partner: String,
) -> Result<PartnerTargets, PartnerServiceError> {
    main_store::check_main(window.label()).map_err(PartnerServiceError::Store)?;
    let store = store.inner().clone();
    let sessions = manager.list();
    let shells = manager.shell_profiles();
    tauri::async_runtime::spawn_blocking(move || {
        partner_service::targets(
            &store.load_partners(),
            &sessions,
            from,
            &partner,
            &partner_service::Probe {
                root: &partner_service::project_root,
                is_shell: &|profile| shells.contains(profile),
            },
        )
    })
    .await
    .map_err(|error| PartnerServiceError::Task(error.to_string()))?
}

/// The text to paste into session `to` for a message from session `from` to its partner
/// `partner`: checked, cleaned of control characters and headed with the sender's short name.
/// The window calls it once the target is ready and pastes the answer right away; the work log
/// gets a line with sender, target and time, never the text.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // One Tauri command, one argument per field of the call.
pub async fn deliver_partner_message(
    window: tauri::Window,
    store: State<'_, MainStore>,
    manager: Manager<'_>,
    work_log: State<'_, WorkLog>,
    from: SessionId,
    to: SessionId,
    partner: String,
    text: String,
) -> Result<String, PartnerServiceError> {
    main_store::check_main(window.label()).map_err(PartnerServiceError::Store)?;
    let store = store.inner().clone();
    let log = work_log.inner().clone();
    let sessions = manager.list();
    let shells = manager.shell_profiles();
    tauri::async_runtime::spawn_blocking(move || {
        let pasted = partner_service::prepare(
            &store.load_partners(),
            &sessions,
            from,
            to,
            &partner,
            &text,
            &partner_service::Probe {
                root: &partner_service::project_root,
                is_shell: &|profile| shells.contains(profile),
            },
        )?;
        // The message goes out even when the log cannot take the line (a full day file).
        if let Err(error) = log.message(from, to, work_log::now_ms()) {
            eprintln!("hangar: message not logged: {error}");
        }
        Ok(pasted)
    })
    .await
    .map_err(|error| PartnerServiceError::Task(error.to_string()))?
}

/// The messages agents sent with `hangar-send` that wait for the person (ADR 0012), oldest
/// first; messages between projects that are no partners any more are dropped.
#[tauri::command]
pub async fn waiting_messages(
    window: tauri::Window,
    store: State<'_, MainStore>,
    inbox: State<'_, PartnerInbox>,
) -> Result<Vec<WaitingView>, PartnerServiceError> {
    main_store::check_main(window.label()).map_err(PartnerServiceError::Store)?;
    let store = store.inner().clone();
    let inbox = inbox.inner().clone();
    tauri::async_runtime::spawn_blocking(move || inbox.waiting(&store.load_partners()))
        .await
        .map_err(|error| PartnerServiceError::Task(error.to_string()))
}

/// The text to paste for waiting message `id` into session `to`, checked again and headed with
/// the sender's short name. The message keeps waiting until `close_waiting_message`.
#[tauri::command]
pub async fn waiting_message_text(
    window: tauri::Window,
    store: State<'_, MainStore>,
    manager: Manager<'_>,
    inbox: State<'_, PartnerInbox>,
    id: u64,
    to: SessionId,
) -> Result<String, PartnerServiceError> {
    main_store::check_main(window.label()).map_err(PartnerServiceError::Store)?;
    let store = store.inner().clone();
    let inbox = inbox.inner().clone();
    let sessions = manager.list();
    let shells = manager.shell_profiles();
    tauri::async_runtime::spawn_blocking(move || {
        inbox.text_for(
            id,
            to,
            &store.load_partners(),
            &sessions,
            &partner_service::Probe {
                root: &partner_service::project_root,
                is_shell: &|profile| shells.contains(profile),
            },
        )
    })
    .await
    .map_err(|error| PartnerServiceError::Task(error.to_string()))?
}

/// Waiting message `id` was pasted into session `pasted_into`, or discarded (`null`): it goes
/// with its text. A pasted one leaves a work log line with sender, target and time, when the
/// sending session is still known in this run.
#[tauri::command]
pub async fn close_waiting_message(
    window: tauri::Window,
    inbox: State<'_, PartnerInbox>,
    work_log: State<'_, WorkLog>,
    id: u64,
    pasted_into: Option<SessionId>,
) -> Result<(), PartnerServiceError> {
    main_store::check_main(window.label()).map_err(PartnerServiceError::Store)?;
    let inbox = inbox.inner().clone();
    let log = work_log.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let message = inbox.close(id)?;
        if let (Some(from), Some(to)) = (message.sender, pasted_into) {
            if let Err(error) = log.message(from, to, work_log::now_ms()) {
                eprintln!("hangar: message not logged: {error}");
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| PartnerServiceError::Task(error.to_string()))?
}

/// The running sessions' ids, for the cards of Hangar Note's sends (ADR 0035).
fn running_sessions(manager: &SessionManager) -> std::collections::HashSet<SessionId> {
    manager
        .list()
        .into_iter()
        .filter(|info| info.status != Status::Exited)
        .map(|info| info.id)
        .collect()
}

/// The texts Hangar Note sent into sessions that wait for the person's click (ADR 0035), oldest
/// first; the cards of sessions that ended go first, as discarded.
#[tauri::command]
pub fn note_sends(
    window: tauri::Window,
    manager: Manager<'_>,
    sends: State<'_, NoteSends>,
) -> Result<Vec<NoteSend>, NoteSendError> {
    main_store::check_main(window.label())?;
    let running = running_sessions(&manager);
    sends.discard_unless(|session| running.contains(&session));
    Ok(sends.list())
}

/// The text of Hangar Note's waiting send `id` to paste into session `to`, which must be the
/// card's own session and still run. The card keeps waiting until `close_note_send`.
#[tauri::command]
pub fn note_send_text(
    window: tauri::Window,
    manager: Manager<'_>,
    sends: State<'_, NoteSends>,
    id: u64,
    to: SessionId,
) -> Result<String, NoteSendError> {
    main_store::check_main(window.label())?;
    if !running_sessions(&manager).contains(&to) {
        return Err(NoteSendError::Gone);
    }
    sends.text_for(id, to).ok_or(NoteSendError::Gone)
}

/// Hangar Note's waiting send `id` was pasted or discarded: it goes with its text, and Hangar
/// Note hears it as `send-settled`.
#[tauri::command]
pub fn close_note_send(
    window: tauri::Window,
    sends: State<'_, NoteSends>,
    id: u64,
    pasted: bool,
) -> Result<(), NoteSendError> {
    main_store::check_main(window.label())?;
    let outcome = if pasted {
        note_sends::Outcome::Pasted
    } else {
        note_sends::Outcome::Discarded
    };
    sends
        .settle(id, outcome)
        .map(drop)
        .ok_or(NoteSendError::Gone)
}

/// What each session does and which one is in front, as the window's attention logic says, for
/// the local channel's `sessions` (ADR 0035): states only, never screen content.
#[tauri::command]
pub fn channel_session_states(
    window: tauri::Window,
    sends: State<'_, NoteSends>,
    states: Vec<SessionStateEntry>,
    active: Option<SessionId>,
) -> Result<(), NoteSendError> {
    main_store::check_main(window.label())?;
    sends.set_view(note_sends::SessionView {
        states: states
            .into_iter()
            .map(|entry| (entry.session_id, entry.state))
            .collect(),
        active,
    });
    Ok(())
}

/// Whether each session's agent runs without asking before tools. The settings files of
/// sessions not read yet are read on a blocking thread, never on the main thread: a working
/// folder on a slow drive must not freeze the window.
async fn unattended_sessions(
    manager: &SessionManager,
) -> Result<HashMap<SessionId, bool>, LinkServiceError> {
    let (mut known, missing) = manager.unattended_known();
    if missing.is_empty() {
        return Ok(known);
    }
    let home = manager.home().to_path_buf();
    let found = tauri::async_runtime::spawn_blocking(move || unattended::probe(&home, missing))
        .await
        .map_err(|error| LinkServiceError::Task(error.to_string()))?;
    manager.store_unattended(&found);
    known.extend(
        found
            .into_iter()
            .map(|(probe, value)| (probe.session, value)),
    );
    Ok(known)
}

/// Link groups, the sessions that can be linked and the messages between members (ADR 0014).
#[tauri::command]
pub async fn link_state(
    window: tauri::Window,
    manager: Manager<'_>,
    links: State<'_, LinkService>,
) -> Result<LinkSnapshot, LinkServiceError> {
    main_store::check_main(window.label())?;
    let unattended_sessions = unattended_sessions(&manager).await?;
    let unattended = |id: SessionId| unattended_sessions.get(&id).copied().unwrap_or(false);
    Ok(links.snapshot(work_log::now_ms(), &unattended))
}

/// What an introduction says about a member's program, whether its agent runs without asking
/// before tools, and whether its notice hooks may be switched off by its folder's settings.
async fn member_facts(
    manager: &SessionManager,
    gate: &GateService,
) -> Result<impl Fn(&SessionInfo) -> MemberFacts, LinkServiceError> {
    let names = manager.profile_names();
    let unattended = unattended_sessions(manager).await?;
    let gate = gate.clone();
    let unknown: std::collections::HashSet<SessionId> = manager
        .list()
        .iter()
        .map(|info| info.id)
        .filter(|id| manager.prompts_unknown(*id))
        .collect();
    Ok(move |info: &SessionInfo| MemberFacts {
        program: names
            .get(&info.profile_id)
            .cloned()
            .unwrap_or_else(|| info.profile_id.clone()),
        unattended: unattended.get(&info.id).copied().unwrap_or(false),
        notices_unsure: gate.notices_unsure(info.id),
        prompts_unknown: unknown.contains(&info.id),
    })
}

/// Links the sessions `ids` into a new group; each must be a running agent session that got the
/// send client at its start. `names` (member names chosen beforehand, a workspace template),
/// `lead` (the member that leads) and `ask_first` are optional. Every member gets Hangar's
/// introduction for its role.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // One Tauri command: its states and one argument per field.
pub async fn link_sessions(
    window: tauri::Window,
    app: tauri::AppHandle,
    manager: Manager<'_>,
    links: State<'_, LinkService>,
    gate: State<'_, GateService>,
    ids: Vec<SessionId>,
    names: Option<Vec<MemberName>>,
    lead: Option<SessionId>,
    ask_first: Option<bool>,
) -> Result<GroupView, LinkServiceError> {
    main_store::check_main(window.label())?;
    let facts = member_facts(&manager, &gate).await?;
    let request = LinkRequest {
        names: names.unwrap_or_default(),
        lead,
        ask_first: ask_first.unwrap_or(false),
        choice_made: ask_first.is_some(),
    };
    let view = links.link(&ids, &manager.list(), &facts, work_log::now_ms(), &request)?;
    remember_links(&app).await;
    Ok(view)
}

/// Writes the composition of the link groups (members by workspace key, names, lead, "Ask
/// before pasting") and the offers not decided yet, on a blocking thread (ADR 0014). Called
/// after every step of the person that changes a group; a failure is logged, the step stands.
async fn remember_links(app: &tauri::AppHandle) {
    let keys = app.state::<Snapshots>().keys();
    let links = app.state::<LinkService>().inner().clone();
    let store = app.state::<MainStore>().inner().clone();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        links.remember(&|id| keys.get(&id).cloned(), &|groups| {
            store.save_link_groups(groups)
        })
    })
    .await;
    match saved {
        Ok(Ok(())) => {}
        Ok(Err(error)) => eprintln!("hangar: link groups not remembered: {error}"),
        Err(error) => eprintln!("hangar: link groups not remembered: {error}"),
    }
}

/// The session that carries workspace key `key` now, from the keys the main window bound.
fn session_of_key(keys: &HashMap<SessionId, String>, key: &str) -> Option<SessionId> {
    keys.iter()
        .find(|(_, bound)| bound.as_str() == key)
        .map(|(id, _)| *id)
}

/// The link groups of the last run that can be linked again now: each with the members whose
/// restored session runs, their remembered names, the lead and "Ask before pasting". Nothing is
/// linked before the person confirms one (`apply_link_offer`).
#[tauri::command]
pub fn link_offers(
    window: tauri::Window,
    manager: Manager<'_>,
    links: State<'_, LinkService>,
    snapshots: State<'_, Snapshots>,
) -> Result<Vec<link_memory::Offer>, LinkServiceError> {
    main_store::check_main(window.label())?;
    let keys = snapshots.keys();
    Ok(links.offers(&manager.list(), &|key| session_of_key(&keys, key)))
}

/// The person confirmed offer `id`: its running members are linked again as one group, each
/// with the full introduction.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // One Tauri command: its states and one argument per field.
pub async fn apply_link_offer(
    window: tauri::Window,
    app: tauri::AppHandle,
    manager: Manager<'_>,
    links: State<'_, LinkService>,
    gate: State<'_, GateService>,
    snapshots: State<'_, Snapshots>,
    id: u64,
) -> Result<GroupView, LinkServiceError> {
    main_store::check_main(window.label())?;
    let facts = member_facts(&manager, &gate).await?;
    let keys = snapshots.keys();
    let view = links.apply_offer(
        id,
        &manager.list(),
        &|key| session_of_key(&keys, key),
        &facts,
        work_log::now_ms(),
    )?;
    remember_links(&app).await;
    Ok(view)
}

/// The person declined offer `id`: it is forgotten.
#[tauri::command]
pub async fn discard_link_offer(
    window: tauri::Window,
    app: tauri::AppHandle,
    links: State<'_, LinkService>,
    id: u64,
) -> Result<(), LinkServiceError> {
    main_store::check_main(window.label())?;
    links.discard_offer(id)?;
    remember_links(&app).await;
    Ok(())
}

/// Merges the link groups `groups` into group `into` in one step, with the sessions `ids` (in
/// no group yet, `names` naming them) joining too. What waits in the absorbed groups stays
/// deliverable, their history moves along; only the newcomers get an introduction, the members
/// one only when the lead changed.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // One Tauri command: its states and one argument per field.
pub async fn merge_link_groups(
    window: tauri::Window,
    app: tauri::AppHandle,
    manager: Manager<'_>,
    links: State<'_, LinkService>,
    gate: State<'_, GateService>,
    into: GroupId,
    groups: Vec<GroupId>,
    ids: Option<Vec<SessionId>>,
    names: Option<Vec<MemberName>>,
) -> Result<GroupView, LinkServiceError> {
    main_store::check_main(window.label())?;
    let facts = member_facts(&manager, &gate).await?;
    let view = links.merge(
        into,
        &groups,
        &ids.unwrap_or_default(),
        &names.unwrap_or_default(),
        &manager.list(),
        &facts,
        work_log::now_ms(),
    )?;
    remember_links(&app).await;
    Ok(view)
}

/// "Go on" on the brake's hint of link group `group`: the rate and the budget start again, and
/// the messages the brake held go on their own again.
#[tauri::command]
pub fn resume_link_group(
    window: tauri::Window,
    links: State<'_, LinkService>,
    group: GroupId,
) -> Result<(), LinkServiceError> {
    main_store::check_main(window.label())?;
    links.resume(group)
}

/// Adds the sessions `ids` to link group `group`; each must be a running agent session that got
/// the send client at its start and is in no group yet. `names` (member names for the newcomers)
/// is optional; `lead` is the group's lead afterwards (`null`: none). The newcomers get Hangar's
/// introduction, the members one that names them.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // One Tauri command: its states and one argument per field.
pub async fn add_to_link_group(
    window: tauri::Window,
    app: tauri::AppHandle,
    manager: Manager<'_>,
    links: State<'_, LinkService>,
    gate: State<'_, GateService>,
    group: GroupId,
    ids: Vec<SessionId>,
    names: Option<Vec<MemberName>>,
    lead: Option<SessionId>,
) -> Result<GroupView, LinkServiceError> {
    main_store::check_main(window.label())?;
    let facts = member_facts(&manager, &gate).await?;
    let view = links.add(
        group,
        &ids,
        &names.unwrap_or_default(),
        lead,
        &manager.list(),
        &facts,
        work_log::now_ms(),
    )?;
    remember_links(&app).await;
    Ok(view)
}

/// Ends link group `group`; what still waits in it goes, and it is no longer remembered.
#[tauri::command]
pub async fn unlink_group(
    window: tauri::Window,
    app: tauri::AppHandle,
    links: State<'_, LinkService>,
    group: GroupId,
) -> Result<(), LinkServiceError> {
    main_store::check_main(window.label())?;
    links.unlink(group)?;
    remember_links(&app).await;
    Ok(())
}

/// New member names, the "Ask before pasting" toggle and the lead (`null`: none) of link group
/// `group`. A changed lead introduces the group's roles to every member again.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // One Tauri command: its states and one argument per field.
pub async fn edit_link_group(
    window: tauri::Window,
    app: tauri::AppHandle,
    manager: Manager<'_>,
    links: State<'_, LinkService>,
    gate: State<'_, GateService>,
    group: GroupId,
    names: Vec<MemberName>,
    ask_first: bool,
    lead: Option<SessionId>,
) -> Result<(), LinkServiceError> {
    main_store::check_main(window.label())?;
    let facts = member_facts(&manager, &gate).await?;
    links.edit(
        group,
        &names,
        ask_first,
        lead,
        &manager.list(),
        &facts,
        work_log::now_ms(),
    )?;
    remember_links(&app).await;
    Ok(())
}

/// The history of link group `group`, newest first: the last messages delivered or discarded
/// since it formed. In memory only; it ends with the group.
#[tauri::command]
pub fn link_history(
    window: tauri::Window,
    links: State<'_, LinkService>,
    group: GroupId,
) -> Result<Vec<HistoryView>, LinkServiceError> {
    main_store::check_main(window.label())?;
    links.history(group)
}

/// The text to paste for link message `id` into session `to`, checked again and headed with the
/// sender's member name; the message is claimed for this one paste until `close_link_message`
/// or `hold_link_message`. `automatic`: the window pastes it on its own, which the backend
/// refuses (`link_held`) once the message waits for a click, the group asks first or the loop
/// brake holds.
#[tauri::command]
pub fn link_message_text(
    window: tauri::Window,
    manager: Manager<'_>,
    links: State<'_, LinkService>,
    id: u64,
    to: SessionId,
    automatic: bool,
) -> Result<String, LinkServiceError> {
    main_store::check_main(window.label())?;
    links.text_for(id, to, &manager.list(), automatic, work_log::now_ms())
}

/// The person typed into session `id`: if it is a member of a link group, the group's budget of
/// automatic deliveries starts again.
#[tauri::command]
pub fn link_person_typed(
    window: tauri::Window,
    links: State<'_, LinkService>,
    id: SessionId,
) -> Result<(), LinkServiceError> {
    main_store::check_main(window.label())?;
    links.person_typed(id);
    Ok(())
}

/// Link message `id` waits for a click from now on: the window could not paste it on its own.
#[tauri::command]
pub fn hold_link_message(
    window: tauri::Window,
    links: State<'_, LinkService>,
    id: u64,
) -> Result<(), LinkServiceError> {
    main_store::check_main(window.label())?;
    links.hold(id)
}

/// Link message `id` was pasted into session `pasted_into`, or discarded (`null`): it goes with
/// its text. A pasted message from a member leaves a work log line with its member name, the
/// target and the time (ADR 0014, decision point 6).
#[tauri::command]
pub async fn close_link_message(
    window: tauri::Window,
    links: State<'_, LinkService>,
    work_log: State<'_, WorkLog>,
    id: u64,
    pasted_into: Option<SessionId>,
) -> Result<(), LinkServiceError> {
    main_store::check_main(window.label())?;
    let links = links.inner().clone();
    let log = work_log.inner().clone();
    // On a blocking thread: the work log appends to its day file.
    tauri::async_runtime::spawn_blocking(move || {
        let now = work_log::now_ms();
        let message = links.close(id, pasted_into.is_some(), now)?;
        if let (Some(from), Some(to)) = (message.from, pasted_into) {
            if let Err(error) = log.link_message(from, to, &message.from_name, now, now) {
                eprintln!("hangar: message not logged: {error}");
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| LinkServiceError::Task(error.to_string()))?
}

/// The session the panel window shows from now on (`null`: none). The main window calls it
/// before it sends the panel its context; the panel's session commands answer for this session
/// only, its shared notes for this session's working folder only ([`PanelScope`]). The folder
/// comes from the session manager; an id it does not know hands the panel nothing.
#[tauri::command]
pub fn set_panel_session(
    window: tauri::Window,
    scope: State<'_, PanelScope>,
    manager: Manager<'_>,
    id: Option<SessionId>,
) -> Result<(), PanelWindowError> {
    panel_window::check_main(window.label())?;
    let handed = id.and_then(|id| session_folder(&manager, id).ok().map(|cwd| (id, cwd)));
    scope.set(handed.as_ref().map(|(id, cwd)| (*id, cwd.as_path())));
    Ok(())
}

/// The results of finished update sessions not yet taken, each handed out once. The
/// `program-update-result` signal says that one is waiting.
#[tauri::command]
pub fn take_update_results(
    window: tauri::Window,
    results: State<'_, UpdateResults>,
) -> Result<Vec<updates::UpdateOutcome>, PanelWindowError> {
    panel_window::check_main(window.label())?;
    Ok(results.take())
}

// ------------------------------------------------------------------------------------------
// Local dictation (dictation/)
// ------------------------------------------------------------------------------------------

/// The capabilities grant dictation to the main window alone; this holds even if a capability
/// file grew by mistake.
fn dictation_main(window: &tauri::Window) -> Result<(), DictationError> {
    panel_window::check_main(window.label()).map_err(|_| DictationError::WrongWindow)
}

/// State of dictation for the model the window chose, which models are installed and whether
/// a microphone is there. Off the main thread: asking the audio system for its default input
/// device may take a moment.
#[tauri::command]
pub async fn dictation_status(
    window: tauri::Window,
    app: tauri::AppHandle,
    model: ModelId,
) -> Result<DictationStatus, DictationError> {
    dictation_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || app.state::<DictationService>().status(model))
        .await
        .map_err(|_| DictationError::Microphone)
}

/// Opens the microphone; the text later waits for session `id` (`dictation_take_text`).
/// Async because opening the device takes a moment.
#[tauri::command]
pub async fn dictation_start(
    window: tauri::Window,
    app: tauri::AppHandle,
    id: SessionId,
    model: ModelId,
    language: Language,
) -> Result<(), DictationError> {
    dictation_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let known = app
            .state::<SessionManager>()
            .list()
            .iter()
            .any(|info| info.id == id);
        if !known {
            return Err(DictationError::UnknownSession);
        }
        app.state::<DictationService>().start(id, model, language)
    })
    .await
    .map_err(|_| DictationError::Microphone)?
}

/// Closes the microphone and transcribes; nothing happens when no recording runs.
#[tauri::command]
pub fn dictation_stop(
    window: tauri::Window,
    dictation: State<'_, DictationService>,
) -> Result<(), DictationError> {
    dictation_main(&window)?;
    dictation.stop();
    Ok(())
}

/// The transcripts not yet taken, oldest first, each handed out once. The `dictation-text`
/// signal says that one is waiting.
#[tauri::command]
pub fn dictation_take_text(
    window: tauri::Window,
    dictation: State<'_, DictationService>,
) -> Result<Vec<DictationText>, DictationError> {
    dictation_main(&window)?;
    Ok(dictation.take_texts())
}

/// Downloads a speech model (pinned file and SHA-256). The window asks for consent first.
#[tauri::command]
pub async fn dictation_install_model(
    window: tauri::Window,
    app: tauri::AppHandle,
    model: ModelId,
) -> Result<(), DictationError> {
    dictation_main(&window)?;
    let service = app.state::<DictationService>().inner().clone();
    dictation::install(&service, model).await
}

/// Deletes a speech model's file.
#[tauri::command]
pub fn dictation_remove_model(
    window: tauri::Window,
    dictation: State<'_, DictationService>,
    model: ModelId,
) -> Result<(), DictationError> {
    dictation_main(&window)?;
    dictation.remove(model)
}

// Anonymous usage statistics (telemetry.rs, telemetry_service.rs, ADR 0019). Off until the person
// answers; the window sends nothing but its answer, a settings snapshot checked against the
// allowlists and the fixed names of the features it counts.

#[derive(Debug, thiserror::Error)]
pub enum TelemetryError {
    #[error("Only the main window may do this")]
    WrongWindow,
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error("The page cannot be opened: {0}")]
    Open(String),
    #[error("The answer could not be saved: {0}")]
    Save(String),
}

impl Serialize for TelemetryError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

fn telemetry_main(window: &tauri::Window) -> Result<(), TelemetryError> {
    if window.label() == panel_window::MAIN_LABEL {
        Ok(())
    } else {
        Err(TelemetryError::WrongWindow)
    }
}

/// Counts a feature the backend sees happen. Only memory changes here; the statistics thread
/// writes the file once a minute.
fn count_feature(telemetry: &TelemetryService, feature: Feature) {
    telemetry.count(feature);
}

/// The person's answer: `null` until asked, then `true` or `false`.
#[tauri::command]
pub fn telemetry_status(
    window: tauri::Window,
    telemetry: State<'_, TelemetryService>,
) -> Result<Option<bool>, TelemetryError> {
    telemetry_main(&window)?;
    Ok(telemetry.consent())
}

/// The answer to the question or the switch in the settings; off drops everything counted.
#[tauri::command]
pub async fn telemetry_set_consent(
    window: tauri::Window,
    telemetry: State<'_, TelemetryService>,
    enabled: bool,
) -> Result<Option<bool>, TelemetryError> {
    telemetry_main(&window)?;
    let telemetry = telemetry.inner().clone();
    tauri::async_runtime::spawn_blocking(move || telemetry.set_consent(enabled))
        .await
        .map_err(|error| TelemetryError::Task(error.to_string()))?
        .map_err(|error| TelemetryError::Save(error.to_string()))
}

/// The settings a report shows, as the window has them now; mapped to the allowlists and kept
/// only while the statistics are on.
#[tauri::command]
pub async fn telemetry_settings(
    window: tauri::Window,
    telemetry: State<'_, TelemetryService>,
    settings: SettingsInput,
) -> Result<(), TelemetryError> {
    telemetry_main(&window)?;
    let telemetry = telemetry.inner().clone();
    tauri::async_runtime::spawn_blocking(move || telemetry.set_settings(&settings))
        .await
        .map_err(|error| TelemetryError::Task(error.to_string()))
}

/// One use of a feature the window sees happen: the panel window only its commit history, the
/// main window nothing the backend counts itself ([`telemetry::window_may_count`]).
#[tauri::command]
pub async fn telemetry_count(
    window: tauri::Window,
    telemetry: State<'_, TelemetryService>,
    feature: Feature,
) -> Result<(), TelemetryError> {
    let panel = match window.label() {
        panel_window::MAIN_LABEL => false,
        panel_window::LABEL => true,
        _ => return Err(TelemetryError::WrongWindow),
    };
    if !telemetry::window_may_count(panel, feature) {
        return Err(TelemetryError::WrongWindow);
    }
    let telemetry = telemetry.inner().clone();
    tauri::async_runtime::spawn_blocking(move || telemetry.count(feature))
        .await
        .map_err(|error| TelemetryError::Task(error.to_string()))
}

/// Opens the public list of every field a report carries in the browser. Takes no address.
#[tauri::command]
pub async fn telemetry_open_info(window: tauri::Window) -> Result<(), TelemetryError> {
    telemetry_main(&window)?;
    let url = reqwest::Url::parse(telemetry_catalog::INFO_URL)
        .map_err(|error| TelemetryError::Open(error.to_string()))?;
    tauri::async_runtime::spawn_blocking(move || desktop::open_url(&url))
        .await
        .map_err(|error| TelemetryError::Task(error.to_string()))?
        .map_err(|error| TelemetryError::Open(error.to_string()))
}

/// Whether Hangar Drive is installed and which of `paths` lie in a folder it syncs (ADR 0024).
/// Only the main window, at most [`hangar_drive::MAX_PATHS`] paths.
#[tauri::command]
pub async fn hangar_drive_status(
    window: tauri::Window,
    paths: Vec<String>,
) -> Result<DriveStatus, DriveError> {
    if window.label() != panel_window::MAIN_LABEL {
        return Err(DriveError::WrongWindow);
    }
    tauri::async_runtime::spawn_blocking(move || hangar_drive::status(&paths))
        .await
        .map_err(|error| DriveError::Task(error.to_string()))?
}

/// Hands a project folder to Hangar Drive, which asks the person to confirm. The backend checks
/// the folder again (existing, local, absolute) and builds the link itself; only from the focused
/// main window, since it follows a click.
#[tauri::command]
pub async fn hangar_drive_add_folder(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<(), DriveError> {
    if window.label() != panel_window::MAIN_LABEL {
        return Err(DriveError::WrongWindow);
    }
    if !window.is_focused().unwrap_or(false) {
        return Err(DriveError::NotFocused);
    }
    tauri::async_runtime::spawn_blocking(move || hangar_drive::add_folder(&path))
        .await
        .map_err(|error| DriveError::Task(error.to_string()))?
}

/// Whether Hangar can bring up Hangar Drive's window (installed on Windows); otherwise the Hangar
/// family in the settings points to its product page. Only the main window.
#[tauri::command]
pub async fn hangar_drive_can_open(window: tauri::Window) -> Result<bool, DriveError> {
    if window.label() != panel_window::MAIN_LABEL {
        return Err(DriveError::WrongWindow);
    }
    tauri::async_runtime::spawn_blocking(|| hangar_drive::program().is_some())
        .await
        .map_err(|error| DriveError::Task(error.to_string()))
}

/// Brings up Hangar Drive's window, starting it when it is not running. Only from the focused
/// main window, since it follows a click.
#[tauri::command]
pub async fn hangar_drive_open(window: tauri::WebviewWindow) -> Result<(), DriveError> {
    if window.label() != panel_window::MAIN_LABEL {
        return Err(DriveError::WrongWindow);
    }
    if !window.is_focused().unwrap_or(false) {
        return Err(DriveError::NotFocused);
    }
    tauri::async_runtime::spawn_blocking(hangar_drive::open)
        .await
        .map_err(|error| DriveError::Task(error.to_string()))?
}

/// Opens the public product page of an app of the Hangar family in the browser (family.rs). Takes
/// an app from a fixed list, never an address; only from the focused main window, since it
/// follows a click.
#[tauri::command]
pub async fn family_open_page(
    window: tauri::WebviewWindow,
    app: FamilyApp,
) -> Result<(), FamilyError> {
    if window.label() != panel_window::MAIN_LABEL {
        return Err(FamilyError::WrongWindow);
    }
    if !window.is_focused().unwrap_or(false) {
        return Err(FamilyError::NotFocused);
    }
    let url =
        reqwest::Url::parse(app.page()).map_err(|error| FamilyError::Open(error.to_string()))?;
    tauri::async_runtime::spawn_blocking(move || desktop::open_url(&url))
        .await
        .map_err(|error| FamilyError::Task(error.to_string()))?
        .map_err(|error| FamilyError::Open(error.to_string()))
}

/// The licenses and copyright notices of everything Hangar ships (notices.rs), for Settings >
/// Updates. Public text built into the program, so any window may read it.
#[tauri::command]
pub fn third_party_notices() -> &'static str {
    notices::THIRD_PARTY_NOTICES
}

/// Whether an update cannot replace the app where it lies: a macOS app started from the `.dmg`
/// or translocated (app_location.rs).
#[tauri::command]
pub fn app_update_blocked() -> bool {
    app_location::update_blocked()
}

/// The windows with a notes area: the main window and the detached panel.
fn notes_window(label: &str) -> Result<(), HangarNoteError> {
    if label == panel_window::MAIN_LABEL || label == panel_window::LABEL {
        Ok(())
    } else {
        Err(HangarNoteError::WrongWindow)
    }
}

/// Whether Hangar Note is installed (ADR 0026) and which later commands it takes (ADR 0037), so
/// the notes area offers it and chooses its look.
#[tauri::command]
pub async fn hangar_note_status(
    window: tauri::Window,
) -> Result<hangar_note::NoteAppStatus, HangarNoteError> {
    notes_window(window.label())?;
    tauri::async_runtime::spawn_blocking(hangar_note::status)
        .await
        .map_err(|error| HangarNoteError::Task(error.to_string()))
}

/// The window checks of the notes area's Hangar Note commands, as the commands make them inline
/// (tests/security_config.rs reads each command's own `notes_in_scope` call).
#[cfg(test)]
fn note_app_window(
    label: &str,
    scope: &PanelScope,
    folder: &NoteFolder,
) -> Result<(), HangarNoteError> {
    notes_window(label)?;
    notes_in_scope(label, scope, folder).map_err(|_| HangarNoteError::WrongWindow)
}

/// Opens the private notes of `folder` in Hangar Note, with the note `id` when given; starts it
/// when it is not running. Only from the focused notes area, since it follows a click.
#[tauri::command]
pub async fn hangar_note_open(
    window: tauri::WebviewWindow,
    scope: State<'_, PanelScope>,
    folder: NoteFolder,
    id: Option<String>,
) -> Result<(), HangarNoteError> {
    notes_window(window.label())?;
    notes_in_scope(window.label(), &scope, &folder).map_err(|_| HangarNoteError::WrongWindow)?;
    if !window.is_focused().unwrap_or(false) {
        return Err(HangarNoteError::NotFocused);
    }
    tauri::async_runtime::spawn_blocking(move || {
        hangar_note::start_with(|caps| hangar_note::open_launch(&folder, id.as_deref(), caps))
    })
    .await
    .map_err(|error| HangarNoteError::Task(error.to_string()))?
}

/// Starts an empty note in Hangar Note in the private notes of `folder` (General without a path),
/// starting Hangar Note when it is not running (ADR 0037). `new` for a build that takes it, else
/// `quick`. Only from the focused notes area, since it follows a click or Ctrl+Shift+N.
#[tauri::command]
pub async fn hangar_note_new(
    window: tauri::WebviewWindow,
    scope: State<'_, PanelScope>,
    folder: NoteFolder,
) -> Result<(), HangarNoteError> {
    notes_window(window.label())?;
    notes_in_scope(window.label(), &scope, &folder).map_err(|_| HangarNoteError::WrongWindow)?;
    if !window.is_focused().unwrap_or(false) {
        return Err(HangarNoteError::NotFocused);
    }
    tauri::async_runtime::spawn_blocking(move || {
        hangar_note::start_with(|caps| hangar_note::new_launch(&folder, caps))
    })
    .await
    .map_err(|error| HangarNoteError::Task(error.to_string()))?
}

/// The checks of [`hangar_note_capture`] and [`hangar_note_create`]: the main window decides
/// where a capture or the daily review goes, also while the notes are detached (ADR 0027), and
/// only after a click in it.
fn routing_window(window: &tauri::WebviewWindow) -> Result<(), RouteError> {
    if window.label() != panel_window::MAIN_LABEL {
        return Err(RouteError::WrongWindow);
    }
    if !window.is_focused().unwrap_or(false) {
        return Err(RouteError::NotFocused);
    }
    Ok(())
}

/// A routing task that ended without an answer may have sent the request.
fn routed(
    joined: Result<hangar_note_routing::Delivery, tauri::Error>,
) -> Result<Routed, RouteError> {
    joined.map_or(Err(RouteError::MaybeDelivered), hangar_note_routing::answer)
}

/// The text selected in a session titled `source`, as a new note in Hangar Note's private notes
/// of `folder`; `{ kind: "own" }` when Hangar is to write it itself (ADR 0027).
#[tauri::command]
pub async fn hangar_note_capture(
    window: tauri::WebviewWindow,
    scope: State<'_, PanelScope>,
    folder: NoteFolder,
    text: String,
    source: Option<String>,
) -> Result<Routed, RouteError> {
    routing_window(&window)?;
    notes_in_scope(window.label(), &scope, &folder).map_err(|_| RouteError::WrongWindow)?;
    if folder.shared {
        return Err(RouteError::Shared);
    }
    let title = source.unwrap_or_default();
    routed(
        tauri::async_runtime::spawn_blocking(move || {
            hangar_note_routing::capture(&hangar_note_routing::System, folder.path, &title, text)
        })
        .await,
    )
}

/// The daily review as a new note in Hangar Note's General area; `{ kind: "own" }` when Hangar
/// is to write it itself (ADR 0027).
#[tauri::command]
pub async fn hangar_note_create(
    window: tauri::WebviewWindow,
    title: String,
    text: String,
) -> Result<Routed, RouteError> {
    routing_window(&window)?;
    routed(
        tauri::async_runtime::spawn_blocking(move || {
            hangar_note_routing::create(&hangar_note_routing::System, &title, &text)
        })
        .await,
    )
}

/// Starts a new note in Hangar Note in a session's working folder (`quick --folder`), starting
/// Hangar Note when it is not running. Only from the focused main window, since it follows a
/// click on the sidebar's Hangar Note logo or the session menu.
#[tauri::command]
pub async fn hangar_note_quick(
    window: tauri::WebviewWindow,
    folder: PathBuf,
) -> Result<(), HangarNoteError> {
    if window.label() != panel_window::MAIN_LABEL {
        return Err(HangarNoteError::WrongWindow);
    }
    if !window.is_focused().unwrap_or(false) {
        return Err(HangarNoteError::NotFocused);
    }
    tauri::async_runtime::spawn_blocking(move || {
        hangar_note::start(&hangar_note::quick_launch(&folder)?)
    })
    .await
    .map_err(|error| HangarNoteError::Task(error.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Hangar Note's commands of the notes area answer the main window and the panel only, and
    /// the panel only for a folder in its scope; a new note is never a shared one.
    #[test]
    fn hangar_note_new_takes_notes_windows_and_private_folders_only() {
        let scope = PanelScope::default();
        let private = NoteFolder {
            path: Some(crate::test_support::tmp_root()),
            shared: false,
        };
        let shared = NoteFolder {
            path: Some(crate::test_support::tmp_root()),
            shared: true,
        };
        assert_eq!(
            note_app_window(panel_window::MAIN_LABEL, &scope, &private),
            Ok(())
        );
        assert_eq!(
            note_app_window(panel_window::LABEL, &scope, &private),
            Ok(())
        );
        assert_eq!(
            note_app_window("file-viewer", &scope, &private),
            Err(HangarNoteError::WrongWindow)
        );
        // The panel holds no session, so the shared notes of any folder are outside its scope.
        assert_eq!(
            note_app_window(panel_window::LABEL, &scope, &shared),
            Err(HangarNoteError::WrongWindow)
        );
        let caps = hangar_note::NoteAppCaps {
            new_folder: true,
            open_shared: true,
        };
        assert_eq!(
            hangar_note::new_launch(&shared, caps),
            Err(HangarNoteError::Invalid)
        );
    }

    /// The git reads find the folder through the session; an id the manager does not know is
    /// refused before git runs anywhere.
    #[test]
    fn git_reads_refuse_an_unknown_session() {
        let home = crate::test_support::TempDir::new("cmd-git");
        let manager = SessionManager::new(Vec::new(), Vec::new(), home.path().to_path_buf());
        let error = session_folder(&manager, 42).unwrap_err();
        assert!(matches!(error, SessionGitError::UnknownSession(42)));
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!("Unknown session 42")
        );
    }

    /// The calendar names no session, so git reads only folders the backend knows: session
    /// folders, favorites and recent folders. Any other folder the window adds is dropped.
    #[test]
    fn the_calendar_reads_only_folders_the_backend_knows() {
        let dir = crate::test_support::TempDir::new("commands-activity-folders");
        let store = MainStore::new(dir.path().to_path_buf());
        let prefs = MainPrefs {
            favorites: vec!["C:/Work/Favorite".to_owned()],
            recent: vec!["C:/Work/Recent".to_owned()],
            ..MainPrefs::default()
        };
        store.save_prefs(prefs).unwrap();
        let requested = [
            PathBuf::from("C:/Work/Favorite"),
            PathBuf::from("C:/Work/Recent"),
            PathBuf::from("C:/Work/Session"),
            PathBuf::from("C:/Elsewhere"),
            PathBuf::from(r"\\hangar-test.invalid\share"),
        ];
        let worktrees = dir.path().join("worktrees");
        let session = || vec![PathBuf::from("C:/Work/Session")];
        let allowed = activity_folders(&requested, session(), &worktrees, &store);
        assert_eq!(allowed, requested[..3]);
        // Without stored places only the sessions' folders remain.
        let empty = MainStore::new(dir.path().join("empty"));
        let allowed = activity_folders(&requested, session(), &worktrees, &empty);
        assert_eq!(allowed, [PathBuf::from("C:/Work/Session")]);
    }

    /// The second brain names one folder, and lists it only when the backend knows it: a
    /// session's, a favorite or a recent one, in the backend's spelling. Any other folder,
    /// a share included, is refused before anything is listed.
    #[test]
    fn the_brain_reads_only_folders_the_backend_knows() {
        let dir = crate::test_support::TempDir::new("commands-brain-folders");
        let store = MainStore::new(dir.path().to_path_buf());
        let prefs = MainPrefs {
            favorites: vec!["C:/Work/Favorite".to_owned()],
            recent: vec!["C:/Work/Recent".to_owned()],
            ..MainPrefs::default()
        };
        store.save_prefs(prefs).unwrap();
        let worktrees = dir.path().join("worktrees");
        let session = || vec![PathBuf::from("C:/Work/Session")];
        let pick = |folder: &str| brain_folder(Path::new(folder), session(), &worktrees, &store);
        for known in ["C:/Work/Favorite", "C:/Work/Recent", "C:/Work/Session"] {
            assert_eq!(pick(known), Some(PathBuf::from(known)));
        }
        assert_eq!(pick("C:/Elsewhere"), None);
        assert_eq!(pick(r"\\hangar-test.invalid\share"), None);
        assert_eq!(pick(""), None);
    }

    /// Opening or changing a project's definition takes only a folder the backend knows: a
    /// session's, a favorite or a recent one. The global definition needs no folder.
    #[test]
    fn definitions_open_only_in_folders_the_backend_knows() {
        let dir = crate::test_support::TempDir::new("commands-def-folders");
        let store = MainStore::new(dir.path().to_path_buf());
        let prefs = MainPrefs {
            favorites: vec!["C:/Work/Favorite".to_owned()],
            recent: vec!["C:/Work/Recent".to_owned()],
            ..MainPrefs::default()
        };
        store.save_prefs(prefs).unwrap();
        let worktrees = dir.path().join("worktrees");
        let sessions = || vec![PathBuf::from("C:/Work/Session")];
        assert!(folder_permitted(None, sessions(), &worktrees, &store));
        for known in ["C:/Work/Favorite", "C:/Work/Recent", "C:/Work/Session"] {
            assert!(
                folder_permitted(
                    Some(std::path::Path::new(known)),
                    sessions(),
                    &worktrees,
                    &store
                ),
                "{known}"
            );
        }
        for unknown in ["C:/Elsewhere", r"\\hangar-test.invalid\share", ""] {
            assert!(
                !folder_permitted(
                    Some(std::path::Path::new(unknown)),
                    sessions(),
                    &worktrees,
                    &store
                ),
                "{unknown}"
            );
        }
        assert!(!folder_permitted(
            Some(std::path::Path::new("C:/Work/Session")),
            Vec::new(),
            &worktrees,
            &MainStore::new(dir.path().join("empty"))
        ));
    }

    /// A session in one of Hangar's worktrees makes its main repository known as well: the
    /// window lists that folder as the session's project. Only a worktree in Hangar's own folder
    /// whose repo dir name is that repository's counts; a `.git` file elsewhere, or one turned
    /// towards another repository, adds nothing.
    #[test]
    fn a_worktree_session_makes_its_main_repository_known() {
        let dir = crate::test_support::TempDir::new("commands-def-worktree");
        let store = MainStore::new(dir.path().join("main"));
        let worktrees = dir.path().join("worktrees");
        let repo = dir.path().join("my repo");
        let other = dir.path().join("other repo");
        let linked = |root: &std::path::Path, at: &std::path::Path| {
            std::fs::create_dir_all(at).unwrap();
            let gitdir = root.join(".git").join("worktrees").join("feature-abc123");
            std::fs::write(at.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
        };
        let session = worktrees
            .join(worktree::repo_dir_name(&repo))
            .join("feature-abc123");
        linked(&repo, &session);
        let permitted = |folder: &std::path::Path, sessions: Vec<PathBuf>| {
            folder_permitted(Some(folder), sessions, &worktrees, &store)
        };
        assert!(permitted(&repo, vec![session.clone()]));
        assert!(permitted(&session, vec![session.clone()]));
        assert!(!permitted(&repo, Vec::new()));
        // The same `.git` file outside Hangar's worktrees folder.
        let outside = dir.path().join("elsewhere").join("feature-abc123");
        linked(&repo, &outside);
        assert!(!permitted(&repo, vec![outside]));
        // Inside it, but in the folder of another repository.
        let foreign = worktrees
            .join(worktree::repo_dir_name(&other))
            .join("feature-abc123");
        linked(&repo, &foreign);
        assert!(!permitted(&repo, vec![foreign]));
    }

    /// The listing says which of the requested folders take an open or a model change, spelled
    /// as the window asked: the ones the backend knows, nothing else.
    #[test]
    fn the_library_names_the_folders_the_backend_knows() {
        let requested = [
            PathBuf::from("C:/Work/Session"),
            PathBuf::from("C:/Work/Chosen"),
            PathBuf::from("c:/work/recent/"),
        ];
        let known = [
            PathBuf::from("C:/Work/Session"),
            PathBuf::from("C:/Work/Recent"),
        ];
        let expected: Vec<PathBuf> = if cfg!(any(windows, target_os = "macos")) {
            vec![requested[0].clone(), requested[2].clone()]
        } else {
            vec![requested[0].clone()]
        };
        assert_eq!(known_of(&requested, &known), expected);
    }

    #[test]
    fn update_results_are_handed_out_once_and_bounded() {
        let results = UpdateResults::default();
        let outcome =
            |id: &str| updates::outcome(id, Some(1), Some(0), None, None, false, Vec::new());
        results.push(outcome("a"));
        results.push(outcome("b"));
        let taken: Vec<String> = results.take().into_iter().map(|o| o.profile_id).collect();
        assert_eq!(taken, ["a", "b"]);
        assert!(results.take().is_empty());
        for i in 0..=UpdateResults::MAX {
            results.push(outcome(&i.to_string()));
        }
        let taken = results.take();
        assert_eq!(taken.len(), UpdateResults::MAX);
        assert_eq!(taken[0].profile_id, "1", "the oldest went first");
    }
}
