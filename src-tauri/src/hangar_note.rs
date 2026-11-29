//! Hangar Note, the separate notes app (ADR 0026). Hangar finds it through the `install.json` it
//! writes into its local data folder on every start, and starts it with its command line as an
//! argv array: `hangar-note open [--folder P] [--note ID]` and `hangar-note quick [--folder P]`,
//! and for a capture `hangar-note capture [--folder P] [--source S]` with the text on stdin
//! (ADR 0027, `hangar_note_routing.rs`). A running Hangar Note takes the arguments over through its
//! single instance. The local channel for requests with an answer is `hangar_note_channel.rs`.
//!
//! Both apps keep writing the same private notes (ADR 0025); nothing here changes Hangar's own
//! notes. `install.json` is information, never a permission: any program of the same user can
//! write it, as it can change the registry entry Hangar Drive is found by. So Hangar starts only
//! an existing absolute local program (on Windows an `.exe`, never a script or a share; on Unix a
//! regular executable no one else may write) that lies in no sync root of Hangar Drive
//! (`sync_root.rs`), and passes only checked arguments. A Hangar Note in a sync root counts as not
//! installed: the Hangar family offers "Learn more" and the sidebar shows no Hangar Note logo.

use std::ffi::OsString;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::notes::NoteFolder;

/// Hangar Note's identifier in `tauri.conf.json`. Tauri 2.12 makes `app_local_data_dir` of it as
/// `dirs::data_local_dir()/<identifier>` (`tauri::path::PathResolver`, no directory override in
/// Hangar Note's config).
pub const IDENTIFIER: &str = "com.feoren.hangar-note";
pub const INSTALL_FILE: &str = "install.json";
const INSTALL_VERSION: u64 = 1;
/// The contract of the command line and the local channel Hangar speaks.
pub const CONTRACT: u64 = 1;
/// `install.json` is about 150 bytes; a larger file is not read at all.
pub const MAX_INSTALL_BYTES: u64 = 16 * 1024;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum HangarNoteError {
    #[error("Only the notes area may do this")]
    WrongWindow,
    #[error("The window is not focused")]
    NotFocused,
    #[error("[hangar_note_missing] Hangar Note is not installed")]
    NotInstalled,
    /// A folder that is not absolute, a note ID that is not a canonical UUID, or shared notes
    /// (Hangar Note opens those in phase 3).
    #[error("[hangar_note_invalid] Hangar Note cannot open this")]
    Invalid,
    #[error("[hangar_note_start] Hangar Note did not start")]
    Start,
    #[error("Background task aborted: {0}")]
    Task(String),
}

impl Serialize for HangarNoteError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// Which notes a Hangar Note serves, as its `install.json` or its proven hello names them
/// (contract 1, added after Hangar Note 0.2.0). Only [`NotesRoot::Hangar`] means Hangar's own
/// notes folder; a debug build on a development folder says `development`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotesRoot {
    Hangar,
    /// `development`, or a value this version does not know.
    Other,
}

impl NotesRoot {
    pub fn parse(value: &str) -> Self {
        if value == "hangar" {
            Self::Hangar
        } else {
            Self::Other
        }
    }
}

/// What `install.json` says, once checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Install {
    /// The program, absolute.
    pub exe: PathBuf,
    pub app_version: Option<String>,
    /// `None` for a Hangar Note that does not name it (0.2.0 and older): such a version knows
    /// neither `--source` nor a capture without a folder, so Hangar never starts it for one.
    pub notes_root: Option<NotesRoot>,
}

