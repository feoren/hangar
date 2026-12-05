//! Claude Code sub-agent definitions that ship with Hangar (`src-tauri/bundled-agents/*.md`,
//! embedded at compile time). Hangar places each one as `~/.claude/agents/<name>.md` where no
//! definition of that name exists, keeps its own unchanged copies up to date and never touches a
//! file that holds anything of the user's but a model (a file that holds a text Hangar shipped is
//! taken back, [`SHIPPED`]). The copies carry no marker: a manifest in Hangar's local data
//! folder keeps the SHA-256 of what Hangar last wrote per name, without the frontmatter's `model`
//! field, so a model the user chose keeps a copy Hangar's. Contract:
//! docs/wiki/pages/syntheses/sub-agent-library.md, section "Bundled definitions".

use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use crate::agent_defs::{self, DefError};
use crate::agent_models;
use crate::no_links;

/// One definition shipped with Hangar.
#[derive(Debug, Clone, Copy)]
pub struct Bundled {
    pub name: &'static str,
    pub text: &'static str,
}

macro_rules! bundled {
    ($($name:literal),+ $(,)?) => {
        [$(Bundled {
            name: $name,
            text: include_str!(concat!("../bundled-agents/", $name, ".md")),
        }),+]
    };
}

/// Every bundled definition. Embedded so nothing is read from the installation folder at run
/// time; a test keeps each file parsable and its `name` equal to its file name.
pub const BUNDLED: [Bundled; 15] = bundled!(
    "hangar-backend",
    "hangar-comfyui",
    "hangar-contracts",
    "hangar-developer",
    "hangar-finance",
    "hangar-frontend",
    "hangar-manager",
    "hangar-marketing",
    "hangar-n8n",
    "hangar-researcher",
    "hangar-sales",
    "hangar-security",
    "hangar-social-media",
    "hangar-sysadmin",
    "hangar-tester",
);

/// The manifest's file name in the local app data folder.
pub const MANIFEST_FILE: &str = "bundled-agents.json";
/// Largest manifest read; fifteen entries take about a KiB.
const MAX_MANIFEST_BYTES: usize = 64 * 1024;

