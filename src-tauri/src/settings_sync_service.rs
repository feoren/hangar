//! Settings sync (ADR 0048), the part with state and network: the sync key in the keychain, the
//! reads and writes of the account's sealed copy through the account client (token refresh
//! included), the conflict loop and the bookkeeping of what the last sync left on this device.
//! `settings_sync.rs` holds the rules, `settings_sync_files.rs` the files.
//!
//! The window sends its portable settings with each run (the allowlist lives in
//! `src/settingsSync.ts`) and applies what comes back; the backend reads and writes profiles and
//! the person's own sub-agents itself. One run at a time.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use data_encoding::BASE64URL_NOPAD;
use hangar_team_crypto::OsEntropy;
use serde::{Deserialize, Serialize, Serializer};

use crate::account::{AccountError, AccountState};
use crate::account_api::{SyncRead, SyncWrite};
use crate::account_service::AccountService;
use crate::lock;
use crate::secrets::SecretStore;
use crate::settings_sync::{
    self as sync, setting_id, valid_setting_key, Bundle, Change, CodeError, Current, Item, Kind,
    LaunchChange, Ledger, LedgerEntry, SyncCode, SyncError, MAX_SETTING_BYTES, PROFILES_ID,
};
use crate::settings_sync_files::{Files, FilesRead, WithLock};

/// The keychain service of the sync recovery code; the account name is `<server>#<account id>`.
#[cfg(not(debug_assertions))]
pub const KEYCHAIN_SERVICE: &str = "hangar-sync";
/// A development build never shares the installed app's code.
#[cfg(debug_assertions)]
pub const KEYCHAIN_SERVICE: &str = "hangar-sync-dev";

pub const STATE_FILE: &str = "settings-sync.json";
/// The longest a `Retry-After` is believed: a day.
pub const MAX_RETRY_AFTER_SECS: u64 = 24 * 60 * 60;
/// Writes after a 409: read, merge and write again, at most this many times.
pub const MAX_CONFLICT_RETRIES: u32 = 3;
const MAX_SETTINGS_SENT: usize = 256;

#[derive(Debug, thiserror::Error)]
pub enum SettingsSyncError {
    #[error("Not signed in")]
    NotSignedIn,
    #[error("The sign-in ended; sign in again")]
    SessionEnded,
    #[error("The server cannot be reached: {0}")]
    Network(String),
    #[error("The server reported an error")]
    Server(Option<String>),
    #[error("The server sent an unexpected answer")]
    BadResponse,
    #[error("This server does not offer the settings sync")]
    Unsupported,
    #[error("The settings sync is off")]
    NotEnabled,
    #[error("This device has no sync code")]
    NoKey,
    #[error("{0}")]
    Code(CodeError),
    #[error("The code does not open the stored copy")]
    WrongCode,
    #[error("There is no copy on the account to join")]
    NothingToJoin,
    #[error("The stored copy cannot be opened with this device's code")]
    CannotOpen,
    #[error("The stored copy comes from a newer Hangar")]
    NewerVersion,
    #[error("The settings are too large to sync")]
    TooLarge,
    /// Seconds until a write may be tried again.
    #[error("The server limits writes; try again later")]
    RateLimited(u64),
    #[error("The copy on the account was reset on another computer")]
    ResetElsewhere,
    #[error("Another computer kept writing; try again later")]
    Conflict,
    #[error("The keychain failed: {0}")]
    Keychain(String),
    #[error("A file could not be read or written: {0}")]
    Files(String),
    #[error("The settings sent are not valid")]
    BadInput,
    #[error("The sync state could not be saved: {0}")]
    State(String),
}

impl SettingsSyncError {
    fn kind(&self) -> &'static str {
        match self {
            Self::NotSignedIn => "notSignedIn",
            Self::SessionEnded => "sessionEnded",
            Self::Network(_) => "network",
            Self::Server(_) => "server",
            Self::BadResponse => "badResponse",
            Self::Unsupported => "unsupported",
            Self::NotEnabled => "notEnabled",
            Self::NoKey => "noKey",
            Self::Code(CodeError::Format) => "codeFormat",
            Self::Code(CodeError::Kind) => "codeKind",
            Self::Code(CodeError::Checksum) => "codeTypo",
            Self::WrongCode => "wrongCode",
            Self::NothingToJoin => "nothingToJoin",
            Self::CannotOpen => "cannotOpen",
            Self::NewerVersion => "newerVersion",
            Self::TooLarge => "tooLarge",
            Self::RateLimited(_) => "rateLimited",
            Self::ResetElsewhere => "resetElsewhere",
            Self::Conflict => "conflict",
            Self::Keychain(_) => "keychain",
            Self::Files(_) | Self::State(_) => "files",
            Self::BadInput => "badInput",
        }
    }

    fn detail(&self) -> Option<String> {
        match self {
            Self::Server(detail) => detail.clone(),
            Self::RateLimited(seconds) => Some(seconds.to_string()),
            Self::Network(text) | Self::Keychain(text) | Self::Files(text) | Self::State(text) => {
                Some(text.clone())
            }
            _ => None,
        }
    }
}

