//! Opens folders and files with the program the operating system assigns to them.
//!
//! Callers pass paths the backend determined itself (notes folder, profiles.toml), with one
//! exception: a path a session printed and the user clicked in the terminal, which path_links.rs
//! checks first (local real paths only, only harmless file types open, the rest is revealed).
//! Web pages ([`open_url`]) are only http(s) addresses the backend checked: the account's pages,
//! a local dev server a session printed ([`local_dev_url`]), an address clicked in the
//! terminal (`path_links::web_url`) and the fixed product pages of the Hangar family
//! (family.rs). The one other address is Hangar Drive's add-folder link, which only
//! hangar_drive.rs can build: on Windows the one argument of Hangar Drive's own start
//! ([`start_drive_link`]), elsewhere handed to the opener (`open_drive_link`). The programs
//! started directly are Hangar Note, with a command line only hangar_note.rs can build
//! ([`start_hangar_note`], and [`run_hangar_note_capture`] with a captured text on stdin), and
//! Hangar Drive, without arguments or with the add-folder link, and only as the program its link
//! scheme names ([`start_hangar_drive`], [`start_drive_link`]). Neither
//! starts from a sync root of Hangar Drive (`sync_root.rs`), and both get the user's own
//! environment instead of Hangar's (`child_env::sibling`); ADR 0028, "Addendum".

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// What gets opened. On macOS this decides on `open -t`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    /// Show in the file manager.
    Folder,
    /// Text file in the default editor. On macOS with `-t`, because `open` otherwise rejects a `.toml`
    /// without an associated program; Windows (Explorer) and Linux (`xdg-open`) pick the
    /// associated program or ask.
    TextFile,
}

/// Program and arguments, without a shell. Separate from [`open`] so it can be tested.
pub fn command_for(path: &Path, target: Target) -> (PathBuf, Vec<std::ffi::OsString>) {
    #[cfg(windows)]
    let program = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("explorer.exe");
    #[cfg(target_os = "macos")]
    let program = PathBuf::from("/usr/bin/open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = PathBuf::from("xdg-open");

    let mut args = Vec::new();
    if cfg!(target_os = "macos") && target == Target::TextFile {
        args.push("-t".into());
    }
    args.push(path.as_os_str().to_owned());
    (program, args)
}

/// Through the platform's opener with the path as its argument. Not on Windows, where
/// explorer.exe would parse the path itself: callers use [`open_folder`] or [`open_text_file`].
#[cfg_attr(windows, allow(dead_code))]
fn open(path: &Path, target: Target) -> io::Result<()> {
    let (program, args) = command_for(path, target);
    let mut command = Command::new(program);
    command.args(args);
    spawn_detached(command)
}

/// Program and arguments that show `file` selected in the file manager. On Windows the single
/// argument is `/select,"<path>"` and must be passed raw ([`reveal`]): explorer.exe parses its
/// command line itself and does not understand the C runtime quoting of a whole argument. A
/// Windows path cannot contain `"`, so the quotes cannot be broken out of. Linux has no common
/// way to select a file; the folder opens instead.
pub fn reveal_command(file: &Path) -> (PathBuf, Vec<std::ffi::OsString>) {
    #[cfg(windows)]
    {
        let (program, _) = command_for(file, Target::Folder);
        let mut arg = std::ffi::OsString::from("/select,\"");
        arg.push(file.as_os_str());
        arg.push("\"");
        (program, vec![arg])
    }
    #[cfg(target_os = "macos")]
    {
        (
            PathBuf::from("/usr/bin/open"),
            vec!["-R".into(), file.as_os_str().to_owned()],
        )
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let folder = file.parent().unwrap_or(file);
        command_for(folder, Target::Folder)
    }
}

/// Shows `file` selected in Explorer or Finder: paths from Hangar's own storage, and files or
/// bundles clicked in the terminal that are not plainly harmless to open (path_links.rs).
pub fn reveal(file: &Path) -> io::Result<()> {
    let (program, args) = reveal_command(file);
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        for arg in &args {
            command.raw_arg(arg);
        }
    }
    #[cfg(not(windows))]
    command.args(args);
    spawn_detached(command)
}

/// The address as text, if it is a plain http(s) address; nothing else is ever opened.
pub fn checked_url(url: &reqwest::Url) -> io::Result<&str> {
    if !matches!(url.scheme(), "https" | "http") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "only plain http(s) addresses open in the browser",
        ));
    }
    Ok(url.as_str())
}

/// A dev server address from a session's output, if it is one: http or https, a loopback host
/// (`localhost`, `127.0.0.1`, `[::1]`), an explicit port, no user name or password. Anything else
/// is refused, so the frontend cannot use the command to open arbitrary pages or programs.
pub fn local_dev_url(text: &str) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(text).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    // The parser has normalized the host: lower case, IPv4 in dotted form, IPv6 compressed.
    let loopback = matches!(url.host_str()?, "localhost" | "127.0.0.1" | "[::1]");
    // `port()` is `None` for the scheme's default port, which a dev server never prints alone.
    let port = url.port()?;
    (loopback && port != 0).then_some(url)
}

/// Program and arguments that open an http(s) address in the default browser, without a shell.
#[cfg(not(windows))]
pub fn url_command(url: &reqwest::Url) -> io::Result<(PathBuf, Vec<std::ffi::OsString>)> {
    let text = checked_url(url)?;
    let (program, _) = command_for(Path::new(""), Target::Folder);
    Ok((program, vec![text.into()]))
}

