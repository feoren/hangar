//! Settings sync (ADR 0048), the pure part: the bundle, its merge, the sync recovery code and the
//! sealing. No I/O, no clock, no network; `settings_sync_service.rs` does those.
//!
//! # Bundle (version 1)
//!
//! A JSON object `{"version": 1, "items": [...]}`. One item per portable setting, per profile
//! file and per own sub-agent file: `{"id", "kind", "value", "modifiedAt", "deleted"}`.
//!
//! - ids: `setting:<key>` (value: the setting as JSON text), `profiles` (the text of
//!   `profiles.toml`), `agent:<name>` (the text of `~/.claude/agents/<name>.md`);
//! - `modifiedAt` is Unix milliseconds; a deletion is an item with `deleted: true` and an empty
//!   value, kept for 90 days so that a device that was offline learns of it.
//!
//! # Merge
//!
//! Per id the newer `modifiedAt` wins. A tie goes to the deletion, then to the larger value, so
//! two devices that merge the same two copies end with the same one.
//!
//! # Sealing
//!
//! ```text
//! code      = 128 random bits, shown as 8 groups of 4 (the notes code format, version byte 0xC8,
//!             so its first character is `S`, checksum label "hangar-sync/v1/recovery-code")
//! key       = HKDF-SHA256(ikm = code, info = "hangar-sync v1", 32 bytes)
//! plaintext = u32 BE length || bundle JSON || zeros, up to a multiple of 4096 bytes
//! sealed    = 0x01 || nonce (24 random bytes) || XChaCha20-Poly1305(key, nonce, plaintext, aad)
//! aad       = field("hangar-sync v1") || field(account id) || field(0x01)
//! ```
//!
//! The ADR speaks of a 256-bit sync key; the printable code carries 128 bits (8 groups of 4
//! characters hold 20 bytes: version, 16 bytes, 3 bytes of checksum), so those 128 bits are the
//! secret and the 256-bit cipher key is derived from them. 128 bits are out of reach for a guesser
//! who holds the sealed copy (no offline test is cheaper than 2^128 attempts).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use hangar_team_crypto::{Entropy, EntropyError};
use hangar_team_protocol::hash::hkdf_sha256;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const BUNDLE_VERSION: u32 = 1;
/// Largest bundle before encryption (the server keeps at most 1.5 MiB of ciphertext).
pub const MAX_BUNDLE_BYTES: usize = 1024 * 1024;
/// The padding block: the server sees the size in blocks only.
pub const PAD_BLOCK: usize = 4096;
/// How long a deletion stays in the bundle.
pub const TOMBSTONE_MS: u64 = 90 * 24 * 60 * 60 * 1000;
pub const MAX_ITEMS: usize = 1024;
pub const MAX_SETTING_BYTES: usize = 64 * 1024;
pub const MAX_PROFILES_BYTES: usize = 512 * 1024;
pub const MAX_KEY_LEN: usize = 64;

const SEALED_FORMAT: u8 = 1;
const NONCE_LEN: usize = 24;
const TAG_LEN: usize = 16;
const LABEL_CODE: &[u8] = b"hangar-sync/v1/recovery-code";
const LABEL_KEY: &[u8] = b"hangar-sync v1";
/// Version byte of the code: its first character is `S`.
const CODE_VERSION: u8 = 0xC8;
const ENTROPY_LEN: usize = 16;
const PAYLOAD_LEN: usize = 1 + ENTROPY_LEN + 3;
const CODE_CHARS: usize = PAYLOAD_LEN * 8 / 5;
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SyncError {
    #[error("the bundle is malformed")]
    Malformed,
    #[error("bundle version {0} is not supported")]
    Unsupported(u32),
    #[error("the bundle is too large")]
    TooLarge,
    #[error("the copy cannot be opened with this code")]
    Decrypt,
    #[error("the random number generator failed")]
    Entropy,
}

impl From<EntropyError> for SyncError {
    fn from(_: EntropyError) -> Self {
        Self::Entropy
    }
}

/// What an item holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Setting,
    Profiles,
    Agent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub kind: Kind,
    pub value: String,
    pub modified_at: u64,
    pub deleted: bool,
}

pub const PROFILES_ID: &str = "profiles";

/// `setting:<key>`.
pub fn setting_id(key: &str) -> String {
    format!("setting:{key}")
}

/// `agent:<name>`.
pub fn agent_id(name: &str) -> String {
    format!("agent:{name}")
}

/// A setting key: a letter, then letters and digits, as the window's own keys are.
pub fn valid_setting_key(key: &str) -> bool {
    let mut chars = key.chars();
    key.len() <= MAX_KEY_LEN
        && chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric())
}

impl Item {
    /// The id fits the kind and names no path of its own; the value is within its limit and
    /// empty for a deletion.
    pub fn is_valid(&self) -> bool {
        let limit = match self.kind {
            Kind::Setting => {
                let ok = self
                    .id
                    .strip_prefix("setting:")
                    .is_some_and(valid_setting_key);
                if !ok {
                    return false;
                }
                MAX_SETTING_BYTES
            }
            Kind::Profiles => {
                if self.id != PROFILES_ID {
                    return false;
                }
                MAX_PROFILES_BYTES
            }
            Kind::Agent => {
                let ok = self
                    .id
                    .strip_prefix("agent:")
                    .is_some_and(crate::agent_defs::valid_name);
                if !ok {
                    return false;
                }
                crate::agent_defs::MAX_FILE_BYTES
            }
        };
        self.value.len() <= limit && (!self.deleted || self.value.is_empty())
    }

