//! Hook files of the agent gate that must lie inside a session's worktree (Crush, Gemini CLI,
//! Goose, Cline: none takes them from anywhere else for one session).
//!
//! The rules: only in a worktree Hangar made itself (the caller checks), never over a file that
//! is there, never through a link, invisible to git through a `.gitignore` written first, and
//! afterwards only what Hangar wrote goes again: a file whose text is still exactly Hangar's and
//! a folder that is empty. No file holds a port or token, so every session of one worktree shares
//! the same text.

use std::io::{self, Write as _};
use std::path::{Path, PathBuf};

use crate::hook_recipes as recipes;

/// One file to place: its path below the worktree (with `/`) and its text. The last file of a
/// set is its marker, the hook file itself; the ones before it keep it out of git.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookFile {
    pub path: &'static str,
    pub text: String,
}

#[derive(Debug, thiserror::Error)]
pub enum PlaceError {
    /// Something else is where a file or folder would go: another text, a link, no regular file.
    #[error("{0} is taken")]
    Taken(PathBuf),
    #[error("the agent gate's file could not be written: {0}")]
    Io(#[from] io::Error),
}

/// What [`place`] wrote (or found left over from an earlier run) and [`Placed::remove`] takes
/// away again.
#[derive(Debug, Default)]
pub struct Placed {
    root: PathBuf,
    files: Vec<(&'static str, String)>,
    /// Folders below `root` to take away when empty, parents first.
    dirs: Vec<PathBuf>,
}

/// What sits at one place, links not followed.
enum Entry {
    Missing,
    Folder,
    File(String),
    /// A link, a file too big to be Hangar's, or anything else.
    Other,
}

fn entry(path: &Path) -> Entry {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return Entry::Missing;
    };
    if meta.file_type().is_symlink() {
        Entry::Other
    } else if meta.is_dir() {
        Entry::Folder
    } else if meta.is_file() {
        crate::unattended::read_settings(path).map_or(Entry::Other, Entry::File)
    } else {
        Entry::Other
    }
}

/// What sits at `relative` below `root`, the folders looked at from the top down: a link or a
/// file on the way is [`Entry::Other`] and nothing behind it is touched.
fn entry_below(root: &Path, relative: &str) -> Entry {
    let (dirs, path) = parts(root, relative);
    for dir in dirs {
        match entry(&dir) {
            Entry::Folder => {}
            Entry::Missing => return Entry::Missing,
            _ => return Entry::Other,
        }
    }
    entry(&path)
}

/// Whether a link lies on the way to the folder `relative` below `root`, or is the folder.
pub fn linked_on_the_way(root: &Path, relative: &str) -> bool {
    let mut path = root.to_path_buf();
    relative.split('/').any(|name| {
        path.push(name);
        std::fs::symlink_metadata(&path).is_ok_and(|meta| meta.file_type().is_symlink())
    })
}

/// Whether `name` in `.cline/hooks` is a file Hangar puts there.
pub fn is_hangars_cline_name(name: &std::ffi::OsStr) -> bool {
    [recipes::CLINE_HOOK_IGNORE, recipes::CLINE_HOOK_FILE]
        .iter()
        .filter_map(|path| path.rsplit('/').next())
        .any(|own| name == own || name == format!("{own}{TEMPORARY}").as_str())
}

/// Ends the name a file is written under before it takes its own.
const TEMPORARY: &str = ".hangar-tmp";

/// Writes `text` to the new file `path` as a whole: never over a file that is there, and a run
/// cut short leaves only the temporary name, never half a file.
fn create_whole(path: &Path, text: &str) -> io::Result<()> {
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(TEMPORARY);
    let temporary = PathBuf::from(temporary);
    let write = |to: &Path| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(to)?;
        file.write_all(text.as_bytes()).inspect_err(|_| {
            let _ = std::fs::remove_file(to);
        })
    };
    // Only what a cut-short run of Hangar's left; anything else makes the write fail below.
    if is_start_of(&temporary, &[text]) {
        let _ = std::fs::remove_file(&temporary);
    }
    write(&temporary)?;
    let linked = std::fs::hard_link(&temporary, path);
    let _ = std::fs::remove_file(&temporary);
    match linked {
        // A file system without hard links.
        Err(error) if error.kind() != io::ErrorKind::AlreadyExists => write(path),
        other => other,
    }
}

