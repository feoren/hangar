//! Hangar Drive, the separate sync and backup app (ADR 0024). Hangar only finds out whether it is
//! installed and set up, hands it a project folder through its `hangar-drive://add-folder` link and
//! reads the public list of the folders it syncs, to mark the project cards. Hangar Drive asks the
//! person to confirm every folder itself; nothing here adds a folder or writes a file of Hangar
//! Drive. The list is information only, never a permission: any program of the same user can write
//! it. The settings also bring up Hangar Drive's window ([`open`]): its program, as its link scheme
//! names it, started without arguments.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

/// The link scheme Hangar Drive registers for itself.
pub const SCHEME: &str = "hangar-drive";
/// Paths one status call may ask about; the overview asks for one per card.
pub const MAX_PATHS: usize = 256;
/// The only version of the folder list Hangar understands; any other means no marks.
const FOLDERS_CONTRACT: &str = "drive-folders 1";
/// The list is a few kilobytes; a larger file is not read at all.
const MAX_FOLDERS_BYTES: u64 = 1024 * 1024;
/// Entries read from the list at most.
const MAX_FOLDERS: usize = 4096;
/// Longer paths are refused before the file system is asked; Hangar Drive takes at most this many
/// bytes of decoded path.
const MAX_PATH_LEN: usize = 4096;
/// Hangar Drive refuses a longer add-folder link. A path within [`MAX_PATH_LEN`] always fits
/// (three characters per byte plus the prefix), so this is a last guard, not a second limit.
const MAX_LINK_LEN: usize = 12_320;
/// Hangar Drive keeps one proposal open and ignores new ones for 30 s after an outcome without an
/// add, so the same folder is not handed over again within this time.
const PROPOSAL_COOLDOWN: Duration = Duration::from_secs(30);

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DriveError {
    #[error("Only the main window may do this")]
    WrongWindow,
    #[error("The window is not focused")]
    NotFocused,
    #[error("Hangar Drive is not installed or not set up")]
    NotReady,
    #[error("Only an existing folder on a local drive can be backed up")]
    NotLocalFolder,
    #[error("Too many folders at once")]
    TooMany,
    #[error("The link for this folder would be too long")]
    LinkTooLong,
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error("Hangar Drive did not open: {0}")]
    Open(String),
    #[error("[hangar_drive_missing] Hangar Drive is not installed")]
    NotInstalled,
    #[error("[hangar_drive_start] Hangar Drive did not start")]
    Start,
}

impl Serialize for DriveError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// What Hangar Drive does with a folder. A state this version does not know is [`Self::Other`]:
/// the folder is still in Hangar Drive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FolderState {
    Active,
    Paused,
    Stopped,
    Other,
}

impl FolderState {
    fn parse(text: Option<&str>) -> Self {
        match text {
            Some("active") => Self::Active,
            Some("paused") => Self::Paused,
            Some("stopped") => Self::Stopped,
            _ => Self::Other,
        }
    }
}

/// One folder of Hangar Drive's list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveFolder {
    pub path: String,
    pub state: FolderState,
}

/// Hangar Drive's public list: whether it is set up, and the folders it syncs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveList {
    pub set_up: bool,
    pub folders: Vec<DriveFolder>,
}

/// What the window needs: whether to offer Hangar Drive at all (installed and set up), the home
/// folder for the window's own mirror of the path rules, and per asked path the state of the folder
/// in Hangar Drive that holds it (`None`: not in Hangar Drive) and whether Hangar Drive would
/// refuse the path as a new folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveStatus {
    pub ready: bool,
    pub home: Option<String>,
    pub marks: Vec<Option<FolderState>>,
    pub refused: Vec<bool>,
}

impl DriveStatus {
    fn not_ready(count: usize) -> Self {
        Self {
            ready: false,
            home: None,
            marks: vec![None; count],
            refused: vec![true; count],
        }
    }
}

/// The `hangar-drive://add-folder` link for one checked folder. Only [`add_folder_link`] makes
/// one, so the opener in desktop.rs can never be handed another address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveLink(String);

impl DriveLink {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The link for `path`: exactly one query parameter, no fragment. Every byte outside the RFC 3986
/// unreserved set is percent-encoded (a space as `%20`, never `+`), so `#`, `&`, `%` and `?` in a
/// folder name cannot end or split the parameter.
pub fn add_folder_link(path: &str) -> Result<DriveLink, DriveError> {
    let link = format!("{SCHEME}://add-folder?path={}", percent_encode(path));
    if link.len() > MAX_LINK_LEN {
        return Err(DriveError::LinkTooLong);
    }
    Ok(DriveLink(link))
}

fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 3);
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The program in a shell open command such as `"C:\x\hangar-drive.exe" "%1"`: the quoted first
/// part, or the first word when it has no quotes. Only an absolute path to an `.exe` counts.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn command_program(command: &str) -> Option<PathBuf> {
    let command = command.trim();
    let program = if let Some(rest) = command.strip_prefix('"') {
        &rest[..rest.find('"')?]
    } else {
        command.split_whitespace().next()?
    };
    if program.chars().any(char::is_control) {
        return None;
    }
    let path = PathBuf::from(program);
    let exe = path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"));
    (exe && absolute(program, true)).then_some(path)
}

/// Whether the open command passes the link and nothing else: after its program comes exactly
/// `"%1"`, the form Hangar Drive registers (`"<exe>" "%1"`). Only then does starting the program
/// with the link as its one argument ([`crate::desktop::start_drive_link`]) do what the shell
/// would do for the scheme.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn passes_only_the_link(command: &str) -> bool {
    let command = command.trim();
    let rest = if let Some(quoted) = command.strip_prefix('"') {
        quoted.find('"').map(|end| &quoted[end + 1..])
    } else {
        command.find(char::is_whitespace).map(|end| &command[end..])
    };
    rest.is_some_and(|rest| rest.starts_with(char::is_whitespace) && rest.trim() == "\"%1\"")
}

/// Hangar Drive's program, as the open command of its link scheme names it. Only
/// [`DriveProgram::from_open_command`] makes one, so the starter in desktop.rs can never be handed
/// another program.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct DriveProgram {
    path: PathBuf,
    /// [`passes_only_the_link`] for the command it came from.
    takes_link: bool,
}