/// What Hangar knows of one bundled name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
enum Entry {
    /// Hangar wrote `<name>.md` with this content (SHA-256 hex) and it was unchanged when last
    /// looked at.
    Provided { sha256: String },
    /// Hangar's copy went missing: the user deleted it. Never created again while the switch
    /// stays on.
    Removed,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Manifest {
    #[serde(default)]
    agents: BTreeMap<String, Entry>,
}

/// A missing or damaged manifest is empty: every existing file then counts as the user's, unless
/// it holds a text Hangar shipped ([`adoptable`]).
/// `None`: the manifest exists but cannot be read now; a run then changes nothing, so a passing
/// error never makes Hangar forget its copies.
fn load(path: &Path) -> Option<Manifest> {
    match crate::persist::read_limited(path, MAX_MANIFEST_BYTES) {
        Ok(Some(bytes)) => Some(serde_json::from_slice(&bytes).unwrap_or_default()),
        Ok(None) => Some(Manifest::default()),
        Err(error) => {
            eprintln!("hangar: bundled sub-agent manifest not read: {error}");
            None
        }
    }
}

fn save(path: &Path, manifest: &Manifest) -> io::Result<()> {
    let json = serde_json::to_vec_pretty(manifest)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    crate::persist::write_atomic(path, &json)
}

fn sha256(bytes: &[u8]) -> String {
    use sha2::{Digest as _, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A file split into its text without the frontmatter's `model` field and that field's lines.
/// A file that is no UTF-8 text or has no frontmatter is all text and no field.
fn split_model(bytes: &[u8]) -> (Cow<'_, [u8]>, Option<String>) {
    match std::str::from_utf8(bytes)
        .ok()
        .and_then(agent_models::take_frontmatter_model)
    {
        Some((rest, field)) => (Cow::Owned(rest.into_bytes()), field),
        None => (Cow::Borrowed(bytes), None),
    }
}

/// `bytes` with LF line ends, as Hangar writes every copy.
fn lf(bytes: &[u8]) -> Cow<'_, [u8]> {
    if !bytes.windows(2).any(|pair| pair == b"\r\n") {
        return Cow::Borrowed(bytes);
    }
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some((&first, tail)) = rest.split_first() {
        if !(first == b'\r' && tail.first() == Some(&b'\n')) {
            out.push(first);
        }
        rest = tail;
    }
    Cow::Owned(out)
}

/// The lines of the frontmatter's `model` field of `bytes`, with LF line ends.
fn model_field(bytes: &[u8]) -> Option<String> {
    split_model(&lf(bytes)).1
}

/// What the manifest keeps of a copy: the SHA-256 of its text with LF line ends and without the
/// `model` field. The model only picks what runs the role, and the user chooses it per
/// definition in Settings (`agent_defs::set_model`); an editor may turn the line ends into CRLF.
/// A copy that differs only there is still Hangar's. Hangar always wrote LF and no shipped text
/// had a `model` field, so manifests written before this rule still match.
fn copy_hash(bytes: &[u8]) -> String {
    sha256(&split_model(&lf(bytes)).0)
}

/// Whether `bytes` are Hangar's copy recorded as `written`.
fn is_ours(bytes: &[u8], written: &str) -> bool {
    copy_hash(bytes) == written
}

/// Every text Hangar shipped for a bundled name, as [`copy_hash`] of the file it wrote, the
/// current ones included. A `<name>.md` without a manifest entry that holds one of them holds
/// nothing of the user's but possibly a model and its line ends, so it is adopted and brought up
/// to date ([`run`]). Whoever changes a text in `src-tauri/bundled-agents` adds the new text's
/// hash here and keeps the old ones; a test checks that the current texts are listed.
pub const SHIPPED: [(&str, &str); 31] = [
    // 4374042: the first twelve roles.
    (
        "hangar-backend",
        "3015fd10745c5a3a193cbb0255b7084b27e883e108c4b1d9904e60463ef5fa81",
    ),
    (
        "hangar-comfyui",
        "418c0934b78edd6dc2a6af04978cca8200ffc0d305da2ae9c7f9b66303ee7362",
    ),
    (
        "hangar-developer",
        "bd05f37a2a6211a9180c0c4d91f1123360363d5aba1d7688a435ccf5969034b3",
    ),
    (
        "hangar-frontend",
        "bd220c8277e6d19163b18998194cb376a9f21b524667eb80d5a06773c52fa1e1",
    ),
    (
        "hangar-manager",
        "3af95b329aa9ad51c66542d76d8acbe5a6d495f09b451722971d9fe855b74dda",
    ),
    (
        "hangar-marketing",
        "2b3b6fac23c91519b80aff94454135ec2f49ebef5dcef59aed0e6caf7b84a715",
    ),
    (
        "hangar-n8n",
        "6bc47fca1ce0608baf8093007c5da04f1f70a10c4218ce96b08bc6f3e56da39b",
    ),
    (
        "hangar-researcher",
        "1ebb98bd49a5e9f12df0000ac3109831441245207b1ed18980a6378d615bf9c1",
    ),
    (
        "hangar-sales",
        "2488240d1018c448e67e7227b74f63e8255d77ce5f7bc98c7c13496ea7c6e788",
    ),
    (
        "hangar-security",
        "121776e320d4d580cdc6d3c429ce778be9c3377004b3b790a6c0e27362a843b7",
    ),
    (
        "hangar-social-media",
        "29b68bb9496b9c2ba001a99b21ffcc193a7b79a923792ea093c3829404e6b489",
    ),
    (
        "hangar-tester",
        "ef1773156a8d7040f283bc2a59bd5e8b6c66889d0c9e65beea0a3c43f347094a",
    ),
    // eb9fc30: three new roles, and the manager names them.
    (
        "hangar-contracts",
        "ce8b42e84267606530b92e8ded4554d632cebe0be3c16cc748743aadc67236cb",
    ),
    (
        "hangar-finance",
        "09dee933ebcfb71c7318086efdab56d2bc647d6ebe9e3bc7120fe1254632cf44",
    ),
    (
        "hangar-manager",
        "4994284f7306666afa3c294f398b398ee6c427781e12e1565fdf397a6fee08e7",
    ),
    (
        "hangar-sysadmin",
        "9f186694a76ec2fffa425fff4b5f2d0ab6b3f28a8c7eb26ace1499ce4804033d",
    ),
    // 0.21.0: every role rewritten for any project and agent program.
    (
        "hangar-backend",
        "83e2e74916b9279def7b1c25f6263f0c34a6c687d77703fca2013fbdc741fa5b",
    ),
    (
        "hangar-comfyui",
        "69b828e279ceefe7ab23f2427b07a35640efe78aa74678adaa43b3c89be89b69",
    ),
    (
        "hangar-contracts",
        "b8b68f07abe3bf90dd7e6da6554c514e4bd9cbb393ab01ed17591070895b19b2",
    ),
    (
        "hangar-developer",
        "000fa4999bfe0957f973bdd76283498f139edff806afd109638514350d3937c2",
    ),
    (
        "hangar-finance",
        "dcb6876a86b198aa7876354134950ff163560eccaad08f3ad19ec2b36664c215",
    ),
    (
        "hangar-frontend",
        "a137f2ab6211d5f6c9cebc458ca393cf9a4efc5ea58d28d85effa7e21aeebca3",
    ),
    (
        "hangar-manager",
        "53bbce5f1ca149bb2c6a2ddd2306f91f78194526353e87c4e2040f70ae95df6d",
    ),
    (
        "hangar-marketing",
        "88e1f53fca81093ea41b4a979ff24b5c1c9ffb037784f84cc2c127ca3375e037",
    ),
    (
        "hangar-n8n",
        "f291ba6769a0820670d64419f45f49977c42295083dd552f056c09951e6fad6c",
    ),
    (
        "hangar-researcher",
        "97f799ca310429cfadde3cc2b050ec9fe3b8628e66e3021d9ba7c2c47558be27",
    ),
    (
        "hangar-sales",
        "078e87288457a2d93e75662127369453caad26bd316c8c72b08ef51a20611516",
    ),
    (
        "hangar-security",
        "7fefb59d00fc35f85918f5e5217c593ef533aff3504e8515837993c1f6747bb3",
    ),
    (
        "hangar-social-media",
        "63c4c5565c590442e6eaaf1705ff26643de074352a184f54af3f3744fc5df704",
    ),
    (
        "hangar-sysadmin",
        "15fa2698017f13f0861dfca6355cd606da0db8ee3f1c04dec96f82195d849297",
    ),
    (
        "hangar-tester",
        "e455718fb22aa02dbaf26ab77015e412235058b79e6b8726f20c8b74d464c6d8",
    ),
];

/// `new` with the `model` field of `old` (its lines as they stand, with LF line ends), so an
/// update keeps the model the user chose.
fn with_model_of(new: &[u8], old: &[u8]) -> Vec<u8> {
    let Some(field) = model_field(old) else {
        return new.to_vec();
    };
    std::str::from_utf8(new)
        .ok()
        .and_then(|text| agent_models::put_frontmatter_model(text, &field))
        .map_or_else(|| new.to_vec(), String::into_bytes)
}

/// One run at a time: the app start and the window can each start one, and both read and write
/// the manifest. Hangar's own model change of a global definition holds it too ([`run_lock`]).
static RUN: Mutex<()> = Mutex::new(());

/// Holds off every run while a caller changes a global definition, so a run never replaces a
/// copy between that caller's read and write.
pub(crate) fn run_lock() -> MutexGuard<'static, ()> {
    RUN.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What one run changed, by name.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Changes {
    pub created: Vec<String>,
    /// Files of a bundled name without a manifest entry that held a text Hangar shipped and are
    /// kept up to date from now on ([`run`]).
    pub adopted: Vec<String>,
    pub updated: Vec<String>,
    pub removed: Vec<String>,
}

/// The state of `<name>.md` in the global agents folder.
enum OnDisk {
    Missing,
    /// A regular file and its bytes.
    File(Vec<u8>),
    /// A link, a folder or a file too large: never Hangar's to change.
    Other,
    /// A plain file that cannot be read right now: left as it is, and as it was in the manifest.
    Unreadable,
}

fn on_disk(path: &Path) -> OnDisk {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return OnDisk::Missing,
        Err(_) => return OnDisk::Other,
        Ok(meta) if no_links::is_reparse_point(&meta) || !meta.is_file() => return OnDisk::Other,
        Ok(_) => {}
    }
    match crate::persist::read_regular_capped(path, agent_defs::MAX_FILE_BYTES) {
        Ok(Some(bytes)) => OnDisk::File(bytes),
        Ok(None) => OnDisk::Other,
        Err(_) => OnDisk::Unreadable,
    }
}

/// The names a global definition holds already: every file name (without `.md`, in lower case)
/// and every readable definition's `name`.
fn taken_names(home: &Path) -> HashSet<String> {
    let dir = agent_defs::agents_dir(home);
    let mut taken: HashSet<String> = fs::read_dir(&dir)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .filter_map(|entry| entry.file_name().into_string().ok())
                .filter_map(|file| {
                    let lower = file.to_lowercase();
                    lower.strip_suffix(".md").map(str::to_owned)
                })
                .collect()
        })
        .unwrap_or_default();
    taken.extend(
        agent_defs::global_sources(home)
            .into_iter()
            .map(|(name, _)| name),
    );
    taken
}

/// [`provide`] with the switch from `store`. Nothing happens while no agent program that reads
/// the definitions is installed: Settings shows the switch only then, and Hangar creates no
/// `~/.claude` on a machine without one.
pub fn provide_for(
    home: &Path,
    installed: &[agent_models::DefProgram],
    store: &crate::main_store::MainStore,
) -> Changes {
    if installed.is_empty() {
        return Changes::default();
    }
    provide(home, &store.bundled_manifest(), || {
        !store.load_sub_agents().bundled_off
    })
}

/// [`provide_from`] with the definitions shipped in this build. `enabled` reads the switch once
/// the run holds the lock, so a run started before the switch changed cannot undo the run the
/// change started.
pub fn provide(home: &Path, manifest: &Path, enabled: impl FnOnce() -> bool) -> Changes {
    let _run = run_lock();
    run(home, manifest, enabled(), &BUNDLED, &SHIPPED)
}

/// Brings Hangar's copies of `catalog` in `~/.claude/agents` up to date.
///
/// Switched on: a name no global definition holds (by file name or `name`) gets `<name>.md`,
/// never replacing a file; a `<name>.md` without an entry that holds a text `shipped` lists for
/// its name or the current one (model and line ends aside) is adopted; an unchanged copy of
/// Hangar's (a model aside) gets the new text with its model; a changed one is the user's from
/// then on and leaves the manifest; a missing one is
/// remembered as removed and not created again. Switched off: unchanged copies are deleted,
/// edited ones stay, and the manifest forgets every name, so switching on again creates whatever
/// is missing.
pub fn provide_from(
    home: &Path,
    manifest_path: &Path,
    enabled: bool,
    catalog: &[Bundled],
    shipped: &[(&str, &str)],
) -> Changes {
    let _run = run_lock();
    run(home, manifest_path, enabled, catalog, shipped)
}

