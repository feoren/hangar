//! The models Hangar offers for a note, and the way to each (ADR 0052).
//!
//! Local: every chat model of a server that answered the last probe ([`crate::local_llm`]), at the
//! address Settings name for it. Cloud: OpenRouter while its key is stored, and Claude Code while it
//! is installed and signed in, each with exactly one model, the smallest. Left out on purpose, with
//! the evidence in the ADR: Gemini CLI, Codex CLI, embedding models and Ollama's cloud models.

use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use super::claude::Claude;
use super::http::{self, Key, Wire};
use super::{Backend, End, Failure, Fit, Message, Offer, Offers, Place, Run, Target};
use crate::cloud_models::ListedModel;
use crate::local_address::LocalAddressBook;
use crate::local_keys::LocalKeys;
use crate::local_llm::{LocalLlmState, LocalModel};
use crate::lock;
use crate::model_fit::FitLevel;
use crate::secrets::SecretStore;
use crate::start_model::{display_label, CloudProvider, LocalServer, Protocol};

/// The one model offered through OpenRouter: the first of these its list still names. The Flash
/// Lite line is Google's smallest; Anthropic's smallest comes through Claude Code.
pub const OPENROUTER_MODELS: [&str; 3] = [
    "google/gemini-3.5-flash-lite",
    "google/gemini-3.1-flash-lite",
    "google/gemini-2.5-flash-lite",
];
/// Models of one answer; with [`MAX_NAME_CHARS`] it stays below the 64 KiB Hangar Note reads.
pub const MAX_OFFERS: usize = 100;
pub const MAX_NAME_CHARS: usize = 80;
/// How long `chat/models` waits for a cloud way that was never checked before.
const CHECK_WAIT: Duration = Duration::from_secs(3);
/// How long a way counts as open, and how soon a closed one is tried again.
const OPEN_FOR: Duration = Duration::from_secs(10 * 60);
const CLOSED_FOR: Duration = Duration::from_secs(30);
/// The first Ollama whose `/api/chat` refuses a prompt that is too long (`truncate: false`).
const OLLAMA_MIN: &str = "0.12.6";
const VERSION_LIMIT: Duration = Duration::from_secs(5);

/// The last answer of a check that takes a moment. It runs on a thread of its own, one at a time;
/// an outdated answer is given out while the next is on its way.
struct Checked<T> {
    state: Arc<(Mutex<CheckState<T>>, Condvar)>,
}

struct CheckState<T> {
    answer: Option<(Option<T>, Instant)>,
    running: bool,
}

impl<T: Clone + Send + 'static> Checked<T> {
    fn new() -> Self {
        Self {
            state: Arc::new((
                Mutex::new(CheckState {
                    answer: None,
                    running: false,
                }),
                Condvar::new(),
            )),
        }
    }

    /// The answer (`Err(())` when there is none within `wait`).
    fn get(
        &self,
        wait: Duration,
        check: impl FnOnce() -> Option<T> + Send + 'static,
    ) -> Result<Option<T>, ()> {
        let (state, done) = &*self.state;
        let mut held = lock(state);
        let outdated = held
            .answer
            .as_ref()
            .is_none_or(|(_, until)| Instant::now() >= *until);
        if outdated && !held.running {
            let shared = Arc::clone(&self.state);
            held.running = thread::Builder::new()
                .name("note-chat-check".to_owned())
                .spawn(move || {
                    // A panic counts as closed; otherwise the check would seem to run for good.
                    let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(check))
                        .unwrap_or(None);
                    let keep = if answer.is_some() {
                        OPEN_FOR
                    } else {
                        CLOSED_FOR
                    };
                    let mut held = lock(&shared.0);
                    held.answer = Some((answer, Instant::now() + keep));
                    held.running = false;
                    shared.1.notify_all();
                })
                .is_ok();
        }
        let until = Instant::now() + wait;
        while held.answer.is_none() && held.running {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            held = done
                .wait_timeout(held, left)
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
        held.answer
            .as_ref()
            .map(|(answer, _)| answer.clone())
            .ok_or(())
    }
}