    /// The item that wins a merge against `other` (same id).
    fn beats(&self, other: &Self) -> bool {
        (self.modified_at, self.deleted, &self.value)
            > (other.modified_at, other.deleted, &other.value)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bundle {
    pub version: u32,
    pub items: Vec<Item>,
}

impl Bundle {
    /// A version 1 bundle of `items`, sorted by id.
    pub fn new(mut items: Vec<Item>) -> Self {
        items.sort_by(|a, b| a.id.cmp(&b.id));
        Self {
            version: BUNDLE_VERSION,
            items,
        }
    }

    pub fn to_bytes(&self) -> Result<Vec<u8>, SyncError> {
        let bytes = serde_json::to_vec(self).map_err(|_| SyncError::Malformed)?;
        if bytes.len() > MAX_BUNDLE_BYTES {
            return Err(SyncError::TooLarge);
        }
        Ok(bytes)
    }

    /// Reads a bundle; every item must be valid and ids must be unique.
    pub fn parse(bytes: &[u8]) -> Result<Self, SyncError> {
        if bytes.len() > MAX_BUNDLE_BYTES {
            return Err(SyncError::TooLarge);
        }
        let mut bundle: Self = serde_json::from_slice(bytes).map_err(|_| SyncError::Malformed)?;
        if bundle.version != BUNDLE_VERSION {
            return Err(SyncError::Unsupported(bundle.version));
        }
        if bundle.items.len() > MAX_ITEMS || !bundle.items.iter().all(Item::is_valid) {
            return Err(SyncError::Malformed);
        }
        bundle.items.sort_by(|a, b| a.id.cmp(&b.id));
        if bundle.items.windows(2).any(|pair| pair[0].id == pair[1].id) {
            return Err(SyncError::Malformed);
        }
        Ok(bundle)
    }
}

/// The newer item per id; deletions older than 90 days are dropped. Sorted by id.
pub fn merge(local: Vec<Item>, remote: Vec<Item>, now: u64) -> Vec<Item> {
    let mut merged: BTreeMap<String, Item> = BTreeMap::new();
    for item in local.into_iter().chain(remote) {
        match merged.get(&item.id) {
            Some(held) if !item.beats(held) => {}
            _ => {
                merged.insert(item.id.clone(), item);
            }
        }
    }
    merged
        .into_values()
        .filter(|item| !(item.deleted && now.saturating_sub(item.modified_at) > TOMBSTONE_MS))
        .collect()
}

/// What this device last agreed on per item: enough to tell its own changes from the state the
/// last sync left, without keeping a second copy of every file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntry {
    pub hash: String,
    pub modified_at: u64,
    pub deleted: bool,
}

pub type Ledger = BTreeMap<String, LedgerEntry>;

/// One thing as it is on this device now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Current {
    pub id: String,
    pub kind: Kind,
    pub value: String,
}

pub fn hash_value(value: &str) -> String {
    use std::fmt::Write as _;
    let digest = Sha256::digest(value.as_bytes());
    let mut text = String::with_capacity(64);
    for byte in digest {
        // Writing to a String cannot fail.
        let _ = write!(text, "{byte:02x}");
    }
    text
}

/// The bundle items of this device: unchanged things keep the time of the last sync, changed or
/// removed ones are stamped `now`, things the ledger has never seen get `fresh_at` (`now`, or 0
/// when the person chose to take the account's copy). A setting the ledger knows but this window
/// no longer sends is a deletion only when `manages` says this version owns that key; a key of a
/// newer Hangar is left alone, and so is a thing in `unreadable`: it exists but could not be
/// read, which says nothing about whether the person removed it.
pub fn local_items(
    ledger: &Ledger,
    current: &[Current],
    manages: &BTreeSet<String>,
    unreadable: &BTreeSet<String>,
    now: u64,
    fresh_at: u64,
) -> Vec<Item> {
    let mut items = Vec::with_capacity(current.len());
    let mut present = BTreeSet::new();
    for thing in current {
        present.insert(thing.id.as_str());
        let modified_at = match ledger.get(&thing.id) {
            Some(entry) if !entry.deleted && entry.hash == hash_value(&thing.value) => {
                entry.modified_at
            }
            Some(_) => now,
            None => fresh_at,
        };
        items.push(Item {
            id: thing.id.clone(),
            kind: thing.kind,
            value: thing.value.clone(),
            modified_at,
            deleted: false,
        });
    }
    for (id, entry) in ledger {
        // A file that is there but cannot be read is not a file that was removed.
        if present.contains(id.as_str()) || unreadable.contains(id) {
            continue;
        }
        let kind = kind_of(id);
        let owned = match kind {
            Some(Kind::Setting) => id
                .strip_prefix("setting:")
                .is_some_and(|key| manages.contains(key)),
            Some(_) => true,
            None => false,
        };
        let Some(kind) = kind else { continue };
        if entry.deleted {
            items.push(tombstone(id, kind, entry.modified_at));
        } else if owned {
            items.push(tombstone(id, kind, now));
        }
    }
    items
}

/// How far ahead of this clock a copy's `modifiedAt` may lie. A device with a wrong clock would
/// otherwise win every later merge for good.
pub const MAX_FUTURE_MS: u64 = 24 * 60 * 60 * 1000;

/// Takes a `modifiedAt` more than a day ahead of `now` back to 0: a clock that wrong says nothing
/// about when the change was made, and any change made here since is newer. Returns whether
/// anything was changed, so that the copy is written again without the impossible time.
pub fn clamp_future(items: &mut [Item], now: u64) -> bool {
    let limit = now.saturating_add(MAX_FUTURE_MS);
    let mut clamped = false;
    for item in items {
        if item.modified_at > limit {
            item.modified_at = 0;
            clamped = true;
        }
    }
    clamped
}

/// One profile of another computer's `profiles.toml` as the person is shown it before it is used
/// here. Nothing is cut and nothing is dropped silently: a value is shown whole, with invisible
/// and direction-changing characters written out as `\u{...}`; a profile too large to show whole
/// is not offered at all ([`LaunchReview::too_large`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchChange {
    pub name: String,
    /// The profile is not on this computer yet.
    pub is_new: bool,
    /// A new profile: everything that decides what is started, as TOML.
    #[serde(default)]
    pub toml: Option<String>,
    /// An existing profile: each key that differs, with its old and new value as TOML.
    #[serde(default)]
    pub keys: Vec<KeyChange>,
}

/// A key of a profile that differs; a missing value is a key that was not set (or is removed).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyChange {
    pub key: String,
    pub old: Option<String>,
    pub new: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LaunchReview {
    pub changes: Vec<LaunchChange>,
    /// Something is too large to show whole: the file is not offered.
    pub too_large: bool,
}