/// Opens the address in the default browser.
///
/// On Windows through `ShellExecuteW`, not explorer.exe: Explorer parses its own command line and
/// opened a folder window instead of the browser for addresses such as the sign-in page with
/// `?code=...`.
pub fn open_url(url: &reqwest::Url) -> io::Result<()> {
    #[cfg(windows)]
    {
        shell_open(checked_url(url)?)
    }
    #[cfg(not(windows))]
    {
        let (program, args) = url_command(url)?;
        let mut command = Command::new(program);
        command.args(args);
        spawn_detached(command)
    }
}

/// Opens Hangar Drive's add-folder link through the platform's opener with the link as its one
/// argument (Linux; macOS has no Hangar Drive), which starts the program registered for the
/// scheme. That program asks the person to confirm. Windows starts Hangar Drive itself instead
/// ([`start_drive_link`]).
#[cfg(not(windows))]
pub fn open_drive_link(link: &crate::hangar_drive::DriveLink) -> io::Result<()> {
    let (program, _) = command_for(Path::new(""), Target::Folder);
    let mut command = Command::new(program);
    command.arg(link.as_str());
    spawn_detached(command)
}

/// Hands Hangar Drive its add-folder link on Windows: its program, started like
/// [`start_hangar_drive`] (no sync root, the user's own environment), with the link as its one
/// argument, which is what its registered open command `"<exe>" "%1"` does. Hangar Drive asks the
/// person to confirm; a running one takes the link over through its single instance.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn start_drive_link(
    program: &crate::hangar_drive::DriveProgram,
    link: &crate::hangar_drive::DriveLink,
) -> io::Result<()> {
    outside_sync_roots(program.path())?;
    spawn_quiet(drive_link_command(program, link)?)
}

/// The process [`start_drive_link`] starts, separate so it can be tested. Refused unless the
/// program's open command passes the link and nothing else.
#[cfg_attr(not(windows), allow(dead_code))]
fn drive_link_command(
    program: &crate::hangar_drive::DriveProgram,
    link: &crate::hangar_drive::DriveLink,
) -> io::Result<Command> {
    if !program.takes_link() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Hangar Drive's open command passes more than the link",
        ));
    }
    let mut command = sibling_app_command(program.path())?;
    command.arg(link.as_str());
    Ok(command)
}

/// Starts Hangar Note with a command line only hangar_note.rs can build: the program named by its
/// `install.json` and checked arguments, as an argv array without a shell. Hangar Note is a window
/// app; on Windows without a console window, which a debug build of it would otherwise open.
pub fn start_hangar_note(launch: &crate::hangar_note::LaunchCommand) -> io::Result<()> {
    outside_sync_roots(launch.program())?;
    spawn_quiet(hangar_note_command(launch)?)
}

/// Refuses a family app that lies in a sync root, or whose place could not be checked. The
/// readers (`hangar_note::read_install`, `hangar_drive::program`) already leave such an app out;
/// this second look right before the start narrows the time in which the program could move.
fn outside_sync_roots(program: &Path) -> io::Result<()> {
    match crate::sync_root::verdict(program) {
        crate::sync_root::Verdict::Outside => Ok(()),
        verdict => Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("{} is not started: {verdict:?}", program.display()),
        )),
    }
}

/// How a `hangar-note capture` that Hangar started ended up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureRun {
    /// It ended with this exit code (`None`: ended by a signal).
    Exited(Option<i32>),
    /// It still runs and a new run of Hangar Note proved itself on its channel: no Hangar Note was
    /// running, so this process became the app and holds the text itself (Hangar Note's
    /// `local-channel.md`, "Command line").
    Running,
    /// Neither an exit code nor a new app within the limit, or Hangar lost sight of the process:
    /// the text may have arrived.
    Unknown,
}

/// How Hangar watches a started `hangar-note capture`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CaptureWatch {
    /// The most Hangar waits for an exit code or a new app. Hangar Note's own client waits up to
    /// 2 s to connect, 5 s for the hello and 30 s for the answer (its `channel/mod.rs`), and only
    /// then exits with its code: a slow running app must not be taken for a new one.
    pub limit: Duration,
    /// How often the exit code is looked at.
    pub poll: Duration,
    /// How often Hangar asks whether a new app proves itself (a connection each time).
    pub ready_every: Duration,
}

pub const CAPTURE_WATCH: CaptureWatch = CaptureWatch {
    limit: Duration::from_secs(40),
    poll: Duration::from_millis(20),
    ready_every: Duration::from_millis(250),
};

/// Starts `hangar-note capture` with a command line only hangar_note.rs can build and hands it
/// `text` on stdin, never in argv (which Windows limits, and which other programs of the user may
/// read). Like [`start_hangar_note`] without a console window and a shell, in Hangar Note's own
/// folder, with the user's environment instead of Hangar's, stdout and stderr to null. `ready`
/// tells whether a new run of Hangar Note proves itself (`hangar_note_routing.rs`). Blocks until
/// the process ended, `ready` said yes or [`CAPTURE_WATCH`]'s limit is over; called on a blocking
/// thread.
pub fn run_hangar_note_capture(
    launch: &crate::hangar_note::LaunchCommand,
    text: String,
    ready: &dyn Fn() -> bool,
) -> io::Result<CaptureRun> {
    outside_sync_roots(launch.program())?;
    run_capture(hangar_note_command(launch)?, text, &CAPTURE_WATCH, ready)
}