/// The last probe of the local servers; `true` asks for a new one.
pub type LocalState = Box<dyn Fn(bool) -> LocalLlmState + Send + Sync>;
/// OpenRouter's model list, `None` when it cannot be read.
pub type CloudList = Arc<dyn Fn() -> Option<Vec<ListedModel>> + Send + Sync>;

/// The app's [`Backend`].
pub struct Providers {
    local: LocalState,
    addresses: Arc<LocalAddressBook>,
    keys: Arc<LocalKeys>,
    store: Arc<dyn SecretStore>,
    cloud: CloudList,
    claude: Option<Arc<Claude>>,
    local_client: Option<reqwest::Client>,
    cloud_client: Option<reqwest::Client>,
    openrouter_base: String,
    openrouter: Checked<(String, String)>,
    program: Checked<PathBuf>,
}

impl Providers {
    pub fn new(
        local: LocalState,
        addresses: Arc<LocalAddressBook>,
        keys: Arc<LocalKeys>,
        store: Arc<dyn SecretStore>,
        cloud: CloudList,
        claude: Option<Claude>,
    ) -> Self {
        Self {
            local,
            addresses,
            keys,
            store,
            cloud,
            claude: claude.map(Arc::new),
            local_client: http::client(true),
            cloud_client: http::client(false),
            openrouter_base: CloudProvider::Openrouter.base(Protocol::Openai).to_owned(),
            openrouter: Checked::new(),
            program: Checked::new(),
        }
    }

    fn openrouter_model(&self, wait: Duration) -> Result<Option<(String, String)>, ()> {
        if !crate::cloud_models::key_stored(self.store.as_ref(), CloudProvider::Openrouter) {
            return Ok(None);
        }
        let list = Arc::clone(&self.cloud);
        self.openrouter.get(wait, move || smallest(&list()?))
    }

    fn claude_program(&self, wait: Duration) -> Result<Option<PathBuf>, ()> {
        let Some(claude) = self.claude.clone() else {
            return Ok(None);
        };
        self.program.get(wait, move || claude.ready())
    }

    fn answer_locally(
        &self,
        server: LocalServer,
        model: &str,
        named: &str,
        messages: &[Message],
        run: &Run,
    ) -> End {
        let Some(client) = &self.local_client else {
            return End::Failed(Failure::Unreachable);
        };
        // The list is read anew where a name may mean something else by now: Magnitude answers one
        // it does not know with another model, and Ollama passes some on to its cloud.
        let recheck = server.substitutes_unknown() || server == LocalServer::Ollama;
        if recheck && !offered(&(self.local)(true), server, model) {
            return End::Failed(Failure::Unreachable);
        }
        // One snapshot for the address and for the key bound to it.
        let addresses = self.addresses.current();
        let base = addresses.base(server);
        // Changed since the start: the text goes nowhere the other side has not seen.
        if base != named {
            return End::Failed(Failure::Unreachable);
        }
        let key = self
            .keys
            .for_address(server, &addresses, base)
            .filter(|_| !self.addresses.key_refused(server, base));
        let (path, wire) = route(server);
        if wire == Wire::Ollama {
            if let Err(end) = ollama_refuses(client, base, key.as_ref().map(|k| k.as_str()), run) {
                if key.is_some() && end == End::Failed(Failure::SignIn) {
                    self.addresses.note_key_refused(server, base);
                }
                return end;
            }
        }
        let Some(body) = http::body(wire, model, messages) else {
            return End::Failed(Failure::Rejected);
        };
        let outcome = http::answer(
            http::Request {
                client,
                url: &format!("{base}{path}"),
                key: Key::WhenAsked(key),
                wire,
                body,
            },
            run,
        );
        if outcome.key_refused {
            self.addresses.note_key_refused(server, base);
        }
        outcome.end
    }

    fn answer_by_openrouter(&self, model: &str, messages: &[Message], run: &Run) -> End {
        let Some(client) = &self.cloud_client else {
            return End::Failed(Failure::Unreachable);
        };
        let key = match self.store.get(CloudProvider::Openrouter.account()) {
            Ok(Some(key)) => key,
            _ => return End::Failed(Failure::SignIn),
        };
        let Some(body) = http::body(Wire::Openrouter, model, messages) else {
            return End::Failed(Failure::Rejected);
        };
        http::answer(
            http::Request {
                client,
                url: &format!("{}/chat/completions", self.openrouter_base),
                key: Key::Always(key),
                wire: Wire::Openrouter,
                body,
            },
            run,
        )
        .end
    }
}

