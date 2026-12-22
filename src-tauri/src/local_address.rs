//! Where Hangar finds Ollama, LM Studio, Llama, Strata and Unsloth (ADR 0022, amended 2026-12-03,
//! 2026-12-07 and 2026-12-08): each server's address, set in Settings > Providers, or its default
//! on this machine.
//!
//! The address goes into the probe ([`crate::local_llm`]) and into `{base}` of every start against
//! that server ([`crate::start_model::launch`]). A server on another computer in the network is
//! allowed, that is the point; the address is therefore a strict shape: `http` or `https`, a host
//! and an optional port, nothing else. No user name or password (Hangar never sends credentials
//! there), no path, query or fragment (the agent programs append their API paths to the base
//! themselves, and not every program is known to keep a path prefix), no control characters, at
//! most [`MAX_CHARS`]. The stored form is normalized: scheme and host in lower case, no default
//! port, no trailing `/`. Its characters pass a cmd.exe launcher ([`crate::batch::argument_ok`]).
//!
//! A server's key (any of the six; Unsloth's is required) is bound to the address it was entered
//! for ([`LocalAddresses::bind_key`]):
//! a request or a session start sends it only to exactly that address, and a change of the address
//! unbinds it, so a redirect of the address (by a compromised window, say) sends nothing, and the
//! key must be entered again for the new one. The bound address is no secret either and lives in
//! the same file.
//!
//! The address is no secret: it lives in a small JSON file in the local app data folder, beside
//! the other protected settings ([`crate::main_store`]), and only the main window may change it.
//! A planted address would send the next local session's prompts to another host, so a viewer
//! window must not reach it, and a file that fails the checks gives the defaults per server.

use std::collections::{BTreeMap, HashSet};
use std::io;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Serialize, Serializer};

use crate::lock;
use crate::start_model::LocalServer;

/// The file in the local app data folder.
pub const FILE_NAME: &str = "local-servers.json";
/// Longest address accepted, in characters, before and after normalizing.
pub const MAX_CHARS: usize = 200;
/// Five addresses at their longest in JSON, with room.
const MAX_FILE_BYTES: usize = 8 * 1024;

/// Why an address is refused. Serialized as a short code the window turns into its own words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum AddressError {
    #[error("Enter an address such as http://192.0.2.20:11434")]
    Invalid,
    #[error("The address must start with http:// or https://")]
    Scheme,
    #[error("The address must not hold a user name or password")]
    Credentials,
    #[error("The address takes a host and a port only, no path, query or fragment")]
    Path,
    #[error("The address is longer than 200 characters")]
    TooLong,
    #[error("0.0.0.0 and :: only say where a server listens; enter the server's own address")]
    AnyHost,
}

impl AddressError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Scheme => "scheme",
            Self::Credentials => "credentials",
            Self::Path => "path",
            Self::TooLong => "tooLong",
            Self::AnyHost => "anyHost",
        }
    }
}

/// A server address that passed every rule, in its normalized form.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalAddress {
    url: String,
    /// The host is this machine (loopback): a program of the same name can be looked for here.
    loopback: bool,
    /// `http` to a host that is not this machine: prompts cross the network unencrypted.
    plain_remote: bool,
}

impl LocalAddress {
    /// Checks and normalizes `text` (trimmed first). An empty text is [`AddressError::Invalid`];
    /// the caller decides that empty means "the default".
    pub fn parse(text: &str) -> Result<Self, AddressError> {
        let text = text.trim();
        if text.is_empty() {
            return Err(AddressError::Invalid);
        }
        if text.chars().count() > MAX_CHARS {
            return Err(AddressError::TooLong);
        }
        if text.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err(AddressError::Invalid);
        }
        // Checked on the text, not only on the parsed URL: the parser accepts an empty user
        // (`http://@host`) and an empty query (`http://host/?`) and would drop them silently.
        if text.contains('@') {
            return Err(AddressError::Credentials);
        }
        if text.contains(['?', '#']) {
            return Err(AddressError::Path);
        }
        // `127.0.0.1:11434` or `localhost:11434` would parse as a scheme of their own.
        if !text.contains("://") {
            return Err(AddressError::Scheme);
        }
        let url = url::Url::parse(text).map_err(|_| AddressError::Invalid)?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(AddressError::Scheme);
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err(AddressError::Credentials);
        }
        if url.query().is_some() || url.fragment().is_some() {
            return Err(AddressError::Path);
        }
        if !matches!(url.path(), "" | "/") {
            return Err(AddressError::Path);
        }
        if url.port() == Some(0) {
            return Err(AddressError::Invalid);
        }
        let (Some(host), Some(name)) = (url.host(), url.host_str()) else {
            return Err(AddressError::Invalid);
        };
        // An IPv4 address written as IPv6 (`[::ffff:127.0.0.1]`) counts as the IPv4 address it
        // stands for; the IPv6 checks alone would call it neither loopback nor unspecified.
        let ip = match host {
            url::Host::Ipv4(ip) => Some(IpAddr::V4(ip)),
            url::Host::Ipv6(ip) => Some(IpAddr::V6(ip).to_canonical()),
            url::Host::Domain(_) => None,
        };
        let loopback = match (ip, host) {
            (Some(ip), _) if ip.is_unspecified() => return Err(AddressError::AnyHost),
            (Some(ip), _) => ip.is_loopback(),
            // Only the name itself, also as a fully qualified `localhost.`: whether a subdomain
            // such as `ai.localhost` stays on this machine is up to the resolver, so plain http
            // there gets the warning like any other name.
            (None, url::Host::Domain(domain)) => matches!(domain, "localhost" | "localhost."),
            (None, _) => false,
        };
        let normalized = match url.port() {
            Some(port) => format!("{}://{name}:{port}", url.scheme()),
            None => format!("{}://{name}", url.scheme()),
        };
        // The parser lowers the host and turns international names into ASCII; anything beyond
        // these characters would have to be quoted somewhere the base goes.
        if normalized.chars().count() > MAX_CHARS
            || !normalized
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || ".:/[]_-".contains(c))
        {
            return Err(AddressError::Invalid);
        }
        Ok(Self {
            loopback,
            plain_remote: url.scheme() == "http" && !loopback,
            url: normalized,
        })
    }

    pub fn as_str(&self) -> &str {
        &self.url
    }

    /// The address names this machine itself.
    pub fn loopback(&self) -> bool {
        self.loopback
    }

    /// Plain `http` to another computer: the window says that prompts go over the network
    /// unencrypted.
    pub fn plain_remote(&self) -> bool {
        self.plain_remote
    }
}

