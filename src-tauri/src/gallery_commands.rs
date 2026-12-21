//! Commands of the community gallery (ADR 0049). Main window only: they reach the network, the
//! person's own files and `profiles.toml`. Each one checks the window and hands over to
//! [`crate::gallery_service`]; the rules live there.

use tauri::State;

use crate::gallery::{Detail, Draft, GalleryError, Kind, Meta, Mine, Page, Query};
use crate::gallery_api::Submitted;
use crate::gallery_install::Installed;
use crate::gallery_service::{Availability, GalleryService};

fn check_main(window: &tauri::Window) -> Result<(), GalleryError> {
    crate::main_store::check_main(window.label()).map_err(|_| GalleryError::WrongWindow)
}

/// Whether to offer the gallery with the chosen server (the official one always has it).
#[tauri::command]
pub async fn gallery_available(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
) -> Result<Availability, GalleryError> {
    check_main(&window)?;
    Ok(gallery.available().await)
}

/// One page of the approved entries, filtered and sorted by the website.
#[tauri::command]
pub async fn gallery_list(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
    query: Query,
) -> Result<Page, GalleryError> {
    check_main(&window)?;
    gallery.list(query).await
}

/// One entry with its whole content and the review of what taking it means.
#[tauri::command]
pub async fn gallery_entry(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
    id: String,
) -> Result<Detail, GalleryError> {
    check_main(&window)?;
    gallery.detail(&id).await
}

/// Takes an entry as a new profile, sub-agent or skill: `seen` is the digest of the text read,
/// `confirmed` answers the warning of a risky entry.
#[tauri::command]
pub async fn gallery_take(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
    id: String,
    seen: String,
    confirmed: bool,
) -> Result<Installed, GalleryError> {
    check_main(&window)?;
    gallery.take(&id, &seen, confirmed).await
}

/// The entries taken so far, for the "Taken" and "Update available" marks.
#[tauri::command]
pub async fn gallery_installed(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
) -> Result<Vec<Installed>, GalleryError> {
    check_main(&window)?;
    gallery.installed().await
}

/// What would be shared for the own profile (by id), sub-agent or skill (by name).
#[tauri::command]
pub async fn gallery_share_draft(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
    kind: Kind,
    name: String,
) -> Result<Draft, GalleryError> {
    check_main(&window)?;
    gallery.prepare_share(kind, name).await
}

/// Sends the own item for review; `seen` is the digest of the previewed text.
#[tauri::command]
pub async fn gallery_share_submit(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
    kind: Kind,
    name: String,
    seen: String,
    meta: Meta,
) -> Result<Submitted, GalleryError> {
    check_main(&window)?;
    gallery.submit(kind, name, &seen, meta).await
}

/// The person's own entries with status, reason and a waiting update.
#[tauri::command]
pub async fn gallery_mine(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
) -> Result<Vec<Mine>, GalleryError> {
    check_main(&window)?;
    gallery.mine().await
}

/// Deletes one of the person's own entries on the website.
#[tauri::command]
pub async fn gallery_delete(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
    id: String,
) -> Result<(), GalleryError> {
    check_main(&window)?;
    gallery.delete(id).await
}

/// Reports an entry to the operator with a reason.
#[tauri::command]
pub async fn gallery_report(
    window: tauri::Window,
    gallery: State<'_, GalleryService>,
    id: String,
    reason: String,
) -> Result<(), GalleryError> {
    check_main(&window)?;
    gallery.report(id, &reason).await
}
