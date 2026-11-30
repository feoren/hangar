//! Which note files this computer knew while their key was still the team's newest (ADR 0006,
//! "Old keys after a removal").
//!
//! After a removal the team gets a new notes key, and Hangar re-encrypts the notes under it. A
//! removed member still holds the old keys, though, and may still be able to push to the
//! repository: re-encrypting whatever lies in the folder would turn a note planted with an old
//! key into one that looks like any other. So only files whose exact bytes this computer saw
//! earlier are re-encrypted: files it wrote itself, files of a solo vault (only its owner holds
//! that key), and files under the newest key that a scan met while the team's verified log knew
//! of no removal past that key. Everything else under an old key stays as it is and is marked.
//!
//! The record lives in the app data folder beside the vault's local trash
//! (`notes/shared/<vault id>/seen`). Format 2 (ADR 0036, "The seen ledger fills") keeps **the
//! last digest per note id**: one line `<note id> <SHA-256 of the whole file>` per note, a newer
//! digest of a note replacing its older one, oldest first. So autosaves of one note can never push
//! out what other notes earned, and an older version of a note brought back by a checkout counts
//! as unknown (stricter, never weaker). Entries of format 1 carry no id: they are read as an
//! id-less tail (written back as bare digests before the id lines) and leave first, oldest first.
//! Both kinds together are at most [`MAX_ENTRIES`]. The file holds no plaintext, no key and no
//! title; the note id is no secret (it is the file name). Losing it costs only re-encryptions:
//! the notes it would have covered stay readable and marked. A Hangar that knows only format 1
//! reads a format 2 file as empty and writes format 1 over it: no note becomes known that was not.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};

use hangar_team_crypto::notes::{self as crypto, VaultId};
use sha2::{Digest as _, Sha256};

use crate::persist::{create_private_dir, read_regular_capped, write_atomic};

pub(super) type Digest = [u8; 32];

const FILE_NAME: &str = "seen";
const HEADER: &str = "hangar-seen 2";
/// The format before ADR 0036: one bare digest per line, read as the id-less tail.
const OLD_HEADER: &str = "hangar-seen 1";
/// Enough for every note of a full vault several times over (ids of deleted notes, format 1).
pub(super) const MAX_ENTRIES: usize = 4 * super::MAX_NOTES;
/// A line of format 2: a note id (36), a space, 64 hex digits and a line feed.
const LINE_BYTES: usize = 36 + 1 + 64 + 1;
/// Every entry at its longest, plus the header.
const MAX_FILE_BYTES: usize = MAX_ENTRIES * LINE_BYTES + 64;

pub(super) fn digest(bytes: &[u8]) -> Digest {
    Sha256::digest(bytes).into()
}