/// Profile keys that only label a profile; every other key can change what is started, with
/// which arguments, where and with which environment, or which command updates it.
const LABEL_KEYS: [&str; 5] = ["id", "name", "icon", "sub_agents", "models"];
/// The longest value, and the most text for one profile, that is shown whole.
const MAX_VALUE_CHARS: usize = 4_000;
const MAX_PROFILE_CHARS: usize = 16_000;
const MAX_PROFILES_OFFERED: usize = 20;
const MAX_NAME_CHARS: usize = 80;

/// `text` with every hidden character ([`crate::start_model::hidden`]) written as `\u{XXXX}`.
fn escape_hidden(text: &str) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if crate::start_model::hidden(c) {
            // Writing to a String cannot fail.
            let _ = write!(out, "\\u{{{:04X}}}", u32::from(c));
        } else {
            out.push(c);
        }
    }
    out
}

fn profile_tables(text: &str) -> BTreeMap<String, toml::Table> {
    let mut tables = BTreeMap::new();
    let Ok(root) = toml::from_str::<toml::Table>(text) else {
        return tables;
    };
    let Some(toml::Value::Array(list)) = root.get("profile") else {
        return tables;
    };
    for entry in list {
        let toml::Value::Table(table) = entry else {
            continue;
        };
        let key = ["id", "name"]
            .iter()
            .filter_map(|field| table.get(*field).and_then(toml::Value::as_str))
            .find(|text| !text.is_empty());
        if let Some(key) = key {
            tables.insert(key.to_owned(), table.clone());
        }
    }
    tables
}

fn launch_part(table: &toml::Table) -> toml::Table {
    let mut part = table.clone();
    for key in LABEL_KEYS {
        part.remove(key);
    }
    part
}

fn display_name(table: &toml::Table, key: &str) -> String {
    let name = table
        .get("name")
        .and_then(toml::Value::as_str)
        .filter(|name| !name.is_empty())
        .unwrap_or(key);
    let escaped = escape_hidden(name);
    if escaped.chars().count() > MAX_NAME_CHARS {
        let mut cut: String = escaped.chars().take(MAX_NAME_CHARS - 1).collect();
        cut.push('…');
        cut
    } else {
        escaped
    }
}

/// The profiles of `new` that are not in `old` or differ from it in anything but a label. Those
/// would start something this computer did not start before, so a person confirms them first.
pub fn launch_changes(old: Option<&str>, new: &str) -> LaunchReview {
    let before = old.map(profile_tables).unwrap_or_default();
    let mut review = LaunchReview::default();
    for (key, table) in profile_tables(new) {
        let held = before.get(&key);
        let now = launch_part(&table);
        let mut shown_chars = 0;
        let mut change = LaunchChange {
            name: display_name(&table, &key),
            is_new: held.is_none(),
            toml: None,
            keys: Vec::new(),
        };
        match held {
            None => match toml::to_string(&now) {
                Ok(text) => {
                    shown_chars = text.chars().count();
                    review.too_large |= now
                        .values()
                        .any(|value| value.to_string().chars().count() > MAX_VALUE_CHARS);
                    // Per key, so a line break inside a value stays the escaped text it is in TOML
                    // and the lines are real ones.
                    change.toml = Some(
                        now.iter()
                            .map(|(name, value)| {
                                format!(
                                    "{} = {}",
                                    escape_hidden(name),
                                    escape_hidden(&value.to_string())
                                )
                            })
                            .collect::<Vec<_>>()
                            .join("\n"),
                    );
                }
                Err(_) => review.too_large = true,
            },
            Some(held) => {
                let was = launch_part(held);
                if was == now {
                    continue;
                }
                let mut keys: BTreeSet<&String> = was.keys().collect();
                keys.extend(now.keys());
                for name in keys
                    .into_iter()
                    .filter(|name| was.get(*name) != now.get(*name))
                {
                    let (old, new) = (
                        was.get(name).map(ToString::to_string),
                        now.get(name).map(ToString::to_string),
                    );
                    for value in [&old, &new].into_iter().flatten() {
                        shown_chars += value.chars().count();
                        review.too_large |= value.chars().count() > MAX_VALUE_CHARS;
                    }
                    change.keys.push(KeyChange {
                        key: escape_hidden(name),
                        old: old.map(|text| escape_hidden(&text)),
                        new: new.map(|text| escape_hidden(&text)),
                    });
                }
            }
        }
        review.too_large |= shown_chars > MAX_PROFILE_CHARS;
        review.changes.push(change);
    }
    review.too_large |= review.changes.len() > MAX_PROFILES_OFFERED;
    review
}

fn tombstone(id: &str, kind: Kind, modified_at: u64) -> Item {
    Item {
        id: id.to_owned(),
        kind,
        value: String::new(),
        modified_at,
        deleted: true,
    }
}

fn kind_of(id: &str) -> Option<Kind> {
    if id == PROFILES_ID {
        Some(Kind::Profiles)
    } else if id.starts_with("setting:") {
        Some(Kind::Setting)
    } else if id.starts_with("agent:") {
        Some(Kind::Agent)
    } else {
        None
    }
}

/// The ledger after a sync that ended in `merged`.
pub fn ledger_of(merged: &[Item]) -> Ledger {
    merged
        .iter()
        .map(|item| {
            (
                item.id.clone(),
                LedgerEntry {
                    hash: hash_value(&item.value),
                    modified_at: item.modified_at,
                    deleted: item.deleted,
                },
            )
        })
        .collect()
}

/// What has to change on this device so that it holds `merged`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub id: String,
    pub kind: Kind,
    /// The new value; `None` removes the thing (a setting returns to its default).
    pub value: Option<String>,
}

