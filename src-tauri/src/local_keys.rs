//! The API key of a local model server (ADR 0022, amendments 2026-12-08 and 2026-12-09): required
//! for Unsloth, optional for the others (a proxy or `--api-key` in front of them, Magnitude's
//! network access key). One keychain account per server ([`LocalServer::key_account`]), stored only in the OS
//! keychain, read into memory once for the probe and put into the environment of a session at its
//! start ([`crate::start_model::fill_key`]).
//!
//! The window can store and delete the key; it never gets the value back, only whether one is
//! stored (`keyStored` of the server's state). The key goes only to the server's own address
//! ([`crate::local_llm::HttpFetch`] sends it to the address set for that server and follows no
//! redirect) and is never logged or put into an error text. Held values are wiped when dropped.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use zeroize::Zeroizing;

use crate::cloud_models::{checked_key, KeyError};
use crate::lock;
use crate::secrets::SecretStore;
use crate::start_model::LocalServer;

/// What the keychain held when last asked: a stored key, or nothing (also when it failed).
type Cache = HashMap<LocalServer, Option<Zeroizing<String>>>;

/// The keys of the local servers, read from the keychain on first use and kept in memory.
pub struct LocalKeys {
    store: Arc<dyn SecretStore>,
    cache: Mutex<Cache>,
}

impl LocalKeys {
    pub fn new(store: Arc<dyn SecretStore>) -> Self {
        Self {
            store,
            cache: Mutex::new(HashMap::new()),
        }
    }

    /// The server's key; `None` for an empty keychain or a failing one (a failure goes to the log
    /// once, without the value, and is not asked again until the key changes).
    pub fn get(&self, server: LocalServer) -> Option<Zeroizing<String>> {
        let account = server.key_account()?;
        let mut cache = lock(&self.cache);
        cache
            .entry(server)
            .or_insert_with(|| match self.store.get(account) {
                Ok(key) => key,
                Err(error) => {
                    eprintln!("hangar: the {} key was not read: {error}", server.name());
                    None
                }
            })
            .clone()
    }

    pub fn stored(&self, server: LocalServer) -> bool {
        self.get(server).is_some()
    }

    /// Stores the key ([`checked_key`]) in the keychain and keeps it.
    pub fn set(&self, server: LocalServer, value: &str) -> Result<(), KeyError> {
        let account = server.key_account().ok_or(KeyError::Invalid)?;
        let value = checked_key(value)?;
        self.store.set(account, value)?;
        lock(&self.cache).insert(server, Some(Zeroizing::new(value.to_owned())));
        Ok(())
    }

    /// Deletes the key from the keychain; deleting what is not there is no error.
    pub fn delete(&self, server: LocalServer) -> Result<(), KeyError> {
        let account = server.key_account().ok_or(KeyError::Invalid)?;
        self.store.delete(account)?;
        lock(&self.cache).insert(server, None);
        Ok(())
    }
}

impl LocalKeys {
    /// The key to send to `base`: the stored one, only while it is bound to exactly that address
    /// (`addresses` is the snapshot `base` was taken from).
    pub fn for_address(
        &self,
        server: LocalServer,
        addresses: &crate::local_address::LocalAddresses,
        base: &str,
    ) -> Option<Zeroizing<String>> {
        addresses
            .key_bound(server, base)
            .then(|| self.get(server))
            .flatten()
    }
}

/// The outcome of [`send_keyed`].
pub enum Keyed {
    /// An answer that is no refusal of the key.
    Response(reqwest::Response),
    /// The server answered 401 or 403, also with the key if there was one to send.
    Refused,
    /// The request did not get an answer.
    Failed,
}