/// Each server's address; `None` is its default ([`LocalServer::default_base`]).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LocalAddresses {
    ollama: Option<LocalAddress>,
    lmstudio: Option<LocalAddress>,
    llamaapp: Option<LocalAddress>,
    strata: Option<LocalAddress>,
    unsloth: Option<LocalAddress>,
    magnitude: Option<LocalAddress>,
    /// The base address each server's key was entered for ([`Self::bind_key`]).
    key_addresses: BTreeMap<LocalServer, String>,
    /// The servers that answer only with their key at the address now in effect: what the
    /// requests saw, filled in by [`LocalAddressBook::current`], never stored.
    needing_key: HashSet<LocalServer>,
}

impl LocalAddresses {
    pub fn get(&self, server: LocalServer) -> Option<&LocalAddress> {
        match server {
            LocalServer::Ollama => self.ollama.as_ref(),
            LocalServer::Lmstudio => self.lmstudio.as_ref(),
            LocalServer::Llamaapp => self.llamaapp.as_ref(),
            LocalServer::Strata => self.strata.as_ref(),
            LocalServer::Unsloth => self.unsloth.as_ref(),
            LocalServer::Magnitude => self.magnitude.as_ref(),
        }
    }

    /// Sets a server's address; the default address itself is stored as `None`, so it reads as
    /// the default everywhere (the start menu, "Reset").
    pub fn set(&mut self, server: LocalServer, address: Option<LocalAddress>) {
        let before = self.base(server).to_owned();
        let address = address.filter(|address| address.as_str() != server.default_base());
        self.assign(server, address);
        // The key was entered for the old address: it does not follow the server.
        if self.base(server) != before {
            self.unbind_key(server);
        }
    }

    fn assign(&mut self, server: LocalServer, address: Option<LocalAddress>) {
        match server {
            LocalServer::Ollama => self.ollama = address,
            LocalServer::Lmstudio => self.lmstudio = address,
            LocalServer::Llamaapp => self.llamaapp = address,
            LocalServer::Strata => self.strata = address,
            LocalServer::Unsloth => self.unsloth = address,
            LocalServer::Magnitude => self.magnitude = address,
        }
    }

    /// Binds the server's key to the address now in effect (the key was just entered for it).
    pub fn bind_key(&mut self, server: LocalServer) {
        let base = self.base(server).to_owned();
        self.key_addresses.insert(server, base);
    }

    pub fn unbind_key(&mut self, server: LocalServer) {
        self.key_addresses.remove(&server);
    }

    /// The key may go to `base`: the address the key was bound to. Callers pass the base they
    /// are about to use, taken from the same snapshot as this check.
    pub fn key_bound(&self, server: LocalServer, base: &str) -> bool {
        self.key_addresses.get(&server).map(String::as_str) == Some(base)
    }

    /// The server answered only with its key at its address now ([`LocalAddressBook::current`]).
    pub fn key_needed(&self, server: LocalServer) -> bool {
        self.needing_key.contains(&server)
    }

    /// Marks a server as one that answers only with its key (for a snapshot of its own).
    pub fn mark_key_needed(&mut self, server: LocalServer) {
        self.needing_key.insert(server);
    }

    /// The value of `{base}` and the probe's base URL.
    pub fn base(&self, server: LocalServer) -> &str {
        self.get(server)
            .map_or(server.default_base(), LocalAddress::as_str)
    }

    /// The server's address names this machine: the default, or a loopback address set in
    /// Settings. Whether its program runs here says nothing for a server on another computer.
    pub fn is_local(&self, server: LocalServer) -> bool {
        self.get(server).is_none_or(LocalAddress::loopback)
    }

    /// The server is set to another address than its default.
    pub fn is_custom(&self, server: LocalServer) -> bool {
        self.get(server).is_some()
    }

    /// What Settings shows.
    pub fn view(&self) -> AddressesView {
        let view = |server: LocalServer| AddressView {
            address: self.get(server).map(|address| address.as_str().to_owned()),
            default_address: server.default_base(),
            plain_remote: self.get(server).is_some_and(LocalAddress::plain_remote),
        };
        AddressesView {
            ollama: view(LocalServer::Ollama),
            lmstudio: view(LocalServer::Lmstudio),
            llamaapp: view(LocalServer::Llamaapp),
            strata: view(LocalServer::Strata),
            unsloth: view(LocalServer::Unsloth),
            magnitude: view(LocalServer::Magnitude),
        }
    }