/// `{ kind, detail }`, like the account's errors, so the window shows a translated text.
impl Serialize for SettingsSyncError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct as _;
        let mut state = serializer.serialize_struct("SettingsSyncError", 2)?;
        state.serialize_field("kind", self.kind())?;
        state.serialize_field("detail", &self.detail())?;
        state.end()
    }
}

impl From<AccountError> for SettingsSyncError {
    fn from(error: AccountError) -> Self {
        match error {
            AccountError::NotSignedIn => Self::NotSignedIn,
            AccountError::SessionEnded => Self::SessionEnded,
            AccountError::Network(text) => Self::Network(text),
            AccountError::Server(detail) => Self::Server(detail),
            AccountError::Keychain(text) => Self::Keychain(text),
            AccountError::RateLimited(seconds) => {
                Self::RateLimited(seconds.min(MAX_RETRY_AFTER_SECS))
            }
            _ => Self::BadResponse,
        }
    }
}

impl From<SyncError> for SettingsSyncError {
    fn from(error: SyncError) -> Self {
        match error {
            SyncError::Unsupported(_) => Self::NewerVersion,
            SyncError::TooLarge => Self::TooLarge,
            SyncError::Decrypt => Self::CannotOpen,
            SyncError::Malformed | SyncError::Entropy => Self::BadResponse,
        }
    }
}

impl From<crate::settings_sync_files::FilesError> for SettingsSyncError {
    fn from(error: crate::settings_sync_files::FilesError) -> Self {
        Self::Files(error.to_string())
    }
}

/// Run-time settings of the service.
#[derive(Clone)]
pub struct Options {
    /// Where `settings-sync.json` and `profiles.toml` are.
    pub config_dir: PathBuf,
    /// The home folder of `.claude/agents`.
    pub home: PathBuf,
    /// Holds the app's profile edit lock while `profiles.toml` is written.
    pub profiles_lock: WithLock,
    /// Unix milliseconds; replaced in tests.
    pub clock: Arc<dyn Fn() -> u64 + Send + Sync>,
}

impl Options {
    pub fn new(config_dir: PathBuf, home: PathBuf, profiles_lock: WithLock) -> Self {
        Self {
            config_dir,
            home,
            profiles_lock,
            clock: Arc::new(system_millis),
        }
    }
}

fn system_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or(0)
}

/// What this device keeps between runs.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    /// The server and account this state belongs to (`<server>#<account id>`); another one starts
    /// clean.
    #[serde(default)]
    server: String,
    #[serde(default)]
    enabled: bool,
    /// The stored copy could not be opened with this device's code: ask for the code again.
    #[serde(default)]
    needs_code: bool,
    #[serde(default)]
    last_sync_at: Option<u64>,
    #[serde(default)]
    ledger: Ledger,
    /// A `profiles.toml` from another computer that starts something new here: held back until the
    /// person confirms it.
    #[serde(default)]
    pending: Option<Pending>,
    /// The hash of a held-back text the person declined, so it is not offered again.
    #[serde(default)]
    rejected_profiles: Option<String>,
    /// Own sub-agents of another computer that were not taken over (hooks, servers, permissions).
    #[serde(default)]
    refused_agents: Vec<String>,
    /// The last profiles file of another computer was too large to show and was not taken over.
    #[serde(default)]
    profiles_too_large: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    text: String,
    modified_at: u64,
    /// The local file when the text was offered; a file edited since is not overwritten.
    base: Option<String>,
    changes: Vec<LaunchChange>,
}

