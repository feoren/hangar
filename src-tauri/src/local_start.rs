//! Starting a local model server and opening its app from the top bar (ADR 0022, amendment
//! 2026-12-22 "Server menu").
//!
//! What may be started is fixed here: a program from its documented install place, or from the
//! place the system's uninstall entry names (Windows), with fixed arguments. No shell, no search
//! of `PATH`, no path from the window. [`start_launch`] and [`app_launch`] only look at files and
//! are tested with folders that imitate each system; [`start`] and [`open`] run what they give.
//!
//! What is started belongs to the person. It gets the environment of [`crate::child_env::sibling`]
//! instead of Hangar's: on Windows the user's own as Windows builds it; on Linux and macOS a short
//! list of Hangar's variables, extended here by those a server reads ([`server_variables`]). It
//! joins no job object or process group of Hangar, has no console window and keeps running when
//! Hangar ends. On Windows it still inherits handles Hangar holds as inheritable (see the ADR).
//! Nothing here stops a server: no vendor offers a way that would not cut off whoever else is
//! using it (see the ADR).

use std::ffi::OsString;
use std::io;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::start_model::LocalServer;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    Windows,
    Mac,
    Linux,
}

/// Where this computer keeps programs. [`Places::current`] is the real one; tests point it at a
/// folder of their own.
#[derive(Debug, Clone)]
pub struct Places {
    pub os: Os,
    pub home: Option<PathBuf>,
    /// `%LOCALAPPDATA%` (Windows only).
    pub local_app_data: Option<PathBuf>,
    /// The root that the fixed Unix paths (`/Applications`, `/usr/bin`) hang from.
    pub root: PathBuf,
    /// Install folders the system's uninstall entries name (Windows), per server.
    pub registered: Vec<(LocalServer, PathBuf)>,
}

impl Places {
    pub fn current() -> Self {
        let os = if cfg!(windows) {
            Os::Windows
        } else if cfg!(target_os = "macos") {
            Os::Mac
        } else {
            Os::Linux
        };
        Self {
            os,
            home: dirs::home_dir(),
            local_app_data: (os == Os::Windows).then(dirs::data_local_dir).flatten(),
            root: PathBuf::from("/"),
            registered: registered(),
        }
    }
}

/// The names of the uninstall keys of the programs' own Windows installers.
#[cfg(windows)]
const UNINSTALL_KEYS: [(LocalServer, &str); 4] = [
    // Ollama's Inno Setup application id.
    (
        LocalServer::Ollama,
        "{44E83376-CE68-45EB-8FC1-393500EB558C}_is1",
    ),
    (LocalServer::Strata, "Strata"),
    (LocalServer::Unsloth, "Unsloth"),
    (LocalServer::Magnitude, "MagnitudeDesktop"),
];

#[cfg(windows)]
fn registered() -> Vec<(LocalServer, PathBuf)> {
    use crate::install_source::registry::{open, string_value};
    use windows_sys::Win32::System::Registry::{
        HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
    };

    let mut found = Vec::new();
    for (server, name) in UNINSTALL_KEYS {
        let path = format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{name}");
        for (root, view) in [
            (HKEY_CURRENT_USER, 0),
            (HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY),
            (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY),
        ] {
            let folder = open(root, &path, view)
                .and_then(|key| string_value(&key, "InstallLocation"))
                .map(PathBuf::from)
                .filter(|folder| folder.is_absolute());
            if let Some(folder) = folder {
                found.push((server, folder));
            }
        }
    }
    found
}

#[cfg(not(windows))]
fn registered() -> Vec<(LocalServer, PathBuf)> {
    Vec::new()
}

/// Which servers have a program to start and an app to open; looked up once per probe.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Installed {
    pub start: Vec<LocalServer>,
    pub app: Vec<LocalServer>,
}

impl Installed {
    pub fn of(places: &Places) -> Self {
        let with = |found: fn(LocalServer, &Places) -> Option<Launch>| {
            LocalServer::ALL
                .into_iter()
                .filter(|server| found(*server, places).is_some())
                .collect()
        };
        Self {
            start: with(start_launch),
            app: with(app_launch),
        }
    }
}