impl Install {
    /// Whether the installed version says it serves Hangar's own notes, which alone lets Hangar
    /// start it with a capture (ADR 0027). Information only: for a running Hangar Note its
    /// proven hello decides.
    pub fn serves_hangar_notes(&self) -> bool {
        self.notes_root == Some(NotesRoot::Hangar)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallIn {
    version: u64,
    contract: u64,
    exe: PathBuf,
    #[serde(default)]
    app_version: Option<String>,
    #[serde(default)]
    notes_root: Option<String>,
}

/// A path on a share (`\\server\share`, `\\?\UNC\server\share`) or in the device namespace
/// (`\\.\`), as Hangar Note's `access.rs` refuses them. Windows only; Unix paths have no prefix.
fn network_or_device(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        matches!(
            path.components().next(),
            Some(Component::Prefix(prefix))
                if matches!(
                    prefix.kind(),
                    Prefix::UNC(..) | Prefix::VerbatimUNC(..) | Prefix::DeviceNS(..)
                )
        )
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

/// The program `exe` may be, judged by its text alone: absolute, not on a share or a device (so
/// no later look opens an SMB connection), and on Windows an `.exe` (`CreateProcess` would hand a
/// `.cmd` or `.bat` to `cmd.exe`).
fn usable_program(exe: &Path, windows: bool) -> bool {
    if !exe.is_absolute() || network_or_device(exe) {
        return false;
    }
    !windows
        || exe
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
}

/// Whether the program exists and may be started. Windows: a file. Unix: a regular file, not a
/// link, owned by this user or by root (a system package installs it as root), writable by
/// neither its group nor others, and executable.
fn safe_program(exe: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(meta) = fs::symlink_metadata(exe) else {
            return false;
        };
        // SAFETY: getuid has no preconditions and cannot fail.
        let uid = unsafe { libc::getuid() };
        meta.file_type().is_file()
            && (meta.uid() == uid || meta.uid() == 0)
            && meta.mode() & 0o022 == 0
            && meta.mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        exe.is_file()
    }
}

/// A regular file of at most `max` bytes, read into a buffer that never grows and is wiped when
/// dropped; `None` when it is missing, larger, unreadable or not a regular file. On Unix opened
/// with `O_NOFOLLOW | O_NONBLOCK`, so neither a link nor a FIFO in its place is followed or blocks
/// (the pattern of `notes_lock.rs`); the type is checked again on the open handle.
pub(crate) fn read_regular(path: &Path, max: u64) -> Option<zeroize::Zeroizing<Vec<u8>>> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    // One byte more than allowed tells a file that is too large from one that just fits.
    let mut bytes = zeroize::Zeroizing::new(Vec::with_capacity(usize::try_from(max + 1).ok()?));
    file.take(max + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= max).then_some(bytes)
}

/// `install.json` of contract 1, or `None` for anything else (another version or contract, a
/// relative or unusable program, not JSON). Unknown fields of a newer Hangar Note are fine.
pub fn parse_install(bytes: &[u8], windows: bool) -> Option<Install> {
    let parsed: InstallIn = serde_json::from_slice(bytes).ok()?;
    if parsed.version != INSTALL_VERSION
        || parsed.contract != CONTRACT
        || !usable_program(&parsed.exe, windows)
    {
        return None;
    }
    Some(Install {
        exe: parsed.exe,
        app_version: parsed.app_version,
        notes_root: parsed.notes_root.as_deref().map(NotesRoot::parse),
    })
}

/// Hangar Note's local data folder, where `install.json` and `endpoint.json` lie.
pub fn data_dir() -> Option<PathBuf> {
    dirs::data_local_dir().map(|dir| dir.join(IDENTIFIER))
}

/// `install.json` in `dir`, when its program may be started; `None` when the file is missing,
/// too large, unreadable, not a regular file or not [`parse_install`]'s, or the program is gone
/// (uninstalled), unsafe ([`safe_program`]) or in a sync root (`sync_root::inside`, where
/// another device of the account could replace it). The path is judged by its text before the
/// file system is asked about the program.
pub fn read_install(dir: &Path) -> Option<Install> {
    read_install_with(dir, crate::sync_root::inside)
}

/// [`read_install`] with the sync root check given, so tests can judge only their own folders.
fn read_install_with(dir: &Path, in_sync_root: impl Fn(&Path) -> bool) -> Option<Install> {
    let bytes = read_regular(&dir.join(INSTALL_FILE), MAX_INSTALL_BYTES)?;
    parse_install(&bytes, cfg!(windows))
        .filter(|install| safe_program(&install.exe) && !in_sync_root(&install.exe))
}

/// The installed Hangar Note of this user, if any.
pub fn install() -> Option<Install> {
    data_dir().and_then(|dir| read_install(&dir))
}

/// Whether Hangar Note is installed, so the notes area offers it.
pub fn installed() -> bool {
    install().is_some()
}

/// A start of Hangar Note's command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Launch {
    /// The notes area, scoped to `folder` ("This project"), with the note `note` open.
    Open {
        folder: Option<PathBuf>,
        note: Option<String>,
    },
    /// A quick note, in `folder` when given.
    Quick { folder: Option<PathBuf> },
    /// `capture [--folder P] [--source S]`: a text on stdin as a new note, in `folder` or else
    /// in the General area, its heading naming `source` (ADR 0027). Only for a Hangar Note whose
    /// `install.json` names Hangar's notes ([`Install::serves_hangar_notes`]).
    Capture {
        folder: Option<PathBuf>,
        source: Option<String>,
    },
}