impl DriveProgram {
    /// The program of the scheme's open command ([`command_program`]: an absolute `.exe`, not on a
    /// share), judged by its text alone.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn from_open_command(command: &str) -> Option<Self> {
        command_program(command).map(|path| Self {
            path,
            takes_link: passes_only_the_link(command),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Whether an add-folder link may be handed to this program as its one argument: its open
    /// command is exactly `"<exe>" "%1"`. Another form (more arguments) gets no link.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn takes_link(&self) -> bool {
        self.takes_link
    }
}

/// A character Hangar Drive refuses anywhere in a folder's path: it drops an add-folder link
/// whose decoded path holds one, without a word, so Hangar never offers such a folder. Hangar
/// Drive's list, not Unicode's: invisible format characters, the bidi controls, the spaces other
/// than U+0020 (no-break, en, em, thin, ideographic, ...), the line and paragraph separators,
/// variation selectors and the Hangul fillers. Used for the hand-over only; the general rule for
/// shown text is `text::is_invisible`, which this list does not change. Mirrored in
/// `src/hangarDrive.ts` (`refusedByDrive`).
pub fn refused_by_drive(c: char) -> bool {
    matches!(
        c,
        '\u{00A0}'
            | '\u{00AD}'
            | '\u{034F}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061C}'
            | '\u{06DD}'
            | '\u{070F}'
            | '\u{0890}'..='\u{0891}'
            | '\u{08E2}'
            | '\u{115F}'..='\u{1160}'
            | '\u{1680}'
            | '\u{180E}'
            | '\u{2000}'..='\u{200F}'
            | '\u{2028}'..='\u{202F}'
            | '\u{205F}'..='\u{2064}'
            | '\u{2066}'..='\u{206F}'
            | '\u{3000}'
            | '\u{3164}'
            | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}'
            | '\u{FFA0}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{110BD}'
            | '\u{110CD}'
            | '\u{13430}'..='\u{1343F}'
            | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}'
            | '\u{E0100}'..='\u{E01EF}'
    )
}

/// The parts of a local absolute path, for comparing; `None` for anything else (relative, UNC
/// or device paths, `..`, control characters and the characters of [`refused_by_drive`]). On
/// Windows `/` counts as `\`, a leading `\\?\` before a drive letter is dropped and the parts are
/// compared without case, as NTFS does.
fn parts(path: &str, windows: bool) -> Option<Vec<String>> {
    if path.is_empty()
        || path.len() > MAX_PATH_LEN
        || path.chars().any(|c| c.is_control() || refused_by_drive(c))
    {
        return None;
    }
    let parts: Vec<String> = if windows {
        let path = path
            .strip_prefix(r"\\?\")
            .unwrap_or(path)
            .replace('/', "\\");
        let bytes = path.as_bytes();
        // `C:` alone or `C:\…`; `C:x` is relative to the drive's own current folder.
        let drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
        if !drive || (bytes.len() > 2 && bytes[2] != b'\\') {
            return None;
        }
        path.split('\\')
            .filter(|part| !part.is_empty() && *part != ".")
            .map(str::to_lowercase)
            .collect()
    } else {
        if !path.starts_with('/') {
            return None;
        }
        path.split('/')
            .filter(|part| !part.is_empty() && *part != ".")
            .map(str::to_owned)
            .collect()
    };
    (!parts.iter().any(|part| part == "..")).then_some(parts)
}

fn absolute(path: &str, windows: bool) -> bool {
    !(windows && (path.starts_with(r"\\") || path.starts_with("//")))
        && parts(path, windows).is_some()
}

/// Whether `project` equals `folder` or lies inside it, part by part: `C:\a\proj2` is not inside
/// `C:\a\proj`.
pub fn covers(folder: &str, project: &str, windows: bool) -> bool {
    match (parts(folder, windows), parts(project, windows)) {
        (Some(folder), Some(project)) => {
            !folder.is_empty() && project.len() >= folder.len() && project[..folder.len()] == folder
        }
        _ => false,
    }
}

/// The state of the innermost listed folder that holds `project`.
pub fn mark(folders: &[DriveFolder], project: &str, windows: bool) -> Option<FolderState> {
    folders
        .iter()
        .filter(|folder| covers(&folder.path, project, windows))
        .max_by_key(|folder| parts(&folder.path, windows).map_or(0, |parts| parts.len()))
        .map(|folder| folder.state)
}

/// Hangar Drive's list, `None` for broken JSON or another contract. Only `setUp: true` counts as
/// set up. A missing folder list gives no folders; an entry without a usable path is left out, an
/// unknown state is [`FolderState::Other`].
pub fn parse_list(bytes: &[u8]) -> Option<DriveList> {
    let value = serde_json::from_slice::<Value>(bytes).ok()?;
    if value.get("contract").and_then(Value::as_str) != Some(FOLDERS_CONTRACT) {
        return None;
    }
    let set_up = value.get("setUp").and_then(Value::as_bool) == Some(true);
    let folders = value
        .get("folders")
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |list| parse_entries(list));
    Some(DriveList { set_up, folders })
}

/// The folders of Hangar Drive's list; none where [`parse_list`] gives no list.
pub fn parse_folders(bytes: &[u8]) -> Vec<DriveFolder> {
    parse_list(bytes).map_or_else(Vec::new, |list| list.folders)
}

fn parse_entries(list: &[Value]) -> Vec<DriveFolder> {
    list.iter()
        .take(MAX_FOLDERS)
        .filter_map(|entry| {
            let path = entry.get("path")?.as_str()?;
            parts(path, cfg!(windows))?;
            Some(DriveFolder {
                path: path.to_owned(),
                state: FolderState::parse(entry.get("state").and_then(Value::as_str)),
            })
        })
        .collect()
}

/// `<config_local_dir>/Hangar Drive/public/folders.json`, the file the release build of Hangar
/// Drive (0.2.0 and later) writes on every start; its debug builds write under `dev/public/`,
/// which is never read. `config_local_dir` is the same folder as `data_local_dir` on Windows
/// (`%LOCALAPPDATA%`) and macOS (`~/Library/Application Support`), but not on Linux
/// (`$XDG_CONFIG_HOME` or `~/.config`), where Hangar Drive writes it.
pub fn folders_file() -> Option<PathBuf> {
    dirs::config_local_dir().map(|dir| dir.join("Hangar Drive").join("public").join("folders.json"))
}