/// Whether `path` is a regular file holding the start of one of `texts`, nothing included: what
/// writing one of them leaves when it is cut short.
fn is_start_of(path: &Path, texts: &[&str]) -> bool {
    let longest = texts.iter().map(|text| text.len()).max().unwrap_or(0);
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() <= longest as u64)
        && std::fs::read(path)
            .is_ok_and(|held| texts.iter().any(|text| text.as_bytes().starts_with(&held)))
}

/// The hook file this installation, whose helper is `exe`, writes for the set of `marker`.
fn own_marker(marker: &str, exe: &Path) -> Option<String> {
    match marker {
        recipes::GOOSE_PLUGIN_FILE => recipes::goose_hooks(exe).ok(),
        recipes::CLINE_HOOK_FILE => recipes::cline_script(exe).ok(),
        recipes::CRUSH_PLUGIN_FILE => recipes::crush_plugin(exe).ok(),
        recipes::GEMINI_PROJECT_SETTINGS => recipes::helper_command(
            exe,
            recipes::AGENT_GEMINI,
            recipes::EVENT_BEFORE_TOOL,
            recipes::Shell::for_agent(true),
            false,
        )
        .ok()
        .map(|command| recipes::gemini_settings(&command)),
        _ => None,
    }
}

/// `root` joined with the folders of `relative`, parents first, and the file itself.
fn parts(root: &Path, relative: &str) -> (Vec<PathBuf>, PathBuf) {
    let mut path = root.to_path_buf();
    let mut names = relative.split('/').peekable();
    let mut dirs = Vec::new();
    while let Some(name) = names.next() {
        path.push(name);
        if names.peek().is_some() {
            dirs.push(path.clone());
        }
    }
    (dirs, path)
}

/// Puts `files` into the worktree `root`. A file that is there with the same text stays; it
/// counts as Hangar's own (and is removed later) only when the marker is there too, so a set
/// left over from a crashed run is taken back while a project's own `.gitignore` never is.
pub fn place(root: &Path, files: &[HookFile]) -> Result<Placed, PlaceError> {
    let leftover = files.last().is_some_and(
        |marker| matches!(entry_below(root, marker.path), Entry::File(text) if text == marker.text),
    );
    // Everything is looked at before anything is written.
    for file in files {
        let (dirs, path) = parts(root, file.path);
        for dir in dirs {
            if !matches!(entry(&dir), Entry::Missing | Entry::Folder) {
                return Err(PlaceError::Taken(dir));
            }
        }
        match entry(&path) {
            Entry::Missing => {}
            Entry::File(text) if text == file.text => {}
            _ => return Err(PlaceError::Taken(path)),
        }
    }
    let mut placed = Placed {
        root: root.to_path_buf(),
        ..Placed::default()
    };
    for file in files {
        if let Err(error) = write(&mut placed, root, file, leftover) {
            placed.remove();
            return Err(error);
        }
    }
    Ok(placed)
}