/// How a started program behaves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum How {
    /// The program is the server (or its app) and stays.
    Stays,
    /// A command that asks for the start and ends (`lms server start`, macOS `open`).
    Ends,
}

/// One program with its arguments, as this module decided it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    /// Whose program it is: decides the variables it gets on Linux and macOS.
    pub server: LocalServer,
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub how: How,
}

impl Launch {
    fn new(server: LocalServer, program: PathBuf, args: &[&str], how: How) -> Self {
        Self {
            server,
            program,
            args: args.iter().map(OsString::from).collect(),
            how,
        }
    }
}

impl Places {
    /// The first of `name` in the registered folders and in `defaults` that is a file.
    fn windows_program(
        &self,
        server: LocalServer,
        defaults: &[&str],
        name: &str,
    ) -> Option<PathBuf> {
        let registered = self
            .registered
            .iter()
            .filter(|(of, _)| *of == server)
            .map(|(_, folder)| folder.clone());
        let fixed = defaults.iter().filter_map(|folder| {
            let base = self.local_app_data.as_ref()?;
            Some(
                folder
                    .split('/')
                    .fold(base.clone(), |path, part| path.join(part)),
            )
        });
        registered
            .chain(fixed)
            .map(|folder| folder.join(name))
            .find(|path| path.is_file())
    }

    fn in_home(&self, path: &str) -> Option<PathBuf> {
        let home = self.home.as_ref()?;
        Some(path.split('/').fold(home.clone(), |at, part| at.join(part)))
            .filter(|path| path.is_file())
    }

    fn in_root(&self, path: &str) -> PathBuf {
        path.split('/')
            .filter(|part| !part.is_empty())
            .fold(self.root.clone(), |at, part| at.join(part))
    }

    /// `name.app` in `/Applications` or `~/Applications`.
    fn mac_app(&self, name: &str) -> Option<PathBuf> {
        let system = self.in_root("Applications");
        let own = self.home.as_ref().map(|home| home.join("Applications"));
        std::iter::once(system)
            .chain(own)
            .map(|folder| folder.join(format!("{name}.app")))
            .find(|app| app.is_dir())
    }

    /// `open -g -a <app> [--args …]`: macOS starts the app, in the background with `quiet`.
    fn open_mac_app(
        &self,
        server: LocalServer,
        name: &str,
        quiet: bool,
        args: &[&str],
    ) -> Option<Launch> {
        let app = self.mac_app(name)?;
        let mut all: Vec<OsString> = Vec::new();
        if quiet {
            all.push("-g".into());
        }
        all.push("-a".into());
        all.push(app.into_os_string());
        if !args.is_empty() {
            all.push("--args".into());
            all.extend(args.iter().map(OsString::from));
        }
        Some(Launch {
            server,
            program: self.in_root("usr/bin/open"),
            args: all,
            how: How::Ends,
        })
    }

    fn unix_file(&self, paths: &[&str]) -> Option<PathBuf> {
        paths
            .iter()
            .map(|path| self.in_root(path))
            .find(|path| path.is_file())
    }
}

/// What "Start server" runs for `server`; `None` when Hangar has no reliable way here.
pub fn start_launch(server: LocalServer, places: &Places) -> Option<Launch> {
    match server {
        LocalServer::Ollama => ollama(places),
        LocalServer::Lmstudio => {
            let name = match places.os {
                Os::Windows => ".lmstudio/bin/lms.exe",
                _ => ".lmstudio/bin/lms",
            };
            Some(Launch::new(
                server,
                places.in_home(name)?,
                &["server", "start"],
                How::Ends,
            ))
        }
        LocalServer::Llamaapp => {
            // Where llama.app's own install script puts the binary.
            let program = match places.os {
                Os::Windows => {
                    places.windows_program(server, &["Microsoft/WindowsApps"], "llama.exe")
                }
                _ => places.in_home(".local/bin/llama"),
            }?;
            // The port is named: llama.cpp served on 8080 (Strata's) before 2026-10-09, and
            // `LLAMA_ARG_PORT` can move it.
            Some(Launch::new(
                server,
                program,
                &["serve", "--port", "9931"],
                How::Stays,
            ))
        }
        // Strata's app serves only once a model is chosen in it.
        LocalServer::Strata => None,
        LocalServer::Unsloth => unsloth(places),
        LocalServer::Magnitude => magnitude(places),
    }
}