impl Pending {
    /// What the person is answering: the text and the file it would replace.
    fn hash(&self) -> String {
        let base = self.base.as_deref().unwrap_or_default();
        sync::hash_value(&format!(
            "{}\0{}\0{}",
            self.text,
            u8::from(self.base.is_some()),
            base
        ))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Probe {
    Unknown,
    Yes,
    No,
}

/// What the Account settings show. `available` is false signed out, on a server without `/sync`
/// and while that is not known yet: the window then shows nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncView {
    pub available: bool,
    /// The server and account this view belongs to (`<server>#<account id>`); empty while signed
    /// out. The window ties what it remembers about settings to it.
    pub scope: String,
    pub enabled: bool,
    pub has_key: bool,
    /// On, but this device needs the code (new device, or the code changed elsewhere).
    pub needs_code: bool,
    pub last_sync_at: Option<u64>,
    /// Profiles from another computer that wait for a confirmation before they take effect.
    pub pending_profiles: Vec<LaunchChange>,
    /// A fingerprint of the held-back text: what the person confirms or declines is exactly the
    /// text they were shown.
    pub pending_hash: Option<String>,
    /// Names of own sub-agents from another computer that were left out.
    pub refused_agents: Vec<String>,
    /// Profiles of another computer were too large to show whole and were not taken over.
    pub profiles_too_large: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnableOutcome {
    pub view: SyncView,
    /// A new code to show once; `None` when this device joins an existing copy.
    pub code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOutcome {
    pub view: SyncView,
    /// `profiles.toml` was replaced: the window reloads the profiles.
    pub profiles_changed: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SettingInput {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    /// Keep this device's setup, merge the account's into it.
    Merge,
    /// The account's copy wins where both have the same thing.
    Account,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunInput {
    /// The portable settings that differ from their defaults, as JSON text per key.
    pub settings: Vec<SettingInput>,
    /// Every key this version of the window syncs; keys outside it are never deleted.
    pub known_keys: Vec<String>,
    /// Keys this device holds a value for that the window cannot send (too large): present, not
    /// removed, and the account's value is not applied over them.
    #[serde(default)]
    pub unreadable_keys: Vec<String>,
    /// Keys this device holds a value for that it read differently from the account's (an
    /// unknown value fell back to the default, or was cut): never a deletion, and the account's
    /// current value (or `None`) is handed back with every run so the window can judge it again.
    #[serde(default)]
    pub misread_keys: Vec<String>,
    /// The answer to the first-sync question, once asked.
    #[serde(default)]
    pub choice: Option<Choice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    Synced,
    /// This device has its own setup and the account has a copy: nothing was changed yet.
    NeedsChoice,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingChange {
    pub key: String,
    /// The new value; `None`: back to the default.
    pub value: Option<String>,
    /// Only for a misread key: the account has never had it (as against: deleted it). The
    /// window then keeps what it has and only forgets its note.
    pub unknown: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOutcome {
    pub status: RunStatus,
    pub settings: Vec<SettingChange>,
    /// `profiles.toml` was replaced: the window reloads the profiles.
    pub profiles_changed: bool,
    pub agents_changed: u32,
    pub view: SyncView,
}

struct Remote {
    revision: Option<u64>,
    items: Vec<Item>,
    /// A time too far ahead was taken back: the copy has to be written again.
    clamped: bool,
}

#[derive(Clone)]
pub struct SettingsSyncService {
    inner: Arc<Inner>,
}

struct Inner {
    account: AccountService,
    store: Arc<dyn SecretStore>,
    options: Options,
    files: Files,
    /// One run, enable, code entry or reset at a time.
    gate: tokio::sync::Mutex<()>,
    /// Whether the server offers `/sync`, per server address.
    probe: Mutex<(String, Probe)>,
    /// Unix milliseconds before which nothing is written (the server answered 429).
    blocked_until: Mutex<u64>,
}

fn signed_in(account: &AccountService) -> bool {
    matches!(account.view().state, AccountState::SignedIn { .. })
}

impl SettingsSyncService {
    pub fn new(account: AccountService, store: Arc<dyn SecretStore>, options: Options) -> Self {
        let files = Files {
            config_dir: options.config_dir.clone(),
            home: options.home.clone(),
            lock: Arc::clone(&options.profiles_lock),
        };
        Self {
            inner: Arc::new(Inner {
                account,
                store,
                options,
                files,
                gate: tokio::sync::Mutex::new(()),
                probe: Mutex::new((String::new(), Probe::Unknown)),
                blocked_until: Mutex::new(0),
            }),
        }
    }

    fn now(&self) -> u64 {
        (self.inner.options.clock)()
    }

    fn state_path(&self) -> PathBuf {
        self.inner.options.config_dir.join(STATE_FILE)
    }

    fn load_state(&self, scope: &str) -> State {
        let state: State = std::fs::read(self.state_path())
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        if state.server == scope {
            state
        } else {
            State {
                server: scope.to_owned(),
                ..State::default()
            }
        }
    }

    fn save_state(&self, state: &State) -> Result<(), SettingsSyncError> {
        let bytes = serde_json::to_vec_pretty(state)
            .map_err(|e| SettingsSyncError::State(e.to_string()))?;
        let path = self.state_path();
        std::fs::create_dir_all(&self.inner.options.config_dir)
            .and_then(|()| crate::persist::write_atomic(&path, &bytes))
            .map_err(|e| SettingsSyncError::State(e.to_string()))
    }

    /// The name of the keychain entry and of the state: the server and the account on it, so
    /// that another person signing in on this computer never reaches this one's code.
    async fn scope(&self, base: &str) -> Result<String, SettingsSyncError> {
        let id = self.inner.account.account_id().await?;
        Ok(format!("{base}#{id}"))
    }

    fn probe_of(&self, base: &str) -> Probe {
        let held = lock(&self.inner.probe);
        if held.0 == base {
            held.1
        } else {
            Probe::Unknown
        }
    }

    fn set_probe(&self, base: &str, probe: Probe) {
        *lock(&self.inner.probe) = (base.to_owned(), probe);
    }

    fn key(&self, scope: &str) -> Result<Option<SyncCode>, SettingsSyncError> {
        let stored = self
            .inner
            .store
            .get(scope)
            .map_err(|e| SettingsSyncError::Keychain(e.to_string()))?;
        // A stored value that no longer parses counts as no key.
        Ok(stored.and_then(|text| SyncCode::parse(&text).ok()))
    }

    fn view_of(&self, base: &str, scope: &str, state: &State) -> SyncView {
        let has_key = self.inner.store.exists(scope).unwrap_or(false);
        SyncView {
            available: signed_in(&self.inner.account) && self.probe_of(base) == Probe::Yes,
            scope: scope.to_owned(),
            enabled: state.enabled,
            has_key,
            needs_code: state.enabled && (!has_key || state.needs_code),
            last_sync_at: state.last_sync_at,
            pending_profiles: state
                .pending
                .as_ref()
                .map(|pending| pending.changes.clone())
                .unwrap_or_default(),
            pending_hash: state.pending.as_ref().map(Pending::hash),
            refused_agents: state.refused_agents.clone(),
            profiles_too_large: state.profiles_too_large,
        }
    }

    fn blank_view() -> SyncView {
        SyncView {
            available: false,
            scope: String::new(),
            enabled: false,
            has_key: false,
            needs_code: false,
            last_sync_at: None,
            pending_profiles: Vec::new(),
            pending_hash: None,
            refused_agents: Vec::new(),
            profiles_too_large: false,
        }
    }

    /// The state for the Account settings. Asks the server once per run of the app whether it
    /// offers `/sync` (a failed ask is repeated by the next call).
    pub async fn status(&self) -> SyncView {
        let base = self.inner.account.base_name();
        if !signed_in(&self.inner.account) {
            return Self::blank_view();
        }
        if self.probe_of(&base) == Probe::Unknown {
            let _ = self.read_remote_raw(&base).await;
        }
        let Ok(scope) = self.scope(&base).await else {
            return Self::blank_view();
        };
        self.view_of(&base, &scope, &self.load_state(&scope))
    }

    /// `GET /sync`, noting whether the server offers it.
    async fn read_remote_raw(&self, base: &str) -> Result<SyncRead, SettingsSyncError> {
        let answer = self.inner.account.sync_get().await?;
        self.set_probe(
            base,
            if answer == SyncRead::Unsupported {
                Probe::No
            } else {
                Probe::Yes
            },
        );
        Ok(answer)
    }

    /// Refuses a write while the server's limit holds (`Retry-After` of the last 429).
    fn check_not_blocked(&self) -> Result<(), SettingsSyncError> {
        let until = *lock(&self.inner.blocked_until);
        let now = self.now();
        if now < until {
            Err(SettingsSyncError::RateLimited((until - now).div_ceil(1000)))
        } else {
            Ok(())
        }
    }

    fn note_rate_limit<T>(&self, result: Result<T, AccountError>) -> Result<T, SettingsSyncError> {
        if let Err(AccountError::RateLimited(seconds)) = &result {
            let seconds = (*seconds).min(MAX_RETRY_AFTER_SECS);
            let until = self.now().saturating_add(seconds.saturating_mul(1000));
            *lock(&self.inner.blocked_until) = until;
        }
        result.map_err(SettingsSyncError::from)
    }

    fn require_signed_in(&self) -> Result<(), SettingsSyncError> {
        if signed_in(&self.inner.account) {
            Ok(())
        } else {
            Err(SettingsSyncError::NotSignedIn)
        }
    }

    /// Reads and opens the account's copy; an empty one is no items and no revision. A time
    /// more than a day ahead of this clock counts as the oldest.
    async fn read_remote(
        &self,
        base: &str,
        code: &SyncCode,
        account_id: &str,
        now: u64,
    ) -> Result<Remote, SettingsSyncError> {
        match self.read_remote_raw(base).await? {
            SyncRead::Unsupported => Err(SettingsSyncError::Unsupported),
            SyncRead::Empty => Ok(Remote {
                revision: None,
                items: Vec::new(),
                clamped: false,
            }),
            SyncRead::Copy(copy) => {
                let sealed = BASE64URL_NOPAD
                    .decode(copy.blob.as_bytes())
                    .map_err(|_| SettingsSyncError::BadResponse)?;
                let mut items = sync::open(code, account_id, &sealed)?.items;
                let clamped = sync::clamp_future(&mut items, now);
                Ok(Remote {
                    revision: Some(copy.revision),
                    items,
                    clamped,
                })
            }
        }
    }

    /// [`Self::read_remote`] for a run, with what a run does about two answers: a copy this
    /// device's code cannot open asks for the code again, and an empty copy on a device that
    /// has synced before means the account's copy was reset on another computer. That is not a
    /// reason to upload this device's setup under a code nobody knows any more: the sync is
    /// turned off here and the code forgotten.
    async fn read_remote_for_run(
        &self,
        ctx: &RunContext<'_>,
        state: &mut State,
    ) -> Result<Remote, SettingsSyncError> {
        match self
            .read_remote(ctx.base, ctx.code, ctx.account_id, ctx.now)
            .await
        {
            Err(SettingsSyncError::CannotOpen) => {
                self.ensure_same_account(ctx).await?;
                state.needs_code = true;
                self.save_state(state)?;
                Err(SettingsSyncError::CannotOpen)
            }
            Ok(remote) if remote.revision.is_none() && state.last_sync_at.is_some() => {
                self.ensure_same_account(ctx).await?;
                self.inner
                    .store
                    .delete(ctx.scope)
                    .map_err(|e| SettingsSyncError::Keychain(e.to_string()))?;
                *state = State {
                    server: ctx.scope.to_owned(),
                    ..State::default()
                };
                self.save_state(state)?;
                Err(SettingsSyncError::ResetElsewhere)
            }
            other => other,
        }
    }

    /// The account and server this run started with are still the signed-in ones. A run that read
    /// for one account must never delete the code or change the state of that account because of
    /// what another account's sign-in left behind.
    async fn ensure_same_account(&self, ctx: &RunContext<'_>) -> Result<(), SettingsSyncError> {
        if self.inner.account.base_name() != ctx.base
            || self.inner.account.account_id().await? != ctx.account_id
        {
            return Err(SettingsSyncError::SessionEnded);
        }
        Ok(())
    }

    /// Turns the sync on. Without a copy on the account this device makes the code and returns it
    /// to show once; with one, the device must still be given the code.
    pub async fn enable(&self) -> Result<EnableOutcome, SettingsSyncError> {
        let _gate = self.inner.gate.lock().await;
        self.require_signed_in()?;
        let base = self.inner.account.base_name();
        let scope = self.scope(&base).await?;
        let answer = self.read_remote_raw(&base).await?;
        if answer == SyncRead::Unsupported {
            return Err(SettingsSyncError::Unsupported);
        }
        let mut state = self.load_state(&scope);
        let mut code = None;
        if self.key(&scope)?.is_none() && answer == SyncRead::Empty {
            let fresh = SyncCode::generate(&mut OsEntropy)?;
            let text = fresh.reveal();
            self.inner
                .store
                .set(&scope, &text)
                .map_err(|e| SettingsSyncError::Keychain(e.to_string()))?;
            code = Some(text.to_string());
        }
        state.enabled = true;
        self.save_state(&state)?;
        Ok(EnableOutcome {
            view: self.view_of(&base, &scope, &state),
            code,
        })
    }

    /// Gives this device the code of the account's copy (typed on a new computer).
    pub async fn enter_code(&self, text: &str) -> Result<SyncView, SettingsSyncError> {
        let code = SyncCode::parse(text).map_err(SettingsSyncError::Code)?;
        let _gate = self.inner.gate.lock().await;
        self.require_signed_in()?;
        let base = self.inner.account.base_name();
        let scope = self.scope(&base).await?;
        let account_id = self.inner.account.account_id().await?;
        match self.read_remote_raw(&base).await? {
            SyncRead::Unsupported => return Err(SettingsSyncError::Unsupported),
            SyncRead::Empty => return Err(SettingsSyncError::NothingToJoin),
            SyncRead::Copy(copy) => {
                let sealed = BASE64URL_NOPAD
                    .decode(copy.blob.as_bytes())
                    .map_err(|_| SettingsSyncError::BadResponse)?;
                match sync::open(&code, &account_id, &sealed) {
                    Ok(_) => {}
                    Err(SyncError::Decrypt) => return Err(SettingsSyncError::WrongCode),
                    Err(other) => return Err(other.into()),
                }
            }
        }
        self.inner
            .store
            .set(&scope, &code.reveal())
            .map_err(|e| SettingsSyncError::Keychain(e.to_string()))?;
        let mut state = self.load_state(&scope);
        state.enabled = true;
        state.needs_code = false;
        self.save_state(&state)?;
        Ok(self.view_of(&base, &scope, &state))
    }

    /// The code of this device, to set up another computer. Only while signed in to the account
    /// it belongs to.
    pub async fn show_code(&self) -> Result<String, SettingsSyncError> {
        self.require_signed_in()?;
        let base = self.inner.account.base_name();
        let scope = self.scope(&base).await?;
        let code = self.key(&scope)?.ok_or(SettingsSyncError::NoKey)?;
        Ok(code.reveal().to_string())
    }

    /// Stops syncing on this device; the code and the account's copy stay.
    pub async fn disable(&self) -> Result<SyncView, SettingsSyncError> {
        let _gate = self.inner.gate.lock().await;
        self.require_signed_in()?;
        let base = self.inner.account.base_name();
        let scope = self.scope(&base).await?;
        let mut state = self.load_state(&scope);
        state.enabled = false;
        state.pending = None;
        self.save_state(&state)?;
        Ok(self.view_of(&base, &scope, &state))
    }

    /// Deletes the account's copy and this device's code. Other computers then ask for a new code.
    pub async fn reset(&self) -> Result<SyncView, SettingsSyncError> {
        let _gate = self.inner.gate.lock().await;
        self.require_signed_in()?;
        self.check_not_blocked()?;
        let base = self.inner.account.base_name();
        let scope = self.scope(&base).await?;
        self.note_rate_limit(self.inner.account.sync_delete().await)?;
        self.inner
            .store
            .delete(&scope)
            .map_err(|e| SettingsSyncError::Keychain(e.to_string()))?;
        let state = State {
            server: scope.clone(),
            ..State::default()
        };
        self.save_state(&state)?;
        Ok(self.view_of(&base, &scope, &state))
    }

    /// Takes over the held-back `profiles.toml` the person confirmed.
    pub async fn accept_pending(&self, hash: &str) -> Result<PendingOutcome, SettingsSyncError> {
        let _gate = self.inner.gate.lock().await;
        self.require_signed_in()?;
        let base = self.inner.account.base_name();
        let scope = self.scope(&base).await?;
        let mut state = self.load_state(&scope);
        let mut profiles_changed = false;
        // Only the text the person was shown is applied; a newer one is shown first.
        if let Some(pending) = state.pending.take_if(|pending| pending.hash() == hash) {
            let files = self.inner.files.clone();
            let (text, held) = (pending.text.clone(), pending.base.clone());
            profiles_changed = tauri::async_runtime::spawn_blocking(move || {
                files.apply_confirmed_profiles(&text, held.as_deref())
            })
            .await
            .map_err(|e| SettingsSyncError::Files(e.to_string()))??;
            if profiles_changed {
                state.ledger.insert(
                    PROFILES_ID.to_owned(),
                    LedgerEntry {
                        hash: sync::hash_value(&pending.text),
                        modified_at: pending.modified_at,
                        deleted: false,
                    },
                );
            }
            state.rejected_profiles = None;
            self.save_state(&state)?;
        }
        Ok(PendingOutcome {
            view: self.view_of(&base, &scope, &state),
            profiles_changed,
        })
    }

    /// Declines the held-back `profiles.toml`: this computer keeps its own, and the same text is
    /// not offered again (a different one is).
    pub async fn reject_pending(&self, hash: &str) -> Result<SyncView, SettingsSyncError> {
        let _gate = self.inner.gate.lock().await;
        self.require_signed_in()?;
        let base = self.inner.account.base_name();
        let scope = self.scope(&base).await?;
        let mut state = self.load_state(&scope);
        if let Some(pending) = state.pending.take_if(|pending| pending.hash() == hash) {
            state.rejected_profiles = Some(sync::hash_value(&pending.text));
            self.save_state(&state)?;
        }
        Ok(self.view_of(&base, &scope, &state))
    }

    /// One sync: reads the account's copy, merges it with this device, writes the result back
    /// when it differs, and applies what the account changed here.
    pub async fn run(&self, input: RunInput) -> Result<RunOutcome, SettingsSyncError> {
        let known = validated_keys(&input)?;
        let _gate = self.inner.gate.lock().await;
        self.require_signed_in()?;
        self.check_not_blocked()?;
        let base = self.inner.account.base_name();
        let scope = self.scope(&base).await?;
        let mut state = self.load_state(&scope);
        if !state.enabled {
            return Err(SettingsSyncError::NotEnabled);
        }
        let Some(code) = self.key(&scope)? else {
            return Err(SettingsSyncError::NoKey);
        };
        let account_id = self.inner.account.account_id().await?;
        let now = self.now();
        let ctx = RunContext {
            base: &base,
            scope: &scope,
            code: &code,
            account_id: &account_id,
            now,
        };

        let files = self.inner.files.clone();
        let FilesRead {
            things: mut current,
            mut unreadable,
        } = tauri::async_runtime::spawn_blocking(move || files.read())
            .await
            .map_err(|e| SettingsSyncError::Files(e.to_string()))??;
        current.extend(input.settings.iter().map(|setting| Current {
            id: setting_id(&setting.key),
            kind: Kind::Setting,
            value: setting.value.clone(),
        }));

        // Settings the window holds but could not send are present, not removed.
        unreadable.extend(input.unreadable_keys.iter().map(|key| setting_id(key)));

        let mut remote = self.read_remote_for_run(&ctx, &mut state).await?;
        let first = state.last_sync_at.is_none();
        if first && remote.revision.is_some() && input.choice.is_none() && !current.is_empty() {
            return Ok(RunOutcome {
                status: RunStatus::NeedsChoice,
                settings: Vec::new(),
                profiles_changed: false,
                agents_changed: 0,
                view: self.view_of(&base, &scope, &state),
            });
        }
        let fresh_at = if first && input.choice == Some(Choice::Account) {
            0
        } else {
            now
        };
        // A misread key is present, so its absence is no deletion; unlike an unreadable one the
        // account's value still comes back (below), so the window can judge it again.
        let misread: BTreeSet<String> = input
            .misread_keys
            .iter()
            .map(|key| setting_id(key))
            .collect();
        let protected: BTreeSet<String> = unreadable.union(&misread).cloned().collect();
        let local = sync::local_items(&state.ledger, &current, &known, &protected, now, fresh_at);

        let mut conflicts = 0;
        let merged = loop {
            let merged = sync::merge(local.clone(), remote.items.clone(), now);
            // The first copy of an account is always written, even an empty one: a second
            // computer then finds it and asks for the code instead of making a code of its own.
            if merged == remote.items && remote.revision.is_some() && !remote.clamped {
                break merged;
            }
            // The account may have changed while this run read and merged.
            self.ensure_same_account(&ctx).await?;
            let sealed = sync::seal(
                &code,
                &account_id,
                &Bundle::new(merged.clone()),
                &mut OsEntropy,
            )?;
            let blob = BASE64URL_NOPAD.encode(&sealed);
            let written = self.inner.account.sync_put(&blob, remote.revision).await;
            match self.note_rate_limit(written)? {
                SyncWrite::Written { .. } => break merged,
                SyncWrite::Conflict { .. } => {
                    conflicts += 1;
                    if conflicts > MAX_CONFLICT_RETRIES {
                        return Err(SettingsSyncError::Conflict);
                    }
                    remote = self.read_remote_for_run(&ctx, &mut state).await?;
                }
            }
        };

        // Things this run leaves as they are on this device, whatever the merge says.
        let mut held = unreadable.clone();
        let mut changes = sync::plan_apply(&merged, &current);
        changes.retain(|change| !unreadable.contains(&change.id));
        let (mut setting_changes, mut other): (Vec<Change>, Vec<Change>) = changes
            .into_iter()
            .partition(|change| change.kind == Kind::Setting);
        // Every run hands back the account's current state of a misread key: its value, or
        // nothing when the account deleted it or never had it.
        setting_changes.retain(|change| !misread.contains(&change.id));
        let mut never = BTreeSet::new();
        for id in &misread {
            if !merged.iter().any(|item| item.id == *id) {
                never.insert(id.clone());
            }
            let value = merged
                .iter()
                .find(|item| item.id == *id && !item.deleted)
                .map(|item| item.value.clone());
            setting_changes.push(Change {
                id: id.clone(),
                kind: Kind::Setting,
                value,
            });
        }

        // A profile file that starts something new on this computer waits for a confirmation.
        let mut staged = None;
        let mut too_large = false;
        if let Some(position) = other
            .iter()
            .position(|change| change.kind == Kind::Profiles)
        {
            if let Some(text) = other[position].value.clone() {
                let local_text = current
                    .iter()
                    .find(|thing| thing.kind == Kind::Profiles)
                    .map(|thing| thing.value.clone());
                let review = sync::launch_changes(local_text.as_deref(), &text);
                if !review.changes.is_empty() {
                    other.remove(position);
                    held.insert(PROFILES_ID.to_owned());
                    // Too large to show whole: held back for good, never offered.
                    too_large = review.too_large;
                    if !review.too_large
                        && state.rejected_profiles.as_deref()
                            != Some(sync::hash_value(&text).as_str())
                    {
                        let modified_at = merged
                            .iter()
                            .find(|item| item.id == PROFILES_ID)
                            .map_or(now, |item| item.modified_at);
                        staged = Some(Pending {
                            text,
                            modified_at,
                            base: local_text,
                            changes: review.changes,
                        });
                    }
                }
            }
        }
        if staged.is_none() && !held.contains(PROFILES_ID) {
            state.rejected_profiles = None;
        }
        state.pending = staged;
        state.profiles_too_large = too_large;

        let files = self.inner.files.clone();
        let read_now = current.clone();
        let applied = tauri::async_runtime::spawn_blocking(move || files.apply(&other, &read_now))
            .await
            .map_err(|e| SettingsSyncError::Files(e.to_string()))??;
        held.extend(applied.skipped.iter().cloned());
        state.refused_agents = applied.refused_agents.clone();

        let settings = setting_changes
            .into_iter()
            .filter_map(|change| {
                let key = change.id.strip_prefix("setting:")?.to_owned();
                known.contains(&key).then_some(SettingChange {
                    key,
                    unknown: never.contains(&change.id),
                    value: change.value,
                })
            })
            .collect();

        let mut ledger = sync::ledger_of(&merged);
        for id in &held {
            if let Some(entry) = state.ledger.get(id) {
                ledger.insert(id.clone(), entry.clone());
            } else if let Some(mine) = local.iter().find(|item| item.id == *id && !item.deleted) {
                // Held back with no earlier entry: this device's own thing, as it went into this
                // run (time 0 after "take the account"). Without an entry the next run would
                // take it for new, let it win and replace the account's copy unanswered.
                ledger.insert(
                    id.clone(),
                    LedgerEntry {
                        hash: sync::hash_value(&mine.value),
                        modified_at: mine.modified_at,
                        deleted: false,
                    },
                );
            } else {
                ledger.remove(id);
            }
        }
        state.ledger = ledger;
        state.last_sync_at = Some(now);
        state.needs_code = false;
        self.save_state(&state)?;
        Ok(RunOutcome {
            status: RunStatus::Synced,
            settings,
            profiles_changed: applied.profiles,
            agents_changed: applied.agents,
            view: self.view_of(&base, &scope, &state),
        })
    }
}

/// What one run needs to read the account's copy again after a conflict.
struct RunContext<'a> {
    base: &'a str,
    scope: &'a str,
    code: &'a SyncCode,
    account_id: &'a str,
    now: u64,
}

/// The window's input is not trusted either: keys are plain names, values are bounded.
fn validated_keys(input: &RunInput) -> Result<BTreeSet<String>, SettingsSyncError> {
    if input.settings.len() > MAX_SETTINGS_SENT || input.known_keys.len() > MAX_SETTINGS_SENT {
        return Err(SettingsSyncError::BadInput);
    }
    let known: BTreeSet<String> = input.known_keys.iter().cloned().collect();
    let sent_ok = input.settings.iter().all(|setting| {
        known.contains(&setting.key)
            && valid_setting_key(&setting.key)
            && setting.value.len() <= MAX_SETTING_BYTES
    });
    if !known.iter().all(|key| valid_setting_key(key)) || !sent_ok {
        return Err(SettingsSyncError::BadInput);
    }
    let distinct: BTreeSet<&str> = input.settings.iter().map(|s| s.key.as_str()).collect();
    if distinct.len() != input.settings.len() {
        return Err(SettingsSyncError::BadInput);
    }
    if input.unreadable_keys.len() > MAX_SETTINGS_SENT
        || input.misread_keys.len() > MAX_SETTINGS_SENT
        || !input
            .unreadable_keys
            .iter()
            .chain(&input.misread_keys)
            .all(|key| known.contains(key))
    {
        return Err(SettingsSyncError::BadInput);
    }
    Ok(known)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(text: &str, base: Option<&str>) -> Pending {
        Pending {
            text: text.to_owned(),
            modified_at: 1,
            base: base.map(str::to_owned),
            changes: Vec::new(),
        }
    }

    #[test]
    fn the_answer_hash_covers_the_text_and_the_file_it_would_replace() {
        let hashes = [
            pending("t", None).hash(),
            pending("t", Some("")).hash(),
            pending("t", Some("mine")).hash(),
            pending("u", None).hash(),
        ];
        let distinct: BTreeSet<&String> = hashes.iter().collect();
        assert_eq!(distinct.len(), hashes.len());
        assert_eq!(
            pending("t", Some("mine")).hash(),
            pending("t", Some("mine")).hash()
        );
    }
}