/// One request the way every local server is asked: first as `build` makes it, without a key; only
/// an answer of 401 or 403 sends it again with `key` as a bearer token, if there is one (the
/// caller passes only a key bound to this address, [`LocalKeys::for_address`]). So a server that
/// wants none never sees the key, and the key never goes to another address than the one `build`
/// aims at. `build` makes a fresh request each time (a body cannot be sent twice).
pub async fn send_keyed(build: impl Fn() -> reqwest::RequestBuilder, key: Option<&str>) -> Keyed {
    let refused = |status: reqwest::StatusCode| matches!(status.as_u16(), 401 | 403);
    let Ok(first) = build().send().await else {
        return Keyed::Failed;
    };
    if !refused(first.status()) {
        return Keyed::Response(first);
    }
    let Some(key) = key else {
        return Keyed::Refused;
    };
    let Ok(mut value) = reqwest::header::HeaderValue::from_str(&format!("Bearer {key}")) else {
        return Keyed::Refused;
    };
    value.set_sensitive(true);
    match build()
        .header(reqwest::header::AUTHORIZATION, value)
        .send()
        .await
    {
        Ok(second) if refused(second.status()) => Keyed::Refused,
        Ok(second) => Keyed::Response(second),
        Err(_) => Keyed::Failed,
    }
}

