//! Updates of Hangar's own Linux packages (ADR 0013, "Addendum 2026-12-22").
//!
//! tauri-plugin-updater 2.14.1 can install a `.deb` and an `.rpm`, but it calls `dpkg -i` and
//! `rpm -U`: neither fetches a new dependency, `rpm` refuses unsigned packages since Fedora 45, and
//! when the password dialog is cancelled the plugin asks for the password itself and then runs
//! `sudo` in the terminal. So Hangar takes only the checked download from the plugin and installs
//! it here, through the package manager and one polkit dialog:
//!
//! 1. The app hands the package to `pkexec /usr/bin/hangar install-update <version> <signature>`
//!    on its standard input. No file of the user is involved that another program could swap
//!    while the password dialog is open.
//! 2. That process, as root, checks the updater signature again with the public key built into it
//!    ([`verify`]) and that the version is newer than its own. The polkit dialog says "install the
//!    Hangar update", so nothing else may be installed through it, whoever called it.
//! 3. It writes the package into a folder only root can open, whatever umask the caller had
//!    ([`store`]), and lets apt, dnf or zypper install it, which resolves dependencies and refuses
//!    a downgrade.
//!
//! A copy the package manager got from elsewhere (the AUR package, a repository) carries
//! [`MANAGED_MARKER`] or belongs to no `.deb` or `.rpm` package; it never replaces itself.
//!
//! The packages have entries of their own in latest.json ([`Format::update_target`]), under names
//! the plugin never looks for by itself: up to 0.22.0 it would install a `.deb` in its own way.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use base64::Engine;
use minisign_verify::{PublicKey, Signature};

/// `hangar install-update <version> <signature>`: the part that runs as root (main.rs).
pub const SUBCOMMAND: &str = "install-update";

/// Where both packages put the program; the polkit action (src-tauri/linux/) names this path.
pub const PROGRAM: &str = "/usr/bin/hangar";

/// A package that is updated through a package repository ships this file (packaging/aur/PKGBUILD).
pub const MANAGED_MARKER: &str = "/usr/lib/Hangar/package-managed";

/// Fixed paths: the root part must not look programs up through a `PATH`.
const PKEXEC: &str = "/usr/bin/pkexec";
const ROOT_PATH: &str = "/usr/sbin:/usr/bin:/sbin:/bin";

/// An rpm-ostree system (Fedora Silverblue): `/usr` is read-only, packages are layered by hand.
const OSTREE_MARKER: &str = "/run/ostree-booted";

/// The packages are around 100 MB; anything far beyond is not one of them.
const MAX_PACKAGE_BYTES: u64 = 1024 * 1024 * 1024;
/// How much of the package manager's output an error carries.
const MAX_OUTPUT_TAIL: usize = 600;

/// pkexec(1): the dialog was dismissed.
const PKEXEC_DISMISSED: i32 = 126;
/// pkexec(1): not authorized (a wrong password, on KDE Plasma also a dismissed dialog), no
/// authentication agent, or the program could not be run. Code and message are the same for all.
const PKEXEC_NOT_AUTHORIZED: i32 = 127;

/// How this copy of Hangar gets its updates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateChannel {
    /// tauri-plugin-updater replaces it: the AppImage, and every copy on Windows and macOS.
    Plugin,
    /// Installed from a downloaded `.deb` or `.rpm`: [`install`].
    Package,
    /// Installed through a package repository, which also updates it.
    Managed,
}

/// The two package formats Hangar ships.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Deb,
    Rpm,
}

impl Format {
    /// By the first bytes: a `.deb` is an ar archive, an `.rpm` starts with its lead.
    fn of(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(b"!<arch>\ndebian-binary") {
            Some(Self::Deb)
        } else if bytes.starts_with(&[0xed, 0xab, 0xee, 0xdb]) {
            Some(Self::Rpm)
        } else {
            None
        }
    }

    /// The key of this format in latest.json (LINUX_PLATFORMS in tools/release.py). Not
    /// `linux-x86_64-deb` or `-rpm`: tauri-plugin-updater 2.14.1 looks for those when it is asked
    /// without a target, as Hangar did up to 0.22.0, and then runs `dpkg -i` on a file in the
    /// user's temp folder. Asked with a target, it reads that key and no other.
    pub fn update_target(self) -> &'static str {
        match self {
            Self::Deb => "linux-x86_64-deb-pkexec",
            Self::Rpm => "linux-x86_64-rpm-pkexec",
        }
    }
}