/// A checked command line of Hangar Note. Only [`command`] makes one, so the starter in
/// desktop.rs can never be handed another program or unchecked arguments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchCommand {
    program: PathBuf,
    args: Vec<OsString>,
}

impl LaunchCommand {
    pub fn program(&self) -> &Path {
        &self.program
    }

    pub fn args(&self) -> &[OsString] {
        &self.args
    }
}

/// A working folder as the command line takes it: absolute, so it can never read as an option.
fn folder_arg(folder: &Path) -> Result<OsString, HangarNoteError> {
    if folder.is_absolute() {
        Ok(folder.as_os_str().to_owned())
    } else {
        Err(HangarNoteError::Invalid)
    }
}

/// A note ID: Hangar's IDs are canonical lowercase UUIDs, the only form Hangar Note knows them in.
fn note_arg(id: &str) -> Result<OsString, HangarNoteError> {
    match uuid::Uuid::parse_str(id) {
        Ok(parsed) if parsed.to_string() == id => Ok(OsString::from(id)),
        _ => Err(HangarNoteError::Invalid),
    }
}

/// A capture's source as `--source` takes it: already in the form the rule of a title leaves
/// (`notes::validate_title`), which Hangar Note checks again and answers otherwise with exit 2.
fn source_arg(source: &str) -> Result<OsString, HangarNoteError> {
    match crate::notes::validate_title(source) {
        Ok(checked) if checked == source => Ok(OsString::from(source)),
        _ => Err(HangarNoteError::Invalid),
    }
}

/// The argv of `launch` for the program `exe`, every value checked.
pub fn command(exe: &Path, launch: &Launch) -> Result<LaunchCommand, HangarNoteError> {
    let mut args = Vec::new();
    let folder = match launch {
        Launch::Open { folder, note } => {
            args.push(OsString::from("open"));
            if let Some(note) = note {
                args.push(OsString::from("--note"));
                args.push(note_arg(note)?);
            }
            folder
        }
        Launch::Quick { folder } => {
            args.push(OsString::from("quick"));
            folder
        }
        Launch::Capture { folder, .. } => {
            args.push(OsString::from("capture"));
            folder
        }
    };
    if let Some(folder) = folder {
        args.push(OsString::from("--folder"));
        args.push(folder_arg(folder)?);
    }
    if let Launch::Capture {
        source: Some(source),
        ..
    } = launch
    {
        args.push(OsString::from("--source"));
        args.push(source_arg(source)?);
    }
    Ok(LaunchCommand {
        program: exe.to_owned(),
        args,
    })
}

/// What opening `folder` (and the note `note` in it) in Hangar Note starts: the private notes of
/// that working folder, or of the General area without a path. Shared notes stay in Hangar until
/// Hangar Note opens them (phase 3).
pub fn open_launch(folder: &NoteFolder, note: Option<&str>) -> Result<Launch, HangarNoteError> {
    if folder.shared {
        return Err(HangarNoteError::Invalid);
    }
    Ok(Launch::Open {
        folder: folder.path.clone(),
        note: note.map(str::to_owned),
    })
}