/// Whether the server's key is stored, asked of the keychain itself (a session start); a failing
/// keychain counts as none and goes to the log.
pub fn key_stored(store: &dyn SecretStore, server: LocalServer) -> bool {
    let Some(account) = server.key_account() else {
        return false;
    };
    store.exists(account).unwrap_or_else(|error| {
        eprintln!("hangar: the {} key was not checked: {error}", server.name());
        false
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::secrets::SecretError;

    /// An in-memory keychain that counts its reads.
    #[derive(Default)]
    struct Memory {
        values: Mutex<HashMap<String, String>>,
        reads: Mutex<u32>,
    }

    impl SecretStore for Memory {
        fn get(&self, account: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
            *lock(&self.reads) += 1;
            Ok(lock(&self.values)
                .get(account)
                .map(|value| Zeroizing::new(value.clone())))
        }
        fn exists(&self, account: &str) -> Result<bool, SecretError> {
            Ok(lock(&self.values).contains_key(account))
        }
        fn set(&self, account: &str, value: &str) -> Result<(), SecretError> {
            lock(&self.values).insert(account.to_owned(), value.to_owned());
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<(), SecretError> {
            lock(&self.values).remove(account);
            Ok(())
        }
    }

    struct Broken;

    impl SecretStore for Broken {
        fn get(&self, _: &str) -> Result<Option<Zeroizing<String>>, SecretError> {
            Err(SecretError::Unavailable)
        }
        fn exists(&self, _: &str) -> Result<bool, SecretError> {
            Err(SecretError::Unavailable)
        }
        fn set(&self, _: &str, _: &str) -> Result<(), SecretError> {
            Err(SecretError::Unavailable)
        }
        fn delete(&self, _: &str) -> Result<(), SecretError> {
            Err(SecretError::Unavailable)
        }
    }

    const MARKER: &str = "sk-unsloth-TESTMARKER";

    #[test]
    fn the_key_lives_in_the_keychain_and_is_read_once() {
        let memory = Arc::new(Memory::default());
        let keys = LocalKeys::new(Arc::clone(&memory) as Arc<dyn SecretStore>);
        assert!(!keys.stored(LocalServer::Unsloth));
        keys.set(LocalServer::Unsloth, &format!("  {MARKER}\n"))
            .unwrap();
        // Trimmed, stored under the server's own account, and handed out from memory.
        assert_eq!(
            lock(&memory.values)
                .get("local_unsloth")
                .map(String::as_str),
            Some(MARKER)
        );
        assert_eq!(keys.get(LocalServer::Unsloth).unwrap().as_str(), MARKER);
        assert!(keys.stored(LocalServer::Unsloth));
        assert_eq!(*lock(&memory.reads), 1);
        // A new start of the app reads it back from the keychain.
        let again = LocalKeys::new(memory as Arc<dyn SecretStore>);
        assert_eq!(again.get(LocalServer::Unsloth).unwrap().as_str(), MARKER);
        keys.delete(LocalServer::Unsloth).unwrap();
        assert!(!keys.stored(LocalServer::Unsloth));
        // Deleting what is not there is no error.
        keys.delete(LocalServer::Unsloth).unwrap();
    }

    #[test]
    fn a_bad_key_is_refused() {
        let keys = LocalKeys::new(Arc::new(Memory::default()));
        for server in LocalServer::ALL {
            assert!(matches!(keys.set(server, "  "), Err(KeyError::Empty)));
            assert!(matches!(keys.set(server, "sk a"), Err(KeyError::Invalid)));
            assert!(matches!(
                keys.set(server, &"x".repeat(2000)),
                Err(KeyError::TooLong)
            ));
            assert!(!keys.stored(server));
        }
    }

    #[test]
    fn every_server_has_its_own_account_and_never_sees_another_key() {
        let memory = Arc::new(Memory::default());
        let keys = LocalKeys::new(Arc::clone(&memory) as Arc<dyn SecretStore>);
        let mut accounts = Vec::new();
        for server in LocalServer::ALL {
            let account = server.key_account().unwrap();
            assert!(account.starts_with("local_") && !account.contains('/'));
            assert!(!accounts.contains(&account));
            accounts.push(account);
        }
        keys.set(LocalServer::Ollama, MARKER).unwrap();
        assert!(keys.stored(LocalServer::Ollama));
        assert_eq!(
            lock(&memory.values).keys().cloned().collect::<Vec<_>>(),
            ["local_ollama"]
        );
        for server in [
            LocalServer::Lmstudio,
            LocalServer::Llamaapp,
            LocalServer::Strata,
            LocalServer::Unsloth,
        ] {
            assert!(keys.get(server).is_none());
            assert!(!key_stored(memory.as_ref(), server));
        }
        assert!(key_stored(memory.as_ref(), LocalServer::Ollama));
        // Deleting one leaves the others.
        keys.set(LocalServer::Strata, "strata-TESTMARKER").unwrap();
        keys.delete(LocalServer::Ollama).unwrap();
        assert!(keys.stored(LocalServer::Strata) && !keys.stored(LocalServer::Ollama));
    }

    #[test]
    fn a_failing_keychain_counts_as_no_key() {
        let keys = LocalKeys::new(Arc::new(Broken));
        assert!(keys.get(LocalServer::Unsloth).is_none());
        assert!(!key_stored(&Broken, LocalServer::Unsloth));
        assert!(keys.set(LocalServer::Unsloth, MARKER).is_err());
    }

    #[test]
    fn a_key_for_an_address_is_the_stored_key_bound_to_exactly_that_address() {
        use crate::local_address::{LocalAddress, LocalAddresses};
        let keys = LocalKeys::new(Arc::new(Memory::default()));
        keys.set(LocalServer::Ollama, MARKER).unwrap();
        let mut addresses = LocalAddresses::default();
        let default = LocalServer::Ollama.default_base();
        // Stored, but never bound (an older file, or a failed write): not for any address.
        assert!(keys
            .for_address(LocalServer::Ollama, &addresses, default)
            .is_none());
        addresses.bind_key(LocalServer::Ollama);
        assert_eq!(
            keys.for_address(LocalServer::Ollama, &addresses, default)
                .unwrap()
                .as_str(),
            MARKER
        );
        // Another address, and another server at its own: none.
        assert!(keys
            .for_address(LocalServer::Ollama, &addresses, "http://192.0.2.9:11434")
            .is_none());
        assert!(keys
            .for_address(
                LocalServer::Lmstudio,
                &addresses,
                LocalServer::Lmstudio.default_base()
            )
            .is_none());
        // The address moved: the binding is gone with it.
        addresses.set(
            LocalServer::Ollama,
            Some(LocalAddress::parse("http://192.0.2.9:11434").unwrap()),
        );
        assert!(keys
            .for_address(LocalServer::Ollama, &addresses, "http://192.0.2.9:11434")
            .is_none());
    }
}