fn to_hex(digest: &Digest) -> String {
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn from_hex(text: &str) -> Option<Digest> {
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; 32];
    for (index, slot) in out.iter_mut().enumerate() {
        *slot = u8::from_str_radix(text.get(index * 2..index * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

#[derive(Default)]
struct Entries {
    /// Per note id its last digest and when it was learned (`next` at that time).
    notes: HashMap<String, (u64, Digest)>,
    /// Digests of format 1 without an id, oldest first.
    tail: VecDeque<Digest>,
    /// How many entries of either kind hold a digest, for [`Entries::contains`].
    counts: HashMap<Digest, usize>,
    /// The order number the next learned note gets.
    next: u64,
}

impl Entries {
    fn parse(text: &str) -> Self {
        let mut entries = Self::default();
        let mut lines = text.lines();
        let format = lines.next();
        if format != Some(HEADER) && format != Some(OLD_HEADER) {
            return entries;
        }
        for line in lines {
            match line.split_once(' ') {
                Some((id, digest)) if format == Some(HEADER) && crypto::is_note_id(id) => {
                    if let Some(digest) = from_hex(digest) {
                        entries.learn(id, digest);
                    }
                }
                Some(_) => {}
                None => {
                    if let Some(digest) = from_hex(line) {
                        entries.push_tail(digest);
                    }
                }
            }
        }
        entries
    }

    fn contains(&self, digest: &Digest) -> bool {
        self.counts.contains_key(digest)
    }

    fn len(&self) -> usize {
        self.notes.len() + self.tail.len()
    }

    fn count(&mut self, digest: Digest) {
        *self.counts.entry(digest).or_default() += 1;
    }

    fn uncount(&mut self, digest: &Digest) {
        if let Some(count) = self.counts.get_mut(digest) {
            *count -= 1;
            if *count == 0 {
                self.counts.remove(digest);
            }
        }
    }

    /// Format 1 held each digest once; a repeated one would only count twice.
    fn push_tail(&mut self, digest: Digest) {
        self.tail.push_back(digest);
        self.count(digest);
        self.trim();
    }

    /// The last digest of note `id`; `true` when that changed the record.
    fn learn(&mut self, id: &str, digest: Digest) -> bool {
        let order = self.next;
        self.next += 1;
        match self.notes.insert(id.to_owned(), (order, digest)) {
            Some((_, old)) if old == digest => {
                // The same file again: only its place in the order moves.
                return false;
            }
            Some((_, old)) => self.uncount(&old),
            None => {}
        }
        self.count(digest);
        self.trim();
        true
    }

    /// Above [`MAX_ENTRIES`] the id-less tail leaves first, oldest first, then the notes learned
    /// longest ago.
    fn trim(&mut self) {
        while self.len() > MAX_ENTRIES {
            if let Some(oldest) = self.tail.pop_front() {
                self.uncount(&oldest);
                continue;
            }
            let Some(oldest) = self
                .notes
                .iter()
                .min_by_key(|(_, (order, _))| *order)
                .map(|(id, _)| id.clone())
            else {
                return;
            };
            if let Some((_, digest)) = self.notes.remove(&oldest) {
                self.uncount(&digest);
            }
        }
    }

    fn text(&self) -> String {
        let mut out = String::with_capacity(HEADER.len() + 1 + self.len() * LINE_BYTES);
        out.push_str(HEADER);
        out.push('\n');
        for digest in &self.tail {
            out.push_str(&to_hex(digest));
            out.push('\n');
        }
        let mut notes: Vec<(&String, &(u64, Digest))> = self.notes.iter().collect();
        notes.sort_by_key(|(_, (order, _))| *order);
        for (id, (_, digest)) in notes {
            out.push_str(id);
            out.push(' ');
            out.push_str(&to_hex(digest));
            out.push('\n');
        }
        out
    }
}

/// The record of every vault this run touched, loaded on first use.
pub(super) struct Seen {
    root: PathBuf,
    vaults: HashMap<VaultId, Entries>,
}

impl Seen {
    /// `root` is the folder of the vaults' local trash (`notes/shared` in the app data).
    pub(super) fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            vaults: HashMap::new(),
        }
    }

    fn path(&self, vault: &VaultId) -> PathBuf {
        self.root.join(vault.to_hex()).join(FILE_NAME)
    }

    fn entries(&mut self, vault: &VaultId) -> &mut Entries {
        let path = self.path(vault);
        self.vaults.entry(*vault).or_insert_with(|| {
            match read_regular_capped(&path, MAX_FILE_BYTES) {
                Ok(Some(bytes)) => Entries::parse(&String::from_utf8_lossy(&bytes)),
                Ok(None) => {
                    eprintln!(
                        "hangar: the record of seen shared notes is too large; starting anew"
                    );
                    Entries::default()
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Entries::default(),
                Err(error) => {
                    eprintln!("hangar: the record of seen shared notes was not read: {error}");
                    Entries::default()
                }
            }
        })
    }

    pub(super) fn contains(&mut self, vault: &VaultId, digest: &Digest) -> bool {
        self.entries(vault).contains(digest)
    }

    /// The file of note `id` with `digest` is known: it replaces the note's older entry.
    pub(super) fn add_note(&mut self, vault: &VaultId, id: &str, digest: Digest) {
        self.add_notes(vault, [(id.to_owned(), digest)]);
    }

    /// [`Self::add_note`] for several notes; writes the record when one of them changed it. A
    /// failed write is logged: the digests stay known for this run, and the next run re-encrypts
    /// less, never more.
    pub(super) fn add_notes(
        &mut self,
        vault: &VaultId,
        notes: impl IntoIterator<Item = (String, Digest)>,
    ) {
        let entries = self.entries(vault);
        let mut changed = false;
        for (id, digest) in notes {
            changed |= entries.learn(&id, digest);
        }
        if !changed {
            return;
        }
        let text = entries.text();
        let path = self.path(vault);
        let written = path
            .parent()
            .map_or(Ok(()), create_private_dir)
            .and_then(|()| write_atomic(&path, text.as_bytes()));
        if let Err(error) = written {
            eprintln!("hangar: the record of seen shared notes was not written: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn note_id(index: usize) -> String {
        format!("00000000-0000-4000-8000-{index:012x}")
    }

    #[test]
    fn the_record_round_trips_with_one_entry_per_note() {
        let dir = TempDir::new("shared-notes-seen");
        let vault = VaultId::from_hex("00112233445566778899aabbccddeeff").unwrap();
        let mut seen = Seen::new(dir.path());
        let (first, second) = (digest(b"one"), digest(b"two"));
        seen.add_notes(&vault, [(note_id(1), first), (note_id(2), second)]);
        let mut again = Seen::new(dir.path());
        assert!(again.contains(&vault, &first));
        assert!(again.contains(&vault, &second));
        assert!(!again.contains(&vault, &digest(b"three")));
        // A newer file of note 1 replaces its older one: a checkout of the old one is unknown.
        again.add_note(&vault, &note_id(1), digest(b"one, edited"));
        let mut third = Seen::new(dir.path());
        assert!(!third.contains(&vault, &first));
        assert!(third.contains(&vault, &digest(b"one, edited")));
        let text =
            std::fs::read_to_string(dir.path().join(vault.to_hex()).join(FILE_NAME)).unwrap();
        assert!(text.starts_with("hangar-seen 2\n"), "{text}");
        assert_eq!(text.lines().count(), 3);
        assert!(text
            .lines()
            .skip(1)
            .all(|line| line.len() == LINE_BYTES - 1));
    }

    /// Saving one note over and over never pushes out what other notes earned.
    #[test]
    fn autosaves_of_one_note_keep_the_entries_of_the_others() {
        let mut entries = Entries::default();
        let other = digest(b"other note");
        entries.learn(&note_id(1), other);
        for index in 0..MAX_ENTRIES + 10 {
            entries.learn(&note_id(2), digest(&index.to_be_bytes()));
        }
        assert_eq!(entries.len(), 2);
        assert!(entries.contains(&other));
        assert_eq!(entries.counts.len(), 2);
    }

    /// Format 1 is read as an id-less tail, which leaves first once the record is full; the
    /// size bound counts both kinds.
    #[test]
    fn format_1_is_kept_as_a_tail_that_leaves_first() {
        let old: Vec<Digest> = (0..3usize).map(|i| digest(&i.to_be_bytes())).collect();
        let text = format!(
            "{OLD_HEADER}\n{}\n",
            old.iter().map(to_hex).collect::<Vec<_>>().join("\n")
        );
        let mut entries = Entries::parse(&text);
        assert_eq!(entries.tail.len(), 3);
        assert!(old.iter().all(|d| entries.contains(d)));
        // Written back as format 2 with the tail first; read again the same.
        let written = entries.text();
        assert!(written.starts_with("hangar-seen 2\n"));
        let parsed = Entries::parse(&written);
        assert_eq!(parsed.tail, entries.tail);
        // A full record: the oldest tail entry goes before any note.
        for index in 0..MAX_ENTRIES - 3 {
            entries.learn(&note_id(index), digest(&(index + 100).to_be_bytes()));
        }
        assert_eq!(entries.len(), MAX_ENTRIES);
        entries.learn(&note_id(MAX_ENTRIES), digest(b"one more"));
        assert_eq!(entries.len(), MAX_ENTRIES);
        assert!(!entries.contains(&old[0]));
        assert!(entries.contains(&old[1]));
        assert!(entries.contains(&digest(&100usize.to_be_bytes())));
        // The file of a full record fits its bound.
        assert!(entries.text().len() <= MAX_FILE_BYTES);
    }

    #[test]
    fn a_damaged_or_foreign_record_counts_as_empty() {
        assert_eq!(Entries::parse("hangar-seen 3\n").len(), 0);
        assert_eq!(Entries::parse(&format!("{HEADER}\nxyz\n")).len(), 0);
        // Format 1 knows no ids; such a line there is foreign.
        let line = format!("{} {}", note_id(1), to_hex(&digest(b"x")));
        assert_eq!(Entries::parse(&format!("{OLD_HEADER}\n{line}\n")).len(), 0);
        assert_eq!(Entries::parse(&format!("{HEADER}\n{line}\n")).len(), 1);
        // An id that is no note id is refused.
        let bad = format!("NOT-AN-ID {}", to_hex(&digest(b"x")));
        assert_eq!(Entries::parse(&format!("{HEADER}\n{bad}\n")).len(), 0);
    }
}
