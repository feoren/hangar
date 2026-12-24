//! The community gallery at run time (ADR 0049): browsing and taking entries, sharing the
//! person's own, and "My entries". The account service owns the sign-in and the tokens; this
//! service owns what the gallery does with them. The window never sees a token or a URL, and
//! every check that decides what is written or sent is made here again whatever the window said.
//!
//! - **Only offered with a server that has a gallery.** The official server always has one (no
//!   request); another one is asked once per address, a bare 404 means no ([`Availability`]).
//! - **Taking.** The entry is fetched again, its digest and form are checked, and it must be the
//!   very text the person read (`seen`, the digest the window showed). A risky entry (a shell with
//!   an inline command, a sub-agent or skill with a field that can run something, such as a
//!   one-line `hooks: x`) needs a second, explicit confirmation; nested settings, the usual form
//!   of hooks and MCP servers, are refused altogether. Files are only ever created, never replaced, and nothing is started.
//! - **Sharing.** The text comes from the file, not from the window; it is scrubbed and scanned
//!   again at submission and must still be the text the preview showed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::account_service::AccountService;
use crate::gallery::{Detail, Draft, GalleryError, Kind, Meta, Mine, Page, Query};
use crate::gallery_api::{self, Submitted};
use crate::gallery_install::{self, Held, Installed};
use crate::gallery_share;
use crate::lock;
use crate::skill_switch::Dirs;

/// Adds a gallery profile to `profiles.toml` under the edit lock and answers the id it got; set up
/// where the app's state lives (`lib.rs`). Gets the folder of the record, the text of the one
/// `[[profile]]` and what to note about it ([`gallery_install::add_profile`], which writes the note
/// before the profile).
pub type ProfileAdder =
    Arc<dyn Fn(&Path, &str, &Installed) -> Result<String, GalleryError> + Send + Sync>;

/// Whether the chosen server has a gallery.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Availability {
    Available,
    Unavailable,
    /// The server did not answer; asked again next time.
    Unknown,
}

struct Inner {
    /// The chosen server with its sign-in. Not called after the account: CodeQL treats whatever
    /// comes from a field of that name as sensitive, also the public address (alert 26).
    server: AccountService,
    /// The config folder: the record of what was taken.
    config_dir: PathBuf,
    /// The folder with `profiles.toml`.
    profiles_dir: PathBuf,
    home: PathBuf,
    add_profile: ProfileAdder,
    /// Definite answers of the probe per server address.
    probes: Mutex<HashMap<String, bool>>,
}

#[derive(Clone)]
pub struct GalleryService {
    inner: Arc<Inner>,
}