    /// The file's content: `{ "ollama": "http://…", "lmstudio": null, "llamaapp": null,
    /// "strata": null, "unsloth": null, "magnitude": null, "keyAddresses": { "ollama": "http://…" } }`. The older
    /// `unslothKeyAddress`
    /// is written too for one more version, so a downgrade keeps Unsloth's binding; it is read
    /// only where `keyAddresses` has no entry for Unsloth ([`Self::from_json`]).
    fn to_json(&self) -> serde_json::Value {
        let key_addresses: serde_json::Map<String, serde_json::Value> = self
            .key_addresses
            .iter()
            .map(|(server, base)| (Self::json_key(*server).to_owned(), base.clone().into()))
            .collect();
        serde_json::json!({
            "ollama": self.ollama.as_ref().map(LocalAddress::as_str),
            "lmstudio": self.lmstudio.as_ref().map(LocalAddress::as_str),
            "llamaapp": self.llamaapp.as_ref().map(LocalAddress::as_str),
            "strata": self.strata.as_ref().map(LocalAddress::as_str),
            "unsloth": self.unsloth.as_ref().map(LocalAddress::as_str),
            "magnitude": self.magnitude.as_ref().map(LocalAddress::as_str),
            "keyAddresses": key_addresses,
            "unslothKeyAddress": self.key_addresses.get(&LocalServer::Unsloth),
        })
    }

    fn json_key(server: LocalServer) -> &'static str {
        match server {
            LocalServer::Ollama => "ollama",
            LocalServer::Lmstudio => "lmstudio",
            LocalServer::Llamaapp => "llamaapp",
            LocalServer::Strata => "strata",
            LocalServer::Unsloth => "unsloth",
            LocalServer::Magnitude => "magnitude",
        }
    }

    /// Reads the file's content leniently: each server on its own, a value that is not a valid
    /// address gives that server its default (a line in the log, without the value), so a broken
    /// entry never costs the other one or the start.
    fn from_json(value: &serde_json::Value) -> Self {
        let mut addresses = Self::default();
        for server in LocalServer::ALL {
            match value.get(Self::json_key(server)) {
                None | Some(serde_json::Value::Null) => {}
                Some(serde_json::Value::String(text)) => match LocalAddress::parse(text) {
                    Ok(address) => addresses.assign(
                        server,
                        Some(address).filter(|address| address.as_str() != server.default_base()),
                    ),
                    Err(error) => {
                        eprintln!(
                            "hangar: using the default {} address, the stored one is not valid: {error}",
                            server.name()
                        );
                    }
                },
                Some(_) => {
                    eprintln!(
                        "hangar: using the default {} address, the stored one is not text",
                        server.name()
                    );
                }
            }
        }
        // After the addresses, so reading them cannot unbind a key. A value that is no valid
        // address leaves the key unbound: it must be entered again. A file from when only Unsloth
        // had a key holds `unslothKeyAddress`; `keyAddresses` wins where both name the server.
        for server in LocalServer::ALL {
            let text = value
                .get("keyAddresses")
                .and_then(|map| map.get(Self::json_key(server)))
                .or_else(|| {
                    (server == LocalServer::Unsloth)
                        .then(|| value.get("unslothKeyAddress"))
                        .flatten()
                })
                .and_then(|v| v.as_str());
            if let Some(address) = text.and_then(|text| LocalAddress::parse(text).ok()) {
                addresses
                    .key_addresses
                    .insert(server, address.as_str().to_owned());
            }
        }
        addresses
    }
}

/// One server in Settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressView {
    /// The address set; `None` while the default applies.
    pub address: Option<String>,
    /// The default, for the field's placeholder.
    pub default_address: &'static str,
    /// Plain `http` to another computer.
    pub plain_remote: bool,
}

/// The servers in Settings: `{ ollama, lmstudio, llamaapp, strata, unsloth, magnitude }`, each an
/// address view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressesView {
    pub ollama: AddressView,
    pub lmstudio: AddressView,
    pub llamaapp: AddressView,
    pub strata: AddressView,
    pub unsloth: AddressView,
    pub magnitude: AddressView,
}

/// The answer to a new address: the addresses now in effect and the probe made with them at once.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServersSaved {
    pub addresses: AddressesView,
    pub state: crate::local_llm::LocalLlmState,
}

#[derive(Debug, thiserror::Error)]
pub enum LocalServersError {
    #[error("Only the main window may do this")]
    WrongWindow,
    #[error(transparent)]
    Address(#[from] AddressError),
    #[error("File {path} cannot be written: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("Background task aborted: {0}")]
    Task(String),
}

/// A short code for the window (`localServers.ts`), never a path or an address.
impl Serialize for LocalServersError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(match self {
            Self::WrongWindow => "wrongWindow",
            Self::Address(error) => error.code(),
            Self::Io { .. } | Self::Task(_) => "storage",
        })
    }
}

/// The addresses in effect, shared by the probe, the session starts and Settings. A change is
/// written to the file first and takes effect at once, without a restart; the generation tells a
/// probe that ran across a change to drop its result.
#[derive(Debug, Default)]
pub struct LocalAddressBook {
    /// `None`: kept in memory only (tests).
    file: Option<PathBuf>,
    current: Mutex<LocalAddresses>,
    generation: AtomicU64,
    /// What the probe saw of a server's key at an address; kept in memory only, never in the file.
    auth: Mutex<AuthNotes>,
}