/// [`run_hangar_note_capture`] for any command, so a test program can stand in for Hangar Note.
/// The command comes with its environment already set ([`sibling_app_command`]). The text is
/// written on a thread of its own (a pipe holds a few KiB, the text up to 1 MiB) and stdin closed
/// after it, so the program sees its end. A program still running at the end is reaped on a
/// thread of its own. Only a program that did not start is an error: nothing reached it.
fn run_capture(
    mut command: Command,
    text: String,
    watch: &CaptureWatch,
    ready: &dyn Fn() -> bool,
) -> io::Result<CaptureRun> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = command.spawn()?;
    let text = zeroize::Zeroizing::new(text);
    if let Some(mut stdin) = child.stdin.take() {
        // Should the thread not start, stdin closes empty and the program ends without a note;
        // its exit code tells so.
        let _ = std::thread::Builder::new()
            .name("note-capture-in".into())
            .spawn(move || {
                // A program that ended early closes the pipe; its exit code tells why.
                let _ = io::Write::write_all(&mut stdin, text.as_bytes());
            });
    }
    Ok(settle(child, watch, ready))
}

/// The state of a started capture: its exit code, or `Running` once it still runs and `ready`
/// says a new app proves itself, or `Unknown` when the limit is over first.
fn settle(
    mut child: std::process::Child,
    watch: &CaptureWatch,
    ready: &dyn Fn() -> bool,
) -> CaptureRun {
    let until = Instant::now() + watch.limit;
    let mut next_look = Instant::now() + watch.ready_every;
    let result = loop {
        match child.try_wait() {
            Ok(Some(status)) => return CaptureRun::Exited(status.code()),
            Ok(None) => {}
            Err(_) => break CaptureRun::Unknown,
        }
        let now = Instant::now();
        if now >= until {
            break CaptureRun::Unknown;
        }
        if now >= next_look {
            if ready() {
                // It may have ended while Hangar asked: then its exit code counts.
                match child.try_wait() {
                    Ok(Some(status)) => return CaptureRun::Exited(status.code()),
                    Ok(None) => break CaptureRun::Running,
                    Err(_) => break CaptureRun::Unknown,
                }
            }
            next_look = Instant::now() + watch.ready_every;
        }
        std::thread::sleep(watch.poll);
    };
    // A reaper that does not start leaves a zombie on Unix until Hangar ends; the app runs on.
    let _ = std::thread::Builder::new()
        .name("note-capture-wait".into())
        .spawn(move || {
            let _ = child.wait();
        });
    result
}

/// The process [`start_hangar_note`] starts, separate so it can be tested.
fn hangar_note_command(launch: &crate::hangar_note::LaunchCommand) -> io::Result<Command> {
    let mut command = sibling_app_command(launch.program())?;
    command.args(launch.args());
    Ok(command)
}

/// Brings up Hangar Drive's window by starting the program its link scheme names, without
/// arguments (hangar_drive.rs, `open`). A window app like Hangar Note.
pub fn start_hangar_drive(program: &crate::hangar_drive::DriveProgram) -> io::Result<()> {
    outside_sync_roots(program.path())?;
    spawn_quiet(hangar_drive_command(program)?)
}

/// The process [`start_hangar_drive`] starts, separate so it can be tested.
fn hangar_drive_command(program: &crate::hangar_drive::DriveProgram) -> io::Result<Command> {
    sibling_app_command(program.path())
}

/// A window app of the Hangar family, started from its own folder with the user's environment
/// instead of Hangar's (`child_env::sibling`). Fails when that environment cannot be had: the app
/// then does not start at all.
fn sibling_app_command(program: &Path) -> io::Result<Command> {
    let mut command = Command::new(program);
    crate::child_env::sibling(&mut command)?;
    // Its own folder, not Hangar's working folder: a program that looks next to the current
    // folder for libraries finds only its own, and no project folder stays held open by it.
    if let Some(folder) = program.parent() {
        command.current_dir(folder);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(command)
}

/// Opens a file in its default program. On Windows through `ShellExecuteW` like [`open_url`]:
/// explorer.exe parses its own command line and misreads paths with commas. Callers pass only
/// real paths of harmless file types here (path_links.rs, `opens_directly`).
pub fn open_file(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        let text = path.to_str().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "the path is not valid Unicode")
        })?;
        shell_open(text)
    }
    #[cfg(not(windows))]
    {
        let (program, args) = command_for(path, Target::Folder);
        let mut command = Command::new(program);
        command.args(args);
        spawn_detached(command)
    }
}

/// Opens a folder in the file manager. On Windows through `ShellExecuteExW` with the shell's
/// `Folder` class, so the path never goes through explorer.exe's own command line parsing, which
/// splits at commas, and the verb is always the folder's: a folder swapped for a program between
/// the check and this call (path_links.rs) is opened as a folder, which fails, never run.
pub fn open_folder(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        let text = path.to_str().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "the path is not valid Unicode")
        })?;
        shell_open_folder(text)
    }
    #[cfg(not(windows))]
    {
        open(path, Target::Folder)
    }
}

/// Opens a text file of Hangar's own (profiles.toml, HANGAR.md) in the default editor. On Windows
/// through `ShellExecuteW` like [`open_file`]; a file type without an associated program (a
/// `.toml` on a fresh system) gets the "Open with" dialog instead, as Explorer would show.
pub fn open_text_file(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        let text = path.to_str().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "the path is not valid Unicode")
        })?;
        match shell_execute("open", text) {
            Err(code) if needs_open_with(code) => shell_open_verb("openas", text),
            other => other.map_err(shell_error),
        }
    }
    #[cfg(not(windows))]
    {
        open(path, Target::TextFile)
    }
}

/// `SE_ERR_NOASSOC` (31) of `ShellExecuteW`: no program is associated with the file type.
#[cfg_attr(not(windows), allow(dead_code))]
fn needs_open_with(code: isize) -> bool {
    code == 31
}