impl Backend for Providers {
    fn offers(&self) -> Offers {
        // The first call only sets its check going, so both run side by side and wait once.
        let until = Instant::now() + CHECK_WAIT;
        let left = || until.saturating_duration_since(Instant::now());
        let _ = self.openrouter_model(Duration::ZERO);
        let program = self.claude_program(left());
        let openrouter = self.openrouter_model(left());
        let complete = openrouter.is_ok() && program.is_ok();
        let mut cloud = Vec::new();
        if let (Some(claude), Ok(Some(_))) = (&self.claude, &program) {
            cloud.push(cloud_offer(
                "Claude",
                &format!("Claude {}", capitalized(claude.model())),
                claude.model(),
                "claude",
                Target::Claude,
            ));
        }
        if let Ok(Some((id, label))) = openrouter {
            cloud.push(cloud_offer(
                CloudProvider::Openrouter.name(),
                &label,
                &id,
                &self.openrouter_base,
                Target::Openrouter { model: id.clone() },
            ));
        }
        let addresses = self.addresses.current();
        let mut models = local_offers(&(self.local)(false), |server| {
            (
                addresses.is_local(server),
                addresses.base(server).to_owned(),
            )
        });
        let room = MAX_OFFERS - cloud.len();
        let truncated = models.len() > room;
        models.truncate(room);
        models.extend(cloud);
        Offers {
            models,
            complete,
            truncated,
        }
    }

    fn answer(&self, target: &Target, messages: Vec<Message>, run: &Run) -> End {
        match target {
            Target::Local {
                server,
                model,
                base,
            } => self.answer_locally(*server, model, base, &messages, run),
            Target::Openrouter { model } => self.answer_by_openrouter(model, &messages, run),
            Target::Claude => match (&self.claude, self.claude_program(CHECK_WAIT)) {
                (Some(claude), Ok(Some(program))) => claude.answer(&program, &messages, run),
                _ => End::Failed(Failure::Unreachable),
            },
        }
    }
}

/// The chat route of a server below its address.
fn route(server: LocalServer) -> (&'static str, Wire) {
    match server {
        LocalServer::Ollama => ("/api/chat", Wire::Ollama),
        LocalServer::Magnitude => ("/inference/v1/chat/completions", Wire::Openai),
        LocalServer::Lmstudio
        | LocalServer::Llamaapp
        | LocalServer::Strata
        | LocalServer::Unsloth => ("/v1/chat/completions", Wire::Openai),
    }
}

/// Whether the server is known to refuse a prompt that is too long: Ollama when asked to
/// (`truncate`). llama.cpp's server does so only from b6800 on; before, it may cut without a word,
/// and its version is not asked for. Nobody measured the others. For all of these the other side
/// warns.
fn refuses_long(server: LocalServer) -> bool {
    match server {
        LocalServer::Ollama => true,
        LocalServer::Llamaapp
        | LocalServer::Lmstudio
        | LocalServer::Strata
        | LocalServer::Unsloth
        | LocalServer::Magnitude => false,
    }
}

/// Asks Ollama for its version: an older one ignores `truncate` and would cut the note silently.
fn ollama_refuses(
    client: &reqwest::Client,
    base: &str,
    key: Option<&str>,
    run: &Run,
) -> Result<(), End> {
    let url = format!("{base}/api/version");
    let mut current = false;
    let end = tauri::async_runtime::block_on(http::until_stopped(run, async {
        let build = || client.get(&url).timeout(VERSION_LIMIT);
        let mut response = match crate::local_keys::send_keyed(build, key).await {
            crate::local_keys::Keyed::Response(response) => response,
            crate::local_keys::Keyed::Refused => return End::Failed(Failure::SignIn),
            crate::local_keys::Keyed::Failed => return End::Failed(Failure::Unreachable),
        };
        current = new_enough(&http::start_of(&mut response, 4096, VERSION_LIMIT).await);
        End::Failed(Failure::Outdated)
    }));
    if current {
        Ok(())
    } else {
        Err(end)
    }
}