impl GalleryService {
    pub fn new(
        server: AccountService,
        config_dir: PathBuf,
        profiles_dir: PathBuf,
        home: PathBuf,
        add_profile: ProfileAdder,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                server,
                config_dir,
                profiles_dir,
                home,
                add_profile,
                probes: Mutex::new(HashMap::new()),
            }),
        }
    }

    fn api(&self) -> Result<Arc<crate::account_api::AccountApi>, GalleryError> {
        Ok(self.inner.server.public_api()?)
    }

    /// Whether to offer the gallery. The official server is never asked.
    pub async fn available(&self) -> Availability {
        let base = self.inner.server.base_url();
        if base.is_official() {
            return Availability::Available;
        }
        let key = base.as_str().to_owned();
        if let Some(known) = lock(&self.inner.probes).get(&key) {
            return if *known {
                Availability::Available
            } else {
                Availability::Unavailable
            };
        }
        let Ok(api) = self.api() else {
            return Availability::Unknown;
        };
        let query = Query {
            kind: None,
            q: String::new(),
            tag: String::new(),
            newest: false,
            page: 1,
        };
        let definite = match gallery_api::list(&api, &query).await {
            Ok(Ok(_)) => true,
            Ok(Err(GalleryError::Unavailable | GalleryError::BadResponse)) => false,
            _ => return Availability::Unknown,
        };
        lock(&self.inner.probes).insert(key, definite);
        if definite {
            Availability::Available
        } else {
            Availability::Unavailable
        }
    }

    /// One page of approved entries.
    pub async fn list(&self, query: Query) -> Result<Page, GalleryError> {
        let api = self.api()?;
        gallery_api::settle(gallery_api::list(&api, &query).await)
    }

    /// The entry named `id` with its content, digest and form checked.
    pub async fn detail(&self, id: &str) -> Result<Detail, GalleryError> {
        let api = self.api()?;
        let entry = gallery_api::settle(gallery_api::detail(&api, id).await)?;
        if entry.summary.id != id {
            return Err(GalleryError::BadResponse);
        }
        entry.checked()
    }

    /// Takes the entry `id` as a new profile, sub-agent or skill. `seen` is the digest of the
    /// text the person read; `confirmed` answers the warning of a risky entry.
    pub async fn take(
        &self,
        id: &str,
        seen: &str,
        confirmed: bool,
    ) -> Result<Installed, GalleryError> {
        let detail = self.detail(id).await?;
        if detail.sha256 != seen {
            return Err(GalleryError::Changed);
        }
        if detail.review.risky() && !confirmed {
            return Err(GalleryError::Confirm);
        }
        let inner = Arc::clone(&self.inner);
        let entry = Installed {
            id: detail.summary.id.clone(),
            kind: detail.summary.kind,
            version: detail.summary.version,
            name: String::new(),
            started: detail.summary.kind != Kind::Profile,
        };
        let installed = tauri::async_runtime::spawn_blocking(move || {
            let name = match entry.kind {
                // Notes it itself, before the profile can be seen.
                Kind::Profile => (inner.add_profile)(&inner.config_dir, &detail.content, &entry)?,
                Kind::Subagent => gallery_install::install_subagent(&inner.home, &detail)?,
                Kind::Skill => gallery_install::install_skill(
                    &inner.home,
                    &Dirs::from_env(&inner.home),
                    &detail,
                )?,
            };
            let installed = Installed { name, ..entry };
            if installed.kind != Kind::Profile {
                // Only the "Taken" mark hangs on it: nothing starts a sub-agent or skill unasked.
                if let Err(error) = gallery_install::note(&inner.config_dir, installed.clone()) {
                    eprintln!("hangar: gallery record not written: {error}");
                }
            }
            Ok::<_, GalleryError>(installed)
        })
        .await
        .map_err(|error| GalleryError::Io(error.to_string()))??;
        // A download counter on the website; whether it worked does not matter to the person.
        if let Ok(api) = self.api() {
            let _ = gallery_api::count_install(&api, id).await;
        }
        Ok(installed)
    }

    /// The entries taken so far.
    pub async fn installed(&self) -> Result<Vec<Installed>, GalleryError> {
        let dir = self.inner.config_dir.clone();
        tauri::async_runtime::spawn_blocking(move || gallery_install::installed(&dir))
            .await
            .map_err(|error| GalleryError::Io(error.to_string()))?
    }

    /// The taken profiles Hangar asks nothing yet. Here rather than in the callers, so the record
    /// is read from the folder [`Self::take`] writes it to.
    pub fn held_profiles(&self) -> Held {
        gallery_install::unstarted_profiles(&self.inner.config_dir)
    }

    /// The person started the profile `profile_id` themselves.
    pub fn mark_started(&self, profile_id: &str) {
        gallery_install::mark_started(&self.inner.config_dir, profile_id);
    }

    /// What would be sent for the own item `name` of `kind`, for the preview.
    pub async fn prepare_share(&self, kind: Kind, name: String) -> Result<Draft, GalleryError> {
        let inner = Arc::clone(&self.inner);
        tauri::async_runtime::spawn_blocking(move || {
            gallery_share::draft(
                kind,
                &name,
                &inner.home,
                &inner.profiles_dir,
                &Dirs::from_env(&inner.home),
            )
        })
        .await
        .map_err(|error| GalleryError::Io(error.to_string()))?
    }

    /// Sends the own item `name` of `kind` for review; `seen` is the digest the preview showed.
    pub async fn submit(
        &self,
        kind: Kind,
        name: String,
        seen: &str,
        meta: Meta,
    ) -> Result<Submitted, GalleryError> {
        let draft = self.prepare_share(kind, name).await?;
        if draft.sha256 != seen {
            return Err(GalleryError::Changed);
        }
        let body = meta.body(&draft)?;
        let answer = self
            .inner
            .server
            .with_access(|api, token| {
                let body = body.clone();
                async move { gallery_api::submit(&api, &token, &body).await }
            })
            .await;
        gallery_api::settle_access(answer)
    }

    /// The person's own entries with their status.
    pub async fn mine(&self) -> Result<Vec<Mine>, GalleryError> {
        let answer = self
            .inner
            .server
            .with_access(|api, token| async move { gallery_api::mine(&api, &token).await })
            .await;
        gallery_api::settle_access(answer)
    }

    /// Deletes one of the person's own entries on the website; the copies already taken stay.
    pub async fn delete(&self, id: String) -> Result<(), GalleryError> {
        let answer = self
            .inner
            .server
            .with_access(|api, token| {
                let id = id.clone();
                async move { gallery_api::delete(&api, &token, &id).await }
            })
            .await;
        gallery_api::settle_access(answer)
    }

    /// Reports an entry to the operator.
    pub async fn report(&self, id: String, reason: &str) -> Result<(), GalleryError> {
        let reason = crate::gallery::report_reason(reason)?;
        let answer = self
            .inner
            .server
            .with_access(|api, token| {
                let id = id.clone();
                let reason = reason.clone();
                async move { gallery_api::report(&api, &token, &id, &reason).await }
            })
            .await;
        gallery_api::settle_access(answer)
    }
}