/// UTF-16 with the terminating zero the Win32 API expects.
#[cfg(windows)]
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn shell_open(address: &str) -> io::Result<()> {
    shell_open_verb("open", address)
}

#[cfg(windows)]
fn shell_open_verb(verb: &str, address: &str) -> io::Result<()> {
    shell_execute(verb, address).map_err(shell_error)
}

#[cfg(windows)]
fn shell_error(code: isize) -> io::Error {
    io::Error::other(format!(
        "the default program did not open (ShellExecute {code})"
    ))
}

/// The shell class whose verbs open a folder (`HKEY_CLASSES_ROOT\Folder`). With
/// `SEE_MASK_CLASSNAME`, `ShellExecuteExW` takes the verb from this class instead of from the
/// file's own type (SHELLEXECUTEINFOW, `lpClass`, Microsoft Learn).
#[cfg_attr(not(windows), allow(dead_code))]
const FOLDER_CLASS: &str = "Folder";

/// The `fMask` of [`shell_open_folder`]: the class is given, and the call returns only once the
/// shell is done, since the caller is a blocking thread that may end right after.
#[cfg(windows)]
fn folder_mask() -> u32 {
    use windows_sys::Win32::UI::Shell::{SEE_MASK_CLASSNAME, SEE_MASK_NOASYNC};
    SEE_MASK_CLASSNAME | SEE_MASK_NOASYNC
}

/// "open" of the `Folder` class on `path`.
#[cfg(windows)]
fn shell_open_folder(path: &str) -> io::Result<()> {
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb = wide("open");
    let file = wide(path);
    let class = wide(FOLDER_CLASS);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: u32::try_from(std::mem::size_of::<SHELLEXECUTEINFOW>())
            .map_err(io::Error::other)?,
        fMask: folder_mask(),
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        lpClass: class.as_ptr(),
        nShow: SW_SHOWNORMAL,
        ..Default::default()
    };
    // SAFETY: `info` is a fully initialized SHELLEXECUTEINFOW with its own size in `cbSize`; the
    // three strings are zero-terminated UTF-16 that live until the call returns, and every other
    // pointer and handle is null, which the documentation allows for the fields this mask uses.
    let ok = unsafe { ShellExecuteExW(&mut info) };
    if ok != 0 {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "the folder did not open: {}",
            io::Error::last_os_error()
        )))
    }
}

/// `ShellExecuteW` with `verb`; the error is its result code (32 or less). The started program
/// inherits Hangar's own environment, which `child_env::scrub_own_environment` cleared at
/// startup of what `detached` removes for the other openers.
#[cfg(windows)]
fn shell_execute(verb: &str, address: &str) -> Result<(), isize> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb = wide(verb);
    let file = wide(address);
    // SAFETY: both buffers are zero-terminated UTF-16 that live until the call returns; the
    // window handle, parameters and directory may be null according to the ShellExecuteW
    // documentation.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    // Values above 32 mean success; smaller ones are error codes.
    let code = result as isize;
    if code > 32 {
        Ok(())
    } else {
        Err(code)
    }
}

/// The file manager or opener as it starts: no streams, and without the variables of a calling
/// agent session, its gate or an editor (`child_env::scrub`), which the opened program would
/// otherwise inherit.
fn detached(mut command: Command) -> Command {
    crate::child_env::scrub(&mut command);
    without_streams(command)
}