/// [`provide_from`] for a caller that holds [`RUN`].
fn run(
    home: &Path,
    manifest_path: &Path,
    enabled: bool,
    catalog: &[Bundled],
    shipped: &[(&str, &str)],
) -> Changes {
    let Some(before) = load(manifest_path) else {
        return Changes::default();
    };
    let mut manifest = Manifest {
        agents: before
            .agents
            .iter()
            .filter(|(name, _)| catalog.iter().any(|bundled| bundled.name == *name))
            .map(|(name, entry)| (name.clone(), entry.clone()))
            .collect(),
    };
    let mut changes = Changes::default();
    let dir = agent_defs::agents_dir(home);
    let mut taken: Option<HashSet<String>> = None;
    for bundled in catalog {
        let name = bundled.name;
        let bytes = agent_defs::file_bytes(bundled.text);
        let fresh = copy_hash(&bytes);
        let path = dir.join(format!("{name}.md"));
        let mut entry = manifest.agents.get(name).cloned();
        recover(&dir, name, entry.as_ref());
        if enabled && entry.is_none() {
            if let Some(written) = adoptable(&path, name, &fresh, shipped) {
                // From here on an ordinary copy of Hangar's: an older text is updated below,
                // with the user's model.
                let adopted = Entry::Provided { sha256: written };
                manifest.agents.insert(name.to_owned(), adopted.clone());
                changes.adopted.push(name.to_owned());
                entry = Some(adopted);
            }
        }
        let result = if enabled {
            match entry {
                Some(Entry::Removed) => Ok(()),
                Some(Entry::Provided { sha256: written }) => match on_disk(&path) {
                    OnDisk::Missing => {
                        manifest.agents.insert(name.to_owned(), Entry::Removed);
                        Ok(())
                    }
                    OnDisk::File(current) if is_ours(&current, &written) => {
                        if written == fresh {
                            // The text is current; the model, if any, is the user's choice.
                            Ok(())
                        } else {
                            replace(&path, name, &written, &bytes).map(|outcome| match outcome {
                                Replaced::Written => {
                                    manifest.agents.insert(
                                        name.to_owned(),
                                        Entry::Provided {
                                            sha256: fresh.clone(),
                                        },
                                    );
                                    changes.updated.push(name.to_owned());
                                }
                                // Changed or taken over meanwhile: the user's from now on.
                                Replaced::NotOurs => {
                                    manifest.agents.remove(name);
                                }
                                Replaced::Missing => {
                                    manifest.agents.insert(name.to_owned(), Entry::Removed);
                                }
                            })
                        }
                    }
                    OnDisk::Unreadable => Ok(()),
                    // Edited by the user, or no longer a plain file: theirs from now on.
                    OnDisk::File(_) | OnDisk::Other => {
                        manifest.agents.remove(name);
                        Ok(())
                    }
                },
                None => {
                    let taken = taken.get_or_insert_with(|| taken_names(home));
                    if taken.contains(name) {
                        Ok(())
                    } else {
                        create(home, name, &bytes).map(|created| {
                            if created {
                                manifest.agents.insert(
                                    name.to_owned(),
                                    Entry::Provided {
                                        sha256: fresh.clone(),
                                    },
                                );
                                changes.created.push(name.to_owned());
                                taken.insert(name.to_owned());
                            }
                        })
                    }
                }
            }
        } else {
            match (entry, on_disk(&path)) {
                (Some(Entry::Provided { sha256: written }), OnDisk::File(current))
                    if is_ours(&current, &written) =>
                {
                    // Forgotten only once deleted: a copy that could not be deleted stays
                    // Hangar's, for the next run.
                    take_if_unchanged(&path, &written).and_then(|taken| match taken {
                        Taken::Moved { temp, .. } => fs::remove_file(&temp).map(|()| {
                            manifest.agents.remove(name);
                            changes.removed.push(name.to_owned());
                        }),
                        Taken::NotOurs | Taken::Missing => {
                            manifest.agents.remove(name);
                            Ok(())
                        }
                    })
                }
                (Some(Entry::Provided { .. }), OnDisk::Unreadable) => Ok(()),
                _ => {
                    manifest.agents.remove(name);
                    Ok(())
                }
            }
        };
        if let Err(error) = result {
            eprintln!("hangar: bundled sub-agent {name} left alone: {error}");
        }
    }
    if manifest != before {
        if let Err(error) = save(manifest_path, &manifest) {
            eprintln!("hangar: bundled sub-agent manifest not saved: {error}");
        }
    }
    changes
}

/// The hash to record for `<name>.md` when it holds a text of Hangar's but no manifest entry
/// names it: the current text (`fresh`) or one `shipped` lists for `name`, the model and the line
/// ends aside. Such a file holds nothing of the user's an update could lose: the update keeps its
/// model ([`with_model_of`]). It heals copies Hangar lost track of: a lost manifest, a copy
/// Hangar's other instance wrote, a copy that left the manifest over a model before 0.21.0.
fn adoptable(path: &Path, name: &str, fresh: &str, shipped: &[(&str, &str)]) -> Option<String> {
    let OnDisk::File(current) = on_disk(path) else {
        return None;
    };
    let hash = copy_hash(&current);
    let known = hash == fresh
        || shipped
            .iter()
            .any(|(shipped_name, sha256)| *shipped_name == name && *sha256 == hash);
    known.then_some(hash)
}

/// Suffix of the temporary name [`take_if_unchanged`] gives a copy.
const TAKEN_SUFFIX: &str = ".old";

/// Copies [`take_if_unchanged`] moved aside and a crash or failure left there
/// (`.<name>.md.<pid>.<n>.old`): put back when the name is free, deleted when they hold Hangar's
/// unchanged copy (`entry`) and no model the file under the name lacks, else left alone, as they
/// may hold the user's text or the model the user chose.
fn recover(dir: &Path, name: &str, entry: Option<&Entry>) {
    let prefix = format!(".{name}.md.");
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let leftovers: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .filter(|item| {
            item.file_name()
                .to_str()
                .is_some_and(|file| file.starts_with(&prefix) && file.ends_with(TAKEN_SUFFIX))
        })
        .map(|item| item.path())
        .collect();
    let path = dir.join(format!("{name}.md"));
    for temp in leftovers {
        let OnDisk::File(bytes) = on_disk(&temp) else {
            continue;
        };
        let current = on_disk(&path);
        let ours =
            matches!(entry, Some(Entry::Provided { sha256: written }) if is_ours(&bytes, written));
        let model = model_field(&bytes);
        let model_kept = model.is_none()
            || matches!(&current, OnDisk::File(current) if model_field(current) == model);
        let result = if matches!(current, OnDisk::Missing) {
            put_back(&temp, &path)
        } else if ours && model_kept {
            fs::remove_file(&temp)
        } else {
            Ok(())
        };
        if let Err(error) = result {
            eprintln!("hangar: bundled sub-agent {name}: leftover not recovered: {error}");
        }
    }
}