fn ollama(places: &Places) -> Option<Launch> {
    match places.os {
        // The tray app runs the server; `hidden` keeps its window shut.
        Os::Windows => Some(Launch::new(
            LocalServer::Ollama,
            places.windows_program(LocalServer::Ollama, &["Programs/Ollama"], "ollama app.exe")?,
            &["hidden"],
            How::Stays,
        )),
        Os::Mac => places.open_mac_app(LocalServer::Ollama, "Ollama", true, &["hidden"]),
        Os::Linux => {
            // Ollama's install script sets up a system service with a user and a model folder of
            // its own: a server started by this user would not see those models.
            let service = [
                "etc/systemd/system/ollama.service",
                "usr/lib/systemd/system/ollama.service",
                "lib/systemd/system/ollama.service",
            ];
            if places.unix_file(&service).is_some() {
                return None;
            }
            let program = places.unix_file(&["usr/local/bin/ollama", "usr/bin/ollama"])?;
            Some(Launch::new(
                LocalServer::Ollama,
                program,
                &["serve"],
                How::Stays,
            ))
        }
    }
}

/// Unsloth Desktop brings its server up itself; without it, Studio's own command does.
fn unsloth(places: &Places) -> Option<Launch> {
    unsloth_app(places).or_else(|| {
        let program = match places.os {
            Os::Windows => places.in_home(".unsloth/studio/unsloth_studio/Scripts/unsloth.exe"),
            _ => places.in_home(".local/bin/unsloth"),
        }?;
        Some(Launch::new(
            LocalServer::Unsloth,
            program,
            &["studio", "-p", "8888"],
            How::Stays,
        ))
    })
}

fn unsloth_app(places: &Places) -> Option<Launch> {
    match places.os {
        Os::Windows => Some(Launch::new(
            LocalServer::Unsloth,
            places.windows_program(LocalServer::Unsloth, &["Unsloth"], "unsloth-studio.exe")?,
            &[],
            How::Stays,
        )),
        Os::Mac => places.open_mac_app(LocalServer::Unsloth, "Unsloth", false, &[]),
        Os::Linux => Some(Launch::new(
            LocalServer::Unsloth,
            places.unix_file(&["usr/bin/unsloth-studio"])?,
            &[],
            How::Stays,
        )),
    }
}

/// Magnitude Desktop keeps its service running (`--background`: without a window); a
/// command line install runs it with `magnitude serve`.
fn magnitude(places: &Places) -> Option<Launch> {
    let desktop = match places.os {
        Os::Windows => magnitude_exe(places).map(|program| {
            Launch::new(
                LocalServer::Magnitude,
                program,
                &["--background"],
                How::Stays,
            )
        }),
        Os::Mac => {
            places.open_mac_app(LocalServer::Magnitude, "Magnitude", true, &["--background"])
        }
        Os::Linux => None,
    };
    desktop.or_else(|| {
        let program = match places.os {
            Os::Windows => places.windows_program(
                LocalServer::Magnitude,
                &["Programs/Magnitude CLI"],
                "magnitude.exe",
            ),
            Os::Mac => places.in_home(".magnitude/bin/magnitude"),
            Os::Linux => places
                .in_home(".magnitude/bin/magnitude")
                .or_else(|| places.unix_file(&["usr/bin/magnitude"])),
        }?;
        Some(Launch::new(
            LocalServer::Magnitude,
            program,
            &["serve"],
            How::Stays,
        ))
    })
}

fn magnitude_exe(places: &Places) -> Option<PathBuf> {
    places.windows_program(
        LocalServer::Magnitude,
        &["Programs/Magnitude"],
        "Magnitude.exe",
    )
}