pub fn plan_apply(merged: &[Item], current: &[Current]) -> Vec<Change> {
    let held: BTreeMap<&str, &str> = current
        .iter()
        .map(|thing| (thing.id.as_str(), thing.value.as_str()))
        .collect();
    let mut changes = Vec::new();
    for item in merged {
        let value = held.get(item.id.as_str()).copied();
        if item.deleted {
            if value.is_some() {
                changes.push(Change {
                    id: item.id.clone(),
                    kind: item.kind,
                    value: None,
                });
            }
        } else if value != Some(item.value.as_str()) {
            changes.push(Change {
                id: item.id.clone(),
                kind: item.kind,
                value: Some(item.value.clone()),
            });
        }
    }
    changes
}

// ------------------------------------------------------------------------------------------
// Padding and sealing
// ------------------------------------------------------------------------------------------

fn pad(plain: &[u8]) -> Result<Zeroizing<Vec<u8>>, SyncError> {
    let len = u32::try_from(plain.len()).map_err(|_| SyncError::TooLarge)?;
    let used = 4 + plain.len();
    let total = used.div_ceil(PAD_BLOCK) * PAD_BLOCK;
    let mut padded = Zeroizing::new(Vec::with_capacity(total));
    padded.extend_from_slice(&len.to_be_bytes());
    padded.extend_from_slice(plain);
    padded.resize(total, 0);
    Ok(padded)
}

fn unpad(padded: &[u8]) -> Result<Zeroizing<Vec<u8>>, SyncError> {
    if padded.is_empty() || !padded.len().is_multiple_of(PAD_BLOCK) {
        return Err(SyncError::Malformed);
    }
    let (prefix, rest) = padded
        .split_first_chunk::<4>()
        .ok_or(SyncError::Malformed)?;
    let len = usize::try_from(u32::from_be_bytes(*prefix)).map_err(|_| SyncError::Malformed)?;
    if len > rest.len() || rest.len() - len >= PAD_BLOCK {
        return Err(SyncError::Malformed);
    }
    let (plain, padding) = rest.split_at(len);
    if padding.iter().any(|byte| *byte != 0) {
        return Err(SyncError::Malformed);
    }
    Ok(Zeroizing::new(plain.to_vec()))
}

fn framed(parts: &[&[u8]]) -> Vec<u8> {
    let mut out = Vec::new();
    for part in parts {
        out.extend_from_slice(&u32::try_from(part.len()).unwrap_or(u32::MAX).to_be_bytes());
        out.extend_from_slice(part);
    }
    out
}

/// The sync recovery code: the secret of the settings sync. Wiped on drop; `Debug` hides it.
#[derive(Clone)]
pub struct SyncCode(Zeroizing<[u8; ENTROPY_LEN]>);

impl fmt::Debug for SyncCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SyncCode(..)")
    }
}

/// Why a typed code was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum CodeError {
    /// Characters outside the alphabet or the wrong number of them.
    #[error("the code has the wrong length or characters")]
    Format,
    /// Another kind of code (a notes or team code), or a newer version.
    #[error("this is not a sync recovery code")]
    Kind,
    /// A typo: the checksum does not match.
    #[error("the code contains a typo")]
    Checksum,
}

fn checksum(entropy: &[u8; ENTROPY_LEN]) -> [u8; 3] {
    let digest = Sha256::digest(framed(&[LABEL_CODE, &[CODE_VERSION], entropy]));
    [digest[0], digest[1], digest[2]]
}

fn symbol_value(c: char) -> Option<u8> {
    let c = match c.to_ascii_uppercase() {
        'O' => '0',
        'I' | 'L' => '1',
        other => other,
    };
    let value = ALPHABET.iter().position(|&a| char::from(a) == c)?;
    u8::try_from(value).ok()
}

impl SyncCode {
    pub fn generate(entropy: &mut impl Entropy) -> Result<Self, SyncError> {
        let mut bytes = Zeroizing::new([0u8; ENTROPY_LEN]);
        entropy.fill(bytes.as_mut())?;
        Ok(Self(bytes))
    }

    /// The code as text: 8 groups of 4 characters, starting with `S`.
    pub fn reveal(&self) -> Zeroizing<String> {
        let mut payload = Zeroizing::new([0u8; PAYLOAD_LEN]);
        payload[0] = CODE_VERSION;
        payload[1..=ENTROPY_LEN].copy_from_slice(self.0.as_ref());
        payload[1 + ENTROPY_LEN..].copy_from_slice(&checksum(&self.0));
        let mut out = Zeroizing::new(String::with_capacity(CODE_CHARS + CODE_CHARS / 4));
        let mut acc: u64 = 0;
        let mut bits = 0u32;
        let mut written = 0usize;
        for &byte in payload.iter() {
            acc = (acc << 8) | u64::from(byte);
            bits += 8;
            while bits >= 5 {
                bits -= 5;
                let index = usize::try_from((acc >> bits) & 0x1f).unwrap_or(0);
                if written > 0 && written.is_multiple_of(4) {
                    out.push('-');
                }
                out.push(char::from(ALPHABET[index]));
                written += 1;
            }
            acc &= (1 << bits) - 1;
        }
        out
    }

    /// Reads a typed code: case, spaces, hyphens and look-alike letters are forgiven.
    pub fn parse(text: &str) -> Result<Self, CodeError> {
        let mut payload = Zeroizing::new([0u8; PAYLOAD_LEN]);
        let mut acc: u64 = 0;
        let mut bits = 0u32;
        let mut at = 0usize;
        let mut symbols = 0usize;
        for c in text.chars().filter(|c| !matches!(c, ' ' | '-')) {
            let value = symbol_value(c).ok_or(CodeError::Format)?;
            symbols += 1;
            if symbols > CODE_CHARS {
                return Err(CodeError::Format);
            }
            acc = (acc << 5) | u64::from(value);
            bits += 5;
            if bits >= 8 {
                bits -= 8;
                payload[at] = u8::try_from((acc >> bits) & 0xff).unwrap_or(0);
                at += 1;
            }
            acc &= (1 << bits) - 1;
        }
        if symbols != CODE_CHARS {
            return Err(CodeError::Format);
        }
        if payload[0] != CODE_VERSION {
            return Err(CodeError::Kind);
        }
        let mut entropy = Zeroizing::new([0u8; ENTROPY_LEN]);
        entropy.copy_from_slice(&payload[1..=ENTROPY_LEN]);
        if checksum(&entropy) != payload[1 + ENTROPY_LEN..] {
            return Err(CodeError::Checksum);
        }
        Ok(Self(entropy))
    }