/// The list in `file`; `None` when it is missing, too large, unreadable or not [`parse_list`]'s.
pub fn read_list(file: &Path) -> Option<DriveList> {
    let handle = fs::File::open(file).ok()?;
    let mut bytes = Vec::new();
    // One byte more than allowed tells a file that is too large from one that just fits.
    if handle
        .take(MAX_FOLDERS_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_err()
        || bytes.len() as u64 > MAX_FOLDERS_BYTES
    {
        return None;
    }
    parse_list(&bytes)
}

/// The folders in `file`; none where [`read_list`] gives no list.
pub fn read_folders(file: &Path) -> Vec<DriveFolder> {
    read_list(file).map_or_else(Vec::new, |list| list.folders)
}

/// The list of a Hangar Drive that can take a folder: its scheme is registered and its public list
/// says it is set up. Hangar Drive 0.1.0 writes no list and drops add-folder links silently, and an
/// uninstall can leave the list behind, so both are needed.
fn ready_list() -> Option<DriveList> {
    if !installed() || !takes_links() {
        return None;
    }
    folders_file()
        .and_then(|file| read_list(&file))
        .filter(|list| list.set_up)
}

/// The local form of a canonical path: on Windows without the `\\?\` that `canonicalize` adds,
/// and only when a drive letter follows (a network share comes back as `\\?\UNC\…`).
fn local_form(canonical: &str, windows: bool) -> Option<String> {
    let text = if windows {
        canonical.strip_prefix(r"\\?\").unwrap_or(canonical)
    } else {
        canonical
    };
    absolute(text, windows).then(|| text.to_owned())
}

/// A part of a Windows path that Hangar Drive refuses: a reserved device name (also with an
/// extension, `CON.txt`) or a name that ends in a dot or a space, which Windows would drop.
fn awkward_windows_part(part: &str) -> bool {
    if part.ends_with('.') || part.ends_with(' ') {
        return true;
    }
    crate::text::is_reserved_on_windows(part)
}

/// Whether a path from the window may be offered to Hangar Drive before the file system is asked:
/// local and absolute, no control characters, no UNC or device path, no `..`, no part starting
/// with a dot (`.git`, `.ssh`); on Windows also no reserved device name and no part ending in a
/// dot or a space.
pub fn plain_folder(path: &str, windows: bool) -> bool {
    let separators: &[char] = if windows { &['\\', '/'] } else { &['/'] };
    absolute(path, windows)
        && !path
            .split(separators)
            .skip(1)
            .any(|part| part.starts_with('.') || (windows && awkward_windows_part(part)))
}

/// Whether `path` is the home folder or lies directly in it (`C:\Users\a\Documents`), part by
/// part, without case on Windows. Hangar Drive refuses a direct child of the home folder; Hangar
/// refuses the home folder itself too. Deeper folders (`C:\Users\a\Documents\proj`) are fine.
pub fn home_or_its_child(path: &str, home: &str, windows: bool) -> bool {
    match (parts(path, windows), parts(home, windows)) {
        (Some(path), Some(home)) => {
            (path.len() == home.len() || path.len() == home.len() + 1)
                && path[..home.len()] == home[..]
        }
        _ => false,
    }
}

/// The home folder as Hangar Drive compares it: canonical, in its local form; the raw one where it
/// cannot be canonicalized.
pub fn home_folder() -> Option<String> {
    let home = dirs::home_dir()?;
    let canonical = fs::canonicalize(&home).unwrap_or(home);
    local_form(canonical.to_str()?, cfg!(windows))
}

/// `FILE_ATTRIBUTE_HIDDEN` or `FILE_ATTRIBUTE_SYSTEM` is set, or the attributes could not be read
/// (`INVALID_FILE_ATTRIBUTES`), which counts as marked, as in Hangar Drive.
#[cfg(windows)]
pub fn hidden_or_system(attributes: u32) -> bool {
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM, INVALID_FILE_ATTRIBUTES,
    };
    attributes == INVALID_FILE_ATTRIBUTES
        || attributes & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0
}

/// The folders whose attributes Hangar Drive checks for `folder`: the folder itself, and each of
/// its parents that lies strictly below the home folder (`C:\Users\a\AppData` for
/// `C:\Users\a\AppData\Local\x`), never the home folder or anything above or outside it.
#[cfg(windows)]
pub fn attribute_targets(folder: &Path, home: Option<&str>) -> Vec<PathBuf> {
    let below_home = |parent: &Path| {
        home.zip(parent.to_str())
            .is_some_and(|(home, parent)| covers(home, parent, true) && !covers(parent, home, true))
    };
    let mut targets = vec![folder.to_path_buf()];
    targets.extend(
        folder
            .ancestors()
            .skip(1)
            .filter(|parent| below_home(parent))
            .map(Path::to_path_buf),
    );
    targets
}

/// The attributes of `path`; `INVALID_FILE_ATTRIBUTES` when they cannot be read.
#[cfg(windows)]
fn file_attributes(path: &Path) -> u32 {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetFileAttributesW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: `wide` is a NUL-terminated UTF-16 string that outlives the call, and
    // GetFileAttributesW only reads it.
    unsafe { GetFileAttributesW(wide.as_ptr()) }
}

/// The folder as Hangar Drive gets it: an existing directory on a local fixed drive, resolved, and
/// none Hangar Drive refuses (ADR 0024): no part starting with a dot, neither the home folder nor
/// a direct child of it, and on Windows no hidden or system folder (the folder itself and its
/// parents below the home folder).
pub fn checked_folder(path: &str) -> Result<String, DriveError> {
    let windows = cfg!(windows);
    if !plain_folder(path, windows) {
        return Err(DriveError::NotLocalFolder);
    }
    let folder = resolved_folder(path)?;
    if plain_folder(&folder, windows) && !guarded(&folder, home_folder().as_deref()) {
        Ok(folder)
    } else {
        Err(DriveError::NotLocalFolder)
    }
}

/// `path` canonicalized, in its local form, when it is an existing directory on a local fixed
/// drive.
fn resolved_folder(path: &str) -> Result<String, DriveError> {
    let canonical = fs::canonicalize(path).map_err(|_| DriveError::NotLocalFolder)?;
    if !canonical.is_dir() || !crate::gate::local_fixed_drive(&canonical) {
        return Err(DriveError::NotLocalFolder);
    }
    let text = canonical.to_str().ok_or(DriveError::NotLocalFolder)?;
    local_form(text, cfg!(windows)).ok_or(DriveError::NotLocalFolder)
}

/// Whether Hangar Drive refuses the canonical `folder` for where it lies: the home folder or a
/// direct child of it, or on Windows a hidden or system folder.
fn guarded(folder: &str, home: Option<&str>) -> bool {
    home.is_some_and(|home| home_or_its_child(folder, home, cfg!(windows)))
        || hidden_or_system_folder(folder, home)
}

/// Whether the folder, or a folder between it and the home folder, is hidden or a system folder.
#[cfg(windows)]
fn hidden_or_system_folder(folder: &str, home: Option<&str>) -> bool {
    attribute_targets(Path::new(folder), home)
        .iter()
        .any(|target| hidden_or_system(file_attributes(target)))
}

/// Hidden and system folders are a Windows attribute; elsewhere Hangar Drive checks none.
#[cfg(not(windows))]
fn hidden_or_system_folder(_folder: &str, _home: Option<&str>) -> bool {
    false
}

/// When each folder was last handed to Hangar Drive, so a second click within
/// [`PROPOSAL_COOLDOWN`] does not send a proposal Hangar Drive would only ignore.
#[derive(Debug, Default)]
pub struct Proposals {
    sent: HashMap<String, Instant>,
}

impl Proposals {
    /// Whether `folder` may be handed over at `now`; records it when it may.
    pub fn allow(&mut self, folder: &str, now: Instant) -> bool {
        self.sent
            .retain(|_, at| now.saturating_duration_since(*at) < PROPOSAL_COOLDOWN);
        if self.sent.contains_key(folder) {
            return false;
        }
        self.sent.insert(folder.to_owned(), now);
        true
    }

    /// Forgets `folder` after its link did not open, so the next click tries again at once.
    pub fn forget(&mut self, folder: &str) {
        self.sent.remove(folder);
    }
}

fn with_proposals<T>(action: impl FnOnce(&mut Proposals) -> T) -> T {
    action(
        PROPOSALS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get_or_insert_with(Proposals::default),
    )
}

static PROPOSALS: Mutex<Option<Proposals>> = Mutex::new(None);

/// The existing program the open command of Hangar Drive's link scheme in
/// `HKCU\Software\Classes` names, unless it lies in a sync root (`sync_root::inside`): another
/// device of the account could replace it there, so such a Hangar Drive counts as not installed,
/// and neither its window nor an add-folder link (which the scheme would start it for) is
/// offered. Windows only: on Linux `xdg-mime` names a desktop entry, not a program, and macOS has
/// no Hangar Drive yet, so neither has a program Hangar could start.
pub fn program() -> Option<DriveProgram> {
    #[cfg(windows)]
    {
        use crate::install_source::registry::{open, raw_string_value};
        use windows_sys::Win32::System::Registry::HKEY_CURRENT_USER;

        let key = format!(r"Software\Classes\{SCHEME}\shell\open\command");
        open(HKEY_CURRENT_USER, &key, 0)
            .and_then(|key| raw_string_value(&key, ""))
            .and_then(|command| DriveProgram::from_open_command(&command))
            .filter(|program| program.path().is_file() && !crate::sync_root::inside(program.path()))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Whether the release build of Hangar Drive is installed for this user.
///
/// Windows: the open command of its link scheme in `HKCU\Software\Classes` names an existing
/// program ([`program`]). Linux: `xdg-mime` names a handler for the scheme. macOS: not shipped
/// yet, so never.
pub fn installed() -> bool {
    #[cfg(windows)]
    {
        program().is_some()
    }
    #[cfg(target_os = "macos")]
    {
        false
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let scheme = format!("x-scheme-handler/{SCHEME}");
        crate::bounded_output::output_within(
            "xdg-mime",
            &["query", "default", &scheme],
            crate::bounded_output::TOOL_LIMIT,
        )
        .is_some_and(|output| !String::from_utf8_lossy(&output).trim().is_empty())
    }
}

/// Whether Hangar Drive can take a folder and, per path, the state of the folder that holds it and
/// whether Hangar Drive would refuse the path. Without a ready Hangar Drive the window shows
/// nothing of it.
pub fn status(paths: &[String]) -> Result<DriveStatus, DriveError> {
    if paths.len() > MAX_PATHS {
        return Err(DriveError::TooMany);
    }
    let Some(list) = ready_list() else {
        return Ok(DriveStatus::not_ready(paths.len()));
    };
    Ok(DriveStatus {
        ready: true,
        home: home_folder(),
        marks: paths
            .iter()
            .map(|path| mark(&list.folders, path, cfg!(windows)))
            .collect(),
        refused: paths
            .iter()
            .map(|path| checked_folder(path).is_err())
            .collect(),
    })
}

/// Hands `path` to Hangar Drive, which asks the person whether to back it up. Called once per
/// click, never on its own. A folder handed over less than [`PROPOSAL_COOLDOWN`] ago is not sent
/// again: Hangar Drive's question for it is still open, or Hangar Drive would ignore it.
pub fn add_folder(path: &str) -> Result<(), DriveError> {
    if ready_list().is_none() {
        return Err(DriveError::NotReady);
    }
    let folder = checked_folder(path)?;
    let link = add_folder_link(&folder)?;
    if !with_proposals(|proposals| proposals.allow(&folder, Instant::now())) {
        return Ok(());
    }
    hand_over(&link).inspect_err(|_| with_proposals(|proposals| proposals.forget(&folder)))
}

/// Whether an add-folder link can reach Hangar Drive. Windows: its [`program`] takes the link as
/// its one argument ([`DriveProgram::takes_link`]), since Hangar starts it itself. Elsewhere the
/// platform's opener hands the link over.
fn takes_links() -> bool {
    #[cfg(windows)]
    {
        program().is_some_and(|program| program.takes_link())
    }
    #[cfg(not(windows))]
    {
        true
    }
}

/// Hands `link` to Hangar Drive. Windows: Hangar starts the scheme's [`program`] itself with the
/// link as its one argument, as the open command `"<exe>" "%1"` would, so the start gets the
/// second sync root look and the user's own environment like [`open`]; a program in a sync root
/// or with another open command is refused (`[hangar_drive_start]`). Linux: through `xdg-open`,
/// which starts the desktop entry `xdg-mime` names with an environment `child_env::scrub`
/// cleaned, not the sibling one (ADR 0024, addendum).
fn hand_over(link: &DriveLink) -> Result<(), DriveError> {
    #[cfg(windows)]
    {
        let program = program().ok_or(DriveError::NotInstalled)?;
        crate::desktop::start_drive_link(&program, link).map_err(|error| {
            eprintln!("hangar: Hangar Drive did not take the folder: {error}");
            DriveError::Start
        })
    }
    #[cfg(not(windows))]
    {
        crate::desktop::open_drive_link(link).map_err(|error| DriveError::Open(error.to_string()))
    }
}

/// Brings up Hangar Drive's window: starts its [`program`] without arguments. A running Hangar
/// Drive takes the second start over through its single instance and shows its window; a first
/// start without its autostart argument shows the window as well. Called once per click.
pub fn open() -> Result<(), DriveError> {
    let program = program().ok_or(DriveError::NotInstalled)?;
    crate::desktop::start_hangar_drive(&program).map_err(|error| {
        eprintln!("hangar: Hangar Drive did not start: {error}");
        DriveError::Start
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn decode(text: &str) -> String {
        let bytes = text.as_bytes();
        let mut out = Vec::new();
        let mut index = 0;
        while index < bytes.len() {
            if bytes[index] == b'%' {
                let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap();
                out.push(u8::from_str_radix(hex, 16).unwrap());
                index += 3;
            } else {
                out.push(bytes[index]);
                index += 1;
            }
        }
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn the_link_encodes_every_special_character() {
        let path = r"C:\Users\Jörg Müller\a#b&c%d?e+f=g";
        let link = add_folder_link(path).unwrap();
        let text = link.as_str();
        let value = text
            .strip_prefix("hangar-drive://add-folder?path=")
            .unwrap();
        assert_eq!(
            value,
            "C%3A%5CUsers%5CJ%C3%B6rg%20M%C3%BCller%5Ca%23b%26c%25d%3Fe%2Bf%3Dg"
        );
        assert!(!value.contains(['#', '&', ' ', '?', '+', '=']));
        assert_eq!(decode(value), path);
    }

    #[test]
    fn the_link_keeps_unreserved_characters_and_unix_paths() {
        let link = add_folder_link("/home/a/my-proj_1.0~x").unwrap();
        assert_eq!(
            link.as_str(),
            "hangar-drive://add-folder?path=%2Fhome%2Fa%2Fmy-proj_1.0~x"
        );
    }

    #[test]
    fn the_longest_path_still_gives_a_link_within_the_limit() {
        let longest = "\u{e4}".repeat(MAX_PATH_LEN / 2);
        assert_eq!(longest.len(), MAX_PATH_LEN);
        let link = add_folder_link(&longest).unwrap();
        assert!(link.as_str().len() <= MAX_LINK_LEN);
        assert_eq!(
            add_folder_link(&"a%".repeat(MAX_LINK_LEN / 2)),
            Err(DriveError::LinkTooLong)
        );
    }

    #[test]
    fn a_plus_is_encoded_and_the_link_has_one_parameter_and_no_fragment() {
        let link = add_folder_link(r"C:\a+b#c&path=d").unwrap();
        let text = link.as_str();
        assert!(text.ends_with("C%3A%5Ca%2Bb%23c%26path%3Dd"), "{text}");
        assert_eq!(text.matches('?').count(), 1);
        assert_eq!(text.matches('=').count(), 1);
        assert!(!text.contains(['#', '&', '+']));
    }

    #[test]
    fn reserved_names_and_trailing_dots_or_spaces_are_refused_on_windows() {
        for path in [
            r"C:\CON",
            r"C:\a\con",
            r"C:\a\Nul.txt",
            r"C:\a\aux.tar.gz",
            r"C:\a\COM1\b",
            r"C:\a\lpt9",
            r"C:\a\COM0",
            "C:\\a\\lpt\u{b2}.txt",
            r"C:\a\conin$",
            r"C:\a\prn .txt",
            r"C:\a\proj.",
            r"C:\a\proj \b",
            "C:/a/proj./b",
        ] {
            assert!(!plain_folder(path, true), "{path:?}");
        }
        for path in [
            r"C:\a\console",
            r"C:\a\com10",
            r"C:\a\lpt",
            r"C:\a\my proj",
            r"C:\a\v1.2",
            r"C:\",
        ] {
            assert!(plain_folder(path, true), "{path:?}");
        }
        assert!(plain_folder("/home/a/con", false));
        assert!(plain_folder("/home/a/proj.", false));
    }

    #[test]
    fn the_same_folder_is_handed_over_once_per_cooldown() {
        let start = Instant::now();
        let mut proposals = Proposals::default();
        assert!(proposals.allow(r"C:\a", start));
        assert!(!proposals.allow(r"C:\a", start + Duration::from_secs(29)));
        assert!(proposals.allow(r"C:\b", start + Duration::from_secs(1)));
        assert!(proposals.allow(r"C:\a", start + PROPOSAL_COOLDOWN));
        assert!(!proposals.allow(r"C:\a", start + PROPOSAL_COOLDOWN));
        proposals.forget(r"C:\a");
        assert!(proposals.allow(r"C:\a", start + PROPOSAL_COOLDOWN));
    }

    #[test]
    fn plain_folders_are_local_and_absolute() {
        assert!(plain_folder(r"C:\a\proj", true));
        assert!(plain_folder("C:/a/proj", true));
        assert!(plain_folder(r"C:\", true));
        assert!(plain_folder("/home/a/proj", false));

        for path in [
            "",
            r"a\proj",
            r"\a\proj",
            "C:proj",
            r"\\server\share\proj",
            "//server/share/proj",
            r"\\?\C:\a",
            r"\\.\C:\a",
            r"\\?\UNC\server\share",
            r"C:\a\..\b",
            "C:\\a\nb",
            "C:\\a\u{7}",
        ] {
            assert!(!plain_folder(path, true), "{path:?}");
        }
        for path in ["", "home/a", "./a", "/a/../b", "/a\u{0}b", "/a\tb"] {
            assert!(!plain_folder(path, false), "{path:?}");
        }
        assert!(!plain_folder(
            &format!("C:\\{}", "a".repeat(MAX_PATH_LEN)),
            true
        ));
    }

    #[test]
    fn canonical_paths_lose_the_verbatim_prefix_but_not_a_share() {
        assert_eq!(
            local_form(r"\\?\C:\a\proj", true).as_deref(),
            Some(r"C:\a\proj")
        );
        assert_eq!(local_form(r"\\?\UNC\server\share\proj", true), None);
        assert_eq!(
            local_form("/home/a/proj", false).as_deref(),
            Some("/home/a/proj")
        );
    }

    #[test]
    fn checked_folders_exist_and_are_folders() {
        let dir = TempDir::new("drive-check");
        let folder = dir.path().join("my proj");
        fs::create_dir_all(&folder).unwrap();
        let file = dir.path().join("note.txt");
        fs::write(&file, "x").unwrap();

        let resolved = resolved_folder(folder.to_str().unwrap()).unwrap();
        assert!(Path::new(&resolved).is_dir());
        assert!(!resolved.starts_with(r"\\"));
        assert!(!guarded(&resolved, None));
        assert_eq!(
            resolved_folder(file.to_str().unwrap()),
            Err(DriveError::NotLocalFolder)
        );
        let missing = dir.path().join("missing");
        assert_eq!(
            resolved_folder(missing.to_str().unwrap()),
            Err(DriveError::NotLocalFolder)
        );
        assert_eq!(checked_folder("relative"), Err(DriveError::NotLocalFolder));
        // Test folders live under `tests/.tmp`, a part starting with a dot.
        assert_eq!(
            checked_folder(folder.to_str().unwrap()),
            Err(DriveError::NotLocalFolder)
        );
    }

    #[test]
    fn parts_starting_with_a_dot_are_refused_at_any_level() {
        for path in [
            r"C:\a\.git",
            r"C:\.config\proj",
            r"C:\a\.hidden\proj",
            r"C:\a\.\proj",
            "C:/a/.ssh",
        ] {
            assert!(!plain_folder(path, true), "{path:?}");
        }
        for path in ["/home/a/.config", "/home/.a/proj", "/a/./b"] {
            assert!(!plain_folder(path, false), "{path:?}");
        }
        assert!(plain_folder(r"C:\a\proj.d\v1.2", true));
        assert!(plain_folder("/home/a/proj.d", false));
    }

    #[test]
    fn the_home_folder_and_its_direct_children_are_refused() {
        let home = r"C:\Users\Jörg";
        assert!(home_or_its_child(r"C:\Users\Jörg", home, true));
        assert!(home_or_its_child(r"c:\users\jÖrg\", home, true));
        assert!(home_or_its_child(r"C:\Users\Jörg\Documents", home, true));
        assert!(home_or_its_child("C:/USERS/jörg/Desktop", home, true));
        assert!(!home_or_its_child(
            r"C:\Users\Jörg\Documents\proj",
            home,
            true
        ));
        assert!(!home_or_its_child(r"C:\Users", home, true));
        assert!(!home_or_its_child(r"C:\Users\Jörg2", home, true));
        assert!(!home_or_its_child(r"D:\Users\Jörg\proj", home, true));

        assert!(home_or_its_child("/home/a", "/home/a", false));
        assert!(home_or_its_child("/home/a/proj", "/home/a/", false));
        assert!(!home_or_its_child("/home/A/proj", "/home/a", false));
        assert!(!home_or_its_child("/home/a/work/proj", "/home/a", false));
        assert!(!home_or_its_child("/home", "/home/a", false));
    }

    #[cfg(windows)]
    #[test]
    fn hidden_and_system_bits_or_unreadable_attributes_are_refused() {
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN,
            FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_SYSTEM, INVALID_FILE_ATTRIBUTES,
        };
        assert!(!hidden_or_system(FILE_ATTRIBUTE_DIRECTORY));
        assert!(!hidden_or_system(
            FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_ARCHIVE
        ));
        assert!(hidden_or_system(
            FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_HIDDEN
        ));
        assert!(hidden_or_system(
            FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_SYSTEM
        ));
        assert!(hidden_or_system(INVALID_FILE_ATTRIBUTES));
    }

    #[cfg(windows)]
    #[test]
    fn attributes_are_checked_on_the_folder_and_its_parents_below_home() {
        let home = Some(r"C:\Users\a");
        assert_eq!(
            attribute_targets(Path::new(r"C:\Users\a\AppData\Local\x"), home),
            [
                PathBuf::from(r"C:\Users\a\AppData\Local\x"),
                PathBuf::from(r"C:\Users\a\AppData\Local"),
                PathBuf::from(r"C:\Users\a\AppData"),
            ]
        );
        assert_eq!(
            attribute_targets(Path::new(r"D:\Data\x"), home),
            [PathBuf::from(r"D:\Data\x")]
        );
        assert_eq!(
            attribute_targets(Path::new(r"C:\Users\a\work\x"), None),
            [PathBuf::from(r"C:\Users\a\work\x")]
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_real_hidden_folder_is_refused() {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN};

        let dir = TempDir::new("drive-hidden");
        let plain = dir.path().join("plain");
        let hidden = dir.path().join("hidden");
        fs::create_dir_all(&plain).unwrap();
        fs::create_dir_all(&hidden).unwrap();
        let wide: Vec<u16> = hidden.as_os_str().encode_wide().chain(Some(0)).collect();
        // SAFETY: `wide` is a NUL-terminated UTF-16 path that outlives the call.
        assert_ne!(
            unsafe { SetFileAttributesW(wide.as_ptr(), FILE_ATTRIBUTE_HIDDEN) },
            0
        );

        let plain = resolved_folder(plain.to_str().unwrap()).unwrap();
        let hidden = resolved_folder(hidden.to_str().unwrap()).unwrap();
        assert!(!guarded(&plain, None));
        assert!(guarded(&hidden, None));
        assert!(hidden_or_system(file_attributes(
            &dir.path().join("missing")
        )));
    }

    #[test]
    fn the_home_folder_is_guarded() {
        let home = home_folder().unwrap();
        assert!(guarded(&home, Some(&home)));
    }

    #[test]
    fn a_folder_covers_itself_and_what_lies_inside() {
        assert!(covers(r"C:\a\proj", r"C:\a\proj", true));
        assert!(covers(r"C:\a\proj", r"C:\a\proj\src", true));
        assert!(covers(r"C:\a\proj\", r"C:\a\proj", true));
        assert!(covers(r"c:\A\Proj", r"C:\a\PROJ\src", true));
        assert!(covers("C:/a/proj", r"C:\a\proj\src", true));
        assert!(covers(r"\\?\C:\a\proj", r"C:\a\proj", true));
        assert!(covers(r"C:\", r"C:\a", true));

        assert!(!covers(r"C:\a\proj", r"C:\a\proj2", true));
        assert!(!covers(r"C:\a\proj", r"C:\a", true));
        assert!(!covers(r"C:\a\proj", r"D:\a\proj", true));
        assert!(!covers(r"\\server\share", r"\\server\share\x", true));
        assert!(!covers("a", r"C:\a", true));
    }

    #[test]
    fn unix_paths_compare_with_case() {
        assert!(covers("/home/a/proj", "/home/a/proj/src", false));
        assert!(!covers("/home/a/proj", "/home/a/Proj", false));
        assert!(!covers("/home/a/proj", "/home/a/proj2", false));
        assert!(!covers("home/a", "/home/a", false));
        assert!(!covers("/", "/home", false));
    }

    #[test]
    fn the_innermost_folder_gives_the_mark() {
        let folders = [
            DriveFolder {
                path: r"C:\a".into(),
                state: FolderState::Active,
            },
            DriveFolder {
                path: r"C:\a\proj".into(),
                state: FolderState::Paused,
            },
        ];
        assert_eq!(
            mark(&folders, r"C:\a\proj\src", true),
            Some(FolderState::Paused)
        );
        assert_eq!(
            mark(&folders, r"C:\a\other", true),
            Some(FolderState::Active)
        );
        assert_eq!(mark(&folders, r"D:\a", true), None);
    }

    fn sample(path: &str) -> String {
        serde_json::json!({
            "contract": "drive-folders 1",
            "appVersion": "0.1.0",
            "updated": 1_764_300_000_000_u64,
            "setUp": true,
            "folders": [
                { "path": path, "name": "proj", "state": "active" },
                { "path": path, "name": "proj", "state": "paused" },
                { "path": path, "name": "proj", "state": "stopped" },
                { "path": path, "name": "proj", "state": "syncing-later" },
                { "path": path, "name": "proj" },
                { "path": "relative", "state": "active" },
                { "path": 42, "state": "active" },
                { "name": "no path" },
                "not an object"
            ]
        })
        .to_string()
    }

    fn local_sample_path() -> &'static str {
        if cfg!(windows) {
            r"C:\a\proj"
        } else {
            "/a/proj"
        }
    }

    #[test]
    fn the_folder_list_keeps_usable_entries_and_tolerates_unknown_states() {
        let folders = parse_folders(sample(local_sample_path()).as_bytes());
        let states: Vec<FolderState> = folders.iter().map(|folder| folder.state).collect();
        assert_eq!(
            states,
            [
                FolderState::Active,
                FolderState::Paused,
                FolderState::Stopped,
                FolderState::Other,
                FolderState::Other,
            ]
        );
        assert!(folders
            .iter()
            .all(|folder| folder.path == local_sample_path()));
    }

    #[test]
    fn only_a_list_that_is_set_up_counts() {
        let list = parse_list(sample(local_sample_path()).as_bytes()).unwrap();
        assert!(list.set_up);
        assert_eq!(list.folders.len(), 5);

        let before_setup = br#"{"contract":"drive-folders 1","setUp":false,"folders":[]}"#;
        assert_eq!(
            parse_list(before_setup),
            Some(DriveList {
                set_up: false,
                folders: Vec::new()
            })
        );
        for text in [
            r#"{"contract":"drive-folders 1","folders":[]}"#,
            r#"{"contract":"drive-folders 1","setUp":"true","folders":[]}"#,
            r#"{"contract":"drive-folders 1","setUp":1,"folders":[]}"#,
        ] {
            assert!(!parse_list(text.as_bytes()).unwrap().set_up, "{text}");
        }
        assert!(
            parse_list(br#"{"contract":"drive-folders 1","setUp":true}"#)
                .unwrap()
                .folders
                .is_empty()
        );
        assert_eq!(
            parse_list(br#"{"contract":"drive-folders 2","setUp":true,"folders":[]}"#),
            None
        );
        assert_eq!(parse_list(br#"{"setUp":true,"folders":[]}"#), None);
        assert_eq!(parse_list(b"{ not json"), None);
    }

    #[test]
    fn a_missing_file_gives_no_list() {
        let dir = TempDir::new("drive-list");
        let file = dir.path().join("folders.json");
        assert_eq!(read_list(&file), None);
        fs::write(&file, br#"{"contract":"drive-folders 1","setUp":false}"#).unwrap();
        assert!(!read_list(&file).unwrap().set_up);
    }

    #[test]
    fn a_status_that_is_not_ready_marks_nothing_and_offers_nothing() {
        let status = DriveStatus::not_ready(2);
        assert!(!status.ready);
        assert_eq!(status.marks, [None, None]);
        assert_eq!(status.refused, [true, true]);
    }

    #[test]
    fn a_broken_or_foreign_list_gives_no_folders() {
        assert!(parse_folders(b"").is_empty());
        assert!(parse_folders(b"{ not json").is_empty());
        assert!(parse_folders(b"[]").is_empty());
        assert!(
            parse_folders(br#"{"contract":"drive-folders 2","folders":[{"path":"/a"}]}"#)
                .is_empty()
        );
        assert!(parse_folders(br#"{"folders":[{"path":"/a"}]}"#).is_empty());
        assert!(parse_folders(br#"{"contract":"drive-folders 1"}"#).is_empty());
        assert!(parse_folders(br#"{"contract":"drive-folders 1","folders":{}}"#).is_empty());
    }

    #[test]
    fn the_folder_file_is_read_within_its_limit() {
        let dir = TempDir::new("drive-folders");
        let file = dir.path().join("folders.json");
        assert!(read_folders(&file).is_empty());

        fs::write(&file, sample(local_sample_path())).unwrap();
        assert_eq!(read_folders(&file).len(), 5);

        let mut large = sample(local_sample_path()).into_bytes();
        large.resize(usize::try_from(MAX_FOLDERS_BYTES).unwrap() + 1, b' ');
        fs::write(&file, &large).unwrap();
        assert!(read_folders(&file).is_empty());
    }

    #[test]
    fn the_folder_file_sits_in_the_public_folder() {
        // Where Hangar Drive writes it: the local config folder, on Linux not the data folder.
        let expected = dirs::config_local_dir()
            .unwrap()
            .join("Hangar Drive")
            .join("public")
            .join("folders.json");
        assert_eq!(folders_file().unwrap(), expected);
        if cfg!(any(windows, target_os = "macos")) {
            assert_eq!(dirs::config_local_dir(), dirs::data_local_dir());
        }
    }

    /// Hangar Drive drops a link whose path holds one of these without a word, so Hangar never
    /// offers such a folder: in the folder from the window and in the canonical path alike.
    #[test]
    fn folders_with_characters_drive_refuses_are_not_offered() {
        for c in [
            '\u{00A0}',
            '\u{200B}',
            '\u{00AD}',
            '\u{061C}',
            '\u{180E}',
            '\u{2028}',
            '\u{202E}',
            '\u{202F}',
            '\u{205F}',
            '\u{2066}',
            '\u{3000}',
            '\u{3164}',
            '\u{FE0F}',
            '\u{FEFF}',
            '\u{E0001}',
            '\u{E0041}',
            '\u{E0100}',
            '\u{1D173}',
        ] {
            let windows = format!("C:\\Users\\a\\my{c}proj");
            let unix = format!("/home/a/my{c}proj");
            assert!(refused_by_drive(c), "{:04X}", c as u32);
            assert!(!plain_folder(&windows, true), "{:04X}", c as u32);
            assert!(!plain_folder(&unix, false), "{:04X}", c as u32);
            assert_eq!(local_form(&format!(r"\\?\{windows}"), true), None);
            assert_eq!(local_form(&unix, false), None);
        }
        // Not on Drive's list, so still offered: a plain space, letters with marks, a CJK name.
        for path in [
            r"C:\Users\a\my proj",
            r"C:\Users\a\Jörg Müller",
            r"C:\Users\a\项目",
        ] {
            assert!(plain_folder(path, true), "{path}");
        }
        for c in [' ', 'a', '\u{00E9}', '\u{17B4}', '\u{E0000}', '\u{FFF0}'] {
            assert!(!refused_by_drive(c), "{:04X}", c as u32);
        }
        // The window's copy (`src/hangarDrive.ts`, `DRIVE_REFUSED`) names exactly the same.
        let source =
            fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/hangarDrive.ts"))
                .unwrap();
        let start = source.find("const DRIVE_REFUSED").unwrap();
        let end = start + source[start..].find("];").unwrap();
        let ranges: Vec<(u32, u32)> = source[start..end]
            .lines()
            .filter_map(|line| line.trim().strip_prefix('[')?.strip_suffix("],"))
            .map(|pair| {
                let (first, last) = pair.split_once(", ").unwrap();
                let hex =
                    |text: &str| u32::from_str_radix(text.trim_start_matches("0x"), 16).unwrap();
                (hex(first), hex(last))
            })
            .collect();
        assert!(ranges.len() >= 20, "{ranges:?}");
        for code in 0..=0x10FFFF_u32 {
            let Some(c) = char::from_u32(code) else {
                continue;
            };
            let listed = ranges
                .iter()
                .any(|(first, last)| (*first..=*last).contains(&code));
            assert_eq!(listed, refused_by_drive(c), "{code:04X}");
        }
        // `text::is_invisible` keeps its own, wider rule for shown text.
        assert!(crate::text::is_invisible('\u{17B4}'));
        assert!(!crate::text::is_invisible('\u{00A0}'));
    }

    #[test]
    fn the_open_command_names_the_program() {
        assert_eq!(
            command_program(
                r#""C:\Users\Jörg Müller\AppData\Local\Hangar Drive\hangar-drive.exe" "%1""#
            ),
            Some(PathBuf::from(
                r"C:\Users\Jörg Müller\AppData\Local\Hangar Drive\hangar-drive.exe"
            ))
        );
        assert_eq!(
            command_program(r"C:\Tools\hangar-drive.EXE %1"),
            Some(PathBuf::from(r"C:\Tools\hangar-drive.EXE"))
        );
        assert_eq!(
            command_program(r#"  "C:\x\hangar-drive.exe"  "#),
            Some(PathBuf::from(r"C:\x\hangar-drive.exe"))
        );

        for command in [
            "",
            "   ",
            r#""C:\x\hangar-drive.exe"#,
            r#""hangar-drive.exe" "%1""#,
            r#""C:\x\hangar-drive.cmd" "%1""#,
            r#""\\server\share\hangar-drive.exe" "%1""#,
            r#"rundll32 "C:\x\hangar-drive.exe""#,
            "\"C:\\x\\hangar\u{1}drive.exe\" \"%1\"",
        ] {
            assert_eq!(command_program(command), None, "{command:?}");
        }
    }

    #[test]
    fn the_program_to_start_is_the_one_of_the_open_command() {
        let program = DriveProgram::from_open_command(
            r#""C:\Users\Jörg Müller\AppData\Local\Hangar Drive\hangar-drive.exe" "%1""#,
        );
        assert_eq!(
            program.as_ref().map(DriveProgram::path),
            Some(Path::new(
                r"C:\Users\Jörg Müller\AppData\Local\Hangar Drive\hangar-drive.exe"
            ))
        );
        for command in [
            r#""C:\x\hangar-drive.cmd" "%1""#,
            r#""\\server\share\hangar-drive.exe" "%1""#,
            r#""hangar-drive.exe" "%1""#,
        ] {
            assert_eq!(
                DriveProgram::from_open_command(command),
                None,
                "{command:?}"
            );
        }
    }

    #[test]
    fn too_many_paths_are_refused() {
        let paths = vec![String::from("/a"); MAX_PATHS + 1];
        assert_eq!(status(&paths), Err(DriveError::TooMany));
    }
}