/// What "Open app" runs: only for servers whose models Hangar cannot manage itself, and only
/// where the app has a known place.
pub fn app_launch(server: LocalServer, places: &Places) -> Option<Launch> {
    match server {
        LocalServer::Ollama | LocalServer::Lmstudio | LocalServer::Llamaapp => None,
        LocalServer::Strata => match places.os {
            Os::Windows => Some(Launch::new(
                server,
                places.windows_program(server, &["Programs/Strata"], "strata-desktop.exe")?,
                &[],
                How::Stays,
            )),
            Os::Mac => places.open_mac_app(server, "Strata", false, &[]),
            Os::Linux => None,
        },
        LocalServer::Unsloth => unsloth_app(places),
        LocalServer::Magnitude => match places.os {
            Os::Windows => Some(Launch::new(server, magnitude_exe(places)?, &[], How::Stays)),
            Os::Mac => places.open_mac_app(server, "Magnitude", false, &[]),
            Os::Linux => None,
        },
    }
}

/// Whether a start still helps while the server's program already runs without its server: a
/// command of its own does. A second instance of a tray app only hands over to the first;
/// Magnitude Desktop 0.3.49 acts then only on quit, show window and retry, not on `--background`.
pub fn starts_beside_its_app(server: LocalServer) -> bool {
    matches!(server, LocalServer::Lmstudio | LocalServer::Llamaapp)
}

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("The server cannot be started from here")]
    Unsupported,
    #[error("The server's program was not found")]
    NoTool,
    #[error("The program could not be run: {0}")]
    Spawn(#[source] io::Error),
    #[error("The server does not answer yet")]
    Timeout,
    #[error("The program reported an error")]
    Failed,
    #[error("A start is already running")]
    Busy,
}

impl serde::Serialize for StartError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // A short code for the window (`useLocalLlm.ts`), never a path or a program's output.
        serializer.serialize_str(match self {
            Self::Unsupported => "unsupported",
            Self::NoTool => "noTool",
            Self::Spawn(_) | Self::Failed => "failed",
            Self::Busy => "busy",
            Self::Timeout => "timeout",
        })
    }
}

/// How long a start may take.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Until a command that only asks for the start has ended.
    pub command: Duration,
    /// Until the server answers, counted from the start of a program that stays and from the end
    /// of a command. A first start loads for a while (Ollama answers 500 for some 15 seconds).
    pub answer: Duration,
    /// The pause between two looks.
    pub pause: Duration,
}

pub const LIMITS: Limits = Limits {
    // `lms server start` also starts LM Studio itself when it is closed: a cold start took
    // 8.7 s here with the files already cached, and can take far longer on a slower disk.
    command: Duration::from_secs(60),
    answer: Duration::from_secs(60),
    pause: Duration::from_secs(1),
};

/// Variables of Hangar's own environment that a server needs on Linux and macOS, where
/// [`crate::child_env::sibling`] keeps none of them: proxies and certificates for downloads, the
/// choice of graphics card, where Hugging Face keeps models, and each server's own settings
/// (with `OLLAMA_MODELS` missing, `ollama serve` would use another model folder).
const SERVER_NAMES_KEPT: [&str; 17] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "CUDA_VISIBLE_DEVICES",
    "HIP_VISIBLE_DEVICES",
    "ROCR_VISIBLE_DEVICES",
    "GPU_DEVICE_ORDINAL",
    "HSA_OVERRIDE_GFX_VERSION",
    "HF_HOME",
    "HF_HUB_CACHE",
];

fn server_prefix(server: LocalServer) -> Option<&'static str> {
    match server {
        LocalServer::Ollama => Some("OLLAMA_"),
        LocalServer::Llamaapp => Some("LLAMA_"),
        LocalServer::Unsloth => Some("UNSLOTH_"),
        LocalServer::Magnitude => Some("MAGNITUDE_"),
        LocalServer::Lmstudio | LocalServer::Strata => None,
    }
}

/// Never passed on, though its prefix matches: Hangar sets it itself for a Codex CLI session
/// against Unsloth (`agent_catalog.toml`), so a Hangar started from such a session would hand
/// the server Hangar's stored key. Only this name: a key like `LLAMA_API_KEY` is how a person
/// protects a server, which would run open without it.
const HANGARS_OWN_KEY: &str = "UNSLOTH_API_KEY";