/// What the requests learned about a server's key, per base address, so that an address change
/// or a new address forgets it. The key is bound to the address, not to the service answering
/// there ([`LocalAddresses::bind_key`]): a service that refuses the key is not asked with it again
/// until [`LocalAddressBook::forget_refusals`] (a new key, a deleted one or a new address).
#[derive(Debug, Default)]
struct AuthNotes {
    /// The server refused the key it was sent at this address.
    refused: HashSet<(LocalServer, String)>,
    /// The server answered only with its key at this address.
    needed: HashSet<(LocalServer, String)>,
    /// The server answered the request without a key at this address, after which the last
    /// answer of that kind was not a refusal. Lets a start go on without the key it refused.
    open: HashSet<(LocalServer, String)>,
}

impl LocalAddressBook {
    /// The addresses stored in `dir`; a missing, unreadable or damaged file gives the defaults.
    pub fn load(dir: &Path) -> Self {
        let file = dir.join(FILE_NAME);
        let current = match crate::persist::read_limited(&file, MAX_FILE_BYTES) {
            Ok(Some(bytes)) => match serde_json::from_slice::<serde_json::Value>(&bytes) {
                Ok(value) => LocalAddresses::from_json(&value),
                Err(error) => {
                    eprintln!("hangar: using the default local server addresses: {error}");
                    LocalAddresses::default()
                }
            },
            Ok(None) => LocalAddresses::default(),
            Err(reason) => {
                eprintln!("hangar: using the default local server addresses: {reason}");
                LocalAddresses::default()
            }
        };
        Self {
            file: Some(file),
            current: Mutex::new(current),
            generation: AtomicU64::new(0),
            auth: Mutex::default(),
        }
    }

    /// The addresses in effect, with the servers that answer only with their key.
    pub fn current(&self) -> LocalAddresses {
        let mut now = lock(&self.current).clone();
        let auth = lock(&self.auth);
        for server in LocalServer::ALL {
            if auth.needed.contains(&(server, now.base(server).to_owned())) {
                now.needing_key.insert(server);
            }
        }
        now
    }

    /// The server refused the key at `base` before, and nothing asked for a new try since.
    pub fn key_refused(&self, server: LocalServer, base: &str) -> bool {
        lock(&self.auth)
            .refused
            .contains(&(server, base.to_owned()))
    }

    pub fn note_key_refused(&self, server: LocalServer, base: &str) {
        let mut auth = lock(&self.auth);
        auth.open.remove(&(server, base.to_owned()));
        auth.refused.insert((server, base.to_owned()));
    }

    /// Notes whether the server at `base` answered a request without a key (`true`) or refused
    /// it (`false`). The refusal of the key stays either way: the key is not sent again until
    /// [`Self::forget_refusals`]; this only tells whether a start may go on without it.
    pub fn note_answers_without_key(&self, server: LocalServer, base: &str, answers: bool) {
        let mut auth = lock(&self.auth);
        let entry = (server, base.to_owned());
        if answers {
            auth.open.insert(entry);
        } else {
            auth.open.remove(&entry);
        }
    }

    /// The server refused the key at `base`, but answers without one now: a program that passes
    /// no key can still use it.
    pub fn answers_without_key(&self, server: LocalServer, base: &str) -> bool {
        lock(&self.auth).open.contains(&(server, base.to_owned()))
    }

    /// Ask with the key again: a key was entered or deleted, or an address changed. A refresh
    /// (the window's focus) does not.
    pub fn forget_refusals(&self) {
        let mut auth = lock(&self.auth);
        auth.refused.clear();
        auth.open.clear();
    }

    /// Notes whether the server at `base` answered only with its key (`true`) or without one.
    pub fn note_key_needed(&self, server: LocalServer, base: &str, needed: bool) {
        let mut auth = lock(&self.auth);
        let entry = (server, base.to_owned());
        if needed {
            auth.needed.insert(entry);
        } else {
            auth.needed.remove(&entry);
        }
    }

    /// Counts the changes; a probe compares it before and after.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Binds the server's key to the address now in effect, after the key was stored. The file is
    /// written first, as for an address.
    pub fn bind_key(&self, server: LocalServer) -> Result<(), LocalServersError> {
        self.change(|next| next.bind_key(server))
    }

    /// Drops the binding (the key was deleted, or could not be stored).
    pub fn unbind_key(&self, server: LocalServer) -> Result<(), LocalServersError> {
        self.change(|next| next.unbind_key(server))
    }