/// Where [`take_if_unchanged`] left a copy.
enum Taken {
    /// Moved to `temp` in the same folder; `bytes`, read from there, are Hangar's copy.
    Moved { temp: PathBuf, bytes: Vec<u8> },
    /// Changed since it was read (or no plain file): back under its own name, untouched.
    NotOurs,
    /// Gone before it could be moved.
    Missing,
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Moves `path` to a temporary name beside it first and checks the moved file, so a change the
/// user makes between the check and the deletion or replacement can never be lost: what is
/// checked is exactly what goes. A file that fails the check is put back without replacing one
/// that took its name meanwhile.
fn take_if_unchanged(path: &Path, written: &str) -> io::Result<Taken> {
    let (Some(dir), Some(file)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "no file name"));
    };
    let temp = dir.join(format!(
        ".{}.{}.{}{TAKEN_SUFFIX}",
        file.to_string_lossy(),
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    match fs::rename(path, &temp) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Taken::Missing),
        Err(error) => return Err(error),
    }
    if let OnDisk::File(bytes) = on_disk(&temp) {
        if is_ours(&bytes, written) {
            return Ok(Taken::Moved { temp, bytes });
        }
    }
    put_back(&temp, path)?;
    Ok(Taken::NotOurs)
}

/// `temp` back under `path`, never replacing a file that took the name meanwhile; then the
/// temporary name is gone. When the name is taken, the moved file stays under `temp`.
fn put_back(temp: &Path, path: &Path) -> io::Result<()> {
    match fs::hard_link(temp, path) {
        Ok(()) => fs::remove_file(temp),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!(
                "{} was taken meanwhile; kept as {}",
                path.display(),
                temp.display()
            ),
        )),
        // No hard links here: a plain rename, checked just before.
        Err(_) if !path.exists() => fs::rename(temp, path),
        Err(error) => Err(error),
    }
}

/// How [`replace`] ended.
enum Replaced {
    Written,
    NotOurs,
    Missing,
}

/// Hangar's unchanged copy at `path` replaced by `bytes`: moved aside and checked
/// ([`take_if_unchanged`]), then the new text created under the name, never over a file that
/// took it meanwhile. The model field of the moved copy, read after the move, goes over to the
/// new text, so a model chosen just before is the one kept.
fn replace(path: &Path, name: &str, written: &str, bytes: &[u8]) -> io::Result<Replaced> {
    let (temp, old) = match take_if_unchanged(path, written)? {
        Taken::Moved { temp, bytes } => (temp, bytes),
        Taken::NotOurs => return Ok(Replaced::NotOurs),
        Taken::Missing => return Ok(Replaced::Missing),
    };
    let dir = path.parent().unwrap_or(Path::new("."));
    match agent_defs::write_exact(dir, name, &with_model_of(bytes, &old)) {
        Ok(true) => fs::remove_file(&temp).map(|()| Replaced::Written),
        // Someone else's file took the name: it stays, Hangar's old copy goes.
        Ok(false) => fs::remove_file(&temp).map(|()| Replaced::NotOurs),
        Err(error) => {
            put_back(&temp, path)?;
            Err(def_io(error))
        }
    }
}

/// `<name>.md` written as a new file; `Ok(false)` when a file of that name appeared meanwhile.
fn create(home: &Path, name: &str, bytes: &[u8]) -> io::Result<bool> {
    let dir = agent_defs::global_dir(home).map_err(def_io)?;
    agent_defs::write_exact(&dir, name, bytes).map_err(def_io)
}

fn def_io(error: DefError) -> io::Error {
    match error {
        DefError::Io { source, .. } => source,
        other => io::Error::other(other.to_string()),
    }
}

/// The names whose global file is Hangar's unchanged copy (a model the user chose aside), for
/// the "From Hangar" note and the copies in other programs.
pub fn unchanged(home: &Path, manifest_path: &Path) -> Vec<String> {
    unchanged_from(home, manifest_path, &BUNDLED)
}