/// The entries of `inherited` that a launch of `server` gets besides the sibling list.
pub fn server_variables(
    server: LocalServer,
    inherited: impl IntoIterator<Item = (String, String)>,
) -> Vec<(String, String)> {
    let prefix = server_prefix(server);
    inherited
        .into_iter()
        .filter(|(name, _)| {
            name != HANGARS_OWN_KEY
                && (SERVER_NAMES_KEPT.contains(&name.as_str())
                    || prefix.is_some_and(|prefix| name.starts_with(prefix)))
        })
        .collect()
}

/// The process of a launch: the user's environment instead of Hangar's, no input or output, no
/// console window, its own process group, so nothing sent to Hangar's reaches it.
fn command(launch: &Launch) -> io::Result<Command> {
    let mut command = Command::new(&launch.program);
    crate::child_env::sibling(&mut command)?;
    // Windows builds the user's whole environment; elsewhere the sibling list is too short.
    #[cfg(unix)]
    command.envs(server_variables(
        launch.server,
        std::env::vars_os().filter_map(|(name, value)| {
            Some((name.into_string().ok()?, value.into_string().ok()?))
        }),
    ));
    command
        .args(&launch.args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(folder) = launch.program.parent() {
        command.current_dir(folder);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        command.process_group(0);
    }
    Ok(command)
}

/// Waits for a program that stays on a thread of its own, so it leaves no zombie on Unix.
fn reap(mut child: Child) {
    let _ = std::thread::Builder::new()
        .name("local-server-wait".into())
        .spawn(move || {
            let _ = child.wait();
        });
}

/// Runs `launch` and waits until `answered` says the server is there. A command that does not end
/// in time is killed; a program that stays is left running, answered or not, since it may only be
/// slow.
pub fn start(
    launch: &Launch,
    limits: Limits,
    mut answered: impl FnMut() -> bool,
) -> Result<(), StartError> {
    let mut child = command(launch)
        .and_then(|mut command| command.spawn())
        .map_err(StartError::Spawn)?;
    let mut since = Instant::now();
    let mut ended = false;
    loop {
        if !ended {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => {
                    ended = true;
                    if launch.how == How::Ends {
                        since = Instant::now();
                    }
                }
                Ok(Some(_)) | Err(_) => return Err(StartError::Failed),
                Ok(None) if launch.how == How::Ends && since.elapsed() >= limits.command => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(StartError::Timeout);
                }
                Ok(None) => {}
            }
        }
        if (ended || launch.how == How::Stays) && answered() {
            break;
        }
        if (ended || launch.how == How::Stays) && since.elapsed() >= limits.answer {
            if !ended {
                reap(child);
            }
            return Err(StartError::Timeout);
        }
        std::thread::sleep(limits.pause);
    }
    if !ended {
        reap(child);
    }
    Ok(())
}

/// Opens an app: starts it and returns at once.
pub fn open(launch: &Launch) -> Result<(), StartError> {
    let child = command(launch)
        .and_then(|mut command| command.spawn())
        .map_err(StartError::Spawn)?;
    reap(child);
    Ok(())
}

/// Lets one start per server run at a time: a second call while one runs fails at once instead
/// of starting the program twice.
#[derive(Default)]
pub struct StartGate(std::sync::Mutex<Vec<LocalServer>>);