    fn change(&self, apply: impl FnOnce(&mut LocalAddresses)) -> Result<(), LocalServersError> {
        let mut current = lock(&self.current);
        let mut next = current.clone();
        apply(&mut next);
        if next == *current {
            return Ok(());
        }
        self.write(&next)?;
        *current = next;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    fn write(&self, next: &LocalAddresses) -> Result<(), LocalServersError> {
        if let Some(path) = &self.file {
            let json = next.to_json().to_string();
            crate::persist::write_atomic(path, json.as_bytes()).map_err(|source| {
                LocalServersError::Io {
                    path: path.clone(),
                    source,
                }
            })?;
        }
        Ok(())
    }

    /// Sets a server's address (`None` or blank: the default), writes the file and then takes
    /// effect. A refused address or a failed write changes nothing.
    pub fn set(
        &self,
        server: LocalServer,
        address: Option<&str>,
    ) -> Result<LocalAddresses, LocalServersError> {
        let address = match address.map(str::trim) {
            None | Some("") => None,
            Some(text) => Some(LocalAddress::parse(text)?),
        };
        let mut current = lock(&self.current);
        let mut next = current.clone();
        next.set(server, address);
        self.write(&next)?;
        *current = next.clone();
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn parsed(text: &str) -> String {
        LocalAddress::parse(text).unwrap().as_str().to_owned()
    }

    #[test]
    fn valid_addresses_are_normalized() {
        for (text, expected) in [
            ("http://127.0.0.1:11434", "http://127.0.0.1:11434"),
            ("  http://127.0.0.1:11434/  ", "http://127.0.0.1:11434"),
            ("HTTP://GPU-Box.Example:8080", "http://gpu-box.example:8080"),
            ("http://192.0.2.20:11434", "http://192.0.2.20:11434"),
            ("https://llm.example.org", "https://llm.example.org"),
            // The scheme's own port is left out, as the parser does.
            ("https://llm.example.org:443/", "https://llm.example.org"),
            ("http://host:80", "http://host"),
            ("http://[::1]:1234", "http://[::1]:1234"),
            ("http://[FE80::1]:1234", "http://[fe80::1]:1234"),
            ("http://localhost:11434", "http://localhost:11434"),
            ("http://my_box:1234", "http://my_box:1234"),
            // An international name becomes ASCII.
            (
                "http://bücher.example:1234",
                "http://xn--bcher-kva.example:1234",
            ),
        ] {
            assert_eq!(parsed(text), expected, "{text}");
        }
    }

    #[test]
    fn invalid_addresses_are_refused_with_their_reason() {
        for (text, error) in [
            ("", AddressError::Invalid),
            ("   ", AddressError::Invalid),
            ("127.0.0.1:11434", AddressError::Scheme),
            ("localhost:11434", AddressError::Scheme),
            ("ftp://host:21", AddressError::Scheme),
            ("file:///etc/hosts", AddressError::Scheme),
            ("ws://host:1234", AddressError::Scheme),
            ("http://user:pass@host:1234", AddressError::Credentials),
            ("http://user@host:1234", AddressError::Credentials),
            ("http://@host:1234", AddressError::Credentials),
            ("http://host:1234/v1", AddressError::Path),
            ("http://host:1234/api/", AddressError::Path),
            ("http://host:1234?x=1", AddressError::Path),
            ("http://host:1234/?", AddressError::Path),
            ("http://host:1234#top", AddressError::Path),
            ("http://host:99999", AddressError::Invalid),
            ("http://host:0", AddressError::Invalid),
            ("http://", AddressError::Invalid),
            ("http://ho st:1234", AddressError::Invalid),
            ("http://host\n:1234", AddressError::Invalid),
            ("http://host:12\t34", AddressError::Invalid),
            ("http://ho\u{7}st", AddressError::Invalid),
            ("http://host\u{0}:1", AddressError::Invalid),
            ("http://0.0.0.0:11434", AddressError::AnyHost),
            ("http://[::]:11434", AddressError::AnyHost),
            ("http://[::ffff:0.0.0.0]:11434", AddressError::AnyHost),
        ] {
            assert_eq!(LocalAddress::parse(text), Err(error), "{text:?}");
        }
        let long = format!("http://{}.example", "a".repeat(MAX_CHARS));
        assert_eq!(LocalAddress::parse(&long), Err(AddressError::TooLong));
    }

    #[test]
    fn every_normalized_address_passes_a_cmd_launcher() {
        for text in [
            "http://127.0.0.1:11434",
            "http://[fe80::1]:1234",
            "https://xn--bcher-kva.example",
            "http://my_box:1234",
        ] {
            let address = parsed(text);
            assert!(crate::batch::argument_ok(&address), "{address}");
            assert!(
                crate::batch::argument_ok(&format!("{address}/v1")),
                "{address}"
            );
        }
    }

    #[test]
    fn plain_http_to_another_computer_is_marked() {
        let remote = |text: &str| LocalAddress::parse(text).unwrap().plain_remote();
        assert!(remote("http://192.0.2.20:11434"));
        assert!(remote("http://gpu-box.example:11434"));
        assert!(!remote("https://gpu-box.example:11434"));
        assert!(!remote("http://127.0.0.1:11434"));
        assert!(!remote("http://127.0.0.2:11434"));
        assert!(!remote("http://[::1]:11434"));
        assert!(!remote("http://localhost:1234"));
        assert!(!remote("http://LOCALHOST.:1234"));
        // IPv4 loopback written as IPv6 is loopback too.
        assert!(!remote("http://[::ffff:127.0.0.1]:1234"));
        assert!(!remote("http://[::ffff:127.1.2.3]:1234"));
        assert!(remote("http://[::ffff:192.0.2.20]:1234"));
        // A subdomain of localhost is up to the resolver: no exemption.
        assert!(remote("http://ai.localhost:1234"));
    }

    #[test]
    fn the_default_applies_until_another_address_is_set() {
        let mut addresses = LocalAddresses::default();
        assert_eq!(
            addresses.base(LocalServer::Ollama),
            "http://127.0.0.1:11434"
        );
        assert_eq!(
            addresses.base(LocalServer::Lmstudio),
            "http://127.0.0.1:1234"
        );
        assert_eq!(
            addresses.base(LocalServer::Llamaapp),
            "http://127.0.0.1:9931"
        );
        assert_eq!(addresses.base(LocalServer::Strata), "http://127.0.0.1:8080");
        assert_eq!(
            addresses.base(LocalServer::Unsloth),
            "http://127.0.0.1:8888"
        );
        assert_eq!(
            addresses.base(LocalServer::Magnitude),
            "http://127.0.0.1:10100"
        );
        assert!(LocalServer::ALL
            .into_iter()
            .all(|server| addresses.is_local(server)));
        addresses.set(
            LocalServer::Ollama,
            Some(LocalAddress::parse("http://gpu-box.example:11434").unwrap()),
        );
        // Another computer: its program is not looked for here. Another port here still is.
        assert!(!addresses.is_local(LocalServer::Ollama));
        addresses.set(
            LocalServer::Unsloth,
            Some(LocalAddress::parse("http://localhost:9000").unwrap()),
        );
        assert!(addresses.is_local(LocalServer::Unsloth));
        addresses.set(LocalServer::Unsloth, None);
        assert_eq!(
            addresses.base(LocalServer::Ollama),
            "http://gpu-box.example:11434"
        );
        assert!(addresses.is_custom(LocalServer::Ollama));
        assert!(!addresses.is_custom(LocalServer::Lmstudio));
        assert!(!addresses.is_custom(LocalServer::Llamaapp));
        assert!(!addresses.is_custom(LocalServer::Strata));
        addresses.set(
            LocalServer::Llamaapp,
            Some(LocalAddress::parse("http://127.0.0.1:9931").unwrap()),
        );
        assert!(!addresses.is_custom(LocalServer::Llamaapp));
        // The default typed out is the default.
        addresses.set(
            LocalServer::Ollama,
            Some(LocalAddress::parse("http://127.0.0.1:11434/").unwrap()),
        );
        assert!(!addresses.is_custom(LocalServer::Ollama));
    }

    #[test]
    fn the_view_names_the_default_and_the_plain_http_warning() {
        let mut addresses = LocalAddresses::default();
        addresses.set(
            LocalServer::Lmstudio,
            Some(LocalAddress::parse("http://192.0.2.5:1234").unwrap()),
        );
        assert_eq!(
            serde_json::to_value(addresses.view()).unwrap(),
            serde_json::json!({
                "ollama": { "address": null, "defaultAddress": "http://127.0.0.1:11434",
                    "plainRemote": false },
                "lmstudio": { "address": "http://192.0.2.5:1234",
                    "defaultAddress": "http://127.0.0.1:1234", "plainRemote": true },
                "llamaapp": { "address": null, "defaultAddress": "http://127.0.0.1:9931",
                    "plainRemote": false },
                "strata": { "address": null, "defaultAddress": "http://127.0.0.1:8080",
                    "plainRemote": false },
                "unsloth": { "address": null, "defaultAddress": "http://127.0.0.1:8888",
                    "plainRemote": false },
                "magnitude": { "address": null, "defaultAddress": "http://127.0.0.1:10100",
                    "plainRemote": false },
            })
        );
    }

    #[test]
    fn a_key_is_bound_to_the_address_it_was_entered_for() {
        let default = LocalServer::Unsloth.default_base();
        let mut addresses = LocalAddresses::default();
        // Nothing is bound until a key is entered.
        assert!(!addresses.key_bound(LocalServer::Unsloth, default));
        addresses.bind_key(LocalServer::Unsloth);
        assert!(addresses.key_bound(LocalServer::Unsloth, default));
        // Only that very address, and only for the server whose key it is.
        assert!(!addresses.key_bound(LocalServer::Unsloth, "http://127.0.0.1:8889"));
        assert!(!addresses.key_bound(LocalServer::Ollama, LocalServer::Ollama.default_base()));
        // A change of the address unbinds, also back to the default; setting the same one does not.
        addresses.set(
            LocalServer::Unsloth,
            Some(LocalAddress::parse("http://127.0.0.1:8888/").unwrap()),
        );
        assert!(addresses.key_bound(LocalServer::Unsloth, default));
        let moved = LocalAddress::parse("http://192.0.2.9:8888").unwrap();
        addresses.set(LocalServer::Unsloth, Some(moved.clone()));
        assert!(!addresses.key_bound(LocalServer::Unsloth, moved.as_str()));
        assert!(!addresses.key_bound(LocalServer::Unsloth, default));
        // Entered again, it is bound to the new address.
        addresses.bind_key(LocalServer::Unsloth);
        assert!(addresses.key_bound(LocalServer::Unsloth, moved.as_str()));
        // Another server's address does not touch it.
        addresses.set(
            LocalServer::Ollama,
            Some(LocalAddress::parse("http://192.0.2.9:11434").unwrap()),
        );
        assert!(addresses.key_bound(LocalServer::Unsloth, moved.as_str()));
    }

    #[test]
    fn every_server_binds_its_own_key_to_its_own_address() {
        let mut addresses = LocalAddresses::default();
        for server in LocalServer::ALL {
            assert!(!addresses.key_bound(server, server.default_base()));
        }
        addresses.bind_key(LocalServer::Ollama);
        addresses.bind_key(LocalServer::Strata);
        // Bound only for the server that got a key, never for another one at its address.
        for (server, bound) in [
            (LocalServer::Ollama, true),
            (LocalServer::Lmstudio, false),
            (LocalServer::Llamaapp, false),
            (LocalServer::Strata, true),
            (LocalServer::Unsloth, false),
        ] {
            assert_eq!(
                addresses.key_bound(server, server.default_base()),
                bound,
                "{server:?}"
            );
        }
        assert!(!addresses.key_bound(LocalServer::Ollama, LocalServer::Strata.default_base()));
        // Moving one server unbinds that one only.
        addresses.set(
            LocalServer::Ollama,
            Some(LocalAddress::parse("http://192.0.2.9:11434").unwrap()),
        );
        assert!(!addresses.key_bound(LocalServer::Ollama, "http://192.0.2.9:11434"));
        assert!(addresses.key_bound(LocalServer::Strata, LocalServer::Strata.default_base()));
        addresses.unbind_key(LocalServer::Strata);
        assert!(!addresses.key_bound(LocalServer::Strata, LocalServer::Strata.default_base()));
    }

    #[test]
    fn bindings_round_trip_and_the_old_unsloth_field_is_still_read() {
        let tmp = TempDir::new("local-address-keys");
        let book = LocalAddressBook::load(tmp.path());
        book.set(LocalServer::Lmstudio, Some("http://192.0.2.7:1234"))
            .unwrap();
        book.bind_key(LocalServer::Lmstudio).unwrap();
        book.bind_key(LocalServer::Ollama).unwrap();
        let again = LocalAddressBook::load(tmp.path()).current();
        assert!(again.key_bound(LocalServer::Lmstudio, "http://192.0.2.7:1234"));
        assert!(again.key_bound(LocalServer::Ollama, LocalServer::Ollama.default_base()));
        assert!(!again.key_bound(LocalServer::Unsloth, LocalServer::Unsloth.default_base()));
        // The file of the Unsloth-only key: `unslothKeyAddress` binds Unsloth, nothing else.
        std::fs::write(
            tmp.path().join(FILE_NAME),
            r#"{"unsloth":"http://192.0.2.9:8888","unslothKeyAddress":"http://192.0.2.9:8888"}"#,
        )
        .unwrap();
        let old = LocalAddressBook::load(tmp.path()).current();
        assert!(old.key_bound(LocalServer::Unsloth, "http://192.0.2.9:8888"));
        assert!(!old.key_bound(LocalServer::Ollama, LocalServer::Ollama.default_base()));
        // `keyAddresses` wins over the old field where both name Unsloth; junk binds nothing.
        std::fs::write(
            tmp.path().join(FILE_NAME),
            r#"{"unslothKeyAddress":"http://192.0.2.9:8888","keyAddresses":{"unsloth":"http://192.0.2.5:8888","ollama":"nonsense","strata":3}}"#,
        )
        .unwrap();
        let mixed = LocalAddressBook::load(tmp.path()).current();
        assert!(mixed.key_bound(LocalServer::Unsloth, "http://192.0.2.5:8888"));
        assert!(!mixed.key_bound(LocalServer::Unsloth, "http://192.0.2.9:8888"));
        assert!(!mixed.key_bound(LocalServer::Ollama, LocalServer::Ollama.default_base()));
        assert!(!mixed.key_bound(LocalServer::Strata, LocalServer::Strata.default_base()));
        // Saved again, the file holds the new form only.
        let book = LocalAddressBook::load(tmp.path());
        book.bind_key(LocalServer::Strata).unwrap();
        let text = std::fs::read_to_string(tmp.path().join(FILE_NAME)).unwrap();
        // A downgrade keeps what it knew: Unsloth's old field is written beside the new map.
        assert!(text.contains("keyAddresses") && text.contains("unslothKeyAddress"));
        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["unslothKeyAddress"], "http://192.0.2.5:8888");
        assert_eq!(value["keyAddresses"]["strata"], "http://127.0.0.1:8080");
    }

    #[test]
    fn the_binding_survives_the_file_and_an_old_file_has_none() {
        let tmp = TempDir::new("local-address-key");
        let book = LocalAddressBook::load(tmp.path());
        book.set(LocalServer::Unsloth, Some("http://192.0.2.9:8888"))
            .unwrap();
        book.bind_key(LocalServer::Unsloth).unwrap();
        let again = LocalAddressBook::load(tmp.path());
        assert!(again
            .current()
            .key_bound(LocalServer::Unsloth, "http://192.0.2.9:8888"));
        // A change through the book unbinds, and that reaches the file too.
        again.set(LocalServer::Unsloth, None).unwrap();
        let reloaded = LocalAddressBook::load(tmp.path());
        assert!(!reloaded
            .current()
            .key_bound(LocalServer::Unsloth, LocalServer::Unsloth.default_base()));
        // A file from before the binding (no such field), or one with junk in it: unbound.
        for text in [
            r#"{"unsloth":"http://192.0.2.9:8888"}"#,
            r#"{"unsloth":"http://192.0.2.9:8888","unslothKeyAddress":"not an address"}"#,
            r#"{"unslothKeyAddress":7}"#,
        ] {
            std::fs::write(tmp.path().join(FILE_NAME), text).unwrap();
            let book = LocalAddressBook::load(tmp.path());
            let current = book.current();
            assert!(!current.key_bound(LocalServer::Unsloth, current.base(LocalServer::Unsloth)));
        }
        // Unbinding what is not bound changes nothing and writes nothing.
        let book = LocalAddressBook::load(tmp.path());
        let generation = book.generation();
        book.unbind_key(LocalServer::Unsloth).unwrap();
        assert_eq!(book.generation(), generation);
    }

    #[test]
    fn addresses_round_trip_through_the_file_and_a_broken_one_falls_back() {
        let tmp = TempDir::new("local-address");
        let book = LocalAddressBook::load(tmp.path());
        assert_eq!(book.current(), LocalAddresses::default());
        let before = book.generation();
        book.set(LocalServer::Ollama, Some(" http://GPU-box.example:11434/ "))
            .unwrap();
        assert!(book.generation() > before);
        let again = LocalAddressBook::load(tmp.path());
        assert_eq!(
            again.current().base(LocalServer::Ollama),
            "http://gpu-box.example:11434"
        );
        assert_eq!(again.current(), book.current());
        // Blank is the default again.
        book.set(LocalServer::Ollama, Some("  ")).unwrap();
        assert!(!LocalAddressBook::load(tmp.path())
            .current()
            .is_custom(LocalServer::Ollama));
        // A refused address changes neither the memory nor the file.
        book.set(LocalServer::Lmstudio, Some("http://192.0.2.5:1234"))
            .unwrap();
        let generation = book.generation();
        assert!(matches!(
            book.set(LocalServer::Lmstudio, Some("http://u:p@192.0.2.6:1234")),
            Err(LocalServersError::Address(AddressError::Credentials))
        ));
        assert_eq!(book.generation(), generation);
        assert_eq!(
            book.current().base(LocalServer::Lmstudio),
            "http://192.0.2.5:1234"
        );
        assert_eq!(
            LocalAddressBook::load(tmp.path())
                .current()
                .base(LocalServer::Lmstudio),
            "http://192.0.2.5:1234"
        );
        // Llama (llama.app) keeps its address through the file; a file from before it existed
        // (no such key) loads with the other two intact and the default for Llama.
        book.set(LocalServer::Llamaapp, Some("http://192.0.2.7:9931"))
            .unwrap();
        assert_eq!(
            LocalAddressBook::load(tmp.path())
                .current()
                .base(LocalServer::Llamaapp),
            "http://192.0.2.7:9931"
        );
        let file = tmp.path().join(FILE_NAME);
        std::fs::write(
            &file,
            r#"{"ollama":"http://gpu-box.example:11434","lmstudio":"http://192.0.2.5:1234"}"#,
        )
        .unwrap();
        let old = LocalAddressBook::load(tmp.path()).current();
        assert_eq!(
            old.base(LocalServer::Ollama),
            "http://gpu-box.example:11434"
        );
        assert_eq!(old.base(LocalServer::Lmstudio), "http://192.0.2.5:1234");
        assert_eq!(old.base(LocalServer::Llamaapp), "http://127.0.0.1:9931");
        assert_eq!(old.base(LocalServer::Strata), "http://127.0.0.1:8080");
        assert_eq!(old.base(LocalServer::Unsloth), "http://127.0.0.1:8888");
        book.set(LocalServer::Strata, Some("http://192.0.2.8:8081"))
            .unwrap();
        assert_eq!(
            LocalAddressBook::load(tmp.path())
                .current()
                .base(LocalServer::Strata),
            "http://192.0.2.8:8081"
        );
        std::fs::write(&file, r#"{"ollama":null,"lmstudio":null}"#).unwrap();
        // A broken entry costs only that server; a broken file costs nothing but the addresses.
        for (content, ollama, lmstudio) in [
            (
                r#"{"ollama":"http://u:p@evil.example:1","lmstudio":"http://192.0.2.5:1234"}"#,
                "http://127.0.0.1:11434",
                "http://192.0.2.5:1234",
            ),
            (
                r#"{"ollama":42,"lmstudio":"http://192.0.2.5:1234/v1"}"#,
                "http://127.0.0.1:11434",
                "http://127.0.0.1:1234",
            ),
            (
                "not json",
                "http://127.0.0.1:11434",
                "http://127.0.0.1:1234",
            ),
            ("[]", "http://127.0.0.1:11434", "http://127.0.0.1:1234"),
        ] {
            std::fs::write(&file, content).unwrap();
            let loaded = LocalAddressBook::load(tmp.path()).current();
            assert_eq!(loaded.base(LocalServer::Ollama), ollama, "{content}");
            assert_eq!(loaded.base(LocalServer::Lmstudio), lmstudio, "{content}");
        }
        // Too large: the defaults.
        std::fs::write(&file, vec![b' '; MAX_FILE_BYTES + 1]).unwrap();
        assert_eq!(
            LocalAddressBook::load(tmp.path()).current(),
            LocalAddresses::default()
        );
    }

    #[test]
    fn errors_reach_the_window_as_codes_only() {
        let io = LocalServersError::Io {
            path: PathBuf::from("/private/place/local-servers.json"),
            source: io::Error::other("disk full"),
        };
        assert_eq!(serde_json::to_value(&io).unwrap(), "storage");
        assert_eq!(
            serde_json::to_value(LocalServersError::Address(AddressError::TooLong)).unwrap(),
            "tooLong"
        );
        assert_eq!(
            serde_json::to_value(LocalServersError::WrongWindow).unwrap(),
            "wrongWindow"
        );
    }
}