fn write(
    placed: &mut Placed,
    root: &Path,
    file: &HookFile,
    leftover: bool,
) -> Result<(), PlaceError> {
    let (dirs, path) = parts(root, file.path);
    for dir in dirs {
        let made = match std::fs::create_dir(&dir) {
            Ok(()) => true,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => false,
            Err(error) => return Err(error.into()),
        };
        // Looked at again: a link put there since the first look is not written through.
        if !matches!(entry(&dir), Entry::Folder) {
            return Err(PlaceError::Taken(dir));
        }
        if (made || leftover) && !placed.dirs.contains(&dir) {
            placed.dirs.push(dir);
        }
    }
    match create_whole(&path, &file.text) {
        Ok(()) => placed.files.push((file.path, file.text.clone())),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => match entry(&path) {
            Entry::File(text) if text == file.text => {
                if leftover {
                    placed.files.push((file.path, text));
                }
            }
            _ => return Err(PlaceError::Taken(path)),
        },
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

impl Placed {
    /// Takes away what Hangar wrote: the marker first, so a run cut short never leaves a hook
    /// file that git sees. A changed file, a folder with other content and anything behind a
    /// link stay.
    pub fn remove(&self) {
        for (relative, text) in self.files.iter().rev() {
            let (dirs, path) = parts(&self.root, relative);
            if dirs.iter().all(|dir| matches!(entry(dir), Entry::Folder))
                && matches!(entry(&path), Entry::File(found) if &found == text)
            {
                let _ = std::fs::remove_file(&path);
            }
        }
        for dir in self.dirs.iter().rev() {
            if matches!(entry(dir), Entry::Folder) {
                // Fails for a folder that holds anything.
                let _ = std::fs::remove_dir(dir);
            }
        }
    }
}

/// The `.gitignore` beside a folder of Hangar's own: everything in it, itself included.
pub const IGNORE_ALL: &str = "# Hangar's agent gate\n*\n";
/// The one in a `.gemini` folder the project already has: only Hangar's two files.
pub const IGNORE_GEMINI: &str =
    "# Hangar's agent gate\n/.gitignore\n/settings.json\n/*.hangar-tmp\n";
/// The one in `.cline/hooks`: only Hangar's two files.
pub const IGNORE_CLINE: &str =
    "# Hangar's agent gate\n/.gitignore\n/PreToolUse.mjs\n/*.hangar-tmp\n";

/// The files of Crush's plugin; `script` is [`recipes::crush_plugin`].
pub fn crush_files(script: String) -> [HookFile; 2] {
    [
        HookFile {
            path: recipes::CRUSH_PLUGIN_IGNORE,
            text: IGNORE_ALL.to_owned(),
        },
        HookFile {
            path: recipes::CRUSH_PLUGIN_FILE,
            text: script,
        },
    ]
}

/// The files of Gemini CLI's project settings in the worktree `root`; `settings` is
/// [`recipes::gemini_settings`].
pub fn gemini_files(root: &Path, settings: String) -> [HookFile; 2] {
    let (dirs, _) = parts(root, recipes::GEMINI_PROJECT_IGNORE);
    let own_folder = dirs.iter().all(|dir| matches!(entry(dir), Entry::Missing))
        || matches!(entry_below(root, recipes::GEMINI_PROJECT_IGNORE), Entry::File(text) if text == IGNORE_ALL);
    [
        HookFile {
            path: recipes::GEMINI_PROJECT_IGNORE,
            text: if own_folder {
                IGNORE_ALL
            } else {
                IGNORE_GEMINI
            }
            .to_owned(),
        },
        HookFile {
            path: recipes::GEMINI_PROJECT_SETTINGS,
            text: settings,
        },
    ]
}

/// The files of Goose's plugin; `hooks` is [`recipes::goose_hooks`].
pub fn goose_files(hooks: String) -> [HookFile; 2] {
    [
        HookFile {
            path: recipes::GOOSE_PLUGIN_IGNORE,
            text: IGNORE_ALL.to_owned(),
        },
        HookFile {
            path: recipes::GOOSE_PLUGIN_FILE,
            text: hooks,
        },
    ]
}

/// The files of Cline's hook; `script` is [`recipes::cline_script`]. Only Hangar's two files are
/// ignored: the folder is one the project may share.
pub fn cline_files(script: String) -> [HookFile; 2] {
    [
        HookFile {
            path: recipes::CLINE_HOOK_IGNORE,
            text: IGNORE_CLINE.to_owned(),
        },
        HookFile {
            path: recipes::CLINE_HOOK_FILE,
            text: script,
        },
    ]
}

/// Whether `text` is a Gemini project settings file of Hangar's, whichever installation wrote it.
pub fn is_gemini_settings(text: &str) -> bool {
    let command = serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|json| {
            json.pointer("/hooks/BeforeTool/0/hooks/0/command")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        });
    command.is_some_and(|command| {
        command.ends_with(&format!(
            "{} {} {}",
            recipes::HELPER_SUBCOMMAND,
            recipes::AGENT_GEMINI,
            recipes::EVENT_BEFORE_TOOL
        )) && recipes::gemini_settings(&command) == text
    })
}

fn is_crush_plugin(text: &str) -> bool {
    text.starts_with(&format!(
        "hook add PreToolUse --matcher '{}' --command '",
        recipes::CRUSH_EDIT_MATCHER
    )) && text.contains(&format!(
        " {} {} {}' --name hangar-gate ",
        recipes::HELPER_SUBCOMMAND,
        recipes::AGENT_CRUSH,
        recipes::EVENT_PRE_TOOL_USE
    )) && text.lines().count() == 1
}

fn is_goose_plugin(text: &str) -> bool {
    let command = serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|json| {
            json.pointer("/hooks/PreToolUse/0/hooks/0/command")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        });
    command.is_some_and(|command| {
        command.ends_with(&format!(
            " {} {} {}",
            recipes::HELPER_SUBCOMMAND,
            recipes::AGENT_GOOSE,
            recipes::EVENT_PRE_TOOL_USE
        ))
    })
}