/// What "New note in Hangar Note" on a session starts: a quick note in the session's working
/// folder, which must be an existing local absolute folder (a WSL or share path never gets the
/// offer; Hangar Note refuses shares itself).
pub fn quick_launch(folder: &Path) -> Result<Launch, HangarNoteError> {
    if !folder.is_absolute() || network_or_device(folder) || !folder.is_dir() {
        return Err(HangarNoteError::Invalid);
    }
    Ok(Launch::Quick {
        folder: Some(folder.to_owned()),
    })
}

/// Starts Hangar Note with `launch`; a running one takes it over and brings its window up.
pub fn start(launch: &Launch) -> Result<(), HangarNoteError> {
    let install = install().ok_or(HangarNoteError::NotInstalled)?;
    let command = command(&install.exe, launch)?;
    crate::desktop::start_hangar_note(&command).map_err(|error| {
        eprintln!("hangar: Hangar Note did not start: {error}");
        HangarNoteError::Start
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn install_json(exe: &str) -> String {
        serde_json::json!({ "version": 1, "contract": 1, "exe": exe, "appVersion": "0.3.0+60" })
            .to_string()
    }

    const NOTE: &str = "00000000-0000-4000-8000-000000000001";

    /// An absolute program path on this machine, as Hangar Note writes it.
    fn program(name: &str) -> String {
        if cfg!(windows) {
            format!(r"C:\Users\Jörg Müller\AppData\Local\Hangar Note\{name}")
        } else {
            format!("/home/jörg müller/.local/share/hangar-note/{name}")
        }
    }

    fn program_name() -> &'static str {
        if cfg!(windows) {
            "hangar-note.exe"
        } else {
            "hangar-note"
        }
    }

    #[test]
    fn install_json_of_contract_one_is_read() {
        let exe = program(program_name());
        let install = parse_install(install_json(&exe).as_bytes(), cfg!(windows)).unwrap();
        assert_eq!(install.exe, PathBuf::from(&exe));
        assert_eq!(install.app_version.as_deref(), Some("0.3.0+60"));
        // Unknown fields of a newer Hangar Note and a missing app version are fine.
        let text = serde_json::json!({ "version": 1, "contract": 1, "exe": exe, "later": 2 });
        let install = parse_install(text.to_string().as_bytes(), cfg!(windows)).unwrap();
        assert_eq!(install.app_version, None);
    }

    /// `notesRoot` (contract 1 after 0.2.0) only lets Hangar start a capture when it is `hangar`;
    /// 0.2.0 does not write it.
    #[test]
    fn install_json_names_the_notes_it_serves() {
        let exe = program(program_name());
        let read = |root: Option<&str>| {
            let mut value = serde_json::json!({ "version": 1, "contract": 1, "exe": exe });
            if let Some(root) = root {
                value["notesRoot"] = root.into();
            }
            parse_install(value.to_string().as_bytes(), cfg!(windows)).unwrap()
        };
        assert_eq!(read(None).notes_root, None);
        assert!(!read(None).serves_hangar_notes());
        assert_eq!(read(Some("hangar")).notes_root, Some(NotesRoot::Hangar));
        assert!(read(Some("hangar")).serves_hangar_notes());
        for other in ["development", "Hangar", "later", ""] {
            assert_eq!(
                read(Some(other)).notes_root,
                Some(NotesRoot::Other),
                "{other}"
            );
            assert!(!read(Some(other)).serves_hangar_notes());
        }
    }

    #[test]
    fn a_capture_command_line_carries_folder_and_source_only() {
        let exe = Path::new("/x/hangar-note");
        let path = folder().to_str().unwrap().to_owned();
        let capture = |folder: Option<PathBuf>, source: Option<&str>| {
            command(
                exe,
                &Launch::Capture {
                    folder,
                    source: source.map(str::to_owned),
                },
            )
        };
        assert_eq!(
            strings(&capture(Some(folder()), Some("Claude Code")).unwrap()),
            [
                "capture",
                "--folder",
                path.as_str(),
                "--source",
                "Claude Code"
            ]
        );
        assert_eq!(strings(&capture(None, None).unwrap()), ["capture"]);
        // A source that reads as an option is a value all the same; Hangar Note takes the next
        // argument after `--source` as it is.
        assert_eq!(
            strings(&capture(None, Some("--folder")).unwrap()),
            ["capture", "--source", "--folder"]
        );
        // Only a source already in the form of the title rule.
        for source in [" padded ", "", "a\nb", "a\u{200B}b"] {
            assert_eq!(
                capture(None, Some(source)),
                Err(HangarNoteError::Invalid),
                "{source:?}"
            );
        }
        assert_eq!(
            capture(Some(PathBuf::from("relative")), None),
            Err(HangarNoteError::Invalid)
        );
    }

    #[test]
    fn anything_else_in_install_json_is_not_installed() {
        let exe = program(program_name());
        for text in [
            String::new(),
            "not json".to_owned(),
            install_json(&exe).replace(r#""version":1"#, r#""version":2"#),
            install_json(&exe).replace(r#""contract":1"#, r#""contract":2"#),
            serde_json::json!({ "version": 1, "exe": exe }).to_string(),
            r#"{"version":1,"contract":1}"#.to_owned(),
            install_json(program_name()),
        ] {
            assert!(
                parse_install(text.as_bytes(), cfg!(windows)).is_none(),
                "{text}"
            );
        }
    }

    /// On Windows only an `.exe`: `CreateProcess` would run a script through `cmd.exe`.
    #[cfg(windows)]
    #[test]
    fn on_windows_the_program_is_an_exe() {
        for name in ["hangar-note.cmd", "hangar-note.bat", "hangar-note"] {
            assert!(
                parse_install(install_json(&program(name)).as_bytes(), true).is_none(),
                "{name}"
            );
        }
        assert!(
            parse_install(install_json(&program("hangar-note.EXE")).as_bytes(), true).is_some()
        );
    }

    /// A program on a share or in the device namespace is refused before anything touches it:
    /// even asking whether it is a file would open an SMB connection on every focus.
    #[cfg(windows)]
    #[test]
    fn on_windows_shares_and_devices_are_refused_without_a_look() {
        for exe in [
            r"\\server\share\hangar-note.exe",
            r"\\?\UNC\server\share\hangar-note.exe",
            r"\\.\pipe\hangar-note.exe",
        ] {
            assert!(
                parse_install(install_json(exe).as_bytes(), true).is_none(),
                "{exe}"
            );
        }
        assert!(
            parse_install(install_json(r"\\?\C:\x\hangar-note.exe").as_bytes(), true).is_some()
        );
    }

    /// On Unix the program must be a regular executable file of this user (or of root), which
    /// neither its group nor others may write.
    #[cfg(unix)]
    #[test]
    fn on_unix_the_program_is_a_safe_executable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("note-program");
        let exe = dir.path().join("hangar-note");
        fs::write(&exe, b"").unwrap();
        let mode = |bits: u32| fs::set_permissions(&exe, fs::Permissions::from_mode(bits)).unwrap();
        mode(0o755);
        assert!(safe_program(&exe));
        for bits in [0o644, 0o775, 0o757] {
            mode(bits);
            assert!(!safe_program(&exe), "{bits:o}");
        }
        mode(0o755);
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&exe, &link).unwrap();
        assert!(!safe_program(&link), "a link");
        assert!(!safe_program(dir.path()), "a folder");
    }

    /// A FIFO or a link in place of the file counts as not installed, and reading never blocks.
    #[cfg(unix)]
    #[test]
    fn on_unix_a_fifo_or_link_is_not_read() {
        let dir = TempDir::new("note-fifo");
        let file = dir.path().join(INSTALL_FILE);
        let path = std::ffi::CString::new(file.to_str().unwrap()).unwrap();
        // SAFETY: `path` is a valid NUL-terminated string that lives for the call.
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
        assert_eq!(read_install(dir.path()), None);
        assert!(read_regular(&file, MAX_INSTALL_BYTES).is_none());
        fs::remove_file(&file).unwrap();
        let real = dir.path().join("real.json");
        fs::write(&real, b"{}").unwrap();
        std::os::unix::fs::symlink(&real, &file).unwrap();
        assert!(read_regular(&file, MAX_INSTALL_BYTES).is_none());
    }

    /// Every code Hangar's side of Hangar Note can answer is shown in the window's own words
    /// (`backendError.ts`), so no person ever reads the English fallback.
    #[test]
    fn every_error_code_has_words_in_the_window() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let window = fs::read_to_string(manifest.join("../src/backendError.ts")).unwrap();
        // Put together, so this test's own source does not match.
        let needle = ["\"[", "hangar_note_"].concat();
        let mut found = 0;
        for file in [
            "src/hangar_note.rs",
            "src/hangar_note_channel.rs",
            "src/hangar_note_routing.rs",
        ] {
            let source = fs::read_to_string(manifest.join(file)).unwrap();
            for (at, _) in source.match_indices(&needle) {
                let code = &source[at + 2..];
                let code = &code[..code.find(']').unwrap()];
                assert!(window.contains(&format!("[\"{code}\", ")), "{code}");
                found += 1;
            }
        }
        assert!(found >= 15, "{found}");
    }

    #[test]
    fn install_json_counts_only_while_its_program_exists() {
        let dir = TempDir::new("note-install");
        assert_eq!(
            read_install_with(dir.path(), crate::sync_root::inside_below(dir.path())),
            None
        );
        let exe = dir.path().join(if cfg!(windows) {
            "hangar-note.exe"
        } else {
            "hangar-note"
        });
        let file = dir.path().join(INSTALL_FILE);
        fs::write(&file, install_json(exe.to_str().unwrap())).unwrap();
        assert_eq!(
            read_install_with(dir.path(), crate::sync_root::inside_below(dir.path())),
            None,
            "the program is missing"
        );
        fs::write(&exe, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(
            read_install_with(dir.path(), crate::sync_root::inside_below(dir.path()))
                .unwrap()
                .exe,
            exe
        );

        let mut large = install_json(exe.to_str().unwrap()).into_bytes();
        large.resize(usize::try_from(MAX_INSTALL_BYTES).unwrap() + 1, b' ');
        fs::write(&file, &large).unwrap();
        assert_eq!(
            read_install_with(dir.path(), crate::sync_root::inside_below(dir.path())),
            None,
            "too large"
        );
    }

    /// A Hangar Note built inside a synced folder is not offered: another device could swap it.
    #[test]
    fn a_program_in_a_sync_root_counts_as_not_installed() {
        let dir = TempDir::new("note-sync");
        let release = dir.path().join("repo").join("target").join("release");
        fs::create_dir_all(&release).unwrap();
        let exe = release.join(program_name());
        fs::write(&exe, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::write(
            dir.path().join(INSTALL_FILE),
            install_json(exe.to_str().unwrap()),
        )
        .unwrap();
        assert_eq!(
            read_install_with(dir.path(), crate::sync_root::inside_below(dir.path()))
                .unwrap()
                .exe,
            exe
        );
        fs::create_dir(dir.path().join("repo").join(crate::sync_root::MARKER)).unwrap();
        assert_eq!(
            read_install_with(dir.path(), crate::sync_root::inside_below(dir.path())),
            None
        );
    }

    #[test]
    fn the_data_folder_is_tauris_local_data_folder_of_the_identifier() {
        let dir = data_dir().unwrap();
        assert_eq!(
            dir,
            dirs::data_local_dir()
                .unwrap()
                .join("com.feoren.hangar-note")
        );
    }

    fn folder() -> PathBuf {
        crate::test_support::tmp_root().join("Jörg's project (1)")
    }

    fn strings(command: &LaunchCommand) -> Vec<String> {
        command
            .args()
            .iter()
            .map(|arg| arg.to_str().unwrap().to_owned())
            .collect()
    }

    #[test]
    fn the_command_line_is_an_argv_array() {
        let exe = Path::new("/x/hangar-note");
        let open = command(
            exe,
            &Launch::Open {
                folder: Some(folder()),
                note: Some(NOTE.into()),
            },
        )
        .unwrap();
        assert_eq!(open.program(), exe);
        let path = folder().to_str().unwrap().to_owned();
        assert_eq!(
            strings(&open),
            ["open", "--note", NOTE, "--folder", path.as_str()]
        );
        let general = Launch::Open {
            folder: None,
            note: None,
        };
        assert_eq!(strings(&command(exe, &general).unwrap()), ["open"]);
        let quick = Launch::Quick {
            folder: Some(folder()),
        };
        assert_eq!(
            strings(&command(exe, &quick).unwrap()),
            ["quick", "--folder", path.as_str()]
        );
        assert_eq!(
            strings(&command(exe, &Launch::Quick { folder: None }).unwrap()),
            ["quick"]
        );
    }

    #[test]
    fn relative_folders_and_foreign_ids_are_refused() {
        let exe = Path::new("/x/hangar-note");
        for folder in ["relative", "--shared", ""] {
            let launch = Launch::Quick {
                folder: Some(PathBuf::from(folder)),
            };
            assert_eq!(
                command(exe, &launch),
                Err(HangarNoteError::Invalid),
                "{folder}"
            );
        }
        for note in [
            "--shared",
            "",
            "00000000-0000-4000-8000-00000000000A",
            "{00000000-0000-4000-8000-000000000001}",
            "00000000000040008000000000000001",
        ] {
            let launch = Launch::Open {
                folder: None,
                note: Some(note.into()),
            };
            assert_eq!(
                command(exe, &launch),
                Err(HangarNoteError::Invalid),
                "{note}"
            );
        }
    }

    #[test]
    fn only_private_notes_open_in_hangar_note() {
        let private = NoteFolder {
            path: Some(folder()),
            shared: false,
        };
        assert_eq!(
            open_launch(&private, Some(NOTE)),
            Ok(Launch::Open {
                folder: Some(folder()),
                note: Some(NOTE.into()),
            })
        );
        assert_eq!(
            open_launch(&NoteFolder::default(), None),
            Ok(Launch::Open {
                folder: None,
                note: None,
            })
        );
        let shared = NoteFolder {
            path: Some(folder()),
            shared: true,
        };
        assert_eq!(open_launch(&shared, None), Err(HangarNoteError::Invalid));
    }

    /// A session's new note goes to an existing local absolute folder only, and its argv is
    /// `quick --folder <folder>`.
    #[test]
    fn a_quick_note_starts_in_an_existing_local_folder() {
        let dir = TempDir::new("note quick (1)");
        let launch = quick_launch(dir.path()).unwrap();
        assert_eq!(
            launch,
            Launch::Quick {
                folder: Some(dir.path().to_owned())
            }
        );
        let exe = PathBuf::from(program(program_name()));
        let expected = vec![
            "quick".to_owned(),
            "--folder".to_owned(),
            dir.path().display().to_string(),
        ];
        assert_eq!(strings(&command(&exe, &launch).unwrap()), expected);

        let file = dir.path().join("note.md");
        fs::write(&file, "x").unwrap();
        for refused in [PathBuf::from("relative"), dir.path().join("missing"), file] {
            assert_eq!(
                quick_launch(&refused),
                Err(HangarNoteError::Invalid),
                "{refused:?}"
            );
        }
        #[cfg(windows)]
        assert_eq!(
            quick_launch(Path::new(r"\\wsl.localhost\Ubuntu\home\a")),
            Err(HangarNoteError::Invalid)
        );
    }
}