impl StartGate {
    fn running(&self) -> std::sync::MutexGuard<'_, Vec<LocalServer>> {
        // A list of servers: a panic elsewhere cannot leave it half written.
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn run<T>(
        &self,
        server: LocalServer,
        start: impl FnOnce() -> Result<T, StartError>,
    ) -> Result<T, StartError> {
        {
            let mut running = self.running();
            if running.contains(&server) {
                return Err(StartError::Busy);
            }
            running.push(server);
        }
        // Freed on drop, so a panicking start does not block the server for good.
        struct Free<'a>(&'a StartGate, LocalServer);
        impl Drop for Free<'_> {
            fn drop(&mut self) {
                self.0.running().retain(|server| *server != self.1);
            }
        }
        let _free = Free(self, server);
        start()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    /// A computer of `os` inside a temporary folder of the project.
    struct Fake {
        _dir: TempDir,
        places: Places,
    }

    impl Fake {
        fn new(os: Os) -> Self {
            let dir = TempDir::new("start");
            let root = dir.path().to_path_buf();
            let places = Places {
                os,
                home: Some(root.join("home")),
                local_app_data: (os == Os::Windows).then(|| root.join("local")),
                root,
                registered: Vec::new(),
            };
            Self { _dir: dir, places }
        }

        fn file(&self, path: &str) -> PathBuf {
            let path = self.places.in_root(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "marker").unwrap();
            path
        }

        fn app(&self, path: &str) {
            std::fs::create_dir_all(self.places.in_root(path)).unwrap();
        }
    }

    fn args(launch: &Launch) -> Vec<String> {
        launch
            .args
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn a_server_that_is_not_installed_has_nothing_to_run() {
        for os in [Os::Windows, Os::Mac, Os::Linux] {
            let fake = Fake::new(os);
            for server in LocalServer::ALL {
                assert_eq!(
                    start_launch(server, &fake.places),
                    None,
                    "{os:?} {server:?}"
                );
                assert_eq!(app_launch(server, &fake.places), None, "{os:?} {server:?}");
            }
        }
    }

    #[test]
    fn windows_programs_come_from_their_install_folders() {
        let fake = Fake::new(Os::Windows);
        fake.file("local/Programs/Ollama/ollama app.exe");
        fake.file("home/.lmstudio/bin/lms.exe");
        fake.file("local/Microsoft/WindowsApps/llama.exe");
        fake.file("local/Programs/Strata/strata-desktop.exe");
        fake.file("local/Unsloth/unsloth-studio.exe");
        fake.file("local/Programs/Magnitude/Magnitude.exe");
        let start = |server| start_launch(server, &fake.places).map(|l| args(&l));
        let words = |list: &[&str]| Some(list.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>());
        assert_eq!(start(LocalServer::Ollama), words(&["hidden"]));
        assert_eq!(start(LocalServer::Lmstudio), words(&["server", "start"]));
        assert_eq!(
            start(LocalServer::Llamaapp),
            words(&["serve", "--port", "9931"])
        );
        assert_eq!(start(LocalServer::Strata), None);
        assert_eq!(start(LocalServer::Unsloth), words(&[]));
        assert_eq!(start(LocalServer::Magnitude), words(&["--background"]));
        // Only what Hangar cannot manage models for has "Open app".
        for server in [
            LocalServer::Ollama,
            LocalServer::Lmstudio,
            LocalServer::Llamaapp,
        ] {
            assert_eq!(app_launch(server, &fake.places), None);
        }
        for server in [
            LocalServer::Strata,
            LocalServer::Unsloth,
            LocalServer::Magnitude,
        ] {
            let launch = app_launch(server, &fake.places).unwrap();
            assert!(launch.args.is_empty());
        }
    }

    #[test]
    fn the_uninstall_entry_wins_over_the_default_folder() {
        let mut fake = Fake::new(Os::Windows);
        fake.file("local/Programs/Ollama/ollama app.exe");
        let elsewhere = fake.file("Other Place/Ollama/ollama app.exe");
        fake.places.registered = vec![(
            LocalServer::Ollama,
            elsewhere.parent().unwrap().to_path_buf(),
        )];
        let launch = start_launch(LocalServer::Ollama, &fake.places).unwrap();
        assert_eq!(launch.program, elsewhere);
    }

    #[test]
    fn command_line_installs_serve_where_there_is_no_desktop_app() {
        let fake = Fake::new(Os::Windows);
        fake.file("local/Programs/Magnitude CLI/magnitude.exe");
        fake.file("home/.unsloth/studio/unsloth_studio/Scripts/unsloth.exe");
        let magnitude = start_launch(LocalServer::Magnitude, &fake.places).unwrap();
        assert_eq!(args(&magnitude), ["serve"]);
        let unsloth = start_launch(LocalServer::Unsloth, &fake.places).unwrap();
        assert_eq!(args(&unsloth), ["studio", "-p", "8888"]);
        assert_eq!(app_launch(LocalServer::Magnitude, &fake.places), None);
        assert_eq!(app_launch(LocalServer::Unsloth, &fake.places), None);
    }

    #[test]
    fn mac_apps_are_opened_by_the_system() {
        let fake = Fake::new(Os::Mac);
        fake.app("Applications/Ollama.app");
        fake.app("home/Applications/Magnitude.app");
        let ollama = start_launch(LocalServer::Ollama, &fake.places).unwrap();
        assert_eq!(ollama.program, fake.places.in_root("usr/bin/open"));
        assert_eq!(ollama.how, How::Ends);
        let words = args(&ollama);
        assert_eq!(words[0..2], ["-g", "-a"]);
        assert_eq!(words[3..], ["--args", "hidden"]);
        let magnitude = app_launch(LocalServer::Magnitude, &fake.places).unwrap();
        assert_eq!(args(&magnitude).len(), 2);
    }

    #[test]
    fn linux_leaves_an_ollama_service_to_the_system() {
        let fake = Fake::new(Os::Linux);
        fake.file("usr/local/bin/ollama");
        fake.file("home/.local/bin/llama");
        let ollama = start_launch(LocalServer::Ollama, &fake.places).unwrap();
        assert_eq!(args(&ollama), ["serve"]);
        assert!(start_launch(LocalServer::Llamaapp, &fake.places).is_some());
        fake.file("etc/systemd/system/ollama.service");
        assert_eq!(start_launch(LocalServer::Ollama, &fake.places), None);
    }

    /// The small programs the launcher is tested with: this test binary itself, running one of
    /// the ignored tests below.
    fn helper(name: &str, how: How) -> Launch {
        Launch::new(
            LocalServer::Ollama,
            std::env::current_exe().unwrap(),
            &[
                "--exact",
                &format!("local_start::tests::{name}"),
                "--ignored",
                "--test-threads=1",
            ],
            how,
        )
    }

    #[test]
    #[ignore = "a helper program of the launcher tests"]
    fn helper_ends_well() {}

    #[test]
    #[ignore = "a helper program of the launcher tests"]
    fn helper_ends_badly() {
        std::process::exit(3);
    }

    #[test]
    #[ignore = "a helper program of the launcher tests"]
    fn helper_stays() {
        std::thread::sleep(Duration::from_secs(8));
    }

    #[test]
    #[ignore = "a helper program of the launcher tests"]
    fn helper_ends_slowly() {
        std::thread::sleep(Duration::from_secs(2));
    }

    /// Fails when a variable of its parent arrived or the user's own are missing.
    #[test]
    #[ignore = "a helper program of the launcher tests"]
    fn helper_checks_its_environment() {
        // Cargo sets this for the test run; no user's environment has it.
        if std::env::var_os("CARGO_MANIFEST_DIR").is_some() {
            std::process::exit(4);
        }
        let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        if std::env::var_os(home).is_none() || std::env::var_os("PATH").is_none() {
            std::process::exit(5);
        }
    }

    fn quick(answer: u64) -> Limits {
        Limits {
            command: Duration::from_secs(4),
            answer: Duration::from_millis(answer),
            pause: Duration::from_millis(50),
        }
    }

    #[test]
    fn a_start_is_done_once_the_server_answers() {
        let mut looks = 0;
        let result = start(&helper("helper_stays", How::Stays), quick(10_000), || {
            looks += 1;
            looks == 3
        });
        assert!(matches!(result, Ok(())), "{result:?}");
        assert_eq!(looks, 3);
    }

    #[test]
    fn a_command_is_waited_for_before_the_server_is_asked() {
        let result = start(
            &helper("helper_ends_well", How::Ends),
            quick(10_000),
            || true,
        );
        assert!(matches!(result, Ok(())), "{result:?}");
    }

    #[test]
    fn a_failing_program_fails_the_start_at_once() {
        for how in [How::Ends, How::Stays] {
            let result = start(&helper("helper_ends_badly", how), quick(10_000), || false);
            assert!(matches!(result, Err(StartError::Failed)), "{result:?}");
        }
    }

    #[test]
    fn a_server_that_never_answers_and_a_command_that_never_ends_time_out() {
        let silent = start(&helper("helper_stays", How::Stays), quick(300), || false);
        assert!(matches!(silent, Err(StartError::Timeout)), "{silent:?}");
        let hanging = start(&helper("helper_stays", How::Ends), quick(10_000), || true);
        assert!(matches!(hanging, Err(StartError::Timeout)), "{hanging:?}");
    }

    #[test]
    fn a_commands_answer_time_starts_when_it_ends() {
        let mut looks = 0;
        // The command alone takes longer than the whole time the server has to answer.
        let result = start(&helper("helper_ends_slowly", How::Ends), quick(500), || {
            looks += 1;
            looks == 2
        });
        assert!(matches!(result, Ok(())), "{result:?}");
        assert!(LIMITS.command >= Duration::from_secs(60));
    }

    #[test]
    fn a_missing_program_is_an_error() {
        let missing = Launch::new(
            LocalServer::Ollama,
            PathBuf::from("tests/.tmp/no-such-program"),
            &[],
            How::Stays,
        );
        assert!(matches!(
            start(&missing, quick(100), || true),
            Err(StartError::Spawn(_))
        ));
        assert!(matches!(open(&missing), Err(StartError::Spawn(_))));
    }

    #[test]
    fn a_started_program_gets_the_users_environment_not_hangars() {
        assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
        let result = start(
            &helper("helper_checks_its_environment", How::Ends),
            quick(10_000),
            || true,
        );
        assert!(matches!(result, Ok(())), "{result:?}");
    }

    #[test]
    fn a_server_gets_its_own_settings_but_no_token_or_session_marker() {
        let inherited: Vec<(String, String)> = [
            "OLLAMA_MODELS",
            "LLAMA_ARG_PORT",
            "UNSLOTH_DESKTOP_PORT",
            "UNSLOTH_API_KEY",
            "HF_HOME",
            "https_proxy",
            "CUDA_VISIBLE_DEVICES",
            "ANTHROPIC_API_KEY",
            "LD_LIBRARY_PATH",
            crate::gate::TOKEN_ENV,
            crate::partners::SEND_ENV,
        ]
        .into_iter()
        .chain(crate::manager::INHERITED_SESSION_MARKERS.iter().copied())
        .map(|name| (name.to_owned(), "marker".to_owned()))
        .collect();
        let names = |server| -> Vec<String> {
            server_variables(server, inherited.clone())
                .into_iter()
                .map(|(name, _)| name)
                .collect()
        };
        let shared = ["HF_HOME", "https_proxy", "CUDA_VISIBLE_DEVICES"];
        for (server, own) in [
            (LocalServer::Ollama, Some("OLLAMA_MODELS")),
            (LocalServer::Llamaapp, Some("LLAMA_ARG_PORT")),
            (LocalServer::Unsloth, Some("UNSLOTH_DESKTOP_PORT")),
            (LocalServer::Lmstudio, None),
        ] {
            let expected: Vec<&str> = own.into_iter().chain(shared).collect();
            assert_eq!(names(server), expected, "{server:?}");
        }
    }

    #[test]
    fn a_second_start_of_the_same_server_fails_at_once() {
        let gate = StartGate::default();
        let result = gate.run(LocalServer::Ollama, || {
            assert!(matches!(
                gate.run(LocalServer::Ollama, || Ok(())),
                Err(StartError::Busy)
            ));
            // Another server is not held up.
            assert!(gate.run(LocalServer::Lmstudio, || Ok(())).is_ok());
            Ok(7)
        });
        assert!(matches!(result, Ok(7)));
        assert!(matches!(
            gate.run(LocalServer::Ollama, || Err::<(), _>(StartError::Failed)),
            Err(StartError::Failed)
        ));
        assert!(gate.run(LocalServer::Ollama, || Ok(())).is_ok());
        assert_eq!(serde_json::to_value(StartError::Busy).unwrap(), "busy");
    }
}