/// How an update attempt ended without an error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Installed,
    /// The person closed the password dialog; the update stays on offer.
    Cancelled,
    /// The password was not confirmed: dismissed on KDE Plasma, wrong, or nothing could ask for it.
    /// The update stays on offer.
    Denied,
    /// Hangar cannot ask for the password here (no polkit, an rpm-ostree system): the person
    /// installs the package.
    Manual,
}

#[derive(Debug, thiserror::Error)]
pub enum PackageUpdateError {
    #[error("the update must be installed as root")]
    NotRoot,
    #[error("this copy of Hangar is updated by the package manager")]
    Managed,
    #[error("usage: hangar install-update <version> <signature>")]
    Usage,
    #[error("the package could not be read: {0}")]
    Read(std::io::Error),
    #[error("the package is larger than any Hangar package")]
    TooLarge,
    #[error("the {0} is not valid")]
    Format(&'static str),
    #[error("the signature does not match the package")]
    Signature,
    #[error("the signature belongs to version {signed}, not {expected}")]
    VersionMismatch { signed: String, expected: String },
    #[error("version {offered} is not newer than the installed {installed}")]
    NotNewer { offered: String, installed: String },
    #[error("the update is neither a .deb nor an .rpm package")]
    UnknownPackage,
    #[error("no package manager for this package was found")]
    NoPackageManager,
    #[error("the package could not be stored: {0}")]
    Store(std::io::Error),
    #[error("{program} could not be started: {error}")]
    Start {
        program: String,
        error: std::io::Error,
    },
    #[error("{program} did not install the update: {output}")]
    Install { program: String, output: String },
    /// What the root part reported.
    #[error("{0}")]
    Refused(String),
}

// --- Which channel ---

/// What [`channel`] looks at; real in [`detect_channel`], given in tests.
struct Facts {
    /// The bundle type tauri-bundler wrote into the program.
    format: Option<Format>,
    at_package_path: bool,
    marker: bool,
    /// The package database lists the program under this format.
    owned: bool,
}

/// A `.deb` build that dpkg does not know was unpacked by something else (the AUR package on Arch,
/// a repackaged copy): replacing it would leave two package managers with one file.
fn channel(facts: &Facts) -> UpdateChannel {
    if facts.format.is_none() {
        return UpdateChannel::Plugin;
    }
    if facts.at_package_path && facts.owned && !facts.marker {
        UpdateChannel::Package
    } else {
        UpdateChannel::Managed
    }
}

/// The package format this program was built for; `None` in the AppImage and a plain build.
pub fn bundle_format() -> Option<Format> {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    match bundle_type()? {
        BundleType::Deb => Some(Format::Deb),
        BundleType::Rpm => Some(Format::Rpm),
        _ => None,
    }
}

/// Asks dpkg or rpm, so call it on a blocking thread.
pub fn detect_channel() -> UpdateChannel {
    let format = bundle_format();
    let owned = |format| {
        let (program, args) = match format {
            Format::Deb => ("/usr/bin/dpkg-query", ["-S", PROGRAM]),
            Format::Rpm => ("/usr/bin/rpm", ["-qf", PROGRAM]),
        };
        Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    };
    channel(&Facts {
        format,
        at_package_path: std::env::current_exe().is_ok_and(|exe| exe == Path::new(PROGRAM)),
        marker: Path::new(MANAGED_MARKER).exists(),
        owned: format.is_some_and(owned),
    })
}

// --- The app's part ---

/// Whether [`install`] can ask for the password at all; asked before the download.
pub fn can_ask() -> bool {
    Path::new(PKEXEC).is_file() && !Path::new(OSTREE_MARKER).exists()
}

/// Hands the downloaded package to the root part and waits for it. Blocking: the password dialog
/// and the package manager take as long as they take.
pub fn install(
    package: &[u8],
    version: &str,
    signature: &str,
) -> Result<Outcome, PackageUpdateError> {
    let start = |error| PackageUpdateError::Start {
        program: PKEXEC.to_owned(),
        error,
    };
    let mut command = Command::new(PKEXEC);
    // Nothing else is inherited: pkexec refuses to run when, say, SHELL is not in /etc/shells.
    command.env_clear().env("PATH", ROOT_PATH);
    if let Some(language) = std::env::var_os("LANG") {
        command.env("LANG", language);
    }
    let mut child = command
        // Without a graphical agent pkexec would ask in the terminal Hangar was started from.
        .args([
            "--disable-internal-agent",
            PROGRAM,
            SUBCOMMAND,
            version,
            signature,
        ])
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(start)?;
    if let Some(mut stdin) = child.stdin.take() {
        // A refused authorization closes the pipe; the exit code says why.
        let _ = stdin.write_all(package);
    }
    let output = child.wait_with_output().map_err(start)?;
    outcome(
        output.status.code(),
        &String::from_utf8_lossy(&output.stderr),
    )
}

fn outcome(code: Option<i32>, stderr: &str) -> Result<Outcome, PackageUpdateError> {
    match code {
        Some(0) => Ok(Outcome::Installed),
        Some(PKEXEC_DISMISSED) => Ok(Outcome::Cancelled),
        Some(PKEXEC_NOT_AUTHORIZED) => Ok(Outcome::Denied),
        _ => Err(PackageUpdateError::Refused(reason(stderr))),
    }
}

/// The part of the root part's message that says why. dnf, zypper and dpkg print tables and
/// progress first, in English ([`run_manager`]); the reason stands at the first line about an error
/// or, with zypper, right before it.
fn reason(message: &str) -> String {
    /// Without such a line: enough for a sentence and what belongs to it.
    const LAST_LINES: usize = 4;
    let text = tail(message);
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    // Not every "error": packages are called libgpg-error.
    let about_error = |line: &&str| {
        let line = line.to_ascii_lowercase();
        line.starts_with("e: ")
            || line.starts_with("error")
            || line.contains(" error")
            || line.contains("failed")
    };
    let start = match lines.iter().position(about_error) {
        Some(line) => line.saturating_sub(1),
        None => lines.len().saturating_sub(LAST_LINES),
    };
    lines[start..].join("\n")
}

/// The end of a program's output, where the reason stands.
fn tail(text: &str) -> String {
    let text = text.trim();
    let mut start = text.len().saturating_sub(MAX_OUTPUT_TAIL);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    text[start..].to_owned()
}

// --- The root part ---

/// Whether pkexec started Hangar for anything but the update. polkit before 0.120 (Ubuntu 22.04)
/// does not know `exec.argv1`, so there the action covers every call of the program; as root only
/// `install-update` may run, never the app or another subcommand.
pub fn refuses_pkexec(first: Option<&std::ffi::OsStr>) -> bool {
    // SAFETY: geteuid takes no arguments, touches no memory and cannot fail.
    let root = unsafe { libc::geteuid() } == 0;
    is_pkexec_misuse(root, std::env::var_os("PKEXEC_UID").is_some(), first)
}

fn is_pkexec_misuse(root: bool, through_pkexec: bool, first: Option<&std::ffi::OsStr>) -> bool {
    root && through_pkexec && first.is_none_or(|first| first != SUBCOMMAND)
}

/// Entry of `hangar install-update`; returns the exit code. Runs before Tauri or any window.
pub fn main(args: &[std::ffi::OsString]) -> i32 {
    match run_as_root(args) {
        Ok(()) => 0,
        Err(error) => {
            // Not `eprintln!`: it panics when the app is gone and the pipe with it.
            let _ = writeln!(std::io::stderr(), "{error}");
            1
        }
    }
}

fn run_as_root(args: &[std::ffi::OsString]) -> Result<(), PackageUpdateError> {
    // SAFETY: geteuid takes no arguments, touches no memory and cannot fail.
    if unsafe { libc::geteuid() } != 0 {
        return Err(PackageUpdateError::NotRoot);
    }
    reset_umask();
    if Path::new(MANAGED_MARKER).exists() {
        return Err(PackageUpdateError::Managed);
    }
    let [version, signature] = args else {
        return Err(PackageUpdateError::Usage);
    };
    let (Some(version), Some(signature)) = (version.to_str(), signature.to_str()) else {
        return Err(PackageUpdateError::Usage);
    };
    let package = read_package(std::io::stdin().lock(), MAX_PACKAGE_BYTES)?;
    verify(&package, signature, &public_key()?, version)?;
    check_newer(version, env!("CARGO_PKG_VERSION"))?;
    let format = Format::of(&package).ok_or(PackageUpdateError::UnknownPackage)?;
    let exists = |path: &str| Path::new(path).is_file();
    let (program, args) = manager(format, &exists).ok_or(PackageUpdateError::NoPackageManager)?;
    let (folder, file) =
        store(Path::new("/var/tmp"), &package, format).map_err(PackageUpdateError::Store)?;
    run_manager(program, args, &file, &folder.0.join("output.txt"))
}

/// pkexec passes the caller's umask on (seen on Fedora). With 000 everything the package manager
/// and the package's scripts create without a mode of their own would be writable for everyone.
fn reset_umask() {
    // SAFETY: umask has no preconditions, touches no memory and cannot fail.
    unsafe { libc::umask(0o022) };
}

/// Writes the checked package where only root can reach it, so it stays what was checked.
fn store(
    parent: &Path,
    package: &[u8],
    format: Format,
) -> std::io::Result<(PrivateFolder, PathBuf)> {
    let folder = PrivateFolder::create(parent)?;
    let file = folder.0.join(match format {
        Format::Deb => "hangar.deb",
        Format::Rpm => "hangar.rpm",
    });
    create_private(&file)?.write_all(package)?;
    Ok((folder, file))
}

/// A new file only its owner can read or write; fails when the name exists, also as a link.
fn create_private(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

fn read_package(input: impl std::io::Read, limit: u64) -> Result<Vec<u8>, PackageUpdateError> {
    use std::io::Read;
    let mut bytes = Vec::new();
    input
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(PackageUpdateError::Read)?;
    if bytes.len() as u64 > limit {
        return Err(PackageUpdateError::TooLarge);
    }
    Ok(bytes)
}

/// `plugins.updater.pubkey` of the configuration this program was built with.
fn public_key() -> Result<String, PackageUpdateError> {
    serde_json::from_str::<serde_json::Value>(include_str!("../tauri.conf.json"))
        .ok()
        .and_then(|config| Some(config["plugins"]["updater"]["pubkey"].as_str()?.to_owned()))
        .ok_or(PackageUpdateError::Format("public key"))
}

/// The check of tauri-plugin-updater 2.14.1 (`verify_signature`, with `requireSignedVersion` on),
/// as in examples/verify_update_sig.rs: minisign's signature over the package, then the version
/// in the trusted comment, which the global signature covers.
fn verify(
    package: &[u8],
    signature: &str,
    public_key: &str,
    expected: &str,
) -> Result<(), PackageUpdateError> {
    let text = |what, encoded: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(encoded.trim())
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .ok_or(PackageUpdateError::Format(what))
    };
    let key = PublicKey::decode(&text("public key", public_key)?)
        .map_err(|_| PackageUpdateError::Format("public key"))?;
    let signature = Signature::decode(&text("signature", signature)?)
        .map_err(|_| PackageUpdateError::Format("signature"))?;
    key.verify(package, &signature, true)
        .map_err(|_| PackageUpdateError::Signature)?;
    let signed = signature
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"))
        .unwrap_or_default();
    if signed == expected {
        Ok(())
    } else {
        Err(PackageUpdateError::VersionMismatch {
            signed: signed.to_owned(),
            expected: expected.to_owned(),
        })
    }
}

/// X.Y.Z+Build or X.Y.Z, the only forms release.py writes (ADR 0002).
fn version_parts(version: &str) -> Option<[u64; 4]> {
    let (base, build) = version.split_once('+').unwrap_or((version, "0"));
    let mut numbers = base.split('.').chain([build]).map(|part| part.parse().ok());
    let parts = [
        numbers.next()??,
        numbers.next()??,
        numbers.next()??,
        numbers.next()??,
    ];
    numbers.next().is_none().then_some(parts)
}

/// An old package carries a valid signature too; it must not come back through the dialog.
fn check_newer(offered: &str, installed: &str) -> Result<(), PackageUpdateError> {
    let new = version_parts(offered).ok_or(PackageUpdateError::Format("version"))?;
    let old = version_parts(installed).ok_or(PackageUpdateError::Format("version"))?;
    if new > old {
        Ok(())
    } else {
        Err(PackageUpdateError::NotNewer {
            offered: offered.to_owned(),
            installed: installed.to_owned(),
        })
    }
}

/// The package manager and its arguments before the file. zypper first: openSUSE may carry dnf
/// beside it, Fedora has only dnf. Hangar's `.rpm` has no OpenPGP signature (its updater signature
/// is checked above), which dnf accepts for a local file and zypper only when told.
fn manager(
    format: Format,
    exists: &dyn Fn(&str) -> bool,
) -> Option<(&'static str, &'static [&'static str])> {
    const APT: (&str, &[&str]) = (
        "/usr/bin/apt-get",
        // Another package manager may be at work (unattended upgrades): wait for its lock.
        &["-y", "-o", "DPkg::Lock::Timeout=120", "install"],
    );
    const ZYPPER: (&str, &[&str]) = (
        "/usr/bin/zypper",
        &["--non-interactive", "install", "--allow-unsigned-rpm"],
    );
    const DNF: (&str, &[&str]) = ("/usr/bin/dnf", &["-y", "install"]);
    let candidates: &[(&str, &[&str])] = match format {
        Format::Deb => &[APT],
        Format::Rpm => &[ZYPPER, DNF],
    };
    candidates.iter().copied().find(|(path, _)| exists(path))
}

/// Runs the package manager to its end. Its output goes to a file, never into the app's pipe: a
/// closed pipe would end it in the middle of the installation. Its own process group keeps a
/// Ctrl+C in Hangar's terminal away from it.
fn run_manager(
    program: &str,
    args: &[&str],
    package: &Path,
    log: &Path,
) -> Result<(), PackageUpdateError> {
    use std::os::unix::process::CommandExt;
    let output = create_private(log).map_err(PackageUpdateError::Store)?;
    let errors = output.try_clone().map_err(PackageUpdateError::Store)?;
    let status = Command::new(program)
        .args(args)
        .arg(package)
        .env_clear()
        .env("PATH", ROOT_PATH)
        .env("HOME", "/root")
        .env("LC_ALL", "C.UTF-8")
        .env("DEBIAN_FRONTEND", "noninteractive")
        // Without it zypper gives up at once while another program (PackageKit) holds the lock.
        .env("ZYPP_LOCK_TIMEOUT", "120")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(errors)
        .process_group(0)
        .status()
        .map_err(|error| PackageUpdateError::Start {
            program: program.to_owned(),
            error,
        })?;
    if status.success() {
        return Ok(());
    }
    let text = std::fs::read(log).unwrap_or_default();
    Err(PackageUpdateError::Install {
        program: program.to_owned(),
        output: tail(&String::from_utf8_lossy(&text)),
    })
}

/// A new folder only its owner can open, removed again on drop. apt reads packages as its user
/// `_apt` where it can, and as root with a notice where it cannot, as for a package in a private
/// home folder; dnf and zypper read them as root.
struct PrivateFolder(PathBuf);

impl PrivateFolder {
    fn create(parent: &Path) -> std::io::Result<Self> {
        use std::os::unix::fs::DirBuilderExt;
        let mut random = [0_u8; 8];
        getrandom::fill(&mut random).map_err(std::io::Error::other)?;
        let path = parent.join(format!("hangar-update-{:016x}", u64::from_ne_bytes(random)));
        // Fails when the name exists, also as a link, so nobody can prepare the folder.
        std::fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
}

impl Drop for PrivateFolder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(format: Option<Format>) -> Facts {
        Facts {
            format,
            at_package_path: true,
            marker: false,
            owned: true,
        }
    }

    #[test]
    fn only_a_package_the_database_knows_updates_itself() {
        assert_eq!(channel(&facts(None)), UpdateChannel::Plugin);
        for format in [Format::Deb, Format::Rpm] {
            assert_eq!(channel(&facts(Some(format))), UpdateChannel::Package);
            for managed in [
                Facts {
                    marker: true,
                    ..facts(Some(format))
                },
                Facts {
                    owned: false,
                    ..facts(Some(format))
                },
                Facts {
                    at_package_path: false,
                    ..facts(Some(format))
                },
            ] {
                assert_eq!(channel(&managed), UpdateChannel::Managed);
            }
        }
    }

    #[test]
    fn pkexec_exit_codes_become_outcomes() {
        assert_eq!(outcome(Some(0), "").unwrap(), Outcome::Installed);
        assert_eq!(outcome(Some(126), "").unwrap(), Outcome::Cancelled);
        assert_eq!(outcome(Some(127), "").unwrap(), Outcome::Denied);
        assert_eq!(
            outcome(Some(1), "  the reason\n").unwrap_err().to_string(),
            "the reason"
        );
        assert!(outcome(None, "").is_err());
    }

    /// Recorded from an installation without room on the disk (package name and path adapted).
    #[test]
    fn a_failed_installation_shows_the_reason_not_the_table() {
        let refused = |output: &str| {
            let message = format!("/usr/bin/dnf did not install the update: {output}\n");
            outcome(Some(1), &message).unwrap_err().to_string()
        };
        let dnf = "Size\nUpgrading:\n hangar x86_64 0:0.23.2-1 @commandline 160 MiB\n \
            libgpg-error x86_64 1.51 fedora 1 MiB\n\nTransaction Summary:\n Upgrading: 1 package\n\n\
            Running transaction\nTransaction failed: Rpm transaction failed.\n  \
            - installing package hangar-0.23.2-1.x86_64 needs 51MB more space on the / filesystem";
        assert_eq!(
            refused(dnf),
            "Running transaction\nTransaction failed: Rpm transaction failed.\n\
             - installing package hangar-0.23.2-1.x86_64 needs 51MB more space on the / filesystem"
        );
        let zypper = "Checking for file conflicts: [..done]\n(1/1) Installing: hangar [..\n\
            \tinstalling package hangar needs 12KB more space on the / filesystem\nerror]\n\
            Installation of hangar failed:\n\
            Error: Subprocess failed. Error: RPM failed: Command exited with status 1.\n\
            Abort, retry, ignore? [a/r/i] (a): a\n\
            Problem occurred during or after installation or removal of packages:\n\
            Installation has been aborted as directed.\n\
            Please see the above error message for a hint.";
        assert!(refused(zypper).starts_with("installing package hangar needs 12KB more space"));
        let dpkg = "Unpacking hangar (0.23.2) ...\ndpkg: error processing archive hangar.deb (--unpack):\n \
            cannot copy extracted data: failed to write (No space left on device)\n\
            E: Sub-process /usr/bin/dpkg returned an error code (1)";
        assert!(refused(dpkg).contains("No space left on device"));
        assert!(!refused("a\nb\nc\nd\ne").contains("dnf"));
        assert_eq!(refused("a\nb\nc\nd\ne"), "b\nc\nd\ne");
    }

    #[test]
    fn a_long_output_keeps_its_end() {
        let text = format!("{}\u{e4}end", "\u{e4}".repeat(MAX_OUTPUT_TAIL));
        let kept = tail(&text);
        assert!(kept.len() <= MAX_OUTPUT_TAIL && kept.ends_with("\u{e4}end"));
    }

    #[test]
    fn versions_compare_with_their_build_and_never_go_back() {
        for (offered, installed) in [
            ("0.23.0+1100", "0.22.0+1028"),
            ("0.23.0+1101", "0.23.0+1100"),
            ("0.23.0+1", "0.23.0"),
            ("0.10.0+9", "0.9.9+800"),
        ] {
            assert!(check_newer(offered, installed).is_ok(), "{offered}");
            assert!(check_newer(installed, offered).is_err(), "{installed}");
            assert!(check_newer(offered, offered).is_err(), "{offered}");
        }
        for bad in [
            "",
            "1.2",
            "1.2.3.4",
            "1.2.3-rc.1",
            "1.2.3+",
            "v1.2.3",
            "1.2.3+4+5",
        ] {
            assert!(version_parts(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn formats_are_told_by_their_first_bytes() {
        assert_eq!(Format::of(b"!<arch>\ndebian-binary   "), Some(Format::Deb));
        assert_eq!(Format::of(&[0xed, 0xab, 0xee, 0xdb, 3]), Some(Format::Rpm));
        assert_eq!(Format::of(b"!<arch>\nother"), None);
        assert_eq!(Format::of(b"\x7fELF"), None);
        assert_eq!(Format::of(b""), None);
    }

    #[test]
    fn the_package_manager_fits_the_format_and_the_system() {
        let all = |_: &str| true;
        let only = |name: &'static str| move |path: &str| path == name;
        assert_eq!(manager(Format::Deb, &all).unwrap().0, "/usr/bin/apt-get");
        assert_eq!(manager(Format::Rpm, &all).unwrap().0, "/usr/bin/zypper");
        assert_eq!(
            manager(Format::Rpm, &only("/usr/bin/dnf")).unwrap().0,
            "/usr/bin/dnf"
        );
        assert!(manager(Format::Deb, &only("/usr/bin/dnf")).is_none());
        assert!(manager(Format::Rpm, &only("/usr/bin/apt-get")).is_none());
    }

    #[test]
    fn a_package_is_read_up_to_the_limit() {
        assert_eq!(read_package(&b"abcd"[..], 4).unwrap(), b"abcd");
        assert!(matches!(
            read_package(&b"abcde"[..], 4),
            Err(PackageUpdateError::TooLarge)
        ));
    }

    // FAKE test vectors, the ones of examples/verify_update_sig.rs: a throwaway key whose private
    // half was deleted, never the Hangar updater key.
    const PAYLOAD: &[u8] = b"FAKE update payload for the signature verification test\n";
    const PUBLIC_KEY: &str =
        "untrusted comment: FAKE throwaway test key, not the Hangar updater key\n\
        RWSN00dgkEssJGBhvsUYjS3shFFnL0hPzFny5fxF6EeyIWM3rmYMoOZ5";
    const VERSIONED: &str = "untrusted comment: FAKE signature from the throwaway test key\n\
        RUSN00dgkEssJBhlVf7Yzy231KBeTF1+O16anQv/Vc0K3ErVsRE3+uUKM2KeiufWcidOawo/zFt28zg53I2W3Qrml/5rNVJZJAM=\n\
        trusted comment: timestamp:1794705459\tfile:payload.txt\tversion:1.2.3+45\n\
        zAgQTSfGUJanwVhQ/P96imzi2WVtMEFGoSuDsEcudgIuR03JCl7Gm6Ep0w+j2sG/rQmXq1sC0DSReLlVRqm3Cw==";
    const UNVERSIONED: &str = "untrusted comment: FAKE signature from the throwaway test key\n\
        RUSN00dgkEssJGeL9ayczqgVKeadM361JOcSTAXQ5AC2RZZWpeWNpE8iy25/EnwhLW//uTWARIjTR0PxR11w7iSi9JQ7f/znhQk=\n\
        trusted comment: timestamp:1794705459\tfile:payload.txt\n\
        PCQv05ZT9RSLAW9JfcBQkTKsVGnzQM8PZ1sjj8Krz41LEng7h6k9V1blzOAbMXjxteS+4hTo6sgGV01LOYnOBA==";

    fn encode(text: &str) -> String {
        base64::engine::general_purpose::STANDARD.encode(text)
    }

    #[test]
    fn only_the_signed_bytes_and_version_pass() {
        let key = encode(PUBLIC_KEY);
        let signature = encode(VERSIONED);
        verify(PAYLOAD, &signature, &key, "1.2.3+45").unwrap();
        assert!(matches!(
            verify(b"other", &signature, &key, "1.2.3+45"),
            Err(PackageUpdateError::Signature)
        ));
        for (signature, version) in [(VERSIONED, "9.9.9+9"), (UNVERSIONED, "1.2.3+45")] {
            assert!(matches!(
                verify(PAYLOAD, &encode(signature), &key, version),
                Err(PackageUpdateError::VersionMismatch { .. })
            ));
        }
        // A forged version breaks the global signature over the comment.
        let forged = encode(&VERSIONED.replace("version:1.2.3+45", "version:9.9.9+45"));
        assert!(matches!(
            verify(PAYLOAD, &forged, &key, "9.9.9+45"),
            Err(PackageUpdateError::Signature)
        ));
        // Hangar's own key refuses what another key signed.
        assert!(matches!(
            verify(PAYLOAD, &signature, &public_key().unwrap(), "1.2.3+45"),
            Err(PackageUpdateError::Signature)
        ));
        assert!(matches!(
            verify(PAYLOAD, "not base64!", &key, "1.2.3+45"),
            Err(PackageUpdateError::Format("signature"))
        ));
    }

    #[test]
    fn the_package_manager_gets_the_file_and_its_output_reaches_the_error() {
        let parent = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/.tmp");
        std::fs::create_dir_all(&parent).unwrap();
        let folder = PrivateFolder::create(&parent).unwrap();
        let path = folder.0.clone();
        let package = path.join("p.deb");
        run_manager("/bin/true", &[], &package, &path.join("first.txt")).unwrap();
        let log = path.join("output.txt");
        let error = run_manager(
            "/bin/sh",
            &["-c", "echo \"$HOME $0\"; echo reason >&2; exit 3"],
            &package,
            &log,
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("reason"), "{error}");
        assert!(
            error.contains(&format!("/root {}", package.display())),
            "{error}"
        );
        drop(folder);
        assert!(!path.exists());
    }

    /// Hands the folder to use to [`fake_umask_000`], which runs in its own process: the umask
    /// belongs to the whole process (as in private_dir.rs).
    const UMASK_DIR: &str = "HANGAR_TEST_PACKAGE_UMASK";

    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    /// The test program of [`a_callers_umask_opens_nothing`]; does nothing in any other run.
    #[test]
    #[ignore = "the test program of the umask test"]
    fn fake_umask_000() {
        let Some(dir) = std::env::var_os(UMASK_DIR) else {
            return;
        };
        let dir = Path::new(&dir);
        // SAFETY: umask has no preconditions and cannot fail; this process runs one test only.
        unsafe { libc::umask(0) };
        std::fs::write(dir.join("before"), b"marker").unwrap();
        // Safe by its modes alone, before the umask is reset.
        let (folder, file) = store(dir, b"package", Format::Deb).unwrap();
        let log = folder.0.join("output.txt");
        run_manager("/bin/true", &[], &file, &log).unwrap();
        assert_eq!(
            [mode(&folder.0), mode(&file), mode(&log)],
            [0o700, 0o600, 0o600]
        );
        assert_eq!(std::fs::read(&file).unwrap(), b"package");
        assert!(create_private(&file).is_err(), "an existing name is taken");
        reset_umask();
        // What the package manager creates, too: it inherits the umask.
        let touch = ["-c", "echo marker > \"${0%/*}/../after\""];
        run_manager("/bin/sh", &touch, &file, &folder.0.join("second.txt")).unwrap();
        std::fs::write(dir.join("done"), b"marker").unwrap();
    }

    #[test]
    fn a_callers_umask_opens_nothing() {
        let parent = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/.tmp");
        std::fs::create_dir_all(&parent).unwrap();
        let folder = PrivateFolder::create(&parent).unwrap();
        let status = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "package_update::tests::fake_umask_000",
                "--ignored",
                "--test-threads=1",
                "-q",
            ])
            .env(UMASK_DIR, &folder.0)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "{status:?}");
        assert!(folder.0.join("done").exists());
        // The umask 000 took effect, and the reset one did.
        assert_eq!(mode(&folder.0.join("before")), 0o666);
        assert_eq!(mode(&folder.0.join("after")), 0o644);
    }

    #[test]
    fn pkexec_may_start_nothing_but_the_update() {
        let args = [None, Some("gate-hook"), Some(""), Some(SUBCOMMAND)];
        let refused = |root, through_pkexec| {
            args.map(|first| is_pkexec_misuse(root, through_pkexec, first.map(AsRef::as_ref)))
        };
        assert_eq!(refused(true, true), [true, true, true, false]);
        assert_eq!(refused(true, false), [false; 4]);
        assert_eq!(refused(false, true), [false; 4]);
    }

    /// Neither key may be one the plugin tries by itself (`linux-x86_64[-<installer>]`).
    #[test]
    fn old_versions_do_not_find_the_package_entries() {
        for (format, name) in [(Format::Deb, "deb"), (Format::Rpm, "rpm")] {
            let target = format.update_target();
            assert_eq!(target, format!("linux-x86_64-{name}-pkexec"));
            let release = include_str!("../../tools/release.py");
            assert!(release.contains(&format!("\"{target}\"")), "{target}");
        }
    }

    #[test]
    fn the_root_part_refuses_other_users() {
        // SAFETY: as above.
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        assert!(matches!(run_as_root(&[]), Err(PackageUpdateError::NotRoot)));
    }

    /// The polkit action names the program and the subcommand this module calls.
    #[test]
    fn the_polkit_action_matches_the_call() {
        let policy = include_str!("../linux/com.feoren.hangar.policy");
        assert!(policy.contains(&format!("exec.path\">{PROGRAM}<")));
        assert!(policy.contains(&format!("exec.argv1\">{SUBCOMMAND}<")));
        // The password every time, never remembered, never for a remote session.
        assert!(policy.contains("<allow_active>auth_admin</allow_active>"));
        assert!(policy.contains("<allow_any>no</allow_any>"));
        assert!(policy.contains("<allow_inactive>no</allow_inactive>"));
        assert_eq!(policy.matches("<message xml:lang=").count(), 11);
    }
}
