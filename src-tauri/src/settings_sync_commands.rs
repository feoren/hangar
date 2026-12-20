//! Window commands of the settings sync (ADR 0048). Main window only (the capability names it);
//! the logic is in `settings_sync_service.rs`.

use tauri::State;

use crate::settings_sync_service::{
    EnableOutcome, PendingOutcome, RunInput, RunOutcome, SettingsSyncError, SettingsSyncService,
    SyncView,
};

/// What the Account settings show; asks the server once whether it offers the sync.
#[tauri::command]
pub async fn settings_sync_status(
    sync: State<'_, SettingsSyncService>,
) -> Result<SyncView, SettingsSyncError> {
    Ok(sync.status().await)
}

/// Turns the sync on; the answer carries a new code to show once when this device starts it.
#[tauri::command]
pub async fn settings_sync_enable(
    sync: State<'_, SettingsSyncService>,
) -> Result<EnableOutcome, SettingsSyncError> {
    sync.enable().await
}

/// Gives this device the code of the account's copy.
#[tauri::command]
pub async fn settings_sync_enter_code(
    sync: State<'_, SettingsSyncService>,
    code: String,
) -> Result<SyncView, SettingsSyncError> {
    sync.enter_code(&code).await
}

/// The code of this device, to set up another computer.
#[tauri::command]
pub async fn settings_sync_show_code(
    sync: State<'_, SettingsSyncService>,
) -> Result<String, SettingsSyncError> {
    sync.show_code().await
}

#[tauri::command]
pub async fn settings_sync_disable(
    sync: State<'_, SettingsSyncService>,
) -> Result<SyncView, SettingsSyncError> {
    sync.disable().await
}

/// Deletes the account's copy and this device's code.
#[tauri::command]
pub async fn settings_sync_reset(
    sync: State<'_, SettingsSyncService>,
) -> Result<SyncView, SettingsSyncError> {
    sync.reset().await
}

/// One sync: the window's portable settings in, the changes for the window out.
#[tauri::command]
pub async fn settings_sync_run(
    sync: State<'_, SettingsSyncService>,
    input: RunInput,
) -> Result<RunOutcome, SettingsSyncError> {
    sync.run(input).await
}

/// Takes over the profiles from another computer that waited for a confirmation.
#[tauri::command]
pub async fn settings_sync_accept_pending(
    sync: State<'_, SettingsSyncService>,
    hash: String,
) -> Result<PendingOutcome, SettingsSyncError> {
    sync.accept_pending(&hash).await
}

/// Declines them: this computer keeps its own profiles.
#[tauri::command]
pub async fn settings_sync_reject_pending(
    sync: State<'_, SettingsSyncService>,
    hash: String,
) -> Result<SyncView, SettingsSyncError> {
    sync.reject_pending(&hash).await
}