/// [`unchanged`] for `catalog`. Paths come from the catalog's names only, never from the
/// manifest's keys, which are merely looked up.
fn unchanged_from(home: &Path, manifest_path: &Path, catalog: &[Bundled]) -> Vec<String> {
    let Some(manifest) = load(manifest_path) else {
        return Vec::new();
    };
    let dir = agent_defs::agents_dir(home);
    catalog
        .iter()
        .filter(|bundled| match manifest.agents.get(bundled.name) {
            Some(Entry::Provided { sha256: written }) => matches!(
                on_disk(&dir.join(format!("{}.md", bundled.name))),
                OnDisk::File(current) if is_ours(&current, written)
            ),
            Some(Entry::Removed) | None => false,
        })
        .map(|bundled| bundled.name.to_owned())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    const ALPHA: &str =
        "---\nname: alpha\ndescription: First bundled agent.\n---\n\nYou are alpha.\n";
    const BETA: &str =
        "---\nname: beta\ndescription: Second bundled agent.\n---\n\nYou are beta.\n";
    const CATALOG: [Bundled; 2] = [
        Bundled {
            name: "alpha",
            text: ALPHA,
        },
        Bundled {
            name: "beta",
            text: BETA,
        },
    ];

    struct Setup {
        _temp: TempDir,
        home: std::path::PathBuf,
        manifest: std::path::PathBuf,
    }

    impl Setup {
        fn new(name: &str) -> Self {
            let temp = TempDir::new(name);
            let home = temp.path().join("home");
            let manifest = temp.path().join("data").join(MANIFEST_FILE);
            Self {
                _temp: temp,
                home,
                manifest,
            }
        }

        fn file(&self, name: &str) -> std::path::PathBuf {
            agent_defs::agents_dir(&self.home).join(name)
        }

        /// A run with `ALPHA` and `BETA` as the texts shipped so far, as [`SHIPPED`] lists the
        /// real ones.
        fn run(&self, enabled: bool, catalog: &[Bundled]) -> Changes {
            let hashes = [sha256(ALPHA.as_bytes()), sha256(BETA.as_bytes())];
            let shipped = [("alpha", hashes[0].as_str()), ("beta", hashes[1].as_str())];
            provide_from(&self.home, &self.manifest, enabled, catalog, &shipped)
        }

        fn read(&self, name: &str) -> String {
            fs::read_to_string(self.file(name)).unwrap()
        }

        fn unchanged(&self) -> Vec<String> {
            unchanged_from(&self.home, &self.manifest, &CATALOG)
        }

        /// Files whose name starts with a dot: temporary files a run left behind.
        fn leftovers(&self) -> Vec<String> {
            fs::read_dir(agent_defs::agents_dir(&self.home))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .filter(|name| name.starts_with('.'))
                .collect()
        }
    }

    #[test]
    fn every_bundled_definition_parses_under_its_file_name() {
        let mut names = HashSet::new();
        for bundled in &BUNDLED {
            let parsed = agent_defs::parse_def(bundled.text)
                .unwrap_or_else(|problem| panic!("{}: {problem:?}", bundled.name));
            assert_eq!(parsed.name, bundled.name);
            assert!(agent_defs::valid_name(bundled.name));
            assert!(!agent_defs::is_device_name(bundled.name));
            assert!(bundled.text.len() <= agent_defs::MAX_FILE_BYTES);
            assert!(names.insert(bundled.name), "{} twice", bundled.name);
        }
    }

    #[test]
    fn missing_definitions_are_created_once() {
        let setup = Setup::new("bundled-create");
        let changes = setup.run(true, &CATALOG);
        assert_eq!(changes.created, ["alpha", "beta"]);
        assert_eq!(setup.read("alpha.md"), ALPHA);
        // Nothing to do the second time.
        assert_eq!(setup.run(true, &CATALOG), Changes::default());
        let mut names = setup.unchanged();
        names.sort();
        assert_eq!(names, ["alpha", "beta"]);
    }

    #[test]
    fn a_file_of_the_name_is_never_touched() {
        let setup = Setup::new("bundled-foreign");
        let dir = agent_defs::agents_dir(&setup.home);
        fs::create_dir_all(&dir).unwrap();
        // The user's own file under the file name, another case of it, and the name held by a
        // definition in a file of another name.
        let own = "---\nname: alpha\ndescription: Mine.\n---\nMine.\n";
        fs::write(dir.join("alpha.md"), own).unwrap();
        fs::write(
            dir.join("my-beta.md"),
            "---\nname: beta\ndescription: Mine too.\n---\n",
        )
        .unwrap();
        let changes = setup.run(true, &CATALOG);
        assert!(changes.created.is_empty(), "{changes:?}");
        assert_eq!(setup.read("alpha.md"), own);
        assert!(!setup.file("beta.md").exists());
        assert!(setup.unchanged().is_empty());
        // Not Hangar's, so switching off leaves it too.
        assert!(setup.run(false, &CATALOG).removed.is_empty());
        assert_eq!(setup.read("alpha.md"), own);

        let broken = Setup::new("bundled-broken");
        let dir = agent_defs::agents_dir(&broken.home);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("ALPHA.md"), "not a definition").unwrap();
        assert_eq!(broken.run(true, &CATALOG).created, ["beta"]);
        assert_eq!(
            fs::read_to_string(dir.join("ALPHA.md")).unwrap(),
            "not a definition"
        );
    }

    #[test]
    fn an_unchanged_copy_follows_a_new_version() {
        let setup = Setup::new("bundled-update");
        setup.run(true, &CATALOG);
        let newer = ALPHA.replace("You are alpha.", "You are alpha, version two.");
        let catalog = [
            Bundled {
                name: "alpha",
                // Leaked once per test run; a `&'static str` is what the catalog holds.
                text: Box::leak(newer.clone().into_boxed_str()),
            },
            CATALOG[1],
        ];
        let changes = setup.run(true, &catalog);
        assert_eq!(changes.updated, ["alpha"]);
        assert_eq!(setup.read("alpha.md"), newer);
        assert!(setup.unchanged().contains(&"alpha".to_owned()));
    }

    #[test]
    fn an_edited_copy_belongs_to_the_user() {
        let setup = Setup::new("bundled-edited");
        setup.run(true, &CATALOG);
        let edited = ALPHA.replace("You are alpha.", "You are my alpha.");
        fs::write(setup.file("alpha.md"), &edited).unwrap();
        let newer = ALPHA.replace("You are alpha.", "You are alpha, version two.");
        let catalog = [
            Bundled {
                name: "alpha",
                text: Box::leak(newer.into_boxed_str()),
            },
            CATALOG[1],
        ];
        assert_eq!(setup.run(true, &catalog), Changes::default());
        assert_eq!(setup.read("alpha.md"), edited);
        assert_eq!(setup.unchanged(), ["beta"]);
        // Switching off keeps it.
        assert_eq!(setup.run(false, &catalog).removed, ["beta"]);
        assert_eq!(setup.read("alpha.md"), edited);
        // Once the user sets it back to a text Hangar shipped, it holds nothing of theirs: Hangar
        // takes it back and brings it up to date (since 0.21.0; before, it stayed theirs).
        fs::write(setup.file("alpha.md"), ALPHA).unwrap();
        let changes = setup.run(true, &catalog);
        assert_eq!(changes.adopted, ["alpha"]);
        assert_eq!(changes.updated, ["alpha"]);
        assert_eq!(setup.read("alpha.md"), catalog[0].text);
    }

    #[test]
    fn a_deleted_copy_is_not_created_again() {
        let setup = Setup::new("bundled-deleted");
        setup.run(true, &CATALOG);
        fs::remove_file(setup.file("alpha.md")).unwrap();
        assert_eq!(setup.run(true, &CATALOG), Changes::default());
        assert!(!setup.file("alpha.md").exists());
        assert_eq!(setup.run(true, &CATALOG), Changes::default());
        assert!(!setup.file("alpha.md").exists());
        let manifest = load(&setup.manifest).unwrap();
        assert_eq!(manifest.agents.get("alpha"), Some(&Entry::Removed));
    }

    #[test]
    fn the_switch_removes_unchanged_copies_and_brings_them_back() {
        let setup = Setup::new("bundled-switch");
        setup.run(true, &CATALOG);
        fs::remove_file(setup.file("beta.md")).unwrap();
        setup.run(true, &CATALOG);
        let edited = ALPHA.replace("You are alpha.", "Edited.");
        fs::write(setup.file("alpha.md"), &edited).unwrap();

        // Off: Hangar's unchanged copies go (none left here), edited ones stay.
        assert_eq!(setup.run(false, &CATALOG), Changes::default());
        assert_eq!(setup.read("alpha.md"), edited);
        assert_eq!(load(&setup.manifest), Some(Manifest::default()));

        // On again: the deleted one comes back, the user's file stays.
        assert_eq!(setup.run(true, &CATALOG).created, ["beta"]);
        assert_eq!(setup.read("alpha.md"), edited);
        assert_eq!(setup.read("beta.md"), BETA);

        // Off removes the unchanged copy.
        assert_eq!(setup.run(false, &CATALOG).removed, ["beta"]);
        assert!(!setup.file("beta.md").exists());
        // Off and nothing of Hangar's: nothing happens, nothing is created.
        assert_eq!(setup.run(false, &CATALOG), Changes::default());
        assert!(!setup.file("beta.md").exists());
    }

    #[test]
    fn an_unreadable_manifest_changes_nothing() {
        let setup = Setup::new("bundled-manifest-unreadable");
        setup.run(true, &CATALOG);
        // A manifest that exists but cannot be read (here a folder) is not taken as empty.
        fs::remove_file(&setup.manifest).unwrap();
        fs::create_dir(&setup.manifest).unwrap();
        assert_eq!(setup.run(false, &CATALOG), Changes::default());
        assert_eq!(setup.read("alpha.md"), ALPHA);
        fs::remove_file(setup.file("beta.md")).unwrap();
        assert_eq!(setup.run(true, &CATALOG), Changes::default());
        assert!(!setup.file("beta.md").exists());
        assert!(setup.unchanged().is_empty());
    }

    #[test]
    fn the_stored_switch_and_the_installed_programs_decide() {
        use crate::agent_models::DefProgram;
        use crate::main_store::{MainStore, SubAgentSettings};
        let setup = Setup::new("bundled-store");
        let store = MainStore::new(setup.manifest.parent().unwrap().to_path_buf());
        // No agent program: not even the folder is created.
        assert_eq!(provide_for(&setup.home, &[], &store), Changes::default());
        assert!(!agent_defs::agents_dir(&setup.home).exists());
        // On by default.
        let created = provide_for(&setup.home, &[DefProgram::Codex], &store).created;
        assert_eq!(created.len(), BUNDLED.len());
        assert_eq!(store.bundled_manifest(), setup.manifest);
        // Off as stored: the unchanged copies go.
        store
            .save_sub_agents(SubAgentSettings {
                bundled_off: true,
                ..SubAgentSettings::default()
            })
            .unwrap();
        let removed = provide_for(&setup.home, &[DefProgram::Claude], &store).removed;
        assert_eq!(removed.len(), BUNDLED.len());
    }

    /// A copy another program holds open without sharing can be neither read nor deleted: it
    /// stays Hangar's until it can be.
    #[cfg(windows)]
    #[test]
    fn a_locked_copy_stays_hangars() {
        use std::os::windows::fs::OpenOptionsExt;
        let setup = Setup::new("bundled-locked");
        setup.run(true, &CATALOG);
        let newer = ALPHA.replace("You are alpha.", "You are alpha, version two.");
        let catalog = [
            Bundled {
                name: "alpha",
                text: Box::leak(newer.clone().into_boxed_str()),
            },
            CATALOG[1],
        ];
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(setup.file("alpha.md"))
            .unwrap();
        assert_eq!(setup.run(true, &catalog), Changes::default());
        assert_eq!(setup.run(false, &catalog).removed, ["beta"]);
        drop(lock);
        assert_eq!(setup.read("alpha.md"), ALPHA);
        // Still Hangar's: the next run brings it up to date (and creates beta again, switched
        // on anew), or removes it.
        let changes = setup.run(true, &catalog);
        assert_eq!(
            (changes.updated, changes.created),
            (vec!["alpha".to_owned()], vec!["beta".to_owned()])
        );
        assert_eq!(setup.read("alpha.md"), newer);
        assert_eq!(setup.run(false, &catalog).removed, ["alpha", "beta"]);
        assert!(!setup.file("alpha.md").exists());
    }

    #[test]
    fn a_copy_is_checked_after_it_was_moved_aside() {
        let setup = Setup::new("bundled-take");
        setup.run(true, &CATALOG);
        let path = setup.file("alpha.md");
        let written = sha256(ALPHA.as_bytes());

        // Changed: moved back, byte for byte, nothing left over.
        let edited = ALPHA.replace("You are alpha.", "Mine now.");
        fs::write(&path, &edited).unwrap();
        assert!(matches!(
            take_if_unchanged(&path, &written).unwrap(),
            Taken::NotOurs
        ));
        assert_eq!(setup.read("alpha.md"), edited);
        assert!(setup.leftovers().is_empty(), "{:?}", setup.leftovers());

        // Unchanged: what was checked is what is moved; the name is free.
        fs::write(&path, ALPHA).unwrap();
        let Taken::Moved { temp, .. } = take_if_unchanged(&path, &written).unwrap() else {
            panic!("not moved");
        };
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(&temp).unwrap(), ALPHA);

        // A file that took the name meanwhile is never replaced by putting one back.
        fs::write(&path, "new file of the user").unwrap();
        let error = put_back(&temp, &path).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(setup.read("alpha.md"), "new file of the user");
        assert_eq!(fs::read_to_string(&temp).unwrap(), ALPHA);

        assert!(matches!(
            take_if_unchanged(&setup.file("gone.md"), &written).unwrap(),
            Taken::Missing
        ));
    }

    #[test]
    fn replacing_and_removing_leave_no_temporary_files() {
        let setup = Setup::new("bundled-temp");
        setup.run(true, &CATALOG);
        let newer = ALPHA.replace("You are alpha.", "You are alpha, version two.");
        let catalog = [
            Bundled {
                name: "alpha",
                text: Box::leak(newer.clone().into_boxed_str()),
            },
            CATALOG[1],
        ];
        assert_eq!(setup.run(true, &catalog).updated, ["alpha"]);
        assert_eq!(setup.read("alpha.md"), newer);
        assert_eq!(setup.run(false, &catalog).removed, ["alpha", "beta"]);
        assert!(setup.leftovers().is_empty(), "{:?}", setup.leftovers());
    }

    #[test]
    fn manifest_keys_never_name_a_path() {
        let setup = Setup::new("bundled-evil-key");
        let dir = agent_defs::agents_dir(&setup.home);
        fs::create_dir_all(&dir).unwrap();
        // A file outside the agents folder that a key `../evil` would reach, with its hash.
        let evil = setup.home.join(".claude").join("evil.md");
        fs::write(&evil, ALPHA).unwrap();
        let hash = sha256(ALPHA.as_bytes());
        let json = format!(
            r#"{{"agents":{{"../evil":{{"state":"provided","sha256":"{hash}"}},"alpha":{{"state":"provided","sha256":"{hash}"}}}}}}"#
        );
        fs::create_dir_all(setup.manifest.parent().unwrap()).unwrap();
        fs::write(&setup.manifest, json).unwrap();
        fs::write(dir.join("alpha.md"), ALPHA).unwrap();
        assert_eq!(setup.unchanged(), ["alpha"]);
        assert_eq!(
            unchanged(&setup.home, &setup.manifest),
            Vec::<String>::new()
        );
        // A run drops the key and never touches the file.
        setup.run(false, &CATALOG);
        assert_eq!(fs::read_to_string(&evil).unwrap(), ALPHA);
        assert!(!load(&setup.manifest)
            .unwrap()
            .agents
            .contains_key("../evil"));
    }

    /// A crash between moving a copy aside and finishing leaves `.<name>.md.<pid>.<n>.old`: the
    /// next run puts it back where the name is free, and deletes it only when it is Hangar's.
    #[test]
    fn a_copy_left_aside_by_a_crash_is_recovered() {
        let setup = Setup::new("bundled-leftover");
        setup.run(true, &CATALOG);
        let dir = agent_defs::agents_dir(&setup.home);
        // Crash after the move: the name is free, the copy waits beside it.
        let aside = dir.join(".alpha.md.1.0.old");
        fs::rename(setup.file("alpha.md"), &aside).unwrap();
        // Hangar's copy that was already replaced: only the leftover remains.
        let stale = dir.join(".beta.md.1.1.old");
        fs::write(&stale, BETA).unwrap();
        // The user's text left aside while a new file took the name: kept.
        let mine = "---
name: beta
description: Mine.
---
Mine.
";
        let kept = dir.join(".beta.md.1.2.old");
        fs::write(&kept, mine).unwrap();

        assert_eq!(setup.run(true, &CATALOG), Changes::default());
        assert_eq!(setup.read("alpha.md"), ALPHA);
        assert!(!aside.exists());
        assert!(!stale.exists());
        assert_eq!(fs::read_to_string(&kept).unwrap(), mine);
        // Still Hangar's copies, not taken for deleted ones.
        let mut names = unchanged_from(&setup.home, &setup.manifest, &CATALOG);
        names.sort();
        assert_eq!(names, ["alpha", "beta"]);
    }

    /// `ALPHA` in a newer version, as a catalog.
    fn newer_alpha() -> (String, [Bundled; 2]) {
        let newer = ALPHA.replace("You are alpha.", "You are alpha, version two.");
        let catalog = [
            Bundled {
                name: "alpha",
                text: Box::leak(newer.clone().into_boxed_str()),
            },
            CATALOG[1],
        ];
        (newer, catalog)
    }

    fn set_model(setup: &Setup, name: &str, model: Option<&str>) {
        let choice = agent_models::ModelChoice {
            model: model.map(str::to_owned),
            effort: None,
        };
        agent_defs::set_model(
            &setup.home,
            agent_models::DefProgram::Claude,
            name,
            None,
            &choice,
            false,
        )
        .unwrap();
    }

    #[test]
    fn a_model_chosen_in_hangar_keeps_the_copy_hangars() {
        let setup = Setup::new("bundled-model");
        setup.run(true, &CATALOG);
        set_model(&setup, "alpha", Some("sonnet"));
        assert_eq!(
            setup.read("alpha.md"),
            ALPHA.replace("---\n\n", "model: sonnet\n---\n\n")
        );
        // Still Hangar's, and nothing to do while the text is current.
        assert_eq!(setup.run(true, &CATALOG), Changes::default());
        let mut names = setup.unchanged();
        names.sort();
        assert_eq!(names, ["alpha", "beta"]);

        // A new version arrives, and the user's model stays.
        let (newer, catalog) = newer_alpha();
        assert_eq!(setup.run(true, &catalog).updated, ["alpha"]);
        assert_eq!(
            setup.read("alpha.md"),
            newer.replace("---\n\n", "model: sonnet\n---\n\n")
        );
        assert!(setup.unchanged().contains(&"alpha".to_owned()));
        assert_eq!(setup.run(true, &catalog), Changes::default());

        // "Same as main session" removes the line; the copy stays Hangar's.
        set_model(&setup, "alpha", None);
        assert_eq!(setup.read("alpha.md"), newer);
        assert!(setup.unchanged().contains(&"alpha".to_owned()));
        assert!(setup.leftovers().is_empty(), "{:?}", setup.leftovers());
    }

    #[test]
    fn a_model_written_by_hand_is_kept_as_it_stands() {
        let setup = Setup::new("bundled-model-hand");
        setup.run(true, &CATALOG);
        // Another place in the frontmatter, quoted, with a comment.
        let own = ALPHA.replace("name: alpha\n", "name: alpha\nmodel: \"opus\" # mine\n");
        fs::write(setup.file("alpha.md"), &own).unwrap();
        let (newer, catalog) = newer_alpha();
        assert_eq!(setup.run(true, &catalog).updated, ["alpha"]);
        // The line moves to the end of the frontmatter, byte for byte.
        assert_eq!(
            setup.read("alpha.md"),
            newer.replace("---\n\n", "model: \"opus\" # mine\n---\n\n")
        );
    }

    #[test]
    fn a_model_and_another_change_make_the_copy_the_users() {
        let setup = Setup::new("bundled-model-edited");
        setup.run(true, &CATALOG);
        set_model(&setup, "alpha", Some("sonnet"));
        let edited = setup
            .read("alpha.md")
            .replace("You are alpha.", "You are my alpha.");
        fs::write(setup.file("alpha.md"), &edited).unwrap();
        let (_, catalog) = newer_alpha();
        assert_eq!(setup.run(true, &catalog), Changes::default());
        assert_eq!(setup.read("alpha.md"), edited);
        assert_eq!(setup.unchanged(), ["beta"]);
        assert!(!load(&setup.manifest).unwrap().agents.contains_key("alpha"));
    }

    /// A second `model` line is more than a model: the copy becomes the user's, and a file holding
    /// one is never adopted.
    #[test]
    fn a_second_model_line_is_an_edit() {
        let two = ALPHA.replace("---\n\n", "model: opus\nmodel: sonnet\n---\n\n");
        let (_, catalog) = newer_alpha();

        let setup = Setup::new("bundled-model-two");
        setup.run(true, &CATALOG);
        fs::write(setup.file("alpha.md"), &two).unwrap();
        assert_eq!(setup.run(true, &catalog), Changes::default());
        assert_eq!(setup.read("alpha.md"), two);
        assert!(!load(&setup.manifest).unwrap().agents.contains_key("alpha"));

        let foreign = Setup::new("bundled-model-two-foreign");
        let dir = agent_defs::agents_dir(&foreign.home);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("alpha.md"), &two).unwrap();
        let changes = foreign.run(true, &catalog);
        assert!(changes.adopted.is_empty(), "{changes:?}");
        assert_eq!(foreign.read("alpha.md"), two);
    }

    /// Manifests up to 0.20.0 hold the hash of the whole file Hangar wrote. No shipped text ever
    /// had a `model` line, so that hash is the one of the text without it: old entries still
    /// match, without a new manifest format.
    #[test]
    fn a_manifest_from_before_models_counted_still_matches() {
        let setup = Setup::new("bundled-model-old-manifest");
        let dir = agent_defs::agents_dir(&setup.home);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("alpha.md"), ALPHA).unwrap();
        let json = format!(
            r#"{{"agents":{{"alpha":{{"state":"provided","sha256":"{}"}}}}}}"#,
            sha256(ALPHA.as_bytes())
        );
        fs::create_dir_all(setup.manifest.parent().unwrap()).unwrap();
        fs::write(&setup.manifest, json).unwrap();
        let only_alpha = [CATALOG[0]];
        assert_eq!(setup.unchanged(), ["alpha"]);
        assert_eq!(setup.run(true, &only_alpha), Changes::default());
        set_model(&setup, "alpha", Some("haiku"));
        assert_eq!(setup.unchanged(), ["alpha"]);
        let (newer, catalog) = newer_alpha();
        assert_eq!(setup.run(true, &catalog).updated, ["alpha"]);
        assert_eq!(
            setup.read("alpha.md"),
            newer.replace("---\n\n", "model: haiku\n---\n\n")
        );
    }

    #[test]
    fn a_foreign_copy_of_the_current_text_is_adopted() {
        let setup = Setup::new("bundled-adopt");
        let dir = agent_defs::agents_dir(&setup.home);
        fs::create_dir_all(&dir).unwrap();
        // Hangar's current text with a model of the user's, no manifest entry (another Hangar
        // instance wrote it, or the manifest was lost).
        let with_model = ALPHA.replace("---\n\n", "model: opus\n---\n\n");
        fs::write(dir.join("alpha.md"), &with_model).unwrap();
        // A text Hangar never shipped stays the user's.
        let older = BETA.replace("You are beta.", "You were beta.");
        fs::write(dir.join("beta.md"), &older).unwrap();
        let changes = setup.run(true, &CATALOG);
        assert_eq!(changes.adopted, ["alpha"]);
        assert!(changes.created.is_empty(), "{changes:?}");
        assert_eq!(setup.read("alpha.md"), with_model);
        assert_eq!(setup.read("beta.md"), older);
        assert_eq!(setup.unchanged(), ["alpha"]);

        // From now on it follows new versions, with the model.
        let (newer, catalog) = newer_alpha();
        assert_eq!(setup.run(true, &catalog).updated, ["alpha"]);
        assert_eq!(
            setup.read("alpha.md"),
            newer.replace("---\n\n", "model: opus\n---\n\n")
        );

        let crlf = Setup::new("bundled-adopt-crlf");
        let dir = agent_defs::agents_dir(&crlf.home);
        fs::create_dir_all(&dir).unwrap();
        // Windows line ends (an editor's) are no change of the user's either; a current text
        // keeps them, as nothing is to be updated.
        let crlf_text = ALPHA.replace('\n', "\r\n");
        fs::write(dir.join("alpha.md"), &crlf_text).unwrap();
        assert_eq!(crlf.run(true, &CATALOG).adopted, ["alpha"]);
        let mut names = crlf.unchanged();
        names.sort();
        assert_eq!(names, ["alpha", "beta"]);
        assert_eq!(crlf.read("alpha.md"), crlf_text);

        // Switched off, nothing is adopted (and so nothing deleted).
        let off = Setup::new("bundled-adopt-off");
        let dir = agent_defs::agents_dir(&off.home);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("alpha.md"), ALPHA).unwrap();
        assert_eq!(off.run(false, &CATALOG), Changes::default());
        assert_eq!(off.read("alpha.md"), ALPHA);
    }

    #[test]
    fn a_deleted_copy_is_not_adopted_when_it_comes_back() {
        let setup = Setup::new("bundled-adopt-removed");
        setup.run(true, &CATALOG);
        fs::remove_file(setup.file("alpha.md")).unwrap();
        setup.run(true, &CATALOG);
        fs::write(setup.file("alpha.md"), ALPHA).unwrap();
        assert_eq!(setup.run(true, &CATALOG), Changes::default());
        assert_eq!(
            load(&setup.manifest).unwrap().agents.get("alpha"),
            Some(&Entry::Removed)
        );
    }

    /// 0.20.x dropped a copy from the manifest when the user chose a model for it; such a copy
    /// holds an earlier text, the model and, from some editors, Windows line ends. It is taken
    /// back and brought up to date with LF line ends and the model kept.
    #[test]
    fn a_copy_with_an_earlier_text_and_a_model_is_adopted_and_updated() {
        let (newer, catalog) = newer_alpha();
        let with_model = ALPHA.replace("---\n\n", "model: sonnet\n---\n\n");
        for (label, text) in [
            ("lf", with_model.clone()),
            ("crlf", with_model.replace('\n', "\r\n")),
        ] {
            let setup = Setup::new(&format!("bundled-adopt-earlier-{label}"));
            let dir = agent_defs::agents_dir(&setup.home);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("alpha.md"), &text).unwrap();
            let changes = setup.run(true, &catalog);
            assert_eq!(changes.adopted, ["alpha"], "{label}");
            assert_eq!(changes.updated, ["alpha"], "{label}");
            assert_eq!(changes.created, ["beta"], "{label}");
            assert_eq!(
                setup.read("alpha.md"),
                newer.replace("---\n\n", "model: sonnet\n---\n\n"),
                "{label}"
            );
            let mut names = setup.unchanged();
            names.sort();
            assert_eq!(names, ["alpha", "beta"], "{label}");
            assert_eq!(setup.run(true, &catalog), Changes::default(), "{label}");
            assert!(setup.leftovers().is_empty(), "{:?}", setup.leftovers());
        }
    }

    #[test]
    fn an_earlier_text_is_not_adopted_when_removed_or_switched_off() {
        let (_, catalog) = newer_alpha();
        let with_model = ALPHA.replace("---\n\n", "model: sonnet\n---\n\n");

        // The user deleted Hangar's copy: a file that appears later is theirs.
        let removed = Setup::new("bundled-adopt-earlier-removed");
        removed.run(true, &CATALOG);
        fs::remove_file(removed.file("alpha.md")).unwrap();
        removed.run(true, &CATALOG);
        fs::write(removed.file("alpha.md"), &with_model).unwrap();
        assert_eq!(removed.run(true, &catalog), Changes::default());
        assert_eq!(removed.read("alpha.md"), with_model);

        // Switched off: nothing is adopted, so nothing is deleted.
        let off = Setup::new("bundled-adopt-earlier-off");
        let dir = agent_defs::agents_dir(&off.home);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("alpha.md"), &with_model).unwrap();
        assert_eq!(off.run(false, &catalog), Changes::default());
        assert_eq!(off.read("alpha.md"), with_model);
        assert!(off.unchanged().is_empty());
    }

    #[test]
    fn every_shipped_hash_names_a_bundled_definition() {
        let mut seen = HashSet::new();
        for (name, hash) in SHIPPED {
            assert!(
                BUNDLED.iter().any(|bundled| bundled.name == name),
                "{name} is not bundled"
            );
            assert_eq!(hash.len(), 64, "{name}");
            assert!(
                hash.bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)),
                "{name}: {hash}"
            );
            assert!(seen.insert(hash), "{name}: {hash} twice");
        }
    }

    /// Changing a text in `src-tauri/bundled-agents` needs its new hash in [`SHIPPED`], with the
    /// old ones kept: only then is a copy of today's text taken back once it is no longer current.
    #[test]
    fn every_current_text_is_listed_as_shipped() {
        for bundled in &BUNDLED {
            let hash = copy_hash(&agent_defs::file_bytes(bundled.text));
            assert!(
                SHIPPED.contains(&(bundled.name, hash.as_str())),
                "add (\"{}\", \"{hash}\") to SHIPPED and keep the older entries",
                bundled.name
            );
        }
    }

    /// Switching off removes Hangar's copies, also one the user only gave a model.
    #[test]
    fn switching_off_removes_a_copy_with_a_model() {
        let setup = Setup::new("bundled-model-off");
        setup.run(true, &CATALOG);
        set_model(&setup, "alpha", Some("sonnet"));
        assert_eq!(setup.run(false, &CATALOG).removed, ["alpha", "beta"]);
        assert!(!setup.file("alpha.md").exists());
        assert!(setup.leftovers().is_empty(), "{:?}", setup.leftovers());
    }

    /// A leftover that carries a model is deleted only where the file under the name holds the
    /// same model; else the model would be lost.
    #[test]
    fn a_leftover_with_a_model_is_kept_unless_the_name_holds_it() {
        let setup = Setup::new("bundled-model-leftover");
        setup.run(true, &CATALOG);
        let dir = agent_defs::agents_dir(&setup.home);
        let with_model = ALPHA.replace("---\n\n", "model: opus\n---\n\n");
        let kept = dir.join(".alpha.md.1.0.old");
        fs::write(&kept, &with_model).unwrap();
        setup.run(true, &CATALOG);
        assert_eq!(fs::read_to_string(&kept).unwrap(), with_model);

        fs::write(setup.file("alpha.md"), &with_model).unwrap();
        setup.run(true, &CATALOG);
        assert!(!kept.exists());
        assert_eq!(setup.read("alpha.md"), with_model);
    }

    /// The copy in Codex CLI of a role the user gave a model stays as careful as before: it
    /// never displaces the user's own Codex CLI file of that name.
    #[test]
    fn a_copy_with_a_model_still_goes_to_codex_carefully() {
        use crate::agent_provision;
        use crate::codex_agents;
        let setup = Setup::new("bundled-model-codex");
        setup.run(true, &CATALOG);
        set_model(&setup, "alpha", Some("sonnet"));
        let codex = codex_agents::agents_dir(&setup.home);
        fs::create_dir_all(&codex).unwrap();
        let own = "name = \"alpha\"\ndescription = \"Mine\"\ndeveloper_instructions = \"Mine.\"\n";
        fs::write(codex.join("alpha.toml"), own).unwrap();

        let mut bundled = setup.unchanged();
        bundled.sort();
        assert_eq!(bundled, ["alpha", "beta"]);
        let summary = agent_provision::sync_with(
            &setup.home,
            &[],
            agent_models::DefProgram::Codex,
            true,
            &bundled,
        );
        assert!(summary.replaced.is_empty(), "{:?}", summary.replaced);
        assert_eq!(fs::read_to_string(codex.join("alpha.toml")).unwrap(), own);
        assert!(!codex.join("alpha.toml.bak").exists());
        assert!(codex.join("beta.toml").is_file());
    }

    #[test]
    fn crlf_and_a_damaged_manifest_are_handled() {
        let setup = Setup::new("bundled-crlf");
        let crlf = ALPHA.replace('\n', "\r\n");
        let catalog = [Bundled {
            name: "alpha",
            text: Box::leak(crlf.into_boxed_str()),
        }];
        setup.run(true, &catalog);
        assert_eq!(setup.read("alpha.md"), ALPHA);
        // A damaged manifest forgets Hangar's copies; switched off, nothing is adopted, so they
        // count as the user's and stay.
        fs::write(&setup.manifest, "{ not json").unwrap();
        assert!(setup.run(false, &catalog).removed.is_empty());
        assert_eq!(setup.read("alpha.md"), ALPHA);
    }
}