fn without_streams(mut command: Command) -> Command {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

fn spawn_detached(command: Command) -> io::Result<()> {
    spawn_reaped(detached(command))
}

/// A family app: its environment already is the user's ([`sibling_app_command`]), so no scrub
/// runs over it (that could set again a variable the sibling list leaves out, fixed for an
/// AppImage).
fn spawn_quiet(command: Command) -> io::Result<()> {
    spawn_reaped(without_streams(command))
}

fn spawn_reaped(mut command: Command) -> io::Result<()> {
    let mut child = command.spawn()?;
    // Reap it so no zombie remains on Unix; explorer.exe exits right away anyway.
    std::thread::Builder::new()
        .name("open-wait".into())
        .spawn(move || {
            let _ = child.wait();
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_dev_servers_with_a_port_open() {
        for ok in [
            "http://localhost:5173/",
            "http://LOCALHOST:3000/app?x=1",
            "https://127.0.0.1:8443",
            "http://[::1]:8080/",
            "http://[0:0:0:0:0:0:0:1]:8080/",
        ] {
            assert!(local_dev_url(ok).is_some(), "{ok}");
        }
        for refused in [
            "http://localhost/",
            "http://localhost:80/",
            "http://localhost:0/",
            "http://example.com:3000/",
            "http://localhost.example.com:3000/",
            "http://127.0.0.2:3000/",
            "http://0.0.0.0:3000/",
            "http://user:secret@localhost:3000/",
            "http://user@localhost:3000/",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "ftp://localhost:21/",
            "localhost:3000",
            "",
        ] {
            assert!(local_dev_url(refused).is_none(), "{refused}");
        }
    }

    /// Hangar Note starts in its own folder with exactly the checked argv.
    #[test]
    fn hangar_note_starts_in_its_own_folder() {
        let exe = crate::test_support::tmp_root()
            .join("Hangar Note")
            .join("hangar-note.exe");
        let launch =
            crate::hangar_note::command(&exe, &crate::hangar_note::Launch::Quick { folder: None })
                .unwrap();
        let command = hangar_note_command(&launch).unwrap();
        assert_eq!(command.get_program(), exe.as_os_str());
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["quick"]);
        assert_eq!(command.get_current_dir(), exe.parent());
    }

    /// `capture` starts in Hangar Note's folder with its argv; the text never is an argument.
    #[test]
    fn a_capture_start_carries_no_text_in_argv() {
        let exe = crate::test_support::tmp_root()
            .join("Hangar Note")
            .join("hangar-note.exe");
        let folder = crate::test_support::tmp_root().join("Jörg's project");
        let launch = crate::hangar_note::command(
            &exe,
            &crate::hangar_note::Launch::Capture {
                folder: Some(folder.clone()),
                source: Some("Claude Code".into()),
            },
        )
        .unwrap();
        let command = hangar_note_command(&launch).unwrap();
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            [
                std::ffi::OsStr::new("capture"),
                std::ffi::OsStr::new("--folder"),
                folder.as_os_str(),
                std::ffi::OsStr::new("--source"),
                std::ffi::OsStr::new("Claude Code"),
            ]
        );
        assert_eq!(command.get_current_dir(), exe.parent());
    }

    const FAKE_EXIT: &str = "HANGAR_TEST_FAKE_CAPTURE_EXIT";
    const FAKE_OUT: &str = "HANGAR_TEST_FAKE_CAPTURE_OUT";
    /// Milliseconds the test program waits before it exits.
    const FAKE_DELAY: &str = "HANGAR_TEST_FAKE_CAPTURE_DELAY_MS";
    /// A file the test program writes `FAKE_ENDPOINT_JSON` to, as a new app writes its endpoint.
    const FAKE_ENDPOINT: &str = "HANGAR_TEST_FAKE_CAPTURE_ENDPOINT";
    const FAKE_ENDPOINT_JSON: &str = "HANGAR_TEST_FAKE_CAPTURE_ENDPOINT_JSON";

    /// Short limits, so a test that waits for nothing ends quickly.
    const QUICK: CaptureWatch = CaptureWatch {
        limit: Duration::from_millis(1500),
        poll: Duration::from_millis(20),
        ready_every: Duration::from_millis(50),
    };

    /// Stands in for `hangar-note capture` when a capture test starts this test program again
    /// with the variables set: writes what came on stdin to a file, writes an endpoint file when
    /// asked, then ends with the code asked for after the delay asked for, or keeps running a while
    /// for `run`. Does nothing in any other run.
    #[test]
    #[ignore = "the test program of the capture tests"]
    fn fake_hangar_note_capture() {
        let (Some(code), Some(out)) = (std::env::var_os(FAKE_EXIT), std::env::var_os(FAKE_OUT))
        else {
            return;
        };
        let mut text = Vec::new();
        io::Read::read_to_end(&mut io::stdin(), &mut text).unwrap();
        std::fs::write(out, &text).unwrap();
        if let (Some(path), Some(json)) = (
            std::env::var_os(FAKE_ENDPOINT),
            std::env::var_os(FAKE_ENDPOINT_JSON),
        ) {
            std::fs::write(path, json.to_str().unwrap()).unwrap();
        }
        if let Some(delay) = std::env::var_os(FAKE_DELAY) {
            let ms = delay.to_str().unwrap().parse().unwrap();
            std::thread::sleep(Duration::from_millis(ms));
        }
        match code.to_str().unwrap() {
            "run" => {
                std::thread::sleep(Duration::from_secs(4));
                std::process::exit(0);
            }
            code => std::process::exit(code.parse().unwrap()),
        }
    }

    fn never() -> bool {
        false
    }

    /// Set only in the process that starts the sibling; the sibling must not see it.
    const ENV_MARKER: &str = "HANGAR_TEST_SIBLING_ENV_MARKER";
    const ENV_OUT: &str = "HANGAR_TEST_SIBLING_ENV_OUT";
    /// `parent`: start the sibling the way Hangar does. `child`: write the names it got.
    const ENV_STAGE: &str = "HANGAR_TEST_SIBLING_ENV_STAGE";

    fn sibling_env_args(command: &mut Command) {
        command.args([
            "--exact",
            "desktop::tests::fake_sibling_env",
            "--ignored",
            "--test-threads=1",
            "-q",
        ]);
    }

    /// The test program of [`a_family_app_inherits_nothing_of_hangars_environment`]. As
    /// `parent` it runs with the marker in its own environment, as Hangar would with an agent
    /// session's variables, and starts itself again as a family app ([`sibling_app_command`]).
    /// As `child` it writes the names of its variables, one per line. Does nothing in any other
    /// run.
    #[test]
    #[ignore = "the test program of the sibling environment test"]
    fn fake_sibling_env() {
        let Some(out) = std::env::var_os(ENV_OUT) else {
            return;
        };
        match std::env::var(ENV_STAGE).as_deref() {
            Ok("parent") => {
                let mut command = sibling_app_command(&std::env::current_exe().unwrap()).unwrap();
                sibling_env_args(&mut command);
                command.env(ENV_OUT, &out).env(ENV_STAGE, "child");
                let status = without_streams(command).status().unwrap();
                std::process::exit(status.code().unwrap_or(1));
            }
            Ok("child") => {
                let names: Vec<String> = std::env::vars_os()
                    .map(|(name, _)| name.to_string_lossy().into_owned())
                    .collect();
                std::fs::write(out, names.join("\n")).unwrap();
            }
            _ => {}
        }
    }

    /// A family app gets the user's environment and the variables its starter sets on purpose,
    /// never one of Hangar's own: the marker set in the starting process does not arrive.
    #[test]
    fn a_family_app_inherits_nothing_of_hangars_environment() {
        let dir = crate::test_support::TempDir::new("sibling-env");
        let out = dir.path().join("names.txt");
        let mut command = Command::new(std::env::current_exe().unwrap());
        sibling_env_args(&mut command);
        command
            .env(ENV_MARKER, "marker-5d3")
            .env(ENV_STAGE, "parent")
            .env(ENV_OUT, &out);
        let status = without_streams(command).status().unwrap();
        assert!(status.success(), "{status:?}");
        let text = std::fs::read_to_string(&out).unwrap();
        let names: Vec<&str> = text.lines().collect();
        let has = |name: &str| names.iter().any(|n| n.eq_ignore_ascii_case(name));
        assert!(!has(ENV_MARKER), "the marker was inherited: {names:?}");
        assert!(has(ENV_OUT) && has(ENV_STAGE), "{names:?}");
        #[cfg(windows)]
        {
            assert!(has("SystemRoot") && has("USERPROFILE"), "{names:?}");
            // Every other name comes from the user's block.
            let block = crate::child_env::user_environment().unwrap();
            for name in names
                .iter()
                .filter(|n| !n.starts_with('=') && **n != ENV_OUT && **n != ENV_STAGE)
            {
                assert!(
                    block
                        .iter()
                        .any(|(key, _)| key.to_string_lossy().eq_ignore_ascii_case(name)),
                    "{name} is not the user's"
                );
            }
        }
        // On macOS, CoreFoundation sets `__CF_USER_TEXT_ENCODING` inside every process that loads
        // it when the variable is missing, so the child writes it although nothing passed it on.
        #[cfg(not(windows))]
        for name in names.iter().filter(|n| {
            **n != ENV_OUT
                && **n != ENV_STAGE
                && !(cfg!(target_os = "macos") && **n == "__CF_USER_TEXT_ENCODING")
        }) {
            assert!(crate::child_env::sibling_keeps(name), "{name} came along");
        }
    }

    /// A family app in a sync root is refused right before its start, a missing one as well.
    #[test]
    fn a_family_app_in_a_sync_root_does_not_start() {
        let dir = crate::test_support::TempDir::new("sibling-sync");
        std::fs::create_dir(dir.path().join(crate::sync_root::MARKER)).unwrap();
        let release = dir.path().join("target").join("release");
        std::fs::create_dir_all(&release).unwrap();
        let exe = release.join("hangar-note.exe");
        std::fs::write(&exe, b"").unwrap();
        let launch =
            crate::hangar_note::command(&exe, &crate::hangar_note::Launch::Quick { folder: None })
                .unwrap();
        let error = start_hangar_note(&launch).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied, "{error}");
        let error = run_hangar_note_capture(&launch, "marker".into(), &never).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied, "{error}");
        let error = outside_sync_roots(&dir.path().join("gone.exe")).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied, "{error}");
    }

    /// The add-folder link is Hangar Drive's one argument, in its own folder, exactly as built.
    #[test]
    fn the_drive_link_is_the_one_argument() {
        let exe = r"C:\Users\Jörg Müller\AppData\Local\Hangar Drive\hangar-drive.exe";
        let program =
            crate::hangar_drive::DriveProgram::from_open_command(&format!(r#""{exe}" "%1""#))
                .unwrap();
        let link = crate::hangar_drive::add_folder_link(r"C:\Work\Jörg's project").unwrap();
        let command = drive_link_command(&program, &link).unwrap();
        assert_eq!(command.get_program(), Path::new(exe).as_os_str());
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            [std::ffi::OsStr::new(link.as_str())]
        );
        assert_eq!(command.get_current_dir(), Path::new(exe).parent());
    }

    /// An open command with more than `"%1"` gets no link: Hangar would pass something else than
    /// the shell would.
    #[test]
    fn a_drive_open_command_with_more_arguments_gets_no_link() {
        let exe = r"C:\Apps\Hangar Drive\hangar-drive.exe";
        let link = crate::hangar_drive::add_folder_link(r"C:\Work\x").unwrap();
        for command in [
            format!(r#""{exe}" --flag "%1""#),
            format!(r#""{exe}" "%1" --flag"#),
            format!(r#""{exe}""#),
            format!(r#""{exe}" %1"#),
        ] {
            let program = crate::hangar_drive::DriveProgram::from_open_command(&command).unwrap();
            assert!(!program.takes_link(), "{command}");
            let error = drive_link_command(&program, &link).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::InvalidInput, "{command}");
        }
    }

    /// Like [`a_hangar_drive_in_a_sync_root_does_not_start`], for the start with the link.
    #[cfg(windows)]
    #[test]
    fn a_hangar_drive_in_a_sync_root_gets_no_link() {
        let dir = crate::test_support::TempDir::new("drive-link-sync");
        std::fs::create_dir(dir.path().join(crate::sync_root::MARKER)).unwrap();
        let exe = dir.path().join("hangar-drive.exe");
        std::fs::write(&exe, b"").unwrap();
        let program = crate::hangar_drive::DriveProgram::from_open_command(&format!(
            r#""{}" "%1""#,
            exe.display()
        ))
        .unwrap();
        let link = crate::hangar_drive::add_folder_link(r"C:\Work\x").unwrap();
        let error = start_drive_link(&program, &link).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied, "{error}");
    }

    #[cfg(windows)]
    #[test]
    fn a_hangar_drive_in_a_sync_root_does_not_start() {
        let dir = crate::test_support::TempDir::new("drive-sync");
        std::fs::create_dir(dir.path().join(crate::sync_root::MARKER)).unwrap();
        let exe = dir.path().join("hangar-drive.exe");
        std::fs::write(&exe, b"").unwrap();
        let program = crate::hangar_drive::DriveProgram::from_open_command(&format!(
            r#""{}" "%1""#,
            exe.display()
        ))
        .unwrap();
        let error = start_hangar_drive(&program).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied, "{error}");
    }

    fn fake(code: &str, out: &Path) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "desktop::tests::fake_hangar_note_capture",
                "--ignored",
                "--test-threads=1",
                "-q",
            ])
            .env(FAKE_EXIT, code)
            .env(FAKE_OUT, out);
        command
    }

    /// A text larger than a pipe holds, with umlauts and line breaks, arrives whole on stdin,
    /// and each exit code comes back as it was.
    #[test]
    fn a_capture_hands_its_whole_text_on_stdin_and_reports_the_exit_code() {
        let dir = crate::test_support::TempDir::new("note-capture-run");
        let text = "A line with umlauts äöü and ✓\r\n".repeat(12_000);
        for code in [0, 1, 2, 3, 4] {
            let out = dir.path().join(format!("received-{code}.txt"));
            let watch = CaptureWatch {
                limit: Duration::from_secs(30),
                ..QUICK
            };
            let run =
                run_capture(fake(&code.to_string(), &out), text.clone(), &watch, &never).unwrap();
            assert_eq!(run, CaptureRun::Exited(Some(code)));
            assert_eq!(std::fs::read_to_string(&out).unwrap(), text, "{code}");
        }
    }

    /// A running but slow Hangar Note answers the command line late: its exit code still counts,
    /// however long it took within the limit, and 4 (not delivered) stays "maybe delivered".
    #[test]
    fn a_late_exit_code_counts_and_four_is_maybe_delivered() {
        let dir = crate::test_support::TempDir::new("note-capture-late");
        let out = dir.path().join("received.txt");
        let mut command = fake("4", &out);
        command.env(FAKE_DELAY, "1200");
        let watch = CaptureWatch {
            limit: Duration::from_secs(30),
            ..QUICK
        };
        let started = Instant::now();
        let run = run_capture(command, "marker".into(), &watch, &never).unwrap();
        assert_eq!(run, CaptureRun::Exited(Some(4)));
        assert!(started.elapsed() >= Duration::from_millis(1200));
        assert_eq!(
            crate::hangar_note_routing::cli_exit(run),
            crate::hangar_note_routing::Delivery::MaybeDelivered
        );
    }

    /// Still running, but no new app proved itself within the limit: maybe delivered, never
    /// "started".
    #[test]
    fn a_capture_that_runs_without_a_new_app_is_unknown() {
        let dir = crate::test_support::TempDir::new("note-capture-unknown");
        let out = dir.path().join("received.txt");
        let started = Instant::now();
        let run = run_capture(fake("run", &out), "marker".into(), &QUICK, &never).unwrap();
        assert_eq!(run, CaptureRun::Unknown);
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    /// The capture became the app: it writes a new `endpoint.json` into the data folder and its
    /// hello is proven, while it still runs. That alone is `Running`, and the text arrived.
    #[test]
    fn a_capture_that_became_the_app_is_running() {
        use crate::hangar_note_channel::test_server::{
            endpoint_json, Behavior, TestServer, PATIENT, TEAM, TOKEN,
        };
        use crate::hangar_note_channel::{Endpoint, ENDPOINT_FILE};
        let dir = crate::test_support::TempDir::new("note-capture-app");
        let out = dir.path().join("received.txt");
        // A crashed run left an endpoint behind: same pid, another port.
        std::fs::write(
            dir.path().join(ENDPOINT_FILE),
            endpoint_json(1, TOKEN, TEAM),
        )
        .unwrap();
        let before = Endpoint::read(dir.path());
        assert!(before.is_some());
        let server = TestServer::start(Behavior::Proven, 200, r#"{"version":1}"#);
        let mut command = fake("run", &out);
        command
            .env(FAKE_ENDPOINT, dir.path().join(ENDPOINT_FILE))
            .env(FAKE_ENDPOINT_JSON, endpoint_json(server.port, TOKEN, TEAM));
        let ready = || {
            crate::hangar_note_routing::new_app_proves_itself(dir.path(), before.as_ref(), &PATIENT)
        };
        let watch = CaptureWatch {
            limit: Duration::from_secs(10),
            ..QUICK
        };
        let text = "marker-running-7b1".to_owned();
        let run = run_capture(command, text.clone(), &watch, &ready).unwrap();
        assert_eq!(run, CaptureRun::Running);
        assert_eq!(std::fs::read_to_string(&out).unwrap(), text);
        let received = server.finish();
        assert_eq!(received.len(), 1, "one proven hello");
        // The check asks the hello only: neither the token nor the text goes out.
        let contains = crate::hangar_note_channel::test_server::contains;
        assert!(contains(&received[0], "/v1/hello"));
        assert!(!contains(&received[0], TOKEN));
        assert!(!contains(&received[0], "Authorization"));
        assert!(!contains(&received[0], &text));
    }

    /// A Hangar Note that was running all along keeps its `endpoint.json`: even when it proves
    /// itself, a capture still running is not the app, and Hangar waits for its exit code.
    #[test]
    fn the_endpoint_of_the_app_running_before_does_not_count() {
        use crate::hangar_note_channel::test_server::{endpoint_json, FAST, TEAM, TOKEN};
        use crate::hangar_note_channel::{Endpoint, ENDPOINT_FILE};
        let dir = crate::test_support::TempDir::new("note-capture-old-app");
        let out = dir.path().join("received.txt");
        std::fs::write(
            dir.path().join(ENDPOINT_FILE),
            endpoint_json(4321, TOKEN, TEAM),
        )
        .unwrap();
        let before = Endpoint::read(dir.path());
        let asked = std::cell::Cell::new(false);
        let ready = || {
            let ready = crate::hangar_note_routing::new_app_proves_itself(
                dir.path(),
                before.as_ref(),
                &FAST,
            );
            asked.set(true);
            ready
        };
        let run = run_capture(fake("run", &out), "marker".into(), &QUICK, &ready).unwrap();
        assert!(asked.get());
        assert_eq!(run, CaptureRun::Unknown);
    }

    /// Hangar Drive starts as the program of its scheme's open command, in its own folder and
    /// without any argument: the `%1` of the open command is never filled in.
    #[test]
    fn hangar_drive_starts_without_arguments_in_its_own_folder() {
        let exe = r"C:\Users\Jörg Müller\AppData\Local\Hangar Drive\hangar-drive.exe";
        let program =
            crate::hangar_drive::DriveProgram::from_open_command(&format!(r#""{exe}" "%1""#))
                .unwrap();
        let command = hangar_drive_command(&program).unwrap();
        assert_eq!(command.get_program(), Path::new(exe).as_os_str());
        assert_eq!(command.get_args().count(), 0);
        assert_eq!(command.get_current_dir(), Path::new(exe).parent());
    }

    #[test]
    fn path_is_a_single_argument_without_shell() {
        let path = Path::new("Folder with spaces & symbols/profiles.toml");
        let (program, args) = command_for(path, Target::TextFile);
        assert_eq!(args.last().map(|a| a.as_os_str()), Some(path.as_os_str()));
        let name = program.file_name().and_then(|n| n.to_str()).unwrap_or("");
        #[cfg(windows)]
        assert_eq!(name, "explorer.exe");
        #[cfg(target_os = "macos")]
        {
            assert_eq!(name, "open");
            assert_eq!(args.first().and_then(|a| a.to_str()), Some("-t"));
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        assert_eq!(name, "xdg-open");
        if !cfg!(target_os = "macos") {
            assert_eq!(args.len(), 1);
        }
    }

    #[test]
    fn reveal_selects_the_file() {
        let file = if cfg!(windows) {
            Path::new(r"C:\Users\Test User\notes\a & b.md")
        } else {
            Path::new("/home/test user/notes/a & b.md")
        };
        let (program, args) = reveal_command(file);
        let name = program.file_name().and_then(|n| n.to_str()).unwrap_or("");
        #[cfg(windows)]
        {
            assert_eq!(name, "explorer.exe");
            assert_eq!(
                args,
                [std::ffi::OsString::from(
                    r#"/select,"C:\Users\Test User\notes\a & b.md""#
                )]
            );
        }
        #[cfg(target_os = "macos")]
        {
            assert_eq!(name, "open");
            assert_eq!(args.len(), 2);
            assert_eq!(args[1], file.as_os_str());
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            assert_eq!(name, "xdg-open");
            assert_eq!(args, [file.parent().unwrap().as_os_str().to_owned()]);
        }
    }

    #[test]
    fn only_http_addresses_open() {
        let url = reqwest::Url::parse("https://example.test/device?code=BCDF-GHJK").unwrap();
        assert_eq!(checked_url(&url).unwrap(), url.as_str());
        let comma = reqwest::Url::parse("https://example.test/a,b").unwrap();
        assert!(checked_url(&comma).is_ok());
        for refused in ["file:///C:/Windows/notepad.exe", "ftp://example.test/x"] {
            let url = reqwest::Url::parse(refused).unwrap();
            assert!(checked_url(&url).is_err(), "{refused}");
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn urls_open_as_one_argument() {
        let url = reqwest::Url::parse("https://example.test/device?user_code=BCDF-GHJK").unwrap();
        let (program, args) = url_command(&url).unwrap();
        assert_eq!(args, [std::ffi::OsString::from(url.as_str())]);
        let name = program.file_name().and_then(|n| n.to_str()).unwrap_or("");
        assert!(["open", "xdg-open"].contains(&name), "{name}");
    }

    #[cfg(windows)]
    #[test]
    fn addresses_reach_shell_execute_zero_terminated() {
        let text = wide("https://example.test/device?code=BCDF-GHJK");
        assert_eq!(text.last(), Some(&0));
        assert_eq!(text.iter().filter(|&&unit| unit == 0).count(), 1);
    }

    /// The folder opens through the folder class, never through the verb of the path's own type.
    #[cfg(windows)]
    #[test]
    fn folders_open_through_the_folder_class() {
        use windows_sys::Win32::UI::Shell::SEE_MASK_CLASSNAME;
        assert_eq!(FOLDER_CLASS, "Folder");
        assert_ne!(folder_mask() & SEE_MASK_CLASSNAME, 0);
        let class = wide(FOLDER_CLASS);
        assert_eq!(class.last(), Some(&0));
    }

    #[test]
    fn only_a_missing_association_asks_for_a_program() {
        assert!(needs_open_with(31));
        for other in [0, 2, 3, 5, 8, 26, 27, 28, 30, 32] {
            assert!(!needs_open_with(other), "{other}");
        }
    }

    #[test]
    fn opened_programs_inherit_no_session_or_gate_variables() {
        let command = detached(Command::new("opener"));
        let envs: std::collections::HashMap<&std::ffi::OsStr, Option<&std::ffi::OsStr>> =
            command.get_envs().collect();
        for key in crate::manager::INHERITED_SESSION_MARKERS
            .iter()
            .chain([&crate::gate::TOKEN_ENV, &crate::hook_recipes::HELPER_ENV])
        {
            assert_eq!(
                envs.get(std::ffi::OsStr::new(key)),
                Some(&None),
                "{key} is inherited"
            );
        }
    }

    #[test]
    fn folder_without_editor_flag() {
        let (_, args) = command_for(Path::new("x"), Target::Folder);
        assert_eq!(args.len(), 1);
    }
}
