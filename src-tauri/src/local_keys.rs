//! The API key of a local model server that demands one (Unsloth; ADR 0022, amendment
//! 2026-12-08): stored only in the OS keychain under [`LocalServer::key_account`], read into
//! memory once for the probe and put into the environment of a session at its start
//! ([`crate::start_model::fill_key`]).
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

    /// The server's key; `None` for a server without one, an empty keychain or a failing one (a
    /// failure goes to the log once, without the value, and is not asked again until the key
    /// changes).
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
    fn a_bad_key_and_a_server_without_a_key_are_refused() {
        let keys = LocalKeys::new(Arc::new(Memory::default()));
        assert!(matches!(
            keys.set(LocalServer::Unsloth, "  "),
            Err(KeyError::Empty)
        ));
        assert!(matches!(
            keys.set(LocalServer::Unsloth, "sk a"),
            Err(KeyError::Invalid)
        ));
        assert!(matches!(
            keys.set(LocalServer::Unsloth, &"x".repeat(2000)),
            Err(KeyError::TooLong)
        ));
        assert!(!keys.stored(LocalServer::Unsloth));
        for server in [
            LocalServer::Ollama,
            LocalServer::Lmstudio,
            LocalServer::Llamaapp,
            LocalServer::Strata,
        ] {
            assert!(matches!(keys.set(server, MARKER), Err(KeyError::Invalid)));
            assert!(keys.get(server).is_none());
        }
    }

    #[test]
    fn a_failing_keychain_counts_as_no_key() {
        let keys = LocalKeys::new(Arc::new(Broken));
        assert!(keys.get(LocalServer::Unsloth).is_none());
        assert!(!key_stored(&Broken, LocalServer::Unsloth));
        assert!(keys.set(LocalServer::Unsloth, MARKER).is_err());
    }
}