/// Whether `text` is exactly the Cline hook Hangar writes for some installation.
fn is_cline_hook(text: &str) -> bool {
    text.split_once("spawnSync(")
        .and_then(|(_, rest)| rest.split_once(", ["))
        .and_then(|(exe, _)| serde_json::from_str::<String>(exe).ok())
        .and_then(|exe| recipes::cline_script(Path::new(&exe)).ok())
        .is_some_and(|script| script == text)
}

/// Takes away what a run that never ended (a crash, a lost power supply) left in the worktree
/// `root`: git would keep refusing to remove the worktree over these ignored files. Only a set
/// whose marker reads as Hangar's own. `helper` is this installation's helper: a half written
/// file is taken only when it is the start of a text this installation writes.
pub fn remove_leftovers(root: &Path, helper: Option<&Path>) {
    type Recognizes = fn(&str) -> bool;
    let sets: [(&'static str, &'static str, Recognizes); 4] = [
        (
            recipes::GOOSE_PLUGIN_IGNORE,
            recipes::GOOSE_PLUGIN_FILE,
            is_goose_plugin,
        ),
        (
            recipes::CLINE_HOOK_IGNORE,
            recipes::CLINE_HOOK_FILE,
            is_cline_hook,
        ),
        (
            recipes::CRUSH_PLUGIN_IGNORE,
            recipes::CRUSH_PLUGIN_FILE,
            is_crush_plugin,
        ),
        (
            recipes::GEMINI_PROJECT_IGNORE,
            recipes::GEMINI_PROJECT_SETTINGS,
            is_gemini_settings,
        ),
    ];
    for (ignore, marker, recognizes) in sets {
        // What was being written when the run ended.
        let own = helper.and_then(|exe| own_marker(marker, exe));
        let ignored = [IGNORE_ALL, IGNORE_GEMINI, IGNORE_CLINE];
        for (path, texts) in [
            (ignore, ignored.to_vec()),
            (marker, own.as_deref().into_iter().collect()),
        ] {
            let (folders, temporary) = parts(root, &format!("{path}{TEMPORARY}"));
            if folders
                .iter()
                .all(|dir| matches!(entry(dir), Entry::Folder))
                && is_start_of(&temporary, &texts)
            {
                let _ = std::fs::remove_file(temporary);
            }
        }
        // The marker lies deepest (Goose's in `hooks/`), so its folders are all of the set's.
        let (dirs, _) = parts(root, marker);
        let mut files = Vec::new();
        // An ignore file of Hangar's also goes without its marker: the run ended between them.
        if let Entry::File(found) = entry_below(root, ignore) {
            if [IGNORE_ALL, IGNORE_GEMINI, IGNORE_CLINE].contains(&found.as_str()) {
                files.push((ignore, found));
            }
        }
        match entry_below(root, marker) {
            Entry::File(text) if recognizes(&text) => files.push((marker, text)),
            Entry::Missing if !files.is_empty() => {}
            // A marker that is not Hangar's: nothing of the set is touched.
            Entry::Missing | Entry::Folder | Entry::File(_) | Entry::Other => continue,
        }
        Placed {
            root: root.to_path_buf(),
            files,
            dirs,
        }
        .remove();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    const SCRIPT: &str = "hook\n";

    fn read(root: &Path, relative: &str) -> Option<String> {
        std::fs::read_to_string(parts(root, relative).1).ok()
    }

    fn put(root: &Path, relative: &str, text: &str) {
        let path = parts(root, relative).1;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn crush(root: &Path) -> Result<Placed, PlaceError> {
        place(root, &crush_files(SCRIPT.to_owned()))
    }

    #[test]
    fn placed_files_go_again_with_their_folders() {
        let dir = TempDir::new("hooks in a worktree");
        let placed = crush(dir.path()).unwrap();
        assert_eq!(
            read(dir.path(), recipes::CRUSH_PLUGIN_FILE).as_deref(),
            Some(SCRIPT)
        );
        assert_eq!(
            read(dir.path(), recipes::CRUSH_PLUGIN_IGNORE).as_deref(),
            Some(IGNORE_ALL)
        );
        placed.remove();
        assert!(!dir.path().join(".crush").exists());
    }

    #[test]
    fn what_hangar_did_not_write_stays() {
        let dir = TempDir::new("hooks beside other files");
        put(dir.path(), ".crush/crush.db", "data");
        let placed = crush(dir.path()).unwrap();
        put(dir.path(), ".crush/plugins/other.sh", "mine");
        placed.remove();
        assert_eq!(read(dir.path(), ".crush/crush.db").as_deref(), Some("data"));
        assert_eq!(
            read(dir.path(), ".crush/plugins/other.sh").as_deref(),
            Some("mine")
        );
        assert_eq!(read(dir.path(), recipes::CRUSH_PLUGIN_FILE), None);
        assert!(!dir.path().join(".crush/plugins/hangar-gate").exists());

        // A file changed meanwhile is the other one's now.
        let placed = crush(dir.path()).unwrap();
        put(dir.path(), recipes::CRUSH_PLUGIN_FILE, "changed");
        placed.remove();
        assert_eq!(
            read(dir.path(), recipes::CRUSH_PLUGIN_FILE).as_deref(),
            Some("changed")
        );
    }

    #[test]
    fn a_taken_place_is_never_overwritten_and_nothing_is_written() {
        for taken in [recipes::CRUSH_PLUGIN_FILE, recipes::CRUSH_PLUGIN_IGNORE] {
            let dir = TempDir::new("hooks collision");
            put(dir.path(), taken, "mine");
            assert!(matches!(crush(dir.path()), Err(PlaceError::Taken(_))));
            assert_eq!(read(dir.path(), taken).as_deref(), Some("mine"));
            let other = if taken == recipes::CRUSH_PLUGIN_FILE {
                recipes::CRUSH_PLUGIN_IGNORE
            } else {
                recipes::CRUSH_PLUGIN_FILE
            };
            assert_eq!(read(dir.path(), other), None);
        }
        let dir = TempDir::new("hooks folder taken");
        std::fs::write(dir.path().join(".crush"), "a file").unwrap();
        assert!(matches!(crush(dir.path()), Err(PlaceError::Taken(_))));
    }

    #[test]
    fn a_left_over_set_is_taken_back_and_a_lone_ignore_file_is_not() {
        let dir = TempDir::new("hooks left over");
        std::mem::drop(crush(dir.path()).unwrap());
        crush(dir.path()).unwrap().remove();
        assert!(!dir.path().join(".crush").exists());

        put(dir.path(), recipes::CRUSH_PLUGIN_IGNORE, IGNORE_ALL);
        crush(dir.path()).unwrap().remove();
        assert_eq!(read(dir.path(), recipes::CRUSH_PLUGIN_FILE), None);
        assert_eq!(
            read(dir.path(), recipes::CRUSH_PLUGIN_IGNORE).as_deref(),
            Some(IGNORE_ALL)
        );
    }

    #[test]
    fn a_link_is_never_followed() {
        let dir = TempDir::new("hooks through a link");
        let outside = dir.path().join("outside");
        let root = dir.path().join("wt");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        if !link_dir(&outside, &root.join(".crush")) {
            return;
        }
        assert!(matches!(crush(&root), Err(PlaceError::Taken(_))));
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
    }

    /// A folder link: a junction on Windows (no privilege needed), a symlink elsewhere.
    fn link_dir(target: &Path, link: &Path) -> bool {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt as _;
            std::process::Command::new("cmd.exe")
                .raw_arg(format!(
                    "/c mklink /J \"{}\" \"{}\"",
                    link.display(),
                    target.display()
                ))
                .output()
                .is_ok_and(|output| output.status.success())
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).is_ok()
        }
    }

    #[test]
    fn gemini_ignores_only_its_two_files_in_a_folder_of_the_project() {
        let dir = TempDir::new("gemini ignore");
        let settings = recipes::gemini_settings("& 'C:/h.exe' gate-hook gemini before-tool");
        let files = gemini_files(dir.path(), settings.clone());
        assert_eq!(files[0].text, IGNORE_ALL);
        let placed = place(dir.path(), &files).unwrap();
        // A second session of the same worktree asks for the same text.
        assert_eq!(gemini_files(dir.path(), settings.clone()), files);
        placed.remove();
        assert!(!dir.path().join(".gemini").exists());

        put(dir.path(), ".gemini/styleguide.md", "text");
        let files = gemini_files(dir.path(), settings);
        assert_eq!(files[0].text, IGNORE_GEMINI);
        place(dir.path(), &files).unwrap().remove();
        assert!(dir.path().join(".gemini/styleguide.md").exists());
        assert_eq!(read(dir.path(), recipes::GEMINI_PROJECT_SETTINGS), None);
    }

    #[test]
    fn leftovers_of_a_run_that_never_ended_are_recognized() {
        let dir = TempDir::new("hooks of a crashed run");
        let script = recipes::crush_plugin(&dir.path().join("hangar.exe")).unwrap();
        std::mem::drop(place(dir.path(), &crush_files(script)).unwrap());
        let settings = recipes::gemini_settings("x gate-hook gemini before-tool");
        assert!(is_gemini_settings(&settings));
        std::mem::drop(place(dir.path(), &gemini_files(dir.path(), settings)).unwrap());
        remove_leftovers(dir.path(), Some(&dir.path().join("hangar.exe")));
        assert!(!dir.path().join(".crush").exists());
        assert!(!dir.path().join(".gemini").exists());

        put(
            dir.path(),
            recipes::CRUSH_PLUGIN_FILE,
            "hook add PreToolUse",
        );
        put(
            dir.path(),
            recipes::GEMINI_PROJECT_SETTINGS,
            "{\"hooks\":{}}",
        );
        remove_leftovers(dir.path(), Some(&dir.path().join("hangar.exe")));
        assert!(read(dir.path(), recipes::CRUSH_PLUGIN_FILE).is_some());
        assert!(read(dir.path(), recipes::GEMINI_PROJECT_SETTINGS).is_some());
    }

    #[test]
    fn leftovers_of_goose_and_cline_are_recognized() {
        let temp = TempDir::new("goose and cline leftovers");
        let root = temp.path();
        let exe = if cfg!(windows) {
            Path::new(r"C:\Hangar\hangar.exe")
        } else {
            Path::new("/opt/hangar")
        };
        place(root, &goose_files(recipes::goose_hooks(exe).unwrap())).unwrap();
        place(root, &cline_files(recipes::cline_script(exe).unwrap())).unwrap();
        remove_leftovers(root, Some(exe));
        assert!(!root.join(".agents").exists());
        assert!(!root.join(".cline").exists());

        put(root, recipes::CLINE_HOOK_FILE, "// mine\n");
        remove_leftovers(root, Some(exe));
        assert!(root.join(recipes::CLINE_HOOK_FILE).is_file());
    }

    fn link_folder(link: &Path, target: &Path) {
        #[cfg(windows)]
        {
            let status = std::process::Command::new("cmd")
                .args(["/d", "/c", "mklink", "/J"])
                .args([link, target])
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[test]
    fn nothing_is_read_or_removed_behind_a_linked_folder() {
        let temp = TempDir::new("linked folder");
        let (root, outside) = (temp.path().join("work"), temp.path().join("outside"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let script = recipes::crush_plugin(&exe()).unwrap();
        place(&outside, &crush_files(script.clone())).unwrap();
        link_folder(&root.join(".crush"), &outside.join(".crush"));
        remove_leftovers(&root, Some(&exe()));
        assert!(outside.join(recipes::CRUSH_PLUGIN_FILE).is_file());
        assert!(
            matches!(place(&root, &crush_files(script)), Err(PlaceError::Taken(path)) if path == root.join(".crush"))
        );
    }

    #[test]
    fn what_a_crash_left_half_done_goes_at_the_next_start() {
        let temp = TempDir::new("half done");
        let root = temp.path();
        let files = cline_files(recipes::cline_script(&exe()).unwrap());
        put(root, files[0].path, &files[0].text);
        put(root, ".cline/hooks/PreToolUse.mjs.hangar-tmp", "// Han");
        remove_leftovers(root, Some(&exe()));
        assert!(!root.join(".cline").exists());
    }

    #[test]
    fn a_temporary_file_that_is_not_hangars_stays() {
        let temp = TempDir::new("foreign temporary");
        let root = temp.path();
        let name = ".cline/hooks/PreToolUse.mjs.hangar-tmp";
        put(root, name, "mine");
        remove_leftovers(root, Some(&exe()));
        assert_eq!(read(root, name).as_deref(), Some("mine"));
        let files = cline_files(recipes::cline_script(&exe()).unwrap());
        assert!(place(root, &files).is_err());
        assert_eq!(read(root, name).as_deref(), Some("mine"));
        for own in ["", "// Han"] {
            put(root, name, own);
            remove_leftovers(root, Some(&exe()));
            assert_eq!(read(root, name), None, "{own:?}");
        }
    }

    #[test]
    fn a_hook_that_only_looks_like_hangars_stays() {
        let temp = TempDir::new("similar cline hook");
        let text = recipes::cline_script(&exe()).unwrap() + "// and mine\n";
        put(temp.path(), recipes::CLINE_HOOK_FILE, &text);
        remove_leftovers(temp.path(), Some(&exe()));
        assert!(temp.path().join(recipes::CLINE_HOOK_FILE).is_file());
    }

    fn exe() -> PathBuf {
        PathBuf::from(if cfg!(windows) {
            r"C:\Hangar\hangar.exe"
        } else {
            "/opt/hangar"
        })
    }
}