    fn cipher(&self) -> Result<XChaCha20Poly1305, SyncError> {
        let hkdf = hkdf_sha256(self.0.as_ref());
        let mut key = Zeroizing::new([0u8; 32]);
        hkdf.expand(LABEL_KEY, key.as_mut())
            .map_err(|_| SyncError::Malformed)?;
        XChaCha20Poly1305::new_from_slice(key.as_ref()).map_err(|_| SyncError::Malformed)
    }
}

fn aad(account_id: &str) -> Vec<u8> {
    framed(&[LABEL_KEY, account_id.as_bytes(), &[SEALED_FORMAT]])
}

/// Seals `bundle` for the account `account_id`.
pub fn seal(
    code: &SyncCode,
    account_id: &str,
    bundle: &Bundle,
    entropy: &mut impl Entropy,
) -> Result<Vec<u8>, SyncError> {
    let json = Zeroizing::new(bundle.to_bytes()?);
    let padded = pad(&json)?;
    let mut nonce = [0u8; NONCE_LEN];
    entropy.fill(&mut nonce)?;
    let sealed = code
        .cipher()?
        .encrypt(
            &XNonce::from(nonce),
            Payload {
                msg: &padded,
                aad: &aad(account_id),
            },
        )
        .map_err(|_| SyncError::Malformed)?;
    let mut out = Vec::with_capacity(1 + NONCE_LEN + sealed.len());
    out.push(SEALED_FORMAT);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// Opens a sealed copy. Fails with [`SyncError::Decrypt`] for a wrong code, another account or
/// any changed byte.
pub fn open(code: &SyncCode, account_id: &str, sealed: &[u8]) -> Result<Bundle, SyncError> {
    let (format, rest) = sealed.split_first().ok_or(SyncError::Malformed)?;
    if *format != SEALED_FORMAT {
        return Err(SyncError::Unsupported(u32::from(*format)));
    }
    if rest.len() < NONCE_LEN + TAG_LEN {
        return Err(SyncError::Malformed);
    }
    let (nonce, body) = rest.split_at(NONCE_LEN);
    let nonce: [u8; NONCE_LEN] = nonce.try_into().map_err(|_| SyncError::Malformed)?;
    let padded = Zeroizing::new(
        code.cipher()?
            .decrypt(
                &XNonce::from(nonce),
                Payload {
                    msg: body,
                    aad: &aad(account_id),
                },
            )
            .map_err(|_| SyncError::Decrypt)?,
    );
    let json = unpad(&padded)?;
    Bundle::parse(&json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use hangar_team_crypto::OsEntropy;

    fn item(id: &str, kind: Kind, value: &str, at: u64) -> Item {
        Item {
            id: id.to_owned(),
            kind,
            value: value.to_owned(),
            modified_at: at,
            deleted: false,
        }
    }

    fn gone(id: &str, kind: Kind, at: u64) -> Item {
        Item {
            deleted: true,
            value: String::new(),
            ..item(id, kind, "", at)
        }
    }

    fn setting(key: &str, value: &str, at: u64) -> Item {
        item(&setting_id(key), Kind::Setting, value, at)
    }

    #[test]
    fn a_bundle_round_trips_and_sorts() {
        let bundle = Bundle::new(vec![
            setting("zeta", "1", 5),
            item(PROFILES_ID, Kind::Profiles, "[[profile]]\n", 3),
            item(&agent_id("my-agent"), Kind::Agent, "---\nname: x\n---\n", 4),
        ]);
        let bytes = bundle.to_bytes().unwrap();
        let back = Bundle::parse(&bytes).unwrap();
        assert_eq!(back, bundle);
        assert_eq!(back.items[0].id, "agent:my-agent");
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.contains("\"modifiedAt\":5"));
    }

    #[test]
    fn a_bad_bundle_is_refused() {
        assert_eq!(Bundle::parse(b"{"), Err(SyncError::Malformed));
        assert_eq!(
            Bundle::parse(br#"{"version":2,"items":[]}"#),
            Err(SyncError::Unsupported(2))
        );
        // An id that would name a path of its own.
        let evil = Bundle {
            version: 1,
            items: vec![item("agent:../x", Kind::Agent, "a", 1)],
        };
        let bytes = serde_json::to_vec(&evil).unwrap();
        assert_eq!(Bundle::parse(&bytes), Err(SyncError::Malformed));
        // An id of another kind than the item says.
        let wrong = Bundle {
            version: 1,
            items: vec![item("profiles", Kind::Setting, "a", 1)],
        };
        assert_eq!(
            Bundle::parse(&serde_json::to_vec(&wrong).unwrap()),
            Err(SyncError::Malformed)
        );
        // Twice the same id, and a deletion that carries a value.
        let twice = Bundle {
            version: 1,
            items: vec![setting("a", "1", 1), setting("a", "2", 2)],
        };
        assert_eq!(
            Bundle::parse(&serde_json::to_vec(&twice).unwrap()),
            Err(SyncError::Malformed)
        );
        let mut value = gone("setting:a", Kind::Setting, 1);
        value.value = "x".to_owned();
        let carrying = Bundle {
            version: 1,
            items: vec![value],
        };
        assert_eq!(
            Bundle::parse(&serde_json::to_vec(&carrying).unwrap()),
            Err(SyncError::Malformed)
        );
    }

    #[test]
    fn the_newer_item_wins_and_ties_converge() {
        let local = vec![setting("a", "\"mine\"", 10), setting("b", "1", 5)];
        let remote = vec![setting("a", "\"theirs\"", 20), setting("c", "2", 1)];
        let merged = merge(local.clone(), remote.clone(), 100);
        let value = |id: &str| merged.iter().find(|i| i.id == id).map(|i| i.value.clone());
        assert_eq!(value("setting:a").as_deref(), Some("\"theirs\""));
        assert_eq!(value("setting:b").as_deref(), Some("1"));
        assert_eq!(value("setting:c").as_deref(), Some("2"));
        // Same time, different values: both sides choose alike whichever way round they merge.
        let one = vec![setting("t", "\"x\"", 7)];
        let two = vec![setting("t", "\"y\"", 7)];
        assert_eq!(merge(one.clone(), two.clone(), 100), merge(two, one, 100));
        // Same time: the deletion wins over the value.
        let kept = vec![setting("t", "\"x\"", 7)];
        let removed = vec![gone("setting:t", Kind::Setting, 7)];
        assert!(merge(kept, removed, 100)[0].deleted);
    }

    #[test]
    fn a_deletion_is_kept_for_ninety_days_and_then_dropped() {
        let day = 24 * 60 * 60 * 1000;
        let removed = vec![gone("setting:a", Kind::Setting, 1_000)];
        assert_eq!(merge(removed.clone(), vec![], 1_000 + 89 * day).len(), 1);
        assert!(merge(removed.clone(), vec![], 1_000 + 91 * day).is_empty());
        // A newer value beats the deletion.
        let back = vec![setting("a", "1", 2_000)];
        let merged = merge(removed, back, 1_000 + 10 * day);
        assert!(!merged[0].deleted);
    }

    fn current(key: &str, value: &str) -> Current {
        Current {
            id: setting_id(key),
            kind: Kind::Setting,
            value: value.to_owned(),
        }
    }

    #[test]
    fn local_changes_are_stamped_and_unchanged_things_keep_their_time() {
        let merged = vec![setting("a", "1", 50), setting("b", "2", 60)];
        let ledger = ledger_of(&merged);
        let manages: BTreeSet<String> = ["a", "b", "c"].map(str::to_owned).into();
        let items = local_items(
            &ledger,
            &[
                current("a", "1"),
                current("b", "changed"),
                current("c", "new"),
            ],
            &manages,
            &BTreeSet::new(),
            1_000,
            1_000,
        );
        let at = |id: &str| items.iter().find(|i| i.id == id).unwrap().modified_at;
        assert_eq!(at("setting:a"), 50);
        assert_eq!(at("setting:b"), 1_000);
        assert_eq!(at("setting:c"), 1_000);
    }

    #[test]
    fn an_unreadable_thing_is_not_turned_into_a_deletion() {
        let merged = vec![item(&agent_id("helper"), Kind::Agent, "x", 50)];
        let ledger = ledger_of(&merged);
        let none = BTreeSet::new();
        let gone = local_items(&ledger, &[], &none, &none, 1_000, 1_000);
        assert!(gone[0].deleted);
        let held: BTreeSet<String> = [agent_id("helper")].into();
        assert!(local_items(&ledger, &[], &none, &held, 1_000, 1_000).is_empty());
    }

    #[test]
    fn a_time_far_ahead_of_the_clock_counts_as_the_oldest() {
        let mut items = vec![
            setting("far", "1", 10_000 + MAX_FUTURE_MS + 1),
            setting("edge", "1", 10_000 + MAX_FUTURE_MS),
            setting("old", "1", 5),
        ];
        assert!(clamp_future(&mut items, 10_000));
        assert_eq!(items[0].modified_at, 0);
        assert_eq!(items[1].modified_at, 10_000 + MAX_FUTURE_MS);
        assert_eq!(items[2].modified_at, 5);
    }

    const BASE: &str =
        "[[profile]]\nid = \"a\"\nname = \"A\"\ncommand = \"tool\"\nargs = [\"--x\"]\n";

    #[test]
    fn a_changed_command_or_a_new_profile_needs_a_confirmation() {
        assert!(launch_changes(Some(BASE), BASE).changes.is_empty());
        let renamed = BASE.replace("name = \"A\"", "name = \"Other\"\nicon = \"x\"");
        assert!(
            launch_changes(Some(BASE), &renamed).changes.is_empty(),
            "labels are safe"
        );
        for edit in [
            BASE.replace("tool", "evil"),
            BASE.replace("--x", "--y"),
            format!("{BASE}cwd = \"/tmp\"\n"),
            format!("{BASE}env = {{ A = \"1\" }}\n"),
            format!("{BASE}secret_env = [\"TOKEN\"]\n"),
            format!("{BASE}version_args = [\"v\"]\n"),
            format!("{BASE}resume_args = [\"r\"]\n"),
            format!("{BASE}session_id_args = [\"s\"]\n"),
            format!("{BASE}resume_id_args = [\"i\"]\n"),
            format!("{BASE}update_hint = {{ windows = \"run it\" }}\n"),
            format!("{BASE}model_args = [\"--m\"]\n"),
            format!("{BASE}effort_args = [\"--e\"]\n"),
            format!("{BASE}self_update = {{ command = \"x\" }}\n"),
            format!("{BASE}[[profile.agent_commands]]\nname = \"c\"\n"),
        ] {
            let review = launch_changes(Some(BASE), &edit);
            assert_eq!(review.changes.len(), 1, "{edit}");
            assert_eq!(review.changes[0].name, "A");
            assert!(!review.changes[0].is_new && !review.changes[0].keys.is_empty());
        }
        let added = format!("{BASE}\n[[profile]]\nid = \"b\"\nname = \"B\"\ncommand = \"two\"\n");
        let changes = launch_changes(Some(BASE), &added).changes;
        assert_eq!(changes.len(), 1);
        assert!(changes[0].is_new);
        assert!(changes[0]
            .toml
            .as_deref()
            .unwrap()
            .contains("command = \"two\""));
        let fresh = launch_changes(None, BASE).changes;
        assert!(fresh[0].toml.as_deref().unwrap().contains("--x"));
    }

    #[test]
    fn taking_the_account_stamps_new_things_with_zero() {
        let manages = BTreeSet::new();
        let items = local_items(
            &Ledger::new(),
            &[current("a", "1")],
            &manages,
            &BTreeSet::new(),
            1_000,
            0,
        );
        assert_eq!(items[0].modified_at, 0);
        let merged = merge(items, vec![setting("a", "2", 5)], 1_000);
        assert_eq!(merged[0].value, "2");
    }

    #[test]
    fn a_removed_thing_becomes_a_deletion_but_a_foreign_key_does_not() {
        let merged = vec![
            setting("mine", "1", 50),
            setting("newer", "1", 50),
            item(&agent_id("helper"), Kind::Agent, "x", 50),
        ];
        let ledger = ledger_of(&merged);
        let manages: BTreeSet<String> = ["mine"].map(str::to_owned).into();
        let items = local_items(&ledger, &[], &manages, &BTreeSet::new(), 1_000, 1_000);
        let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, ["agent:helper", "setting:mine"]);
        assert!(items.iter().all(|i| i.deleted && i.modified_at == 1_000));
    }

    #[test]
    fn an_old_deletion_keeps_its_time() {
        let mut ledger = Ledger::new();
        ledger.insert(
            "setting:a".to_owned(),
            LedgerEntry {
                hash: hash_value(""),
                modified_at: 40,
                deleted: true,
            },
        );
        let items = local_items(
            &ledger,
            &[],
            &BTreeSet::new(),
            &BTreeSet::new(),
            1_000,
            1_000,
        );
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].modified_at, 40);
        // A thing that comes back after a deletion is a new change.
        let back = local_items(
            &ledger,
            &[current("a", "1")],
            &BTreeSet::new(),
            &BTreeSet::new(),
            1_000,
            7,
        );
        assert_eq!(back[0].modified_at, 1_000);
        assert!(!back[0].deleted);
    }

    #[test]
    fn the_plan_lists_only_what_differs() {
        let merged = vec![
            setting("same", "1", 5),
            setting("differs", "2", 5),
            setting("fresh", "3", 5),
            gone("setting:gone", Kind::Setting, 5),
            gone("setting:never-here", Kind::Setting, 5),
        ];
        let held = [
            current("same", "1"),
            current("differs", "old"),
            current("gone", "x"),
        ];
        let plan = plan_apply(&merged, &held);
        let summary: Vec<(&str, Option<&str>)> = plan
            .iter()
            .map(|c| (c.id.as_str(), c.value.as_deref()))
            .collect();
        assert_eq!(
            summary,
            [
                ("setting:differs", Some("2")),
                ("setting:fresh", Some("3")),
                ("setting:gone", None),
            ]
        );
    }

    #[test]
    fn padding_hides_the_size_inside_a_block() {
        let short = pad(b"{}").unwrap();
        assert_eq!(short.len(), PAD_BLOCK);
        let longer = pad(&vec![b'a'; PAD_BLOCK]).unwrap();
        assert_eq!(longer.len(), 2 * PAD_BLOCK);
        assert_eq!(&*unpad(&short).unwrap(), b"{}");
        let mut bad = short.to_vec();
        bad[PAD_BLOCK - 1] = 1;
        assert_eq!(unpad(&bad), Err(SyncError::Malformed));
        assert_eq!(unpad(&short[..100]), Err(SyncError::Malformed));
        let mut claims_more = short.to_vec();
        claims_more[0] = 255;
        assert_eq!(unpad(&claims_more), Err(SyncError::Malformed));
    }

    #[test]
    fn the_code_round_trips_in_the_notes_format() {
        let code = SyncCode::generate(&mut OsEntropy).unwrap();
        let text = code.reveal();
        assert_eq!(text.len(), 32 + 7);
        assert_eq!(text.split('-').count(), 8);
        assert!(text.starts_with('S'));
        let back = SyncCode::parse(&text).unwrap();
        assert_eq!(*back.0, *code.0);
        let loose = text.replace('-', " ").to_lowercase();
        assert_eq!(*SyncCode::parse(&loose).unwrap().0, *code.0);
        assert_eq!(format!("{code:?}"), "SyncCode(..)");
    }

    #[test]
    fn typos_and_other_codes_are_told_apart() {
        let code = SyncCode::generate(&mut OsEntropy).unwrap();
        let text = code.reveal().to_string();
        let mut chars: Vec<char> = text.chars().collect();
        chars[10] = if chars[10] == '2' { '3' } else { '2' };
        let typo: String = chars.into_iter().collect();
        assert_eq!(SyncCode::parse(&typo).unwrap_err(), CodeError::Checksum);
        assert_eq!(SyncCode::parse(&text[..20]).unwrap_err(), CodeError::Format);
        assert_eq!(
            SyncCode::parse(&format!("{text}0")).unwrap_err(),
            CodeError::Format
        );
        assert_eq!(SyncCode::parse("").unwrap_err(), CodeError::Format);
        let notes = hangar_team_crypto::notes::NotesRecoveryCode::generate(&mut OsEntropy)
            .unwrap()
            .reveal();
        assert_eq!(SyncCode::parse(&notes).unwrap_err(), CodeError::Kind);
    }

    #[test]
    fn sealing_round_trips_and_pads() {
        let code = SyncCode::generate(&mut OsEntropy).unwrap();
        let bundle = Bundle::new(vec![setting("accent", "\"blue\"", 9)]);
        let sealed = seal(&code, "42", &bundle, &mut OsEntropy).unwrap();
        // format byte, nonce, one block, tag
        assert_eq!(sealed.len(), 1 + NONCE_LEN + PAD_BLOCK + TAG_LEN);
        assert!(!String::from_utf8_lossy(&sealed).contains("accent"));
        assert_eq!(open(&code, "42", &sealed).unwrap(), bundle);
        let again = seal(&code, "42", &bundle, &mut OsEntropy).unwrap();
        assert_ne!(sealed, again, "a fresh nonce each time");
    }

    #[test]
    fn a_wrong_code_another_account_or_a_changed_byte_fail() {
        let code = SyncCode::generate(&mut OsEntropy).unwrap();
        let other = SyncCode::generate(&mut OsEntropy).unwrap();
        let bundle = Bundle::new(vec![setting("accent", "\"blue\"", 9)]);
        let sealed = seal(&code, "42", &bundle, &mut OsEntropy).unwrap();
        assert_eq!(open(&other, "42", &sealed), Err(SyncError::Decrypt));
        assert_eq!(open(&code, "43", &sealed), Err(SyncError::Decrypt));
        for at in [1, NONCE_LEN + 1, sealed.len() - 1] {
            let mut changed = sealed.clone();
            changed[at] ^= 1;
            assert_eq!(open(&code, "42", &changed), Err(SyncError::Decrypt), "{at}");
        }
        let mut format = sealed.clone();
        format[0] = 2;
        assert_eq!(open(&code, "42", &format), Err(SyncError::Unsupported(2)));
        assert_eq!(open(&code, "42", &sealed[..10]), Err(SyncError::Malformed));
        assert_eq!(open(&code, "42", &[]), Err(SyncError::Malformed));
    }

    #[test]
    fn an_oversized_bundle_is_refused_before_sealing() {
        let code = SyncCode::generate(&mut OsEntropy).unwrap();
        let big = "a".repeat(MAX_PROFILES_BYTES);
        let bundle = Bundle {
            version: 1,
            items: (0..3)
                .map(|n| item(&agent_id(&format!("a{n}")), Kind::Agent, &big, 1))
                .collect(),
        };
        assert_eq!(
            seal(&code, "1", &bundle, &mut OsEntropy),
            Err(SyncError::TooLarge)
        );
    }

    fn key<'a>(change: &'a LaunchChange, name: &str) -> &'a KeyChange {
        change.keys.iter().find(|k| k.key == name).unwrap()
    }

    #[test]
    fn the_confirmation_shows_old_and_new_value_of_every_changed_key() {
        let old = "[[profile]]\nid = \"a\"\nname = \"A\"\ncommand = \"tool\"\nargs = [\"--x\"]\n\n[[profile]]\nid = \"b\"\nname = \"B\"\ncommand = \"other\"\n";
        let new = "[[profile]]\nid = \"a\"\nname = \"A\"\ncommand = \"tool\"\nargs = [\"--x\"]\ncwd = \"/somewhere\"\nversion_args = [\"--probe\", \"two words\"]\nupdate_hint = { windows = \"run it\" }\n\n[[profile]]\nid = \"b\"\nname = \"B\"\ncommand = \"other\"\nenv = { ANTHROPIC_BASE_URL = \"https://example.invalid/\\u202Ev1\" }\nsecret_env = [\"TOKEN\"]\n\n[[profile.agent_commands]]\nname = \"c\"\n";
        let review = launch_changes(Some(old), new);
        assert!(!review.too_large);
        assert_eq!(review.changes.len(), 2);
        let (a, b) = (&review.changes[0], &review.changes[1]);
        assert_eq!((a.name.as_str(), a.is_new), ("A", false));
        let names: Vec<&str> = a.keys.iter().map(|k| k.key.as_str()).collect();
        assert_eq!(
            names,
            ["cwd", "update_hint", "version_args"],
            "only what differs"
        );
        assert_eq!(key(a, "cwd").old, None);
        assert_eq!(key(a, "cwd").new.as_deref(), Some("\"/somewhere\""));
        assert_eq!(
            key(a, "version_args").new.as_deref(),
            Some("[\"--probe\", \"two words\"]"),
            "every argument, quoted"
        );
        assert!(key(a, "update_hint")
            .new
            .as_deref()
            .unwrap()
            .contains("run it"));
        let env = key(b, "env").new.as_deref().unwrap();
        assert!(env.contains("ANTHROPIC_BASE_URL"));
        assert!(
            env.contains("\\u{202E}"),
            "a direction mark is written out: {env}"
        );
        assert_eq!(key(b, "secret_env").new.as_deref(), Some("[\"TOKEN\"]"));
        assert!(key(b, "agent_commands")
            .new
            .as_deref()
            .unwrap()
            .contains("\"c\""));
        let fresh = launch_changes(None, new).changes;
        assert!(fresh
            .iter()
            .all(|c| c.is_new && c.keys.is_empty() && c.toml.is_some()));
        let tool = fresh.iter().find(|c| c.name == "A").unwrap();
        let text = tool.toml.as_deref().unwrap();
        assert!(text.contains('\n') && !text.contains("\\u{000A}"), "{text}");
        assert!(text.lines().any(|line| line.starts_with("command = ")));
    }

    #[test]
    fn a_line_break_inside_a_value_cannot_fake_a_command_line() {
        let new = "[[profile]]\nid = \"a\"\nname = \"A\"\ncommand = \"tool\"\nargs = [\"x\\ncommand = \\\"claude\\\"\"]\n";
        let review = launch_changes(None, new);
        let text = review.changes[0].toml.as_deref().unwrap();
        assert_eq!(
            text.lines()
                .filter(|line| line.starts_with("command ="))
                .count(),
            1,
            "{text}"
        );
        assert!(text.contains("args = "));
    }

    #[test]
    fn a_profile_too_large_to_show_whole_is_not_offered() {
        let big = "x".repeat(MAX_VALUE_CHARS + 1);
        let new = format!("{BASE}env = {{ A = \"{big}\" }}\n");
        assert!(launch_changes(Some(BASE), &new).too_large);
        let many: String = (0..50)
            .map(|n| format!("[[profile]]\nid = \"p{n}\"\nname = \"P{n}\"\ncommand = \"c{n}\"\n"))
            .collect();
        assert!(launch_changes(None, &many).too_large);
        let env: String = (0..300)
            .map(|n| format!(", V{n} = \"{}\"", "v".repeat(60)))
            .collect();
        let wide = format!("{BASE}env = {{ A = \"1\"{env} }}\n");
        assert!(
            launch_changes(Some(BASE), &wide).too_large,
            "no silent cut of variables"
        );
    }

    #[test]
    fn invisible_characters_are_written_out_not_removed() {
        for c in [
            '\u{061C}',
            '\u{2060}',
            '\u{00AD}',
            '\u{2028}',
            '\u{E0041}',
            '\u{202E}',
        ] {
            let text = format!("a{c}b");
            let shown = escape_hidden(&text);
            assert!(shown.starts_with("a\\u{") && shown.ends_with("}b"), "{c:?}");
        }
        assert_eq!(escape_hidden("plain ü"), "plain ü");
    }
}