fn new_enough(body: &[u8]) -> bool {
    use crate::agent_catalog::MinVersion;
    let found = serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|value| MinVersion::parse(value.get("version")?.as_str()?));
    found.is_some() && found >= MinVersion::parse(OLLAMA_MIN)
}

fn offered(state: &LocalLlmState, server: LocalServer, model: &str) -> bool {
    let state = state.server(server);
    state.running
        && state
            .models
            .iter()
            .any(|entry| entry.id == model && chats(entry))
}

/// Every chat model of every server that answers, in the servers' order.
fn local_offers(
    state: &LocalLlmState,
    address: impl Fn(LocalServer) -> (bool, String),
) -> Vec<Offer> {
    LocalServer::ALL
        .into_iter()
        .filter(|server| state.server(*server).running)
        .flat_map(|server| {
            let (here, base) = address(server);
            state
                .server(server)
                .models
                .iter()
                .filter(|model| chats(model))
                .map(move |model| local_offer(server, model, !here, &base))
        })
        .collect()
}

/// Whether the model can answer a note on the person's own computers: no embedding model (some
/// servers list them without a mark, so the name counts too) and no cloud model behind Ollama.
fn chats(model: &LocalModel) -> bool {
    model.chats && !model.id.to_ascii_lowercase().contains("embed")
}

fn local_offer(server: LocalServer, model: &LocalModel, network: bool, base: &str) -> Offer {
    Offer {
        id: offer_id(server.name(), &model.id),
        name: shown_name(&model.label, &model.id),
        source: server.name(),
        place: Place::Local,
        network,
        // The light is about this computer's memory.
        fit: Some(match model.fit.level {
            _ if network => Fit::Unknown,
            FitLevel::Green => Fit::Good,
            FitLevel::Yellow => Fit::Slower,
            FitLevel::Red => Fit::TooLarge,
            FitLevel::Unknown => Fit::Unknown,
        }),
        loaded: Some(model.loaded),
        length_checked: refuses_long(server),
        destination: destination_id(server.name(), network, base),
        target: Target::Local {
            server,
            model: model.id.clone(),
            base: base.to_owned(),
        },
    }
}

fn cloud_offer(
    source: &'static str,
    label: &str,
    model: &str,
    base: &str,
    target: Target,
) -> Offer {
    Offer {
        id: offer_id(source, model),
        name: shown_name(label, model),
        source,
        place: Place::Cloud,
        network: false,
        fit: None,
        loaded: None,
        // OpenRouter with its compression off, Claude Code by its own report (`http`, `claude`).
        length_checked: true,
        destination: destination_id(source, true, base),
        target,
    }
}

/// The first of [`OPENROUTER_MODELS`] in the list, with its label.
fn smallest(listed: &[ListedModel]) -> Option<(String, String)> {
    OPENROUTER_MODELS.iter().find_map(|wanted| {
        listed
            .iter()
            .find(|entry| entry.model.id == *wanted)
            .map(|entry| (entry.model.id.clone(), entry.model.label.clone()))
    })
}

/// A model's id for the other side: it names the model for good and tells nothing about it. A
/// server may use a file's path as the id, which must not leave Hangar.
pub fn offer_id(source: &str, model: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(source.as_bytes());
    hasher.update([0]);
    hasher.update(model.as_bytes());
    crate::hangar_note_channel::hex(&hasher.finalize()[..16])
}

/// Where a text goes, for the other side to compare and nothing else: it names no address. A
/// plain digest, so whoever can try addresses could still find it.
pub fn destination_id(source: &str, away: bool, base: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(source.as_bytes());
    hasher.update([0, u8::from(away), 0]);
    hasher.update(base.as_bytes());
    crate::hangar_note_channel::hex(&hasher.finalize()[..16])
}

/// The label, without the folders where it is a file's path; the id's last part when it is empty.
fn shown_name(label: &str, id: &str) -> String {
    let label = if label.trim().is_empty() { id } else { label };
    let bytes = label.as_bytes();
    let path = label.contains('\\')
        || label.starts_with(['/', '~', '.'])
        || (bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1..3] == *b":/");
    let shown = if path {
        label.rsplit(['/', '\\']).next().unwrap_or_default()
    } else {
        label
    };
    display_label(shown, MAX_NAME_CHARS)
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests;
