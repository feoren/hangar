"""Builds a Hangar release: a signed Windows installer plus latest.json for the auto-updater.

Usage:
  py -3 -I tools/release.py --version 0.2.0                  # notes from src/changelog.json
  py -3 -I tools/release.py --version 0.2.0 --notes "What's new"
  py -3 -I tools/release.py --version 0.2.0 --no-build      # only set the version, do not build
  py -3 -I tools/release.py --next 0.3.0                    # after the release: create the upcoming version
  py -3 -I tools/release.py --version 0.2.0 --base-url https://example.org/download   # self-hosted
  py -3 -I tools/release.py --linux 0.2.0                   # add the Linux bundles of the CI run (see below)
  py -3 -I tools/release.py --linux 0.2.0 --linux-bundles <folder>   # ... from a folder instead
  py -3 -I tools/release.py --macos 0.2.0                   # add the macOS bundles of the CI run (see below)
  py -3 -I tools/release.py --macos 0.2.0 --macos-bundles <folder>   # ... from a folder instead
  py -3 -I tools/release.py --verify 0.2.0               # right before the upload (see below)
  py -3 -I tools/release.py --aur 0.2.0                  # after publishing: update packaging/aur (see below)

Always run with -I (isolated mode): the script refuses to start without it (exit 2), because an
ignored .pyc or .pyd file next to it would otherwise replace a module of the standard library.

Rule "the code always carries the upcoming version" (ADR 0002): tauri.conf.json, package.json and
Cargo.toml name the version that ships next, and it is the highest one in src/changelog.json (still
without a date there). So --version must equal the highest changelog version, must not be lower than
the version in the files, and must be higher than the last published one (the highest dated
changelog entry or folder under release/). After the release, --next X.Y.Z moves the files to the
upcoming version and adds it to the changelog, empty and undated.

Notes: without --notes, the script uses the German items of this version's changelog entry
(src/changelog.json, the same source as "What's New" in the app) as a list. If the entry is missing
or has no German items, it aborts, even with --notes. If the entry has no date yet ("date": null
means in preparation), it sets today's date (also with --notes) so the app shows the version as
released; commit the file afterwards.

Version scheme (docs/wiki/pages/decisions/0002-version-scheme.md, following de.wikipedia.org/wiki/Versionsnummer):
  Major.Minor.Revision-Build, e.g. 0.12.224-1548. The build number is buildNumberBase from
  package.json plus the number of commits at the current state (`git rev-list --count HEAD`) and is
  never reset.
  Internally it is SemVer build metadata after "+" (0.12.224+1548), from which Tauri derives the
  Windows file version 0.12.224.1548. The updater ignores build metadata when comparing versions,
  so every release must raise the major, minor or revision number.

1. Sets the version in src-tauri/tauri.conf.json, src-tauri/Cargo.toml and package.json.
2. Refuses to build when a file Git does not see could change the build: a Tauri config next to
   tauri.conf.json (tauri.<platform>.conf.json, Tauri.toml, tauri.conf.json5), a Cargo config or
   rust-toolchain file in src-tauri, the repository or any folder above it, or an .npmrc in the
   repository. The clean tree check alone misses them when they are ignored or excluded.
3. Builds the verifier (`cargo build --example verify_update_sig`), then the app with `tauri build`
   (the CLI's tauri.js run by node.exe directly, never through the pnpm.cmd shim, so no argument
   passes cmd.exe), with updater signing switched off and without the updater key in its
   environment (no build script or dependency ever sees it). Afterwards a separate
   `tauri signer sign --app-version <version>` signs the finished installer, the only process
   that gets the private key (default: %USERPROFILE%\\.tauri\\hangar.key, override with
   HANGAR_SIGNING_KEY) and its password, with a reduced environment (no NODE_OPTIONS or other
   Node settings). The key always has a password: the script reads it from the Windows credential
   manager (generic credential "hangar-updater-key", UTF-16LE) and otherwise asks at the console;
   without both it aborts. It never takes it from the environment, never prints it, and refuses
   to run while TAURI_SIGNING_PRIVATE_KEY_PASSWORD is set there. It also refuses a key file that
   anyone besides the owner, SYSTEM and the Administrators can read or change (Windows: security
   descriptor via SDDL; Unix: mode 0600). The signature is the same `.sig`
   next to the installer that `tauri build` writes, with the version in its trusted comment. Its
   key id must match the public key in tauri.conf.json; otherwise the script aborts. The
   installer's SHA-256 is taken right after the Authenticode check (or, unsigned, right before the
   updater signer) and must still hold before and after the signer, and the copies under release/
   must have it. The verifier built before the build (no key in its environment) then checks the
   copy under release/ the way installed apps do, against the signature text latest.json gets
   (from a file of its own, not the `.sig` again).
   git, node, cargo and PowerShell are taken only as absolute programs from PATH (on Windows only
   `.exe`), never from the repository or the working folder. git runs without the repository's
   fsmonitor, hooks and filters, and none of these programs sees an updater key variable.
4. Puts everything to upload under release/<version>/:
     Hangar_<x.y.z-build>_x64-setup.exe   installer for this version (target of the update URL)
     Hangar-Setup.exe                 same file under a fixed name for the download link
     SHA256SUMS.txt                   SHA-256 checksums of both installers (sha256sum format, LF)
     latest.json                      polled by installed apps
5. Publish. By default the files go to a GitHub release with the tag vX.Y.Z; the script prints the
   `gh` commands for it (it never publishes by itself). The release is created as a draft, the files
   are attached, and only then is it published, so .../releases/latest/download/latest.json never
   announces a version whose installer is missing. With --base-url, upload to that folder instead:
   installers first, then SHA256SUMS.txt, and latest.json last.
   Users verify a download with `sha256sum -c SHA256SUMS.txt --ignore-missing` or by comparing
   `Get-FileHash Hangar-Setup.exe` with the line for that file.

Authenticode code signing of the installer (against the SmartScreen warning), optional via environment:
  HANGAR_CERT_THUMBPRINT   SHA-1 thumbprint of a certificate in the Windows certificate store;
                           Tauri then signs with signtool (SHA-256, timestamped).
  HANGAR_TIMESTAMP_URL     timestamp server for it (default http://time.certum.pl).
  HANGAR_TIMESTAMP_TSP     1 (default) = RFC 3161 (signtool /tr), 0 = legacy Authenticode (/t).
  HANGAR_SIGN_COMMAND      alternatively, a custom signing command as a JSON argv with "%1" for the file,
                           e.g. ["signtool.exe","sign","/sha1","<thumbprint>","/fd","sha256",
                           "/tr","http://time.certum.pl","/td","sha256","%1"].
  Without these variables the script builds unsigned as before and says so. With them, the setting
  goes to `tauri build` as a --config file (tauri.conf.json stays unchanged), and after the
  build Get-AuthenticodeSignature checks the installer and the program: without a valid, timestamped
  signature the script aborts. Process and vendors: docs/wiki/pages/syntheses/release-rollout.md.

Linux (ADR 0013): the CI job linux-build builds the .deb and the .rpm (ubuntu-22.04) and the AppImage
(ubuntu-24.04), unsigned, and linux-bundle merges them into the workflow artifact "linux-bundles"; the updater key never goes to CI. --version
builds Windows only and says "without Linux". Its commit ("chore: Version ...") carries X.Y.Z+Build,
so the CI run of that commit builds the Linux bundles of exactly this release. After pushing it and
waiting for the job, `--linux X.Y.Z` (before --next):
  - downloads the artifact of the push run of ci.yml on main for HEAD (`gh run download`), or takes
    the bundles from --linux-bundles <folder>; each file name must carry this version,
  - asks for the key password once and signs all three with `tauri signer sign --app-version
    <version>` (same key and reduced environment as the installer), then checks each copy with the
    same verifier,
  - adds Hangar_<x.y.z-build>_amd64.AppImage, Hangar_<x.y.z-build>_amd64.deb and
    Hangar_<x.y.z-build>_x86_64.rpm to release/<version>/ and to SHA256SUMS.txt, and to latest.json
    under "linux-x86_64-appimage", "linux-x86_64-deb-pkexec" and "linux-x86_64-rpm-pkexec" (with
    the download folder latest.json already names),
  - prints the gh commands (or the upload order) with every file.
Asked without a target, tauri-plugin-updater 2.14.1 looks for "linux-x86_64-<installer type>" first
and then "linux-x86_64". The AppImage uses that. There is no plain "linux-x86_64": it would offer one
format to the installations of another. Nor are there "linux-x86_64-deb" and "-rpm": a .deb up to
0.22.0 would find its entry and install it the plugin's way (dpkg on a file in the user's folder).
From 0.23.0 on the packages ask for their "-pkexec" keys by name (src-tauri/src/package_update.rs).

AUR (ADR 0013): packaging/aur/ holds PKGBUILD and .SRCINFO of hangar-desktop-bin, which repacks the
.deb of the GitHub release. `--aur X.Y.Z` writes the version, the build and the .deb's SHA-256 into
both. Run it after publishing (after --next is fine): it needs no key, reads the newest recorded
release of X.Y.Z and refuses a .deb that differs from the record. The owner publishes the two files
to the AUR (release-rollout.md).

macOS (ADR 0017): the CI job macos-bundle builds per architecture (aarch64 on Apple silicon, x64 on
Intel) the .app, signed ad hoc unless an Apple Developer ID is set up as CI secrets, packs it as the
updater archive Hangar_<version>_<arch>.app.tar.gz and adds the .dmg; the job macos-bundles merges
both into the workflow artifact "macos-bundles". Like Linux it never sees the updater key. After
the push, `--macos X.Y.Z` (before --next, before or after --linux):
  - downloads that artifact of the push run of ci.yml on main for HEAD, or takes the files from
    --macos-bundles <folder>; it needs one archive and one .dmg per architecture, each named with
    this version, and an archive whose only top folder is Hangar.app,
  - asks for the key password once and signs both archives like the installer, then checks each
    copy with the same verifier,
  - adds Hangar_<x.y.z-build>_<arch>.app.tar.gz and Hangar_<x.y.z-build>_<arch>.dmg to
    release/<version>/, all four to SHA256SUMS.txt (lines of an earlier --linux stay), and the
    archives to latest.json under "darwin-aarch64" and "darwin-x86_64",
  - prints the gh commands (or the upload order) with every file of the release.
On macOS the bundle type is always "app", so the updater tries "darwin-<arch>-app" and then the
plain "darwin-<arch>"; the plain key reaches every macOS installation, the .dmg holds the same app.

Before the build the script also fingerprints the Tauri CLI and its native binding in node_modules
(SHA-256 of every file) and compares them right before the signer starts; a change during the run
aborts without starting the signer (a package poisoned earlier is not caught, see
release-rollout.md). It aborts before the build when anyone besides the owner, SYSTEM and the
Administrators can read or change the key file.

After collect, --linux and --macos the script writes the SHA-256 of every file in the release
folder to %LOCALAPPDATA%\\hangar-release\\<X.Y.Z-Build>.json (Unix: ~/.local/state/hangar-release/,
mode 0600). --verify X.Y.Z compares the folder with it and runs the pinned signature verifier
again; run it right before the upload (the printed publish steps start with it). Any difference
aborts and names the record file.

No dependencies beyond Python 3 and the project toolchain. Never prints keys, thumbprints or
signing commands.
"""
import sys

# Before anything else is imported: without isolated mode Python puts this folder first on the
# module path, and an ignored .pyc or .pyd file next to the script would replace a module of the
# standard library (which then runs with the updater key at hand). Only for the script itself;
# the tests import this file as a module.
if __name__ == "__main__" and not sys.flags.isolated:
    print("ERROR: release.py must run in isolated mode; run with: py -3 -I tools/release.py ...", file=sys.stderr)
    sys.exit(2)

import argparse
import base64
import collections
import ctypes
import datetime
import getpass
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TAURI_CONF = ROOT / "src-tauri" / "tauri.conf.json"
CARGO_TOML = ROOT / "src-tauri" / "Cargo.toml"
CARGO_LOCK = ROOT / "src-tauri" / "Cargo.lock"
PACKAGE_JSON = ROOT / "package.json"
CHANGELOG_JSON = ROOT / "src" / "changelog.json"
BUNDLE_DIR = ROOT / "src-tauri" / "target" / "release" / "bundle" / "nsis"
# The AUR package (ADR 0013); --aur keeps version and checksum of both files current.
AUR_DIR = ROOT / "packaging" / "aur"
MAIN_EXE = ROOT / "src-tauri" / "target" / "release" / "hangar.exe"


def release_dir(environ, root):
    """Where finished releases go: HANGAR_RELEASE_DIR from the environment, else from the
    repository's untracked .env, else release/ in the repository.

    A setting, because the owner keeps the releases of every project in one folder outside the
    repositories, and that path must not appear in this public file. A relative value counts from
    the repository root.
    """
    value = (environ.get("HANGAR_RELEASE_DIR") or "").strip()
    if not value:
        value = env_file_value(root / ".env", "HANGAR_RELEASE_DIR")
    if not value:
        return root / "release"
    folder = Path(os.path.expandvars(os.path.expanduser(value)))
    return folder if folder.is_absolute() else root / folder


def env_file_value(path, key):
    """The value of `key` in a .env file (`KEY=value`, `#` comments, optional quotes), or ""."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return ""
    for line in lines:
        text = line.strip()
        if not text or text.startswith("#") or "=" not in text:
            continue
        name, value = text.split("=", 1)
        if name.strip() == key:
            return value.strip().strip('"').strip("'").strip()
    return ""


RELEASE_DIR = release_dir(os.environ, ROOT)
CHECKSUMS_NAME = "SHA256SUMS.txt"
PNPM_LOCK = ROOT / "pnpm-lock.yaml"
GITHUB_REPO = "feoren/hangar"
# Older installations only poll this server; it gets a copy of latest.json (see release-rollout.md).
LEGACY_UPDATE_URL = "https://hangar.feoren.com/download/"
DEFAULT_KEY = Path.home() / ".tauri" / "hangar.key"
# The Tauri CLI's own entry point; run with node.exe, not through a .cmd shim.
TAURI_JS = ROOT / "node_modules" / "@tauri-apps" / "cli" / "tauri.js"
TAURI_CLI_PACKAGE = TAURI_JS.with_name("package.json")
BASE_VERSION = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
FULL_VERSION = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:\+(\d+))?$")
DEFAULT_TIMESTAMP_URL = "http://time.certum.pl"
THUMBPRINT = re.compile(r"^[0-9A-F]{40}$")
TIMESTAMP_URL = re.compile(r"^https?://\S+$")
# The Linux bundles come from CI (ADR 0013): workflow file, artifact name and, per format, the key in latest.json.
# The two packages ask for theirs by name (Format::update_target in src-tauri/src/package_update.rs);
# linux-x86_64, linux-x86_64-deb and linux-x86_64-rpm must stay unused, see the text above.
CI_WORKFLOW = "ci.yml"
LINUX_ARTIFACT = "linux-bundles"
LINUX_PLATFORMS = {
    "AppImage": "linux-x86_64-appimage",
    "deb": "linux-x86_64-deb-pkexec",
    "rpm": "linux-x86_64-rpm-pkexec",
}
# Tauri names them after productName, the version from tauri.conf.json (with "+Build") and the arch;
# the .rpm the way rpm does, with the package release (always 1).
LINUX_BUNDLE = {
    "AppImage": re.compile(r"^Hangar_(.+)_amd64\.AppImage$"),
    "deb": re.compile(r"^Hangar_(.+)_amd64\.deb$"),
    "rpm": re.compile(r"^Hangar-(.+)-1\.x86_64\.rpm$"),
}
# Where --linux puts the downloaded artifact, inside release/<version>/; removed afterwards.
LINUX_DOWNLOAD_NAME = "linux-download"
# The macOS bundles come from CI as well (ADR 0017): artifact, the CI job that builds them, the
# platform key per architecture (the arch in the bundle names, tauri-bundler's naming).
MACOS_ARTIFACT = "macos-bundles"
MACOS_JOB = "macos-bundle"
MACOS_PLATFORMS = {"aarch64": "darwin-aarch64", "x64": "darwin-x86_64"}
MACOS_BUNDLE = re.compile(r"^Hangar_(.+)_(aarch64|x64)\.(app\.tar\.gz|dmg)$")
MACOS_DOWNLOAD_NAME = "macos-download"
MACOS_APP = "Hangar.app"


class SigningError(ValueError):
    """Invalid signing setting. The message never names the value, only the variable."""


def windows_signing_config(env):
    """Builds the --config override for `tauri build` from the environment variables.

    Returns None when nothing is set (unsigned, same behavior as before). Pure function: it reads
    only the mapping it is given, so it can be tested without a build.
    """
    thumbprint = env.get("HANGAR_CERT_THUMBPRINT", "").strip()
    command = env.get("HANGAR_SIGN_COMMAND", "").strip()
    if thumbprint and command:
        raise SigningError("HANGAR_CERT_THUMBPRINT and HANGAR_SIGN_COMMAND exclude each other; set only one.")
    if command:
        return {"bundle": {"windows": {"signCommand": _sign_command(command)}}}
    if not thumbprint:
        return None

    # Thumbprints copied from the certificate viewer often contain spaces, colons or an invisible
    # direction mark (U+200E) at the start; none of that is part of the value.
    thumbprint = re.sub(r"[\s:\u200e\u200f]", "", thumbprint).upper()
    if not THUMBPRINT.match(thumbprint):
        raise SigningError("HANGAR_CERT_THUMBPRINT is not a SHA-1 thumbprint (40 hex characters).")

    # Without a timestamp the signature becomes invalid once the certificate expires, so it is required.
    timestamp_url = env.get("HANGAR_TIMESTAMP_URL", "").strip() or DEFAULT_TIMESTAMP_URL
    if not TIMESTAMP_URL.match(timestamp_url):
        raise SigningError(
            "HANGAR_TIMESTAMP_URL must start with http:// or https:// and must not contain spaces."
        )
    tsp = env.get("HANGAR_TIMESTAMP_TSP", "").strip() or "1"
    if tsp not in ("0", "1"):
        raise SigningError("HANGAR_TIMESTAMP_TSP expects 0 or 1.")
    return {
        "bundle": {
            "windows": {
                "certificateThumbprint": thumbprint,
                "digestAlgorithm": "sha256",
                "timestampUrl": timestamp_url,
                # RFC 3161 (signtool /tr /td) yields SHA-256 timestamps; the legacy /t only SHA-1.
                "tsp": tsp == "1",
            }
        }
    }


def _sign_command(raw):
    """HANGAR_SIGN_COMMAND as argv. Tauri's string form splits on spaces and breaks paths like
    "C:\\Program Files", so only a JSON array is accepted, passed on as {cmd, args}."""
    try:
        argv = json.loads(raw)
    except ValueError:
        raise SigningError('HANGAR_SIGN_COMMAND must be a JSON array, e.g. ["signtool.exe", "sign", …, "%1"].') from None
    if not isinstance(argv, list) or len(argv) < 2 or not all(isinstance(part, str) and part for part in argv):
        raise SigningError("HANGAR_SIGN_COMMAND must be a JSON array of at least two non-empty strings.")
    if not any("%1" in part for part in argv[1:]):
        raise SigningError('HANGAR_SIGN_COMMAND needs an argument containing "%1" (placeholder for the file).')
    return {"cmd": argv[0], "args": argv[1:]}


# Prints only the status and whether a timestamp is present. The path comes in through the
# environment so it never has to be spliced into PowerShell source and quoted.
VERIFY_SCRIPT = (
    "$s = Get-AuthenticodeSignature -LiteralPath $env:HANGAR_VERIFY_PATH; "
    "[pscustomobject]@{ Status = [string]$s.Status; "
    "Timestamped = [bool]$s.TimeStamperCertificate } | ConvertTo-Json -Compress"
)


def signature_problem(report_text):
    """Evaluates the JSON output of VERIFY_SCRIPT: None for a valid, timestamped signature,
    otherwise the reason."""
    try:
        report = json.loads(report_text)
    except ValueError:
        return "output of Get-AuthenticodeSignature is not readable"
    if not isinstance(report, dict):
        return "output of Get-AuthenticodeSignature is not readable"
    status = report.get("Status")
    if status != "Valid":
        return "signature status %s instead of Valid" % (status if isinstance(status, str) else "unknown")
    if report.get("Timestamped") is not True:
        return "signature without timestamp (becomes invalid when the certificate expires)"
    return None


def verify_signature(path):
    shell = resolve_tool("pwsh", "powershell")
    env = without_updater_key(os.environ)
    env["HANGAR_VERIFY_PATH"] = str(path)
    result = subprocess.run(
        [shell, "-NoProfile", "-NonInteractive", "-Command", VERIFY_SCRIPT],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        fail("Get-AuthenticodeSignature failed for %s: %s" % (path.name, result.stderr.strip()))
    problem = signature_problem(result.stdout.strip())
    if problem:
        fail("%s is not validly signed: %s" % (path.name, problem))
    print("Signature valid, with timestamp: %s" % path.name)


def fail(message):
    print("ERROR: " + message, file=sys.stderr)
    sys.exit(1)


def is_inside(path, folder):
    """Whether `path` is `folder` or lies below it (Windows: ignoring case)."""
    inner = os.path.normcase(os.path.abspath(path))
    outer = os.path.normcase(os.path.abspath(folder))
    try:
        return os.path.commonpath([inner, outer]) == outer
    except ValueError:
        # Different drives.
        return False


def find_program(name, search_path, excluded, windows, working_folder=None):
    """The first `name` in an absolute folder of `search_path` outside every `excluded` folder.

    Windows looks for programs in the working folder before PATH (CreateProcess and, depending on
    the Python version, shutil.which) and prefers `.com` over `.exe` (PATHEXT); a file planted in
    the repository could then run instead of git or node and read the signing key. So only
    `<name>.exe` counts there (a .cmd or .bat would also run through cmd.exe), relative PATH
    entries are skipped because they resolve against the working folder, folders inside
    `excluded` (the repository) never count, also not through a link, and neither does
    `working_folder` itself. Only that folder, not its subfolders: Windows searches nothing below
    it, and started from the home folder, ~/.cargo/bin would otherwise never be found.
    """
    program = name + ".exe" if windows else name
    excluded = [Path(folder).resolve() for folder in excluded]
    working = os.path.normcase(str(Path(working_folder).resolve())) if working_folder else None
    for entry in search_path.split(os.pathsep):
        entry = entry.strip().strip('"')
        if not entry or not os.path.isabs(entry):
            continue
        try:
            folder = Path(entry).resolve(strict=True)
        except OSError:
            continue
        candidate = folder / program
        if not candidate.is_file() or (not windows and not os.access(candidate, os.X_OK)):
            continue
        real = candidate.resolve()
        if any(is_inside(path, other) for path in (folder, real) for other in excluded):
            continue
        if working in (os.path.normcase(str(folder)), os.path.normcase(str(real.parent))):
            continue
        return str(candidate)
    return None


def resolve_tool(*names):
    """Absolute path of the first of `names` on PATH; aborts when none is there."""
    try:
        working_folder = Path.cwd()
    except OSError:
        working_folder = None
    for name in names:
        found = find_program(name, os.environ.get("PATH", ""), [ROOT], os.name == "nt", working_folder)
        if found:
            return found
    fail(
        "%s not found on PATH (programs in the repository or the working folder are never used)"
        % " or ".join(names)
    )


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path, data):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def current_version():
    return read_json(TAURI_CONF)["version"]


def set_json_version(path, version):
    """Replaces only the value of the top-level "version" in the text. json.dump would reformat the
    file (Prettier keeps short lists on one line), and `pnpm format:check` would then fail."""
    text = path.read_text(encoding="utf-8")
    updated, count = re.subn(r'(?m)^(  "version":\s*")[^"]*(")', r"\g<1>" + version + r"\g<2>", text, count=1)
    if count != 1 or json.loads(updated).get("version") != version:
        fail("version not found in %s" % path.name)
    path.write_text(updated, encoding="utf-8", newline="\n")


def set_version(version):
    set_json_version(TAURI_CONF, version)
    set_json_version(PACKAGE_JSON, version)

    cargo = CARGO_TOML.read_text(encoding="utf-8")
    # Only the version in the [package] section, not those of the dependencies.
    updated, count = re.subn(
        r'(\[package\][^\[]*?\nversion\s*=\s*")[^"]+(")', r"\g<1>" + version + r"\g<2>", cargo, count=1
    )
    if count != 1:
        fail("version not found in Cargo.toml")
    CARGO_TOML.write_text(updated, encoding="utf-8", newline="\n")

    # Update Cargo.lock right away; otherwise only the next Cargo run changes the file and the
    # commit with the new version would be incomplete.
    if CARGO_LOCK.is_file():
        lock = CARGO_LOCK.read_text(encoding="utf-8")
        updated, count = re.subn(
            r'(\[\[package\]\]\nname = "hangar"\nversion = ")[^"]+(")', r"\g<1>" + version + r"\g<2>", lock, count=1
        )
        if count != 1:
            fail("package hangar not found in Cargo.lock")
        CARGO_LOCK.write_text(updated, encoding="utf-8", newline="\n")


def find_changelog_entry(version):
    """Changelog list and the entry for X.Y.Z (or None); aborts if the file is broken."""
    try:
        entries = read_json(CHANGELOG_JSON)
    except (OSError, ValueError) as error:
        fail("changelog %s is not readable: %s" % (CHANGELOG_JSON, error))
    if not isinstance(entries, list):
        fail("changelog %s is not a list" % CHANGELOG_JSON)
    for entry in entries:
        if isinstance(entry, dict) and entry.get("version") == version:
            return entries, entry
    return entries, None


def changelog_notes(entry):
    """German items as a list, one line per item."""
    items = entry.get("items")
    lines = []
    for item in items if isinstance(items, list) else []:
        text = item.get("de") if isinstance(item, dict) else None
        if isinstance(text, str) and text.strip():
            lines.append("- " + text.strip())
    if not lines:
        fail("changelog entry %s has no German items" % entry.get("version"))
    return "\n".join(lines)


def date_changelog(entries, entry):
    """Sets today's date while the entry is still in preparation (date: null)."""
    if entry.get("date") is not None:
        return
    entry["date"] = datetime.date.today().isoformat()
    write_json(CHANGELOG_JSON, entries)
    print("Changelog %s dated %s." % (entry["version"], entry["date"]))


def git_environment(environ):
    """The environment of every git call: no updater key variable and no GIT_* variable, through
    which GIT_DIR, GIT_INDEX_FILE or GIT_CONFIG_* would point git at another repository or config
    than the one checked (Windows names ignore case)."""
    return {
        name: value
        for name, value in without_updater_key(environ).items()
        if not name.upper().startswith("GIT_")
    }


def git_run(*args, allowed=(0,)):
    """Runs git in ROOT and returns the finished process; aborts on an exit code outside `allowed`.

    The repository's config can name programs git runs on its own: an fsmonitor for status, hooks
    for some commands. `core.fsmonitor=false` and a hooks path below a regular file (git itself,
    where no folder can ever exist) switch both off; the command line wins over every config file.
    """
    program = resolve_tool("git")
    command = [program, "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + program, *args]
    result = subprocess.run(
        command,
        cwd=ROOT,
        env=git_environment(os.environ),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode not in allowed:
        fail("git %s failed: %s" % (" ".join(args), result.stderr.strip()))
    return result


def git(*args):
    return git_run(*args).stdout.strip()


# Settings through which a repository makes git run a program on a file (clean, smudge, process).
FILTER_KEYS = r"^filter\..*\.(clean|smudge|process)$"


def filter_overrides(config_output):
    """`-c` arguments that switch off every filter driver `git config -z --get-regexp` listed:
    git skips a filter whose command is empty, and `required=false` keeps it from failing the call
    instead. None when a driver name cannot be passed back through `-c`, which splits at the first
    `=`."""
    names = set()
    for record in config_output.split("\0"):
        key = record.split("\n", 1)[0]
        if not key:
            continue
        name = key[len("filter.") :].rpartition(".")[0] if key.startswith("filter.") else ""
        if not name or "=" in name:
            return None
        names.add(name)
    overrides = []
    for name in sorted(names):
        for setting in ("clean=", "smudge=", "process=", "required=false"):
            overrides += ["-c", "filter.%s.%s" % (name, setting)]
    return overrides


def working_tree_dirty():
    """Whether `git status` reports any change, without running a program the repository names.

    `status` runs a clean filter on files whose stat data changed, so the configured drivers are
    read first (reading the config runs nothing) and switched off. Submodules are not entered
    (each has a config of its own), and untracked files are listed even when the repository's
    config hides them. Ignored and excluded files stay invisible here; check_build_inputs() covers
    the ones that change the build.
    """
    config = git_run("config", "-z", "--get-regexp", FILTER_KEYS, allowed=(0, 1))
    # 1: no such key, the normal case.
    overrides = filter_overrides(config.stdout if config.returncode == 0 else "")
    if overrides is None:
        fail("the repository configures a filter whose name git cannot switch off; check .git/config")
    status = git_run(
        *overrides,
        "--no-optional-locks",
        "status",
        "--porcelain",
        "--ignore-submodules=all",
        "--untracked-files=all",
    )
    return bool(status.stdout.strip())


# Tauri merges these into tauri.conf.json (platform files, TOML and JSON5 forms); any of them can
# change the build commands or the bundle.
TAURI_CONFIG_OVERRIDE = re.compile(r"^tauri(\.[^.]+)?\.(conf\.json5?|toml)$", re.IGNORECASE)
# Read by Cargo and rustup in the build folder and every folder above it.
CARGO_INPUTS = (
    Path(".cargo") / "config",
    Path(".cargo") / "config.toml",
    Path("rust-toolchain"),
    Path("rust-toolchain.toml"),
)


# Read by pnpm and npm in the folders above the repository: a workspace file there changes which
# project pnpm treats as the root, an .npmrc sets registries, scripts and node options.
ANCESTOR_INPUTS = (Path("pnpm-workspace.yaml"), Path(".npmrc"))


def build_input_problems(root, ancestors=None):
    """Files that change the build although `git status` may not show them (ignored, excluded or
    outside the repository): Tauri config overrides next to tauri.conf.json, Cargo configs and
    toolchain files in src-tauri, the repository and every folder above it (`ancestors`, default
    all of them up to the drive root), an .npmrc in the repository and a pnpm-workspace.yaml or
    .npmrc in any folder above it."""
    root = Path(root)
    tauri_dir = root / "src-tauri"
    found = []
    if tauri_dir.is_dir():
        found += sorted(
            path
            for path in tauri_dir.iterdir()
            if TAURI_CONFIG_OVERRIDE.match(path.name) and path.name != "tauri.conf.json"
        )
    if ancestors is None:
        ancestors = list(root.resolve().parents)
    for folder in [tauri_dir, root, *ancestors]:
        for name in CARGO_INPUTS:
            # lexists: a dangling link or a folder in its place counts as well.
            if os.path.lexists(folder / name):
                found.append(folder / name)
    if os.path.lexists(root / ".npmrc"):
        found.append(root / ".npmrc")
    for folder in ancestors:
        for name in ANCESTOR_INPUTS:
            if os.path.lexists(folder / name):
                found.append(folder / name)
    return found


def tracked_build_inputs(paths):
    """The `paths` Git tracks in this repository. A tracked file is part of the commit and shows up
    in `git status` when changed, so it is no hidden build input: `.cargo/config.toml` sets the
    whisper.cpp build flags for every build, the release included."""
    inside = {}
    for path in paths:
        try:
            inside[Path(path).resolve().relative_to(ROOT).as_posix()] = path
        except ValueError:
            continue
    if not inside:
        return set()
    listed = git_run("ls-files", "-z", "--", *inside).stdout
    return {inside[name] for name in listed.split("\0") if name in inside}


def check_build_inputs(root=None, ancestors=None, tracked=None):
    """Aborts when build_input_problems() finds anything Git does not track (`tracked`, default
    tracked_build_inputs()); names the files, never their content."""
    found = build_input_problems(ROOT if root is None else root, ancestors)
    known = tracked_build_inputs(found) if tracked is None else tracked
    found = [path for path in found if path not in known]
    if found:
        fail(
            "these files would change the build but Git does not check them; move them away or "
            "release from a fresh clone (release-rollout.md):\n  %s" % "\n  ".join(str(path) for path in found)
        )


def build_number_from(package, commit_count):
    """buildNumberBase from package.json plus the commit count (ADR 0002).

    The base carries the count of the history before the public start, so build numbers never go
    down when the history was replaced.
    """
    base = package.get("buildNumberBase", 0)
    if not isinstance(base, int) or isinstance(base, bool) or base < 0:
        fail("buildNumberBase in package.json must be a whole number >= 0.")
    return base + commit_count


def build_number():
    return build_number_from(read_json(PACKAGE_JSON), int(git("rev-list", "--count", "HEAD")))


def parse_version(version):
    """(X, Y, Z) and whether a build number is present; None if the text does not fit the scheme."""
    match = FULL_VERSION.match(version) if isinstance(version, str) else None
    if not match:
        return None
    return tuple(int(part) for part in match.group(1, 2, 3)), match.group(4) is not None


def dotted(version_tuple):
    return ".".join(map(str, version_tuple))


def changelog_versions(entries):
    """(version as a tuple, date or None) for every readable entry."""
    found = []
    for entry in entries if isinstance(entries, list) else []:
        version = entry.get("version") if isinstance(entry, dict) else None
        if isinstance(version, str) and BASE_VERSION.match(version):
            found.append((tuple(int(part) for part in version.split(".")), entry.get("date")))
    return found


def last_published(entries, release_dir):
    """Highest released version: a dated changelog entry or a folder under release/.

    Both sources, because release/ is not in the repo (it is missing in fresh clones) and a
    changelog date only arrives with the commit after the release. Folders are named X.Y.Z-Build
    or X.Y.Z.
    """
    found = [version for version, date in changelog_versions(entries) if date is not None]
    if release_dir.is_dir():
        for child in release_dir.iterdir():
            parsed = parse_version(child.name.replace("-", "+", 1)) if child.is_dir() else None
            if parsed is not None:
                found.append(parsed[0])
    return max(found) if found else None


def release_problem(version, file_version, entries, release_dir):
    """Why --version X.Y.Z is not allowed, or None. Rule "the code always carries the upcoming
    version" (ADR 0002): the version is the highest in the changelog, not lower than the one in the
    files and higher than the last published one, because the updater compares only X.Y.Z."""
    if not BASE_VERSION.match(version):
        return "--version expects X.Y.Z, e.g. 0.12.224 (the script adds the build number)"
    new = tuple(int(part) for part in version.split("."))
    versions = changelog_versions(entries)
    if not versions:
        return "src/changelog.json has no entry; add the upcoming version there."
    highest = max(version_tuple for version_tuple, _ in versions)
    if new != highest:
        return "--version %s must be the highest version in src/changelog.json (%s)." % (version, dotted(highest))
    parsed = parse_version(file_version)
    if parsed is None:
        return "version '%s' in tauri.conf.json does not match the scheme X.Y.Z or X.Y.Z+Build" % file_version
    # The old rule was "higher than the files if they carry a build number". Now that the files
    # carry the upcoming version, being equal is the normal case; the guard against releasing the
    # same X.Y.Z twice is the published-version check below. That way a --no-build run (which sets
    # X.Y.Z+Build without publishing) does not block the later release either.
    if new < parsed[0]:
        return "--version %s is lower than the version in the files (%s)." % (version, dotted(parsed[0]))
    published = last_published(entries, release_dir)
    if published is not None and new <= published:
        return "The updater compares only X.Y.Z: %s must be higher than the published %s." % (
            version,
            dotted(published),
        )
    return None


def next_problem(version, file_version, entries, release_dir):
    """Why --next X.Y.Z is not allowed, or None. The highest version so far must be released
    (dated), and the new one must be higher than everything before it."""
    if not BASE_VERSION.match(version):
        return "--next expects X.Y.Z, e.g. 0.3.0"
    new = tuple(int(part) for part in version.split("."))
    versions = changelog_versions(entries)
    if versions:
        highest, date = max(versions, key=lambda pair: pair[0])
        if date is None:
            return "%s is not released yet (changelog entry without date); release this version first." % dotted(
                highest
            )
        if new <= highest:
            return "--next %s must be higher than %s in the changelog." % (version, dotted(highest))
    parsed = parse_version(file_version)
    if parsed is not None and new <= parsed[0]:
        return "--next %s must be higher than the version in the files (%s)." % (version, file_version)
    published = last_published(entries, release_dir)
    if published is not None and new <= published:
        return "--next %s must be higher than the published %s." % (version, dotted(published))
    return None


def with_next_entry(entries, version):
    """Changelog with an empty, undated entry for the upcoming version at the top."""
    return [{"version": version, "date": None, "items": []}, *entries]


def suggest_next(version):
    """Suggestion after a release: the next minor version, 0.2.0 -> 0.3.0."""
    major, minor, _ = (int(part) for part in version.split("."))
    return "%d.%d.0" % (major, minor + 1)


def prepare_next(version):
    """--next: version files to the upcoming version (without build number), plus the changelog entry."""
    entries, _ = find_changelog_entry(version)
    problem = next_problem(version, current_version(), entries, RELEASE_DIR)
    if problem:
        fail(problem)
    set_version(version)
    write_json(CHANGELOG_JSON, with_next_entry(entries, version))
    print("Upcoming version %s set and added empty to %s." % (version, CHANGELOG_JSON.relative_to(ROOT).as_posix()))
    print("Add items there as the work lands; commit the files now.")


def display(internal):
    """0.12.224+1548 -> 0.12.224-1548 (for display and file names; '+' is tricky in URLs)."""
    return internal.replace("+", "-")


def release_title(version):
    """The GitHub release's title: "Hangar 0.18.0-900 Beta" while the major version is 0, the
    same rule as the app's beta badge (src/VersionText.tsx)."""
    title = "Hangar %s" % display(version)
    return title + " Beta" if version.split(".", 1)[0] == "0" else title


def github_tag(base_version):
    """0.2.0 -> v0.2.0. The tag names the release, not the build, so it stays stable."""
    return "v%s" % base_version


def github_base_url(base_version):
    return "https://github.com/%s/releases/download/%s" % (GITHUB_REPO, github_tag(base_version))


def sha256_hex(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def checksums_text(target, names):
    """Lines in the format of `sha256sum` (two spaces, text mode), so `sha256sum -c` accepts them."""
    return "".join("%s  %s\n" % (sha256_hex(target / name), name) for name in names)


def write_checksums(target, names):
    # Bytes instead of text mode: on Windows, text mode would write CRLF, which sha256sum -c rejects.
    (target / CHECKSUMS_NAME).write_bytes(checksums_text(target, names).encode("utf-8"))


def release_files(target, setup_name, extra_names=()):
    """Files to attach or upload, in order: the Windows installers, the Linux and macOS bundles
    (`extra_names`), the checksums. latest.json stays last: it announces the update."""
    return [
        target / setup_name,
        target / "Hangar-Setup.exe",
        *(target / name for name in extra_names),
        target / CHECKSUMS_NAME,
        target / "latest.json",
    ]


def checksum_names(target):
    """The file names SHA256SUMS.txt under `target` lists, in its order; [] without the file."""
    try:
        text = (target / CHECKSUMS_NAME).read_text(encoding="utf-8")
    except OSError:
        return []
    return [line.split("  ", 1)[1] for line in text.splitlines() if "  " in line]


def merged_checksum_names(target, setup_name, added):
    """The installers first, then the bundles an earlier --linux or --macos run listed, then
    `added`, each once: adding one platform keeps the lines of the other."""
    names = [setup_name, "Hangar-Setup.exe"]
    for name in checksum_names(target) + list(added):
        if name not in names:
            names.append(name)
    return names


def extra_release_names(target, setup_name):
    """The bundles of other platforms the release under `target` carries (from SHA256SUMS.txt)."""
    return [name for name in checksum_names(target) if name not in (setup_name, "Hangar-Setup.exe")]


def github_release_commands(base_version, version, target, setup_name, notes_file, extra_names=()):
    """The gh commands that publish a built release, as argv lists (never a shell string).

    Draft first and publish last: GitHub's /releases/latest skips drafts, so installed apps see the
    update only once every file is attached.
    """
    tag = github_tag(base_version)
    files = [str(path) for path in release_files(target, setup_name, extra_names)]
    return [
        ["git", "push", "origin", "main"],
        [
            "gh", "release", "create", tag, *files,
            "--repo", GITHUB_REPO,
            "--target", "main",
            "--title", release_title(version),
            "--notes-file", str(notes_file),
            "--draft",
        ],
        ["gh", "release", "edit", tag, "--repo", GITHUB_REPO, "--draft=false", "--latest"],
    ]


# Characters PowerShell takes literally in a bare word.
BARE_ARGUMENT = re.compile(r"^[A-Za-z0-9_./\\:=+-][A-Za-z0-9_./\\:=+@-]*$")
# PowerShell closes a single-quoted string at any of these (it treats the typographic ones as quotes).
SINGLE_QUOTES = "'‘’‚‛"


def quoted(argv):
    """PowerShell form of an argv list for copying; only for printing. Anything beyond plain
    path and option characters goes into single quotes, where nothing is expanded (no `$`, no
    backtick, no `;`); a quote inside is doubled."""

    def one(arg):
        if BARE_ARGUMENT.match(arg):
            return arg
        return "'%s'" % "".join(char * 2 if char in SINGLE_QUOTES else char for char in arg)

    return " ".join(one(arg) for arg in argv)


# Prefix of the variables through which Tauri takes the updater key, its path and its password.
UPDATER_KEY_VARIABLES = "TAURI_SIGNING_PRIVATE_KEY"


def without_updater_key(environ):
    """A copy of `environ` without any updater key variable (Windows names ignore case)."""
    return {
        name: value
        for name, value in environ.items()
        if not name.upper().startswith(UPDATER_KEY_VARIABLES)
    }


def build_config(signing):
    """The --config override for `tauri build`: updater artifacts off, Authenticode if set.

    `tauri build` would sign the installer itself and needs the key in its environment for that,
    which every Node and Cargo build process would inherit; sign_update() signs it afterwards.
    """
    config = {"bundle": {"createUpdaterArtifacts": False}}
    if signing is not None:
        config["bundle"].update(signing.get("bundle", {}))
    return config


def locked_cli_version(lock_text):
    """The @tauri-apps/cli version the root importer of pnpm-lock.yaml pins, or None."""
    match = re.search(
        r"(?m)^      '@tauri-apps/cli':\n        specifier: [^\n]*\n        version: ([^\s(]+)", lock_text
    )
    return match.group(1) if match else None


def cli_version_problem(package_text, lock_text):
    """None when the installed CLI has the version the lock file pins, otherwise the reason."""
    locked = locked_cli_version(lock_text)
    if locked is None:
        return "pnpm-lock.yaml names no version of @tauri-apps/cli"
    try:
        installed = json.loads(package_text).get("version")
    except (ValueError, AttributeError):
        installed = None
    if installed != locked:
        return "node_modules has @tauri-apps/cli %s, but pnpm-lock.yaml pins %s; run pnpm install --frozen-lockfile" % (
            installed,
            locked,
        )
    return None


def cli_problem():
    """Compares the installed Tauri CLI with the lock file. Only a consistency check: whoever can
    write node_modules can change both, see release-rollout.md (residual risk)."""
    try:
        package_text = TAURI_CLI_PACKAGE.read_text(encoding="utf-8")
        lock_text = PNPM_LOCK.read_text(encoding="utf-8")
    except OSError as error:
        return "Tauri CLI or pnpm-lock.yaml not readable: %s (run pnpm install)" % error
    return cli_version_problem(package_text, lock_text)


def tauri_command(*args):
    """argv for the Tauri CLI: node.exe with the CLI's tauri.js, then `args`.

    pnpm and npx are .cmd files on Windows; CreateProcess runs those through cmd.exe, which
    interprets `&`, `%` and quotes in every argument (BatBadBut). node.exe takes the argv as is.
    """
    node = resolve_tool("node")
    if not TAURI_JS.is_file():
        fail("Tauri CLI missing: %s (run pnpm install)" % TAURI_JS)
    problem = cli_problem()
    if problem:
        fail(problem)
    return [node, str(TAURI_JS), *args]


# The only variables the signer inherits: what Windows, macOS and Linux programs need to start and
# find their temporary and profile folders. Everything else stays out, above all NODE_OPTIONS and
# NODE_PATH, through which node would load other code into the process that holds the key.
SIGNER_VARIABLES = frozenset(
    name.upper()
    for name in (
        "PATH",
        "PATHEXT",
        "SystemRoot",
        "SystemDrive",
        "windir",
        "TEMP",
        "TMP",
        "TMPDIR",
        "USERPROFILE",
        "HOME",
        "APPDATA",
        "LOCALAPPDATA",
        "LANG",
        "LC_ALL",
    )
)


def signer_environment(environ):
    """The reduced environment of the signer process, without any updater key variable."""
    env = {name: value for name, value in environ.items() if name.upper() in SIGNER_VARIABLES}
    env["NoDefaultCurrentDirectoryInExePath"] = "1"
    return env


def tool_directories(root=None):
    """(label, real folder) of the Tauri CLI and its native binding(s).

    pnpm links node_modules/@tauri-apps/cli into node_modules/.pnpm/, and puts the platform's
    binding (@tauri-apps/cli-win32-x64-msvc and the like) beside the real CLI folder, so both
    scopes are searched and every link is resolved to the folder the files really live in.
    """
    root = ROOT if root is None else Path(root)
    cli = root / "node_modules" / "@tauri-apps" / "cli"
    if not cli.is_dir():
        fail("Tauri CLI missing: %s (run pnpm install)" % cli)
    real = cli.resolve()
    found = {"cli": real}
    for scope in {cli.parent, real.parent}:
        for entry in sorted(scope.iterdir()):
            if entry.name.startswith("cli-") and entry.is_dir():
                found.setdefault(entry.name, entry.resolve())
    return sorted(found.items())


def tool_fingerprint(root=None):
    """SHA-256 of every file of the Tauri CLI and its native binding, by `<package>/<path>`.

    The updater signer is this code, started with the key and its password in its environment.
    Taken before the verifier and the build and compared with tool_change_problem() right before
    the signer starts, it covers a change while this run was busy (a build script, a dependency
    or another program writing into node_modules). It does not cover a package that was already
    poisoned when the first fingerprint was taken; that needs a trusted install (pnpm install
    --frozen-lockfile from a fresh clone, release-rollout.md). Links inside the packages are
    recorded by their target, never followed.
    """
    found = {}
    for label, folder in tool_directories(root):
        for current, directories, files in os.walk(folder):
            current = Path(current)
            for name in list(directories):
                if (current / name).is_symlink():
                    directories.remove(name)
                    found[_tool_label(label, folder, current / name)] = "link:" + os.readlink(current / name)
            for name in files:
                path = current / name
                found[_tool_label(label, folder, path)] = (
                    "link:" + os.readlink(path) if path.is_symlink() else sha256_hex(path)
                )
    return found


def _tool_label(package, folder, path):
    return "%s/%s" % (package, path.relative_to(folder).as_posix())


def tool_change_problem(before, after):
    """None when both fingerprints are equal, otherwise a message naming up to 10 files."""
    changed = sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))
    if not changed:
        return None
    shown = ", ".join(changed[:10]) + (" ..." if len(changed) > 10 else "")
    return "the Tauri CLI changed since the build started (%s); nothing was signed" % shown


def build(signing):
    env = without_updater_key(os.environ)
    command = tauri_command("build")
    config_file = None
    try:
        # A file instead of a JSON argument keeps the value out of the process list.
        # `tauri build --config` accepts JSON strings or file paths.
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", suffix=".json", prefix="hangar-sign-", delete=False
        ) as handle:
            json.dump(build_config(signing), handle)
            config_file = Path(handle.name)
        command += ["--config", str(config_file)]
        result = subprocess.run(command, cwd=ROOT, env=env, check=False)
    finally:
        if config_file is not None:
            config_file.unlink(missing_ok=True)
    if result.returncode != 0:
        fail("tauri build failed (exit code %d)" % result.returncode)


def minisign_key_id(encoded):
    """The 8-byte key id of a Tauri updater signature or public key, as hex.

    Both are base64 of minisign's text form: a comment line, then base64 of two algorithm bytes,
    the key id and the key or signature. minisign shows the id as a little-endian number (the
    "minisign public key: ..." comment), so the bytes are printed in reverse to match it. None
    when the text has another shape.
    """
    try:
        text = base64.b64decode(encoded.strip(), validate=True).decode("utf-8")
        lines = text.splitlines()
        blob = base64.b64decode(lines[1].strip(), validate=True)
    except (ValueError, IndexError, UnicodeDecodeError):
        return None
    if len(blob) < 10:
        return None
    return blob[2:10][::-1].hex().upper()


def updater_pubkey():
    """The public key the app checks updates against (tauri.conf.json, plugins.updater.pubkey)."""
    return read_json(TAURI_CONF)["plugins"]["updater"]["pubkey"]


def signature_key_problem(signature_text, pubkey):
    """None when the signature was made with the key whose public half the app ships."""
    signed = minisign_key_id(signature_text)
    if signed is None:
        return "the updater signature cannot be read"
    shipped = minisign_key_id(pubkey)
    if shipped is None:
        return "the updater public key in tauri.conf.json cannot be read"
    if signed != shipped:
        return (
            "the installer was signed with key %s, but the app trusts only key %s; "
            "installed copies would refuse this update" % (signed, shipped)
        )
    return None


KEY_UNLOCK_VARIABLE = "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"


def unlock_variable_problem(environ):
    """Why the key password must not come from `environ`, or None.

    A password in the environment of the release shell reached every program started from that
    shell before (installs, editors, agents), so it is refused even when the key has none; the
    script asks for it instead. Names only the variable, never its value.
    """
    if any(name.upper() == KEY_UNLOCK_VARIABLE for name in environ):
        return (
            "%s is set in the environment, where every program started from this shell can read it. "
            "Unset it (PowerShell: Remove-Item Env:%s); the script asks for the password when it signs."
            % (KEY_UNLOCK_VARIABLE, KEY_UNLOCK_VARIABLE)
        )
    return None


# The Windows Credential Manager entry (a generic credential) that holds the key's password.
CREDENTIAL_TARGET = "hangar-updater-key"
CRED_TYPE_GENERIC = 1
ERROR_NOT_FOUND = 1168


def decode_credential_blob(blob):
    """The password in a credential blob (UTF-16LE, as Windows stores what cmdkey and the
    credential dialog take), or None when it is empty or not text."""
    try:
        text = bytes(blob).decode("utf-16-le")
    except UnicodeDecodeError:
        return None
    return text or None


def read_credential(target):
    """The password of the generic Windows credential `target` (CredReadW through ctypes, no
    dependency), or None when there is none or the system is not Windows. Never prompts."""
    if os.name != "nt":
        return None
    from ctypes import wintypes

    class Credential(ctypes.Structure):
        _fields_ = [
            ("Flags", wintypes.DWORD),
            ("Type", wintypes.DWORD),
            ("TargetName", wintypes.LPWSTR),
            ("Comment", wintypes.LPWSTR),
            ("LastWritten", wintypes.FILETIME),
            ("CredentialBlobSize", wintypes.DWORD),
            ("CredentialBlob", ctypes.POINTER(ctypes.c_ubyte)),
            ("Persist", wintypes.DWORD),
            ("AttributeCount", wintypes.DWORD),
            ("Attributes", ctypes.c_void_p),
            ("TargetAlias", wintypes.LPWSTR),
            ("UserName", wintypes.LPWSTR),
        ]

    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    advapi.CredReadW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p)]
    advapi.CredReadW.restype = wintypes.BOOL
    advapi.CredFree.argtypes = [ctypes.c_void_p]
    pointer = ctypes.c_void_p()
    if not advapi.CredReadW(target, CRED_TYPE_GENERIC, 0, ctypes.byref(pointer)):
        if ctypes.get_last_error() != ERROR_NOT_FOUND:
            print("Note: the Windows credential manager could not be read; asking at the console.")
        return None
    try:
        credential = ctypes.cast(pointer, ctypes.POINTER(Credential)).contents
        blob = ctypes.string_at(credential.CredentialBlob, credential.CredentialBlobSize)
    finally:
        advapi.CredFree(pointer)
    return decode_credential_blob(blob)


def key_password(credential=None, interactive=None):
    """The updater key's password: from the Windows credential manager (target
    hangar-updater-key) when it holds one, otherwise typed at the console when there is one.
    Never taken from the environment, never printed. `credential` is the reader of the first
    source (default read_credential), `interactive` whether a terminal is attached (default:
    stdin is a terminal). The key always has a password; an empty one aborts.
    """
    stored = (read_credential if credential is None else credential)(CREDENTIAL_TARGET)
    if stored:
        print("Password of the updater key taken from the Windows credential manager.")
        return stored
    if not (sys.stdin.isatty() if interactive is None else interactive):
        fail(
            "no password for the updater key: the Windows credential manager has no entry %s and "
            "there is no terminal to ask at (release-rollout.md)" % CREDENTIAL_TARGET
        )
    try:
        password = getpass.getpass("Password of the updater key: ")
    except EOFError:
        password = ""
    if not password:
        fail("no password for the updater key (release-rollout.md)")
    return password


# Rights a stranger must not have on the key file: read data, write data, append (the access mask
# bits 0x1, 0x2, 0x4), delete, change the permissions or the owner (0x10000, 0x40000, 0x80000)
# and the generic rights. Attributes, extended attributes, execute and read-permissions alone do
# not show the content.
KEY_RISKY_RIGHTS = 0x1 | 0x2 | 0x4 | 0x10000 | 0x40000 | 0x80000 | 0xF0000000
# The rights tokens of SDDL for files (two letters each) as access masks.
SDDL_RIGHTS = {
    "GA": 0x10000000, "GR": 0x80000000, "GW": 0x40000000, "GX": 0x20000000,
    "RC": 0x20000, "SD": 0x10000, "WD": 0x40000, "WO": 0x80000,
    "FA": 0x1F01FF, "FR": 0x120089, "FW": 0x120116, "FX": 0x1200A0,
    "CC": 0x1, "DC": 0x2, "LC": 0x4, "SW": 0x8, "RP": 0x10, "WP": 0x20, "DT": 0x40, "LO": 0x80, "CR": 0x100,
}
# Aliases and well-known SIDs that may name the key's holders: SYSTEM, Administrators and the
# "Owner Rights" principal of the file.
KEY_ALLOWED_PRINCIPALS = frozenset({"SY", "S-1-5-18", "BA", "S-1-5-32-544", "OW", "S-1-3-4"})
# Names for the usual wide principals, for the message only.
PRINCIPAL_NAMES = {
    "WD": "Everyone", "S-1-1-0": "Everyone",
    "AU": "Authenticated Users", "S-1-5-11": "Authenticated Users",
    "BU": "Users", "S-1-5-32-545": "Users",
    "IU": "Interactive", "S-1-5-4": "Interactive",
    "NU": "Network", "S-1-5-2": "Network",
    "AN": "Anonymous", "S-1-5-7": "Anonymous",
    "BG": "Guests", "S-1-5-32-546": "Guests",
    "PU": "Power Users", "S-1-5-32-547": "Power Users",
    "CO": "Creator Owner", "S-1-3-0": "Creator Owner",
}
# Who may own the key file: the user who signs (added per call), SYSTEM or the Administrators. An
# owner can always read and rewrite the permissions, whatever the entries say.
KEY_OWNERS = frozenset({"SY", "S-1-5-18", "BA", "S-1-5-32-544"})
# DACL entry types: allow entries (plain, object, callback, callback object) give rights, deny
# entries take them away. Any other type does not belong in a file's DACL; the check refuses it.
ALLOW_ACE_TYPES = frozenset({"A", "OA", "XA", "ZA"})
DENY_ACE_TYPES = frozenset({"D", "OD", "XD"})


def sddl_aces(acl):
    """The entries of an SDDL ACL text (the part after `D:`) and its flags, or None when the
    parentheses do not balance. Conditional entries (XA) carry a condition in parentheses and
    possibly quoted strings, so a plain regex would split them wrongly and skip the entry."""
    aces = []
    flags = []
    depth = 0
    quoted = False
    start = 0
    for index, char in enumerate(acl):
        if quoted:
            quoted = char != '"'
        elif char == '"' and depth > 0:
            quoted = True
        elif char == "(":
            if depth == 0:
                start = index + 1
            depth += 1
        elif char == ")":
            depth -= 1
            if depth < 0:
                return None
            if depth == 0:
                aces.append(acl[start:index])
        elif depth == 0:
            flags.append(char)
    if depth or quoted:
        return None
    return "".join(flags), aces


def sddl_mask(text):
    """The access mask of an SDDL rights field (hex, decimal or a run of two-letter tokens), or
    None when it cannot be read."""
    text = text.strip()
    if text.lower().startswith("0x"):
        try:
            return int(text, 16)
        except ValueError:
            return None
    if text.isdigit():
        return int(text)
    if len(text) % 2 or not text:
        return None
    mask = 0
    for index in range(0, len(text), 2):
        part = SDDL_RIGHTS.get(text[index : index + 2])
        if part is None:
            return None
        mask |= part
    return mask


def key_repair_command(path, owner_sid):
    return 'icacls "%s" /inheritance:r /grant:r "*%s:F"' % (path, owner_sid)


def key_file_problem(sddl, owner_sid, path="<key file>"):
    """Why `sddl` (the security descriptor of the key file as SDDL text) lets someone besides the
    owner, SYSTEM and the Administrators read or change the key, or None.

    SDDL names principals by SID or by short aliases (SY, BA, WD, AU), whatever the language of
    Windows, which localized `icacls` output does not. Only allow entries count (conditional
    ones too, whatever their condition); a deny entry takes nothing away from the allowed set that
    is checked, so it is ignored. Fails closed: a file owned by someone else, a missing DACL
    (`NO_ACCESS_CONTROL`, everyone has full access) and any entry it cannot read are problems.
    Pure function: `owner_sid` is the user who signs, `path` only goes into the message.
    """
    unreadable = "the permissions of the updater key file cannot be read"
    sddl = sddl.strip() if isinstance(sddl, str) else ""
    owner = re.match(r"O:(S-1-[0-9-]+|[A-Z]{2})D:", sddl)
    if owner is None:
        return unreadable
    if owner.group(1) not in KEY_OWNERS | {owner_sid}:
        return (
            "the updater key file belongs to %s, not to you, SYSTEM or the Administrators; its owner "
            "can always read it and change its permissions. Fix it, then run the release again:\n"
            '  icacls "%s" /setowner "*%s"\n  %s'
            % (PRINCIPAL_NAMES.get(owner.group(1), owner.group(1)), path, owner_sid, key_repair_command(path, owner_sid))
        )
    parsed = sddl_aces(sddl[owner.end() :])
    if parsed is None:
        return unreadable
    flags, aces = parsed
    if "NO_ACCESS_CONTROL" in flags:
        return (
            "the updater key file has no access list at all (NO_ACCESS_CONTROL), so everyone can read "
            "and change it. Fix it, then run the release again:\n  %s" % key_repair_command(path, owner_sid)
        )
    allowed = KEY_ALLOWED_PRINCIPALS | {owner_sid}
    strangers = []
    for ace in aces:
        fields = ace.split(";")
        if len(fields) < 6 or fields[0] not in ALLOW_ACE_TYPES | DENY_ACE_TYPES:
            return unreadable
        if fields[0] in DENY_ACE_TYPES:
            continue
        mask = sddl_mask(fields[2])
        principal = fields[5].strip()
        if mask is None:
            return unreadable
        if mask & KEY_RISKY_RIGHTS and principal not in allowed:
            label = PRINCIPAL_NAMES.get(principal, principal)
            if label not in strangers:
                strangers.append(label)
    if not strangers:
        return None
    return (
        "the updater key file can be read or changed by more than its owner, SYSTEM and the "
        "Administrators: %s. Whoever runs as one of them can sign updates. Fix it, then run the "
        "release again:\n  %s" % (", ".join(strangers), key_repair_command(path, owner_sid))
    )


def key_mode_problem(mode, file_uid, uid, path="<key file>"):
    """Unix: why the key file's mode and owner are not private, or None. Only the owner may have
    any right, and the owner must be the user who signs."""
    if mode & 0o077:
        return "the updater key file is accessible to its group or others (mode %o). Fix it:\n  chmod 600 '%s'" % (
            mode & 0o777,
            path,
        )
    if file_uid != uid:
        return "the updater key file belongs to another user (uid %d); only its owner may sign with it" % file_uid
    return None


def file_sddl(path):
    """The owner and DACL of `path` as SDDL text (GetNamedSecurityInfoW through ctypes, Windows)."""
    from ctypes import wintypes

    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    advapi.GetNamedSecurityInfoW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p),
    ]
    advapi.GetNamedSecurityInfoW.restype = wintypes.DWORD
    advapi.ConvertSecurityDescriptorToStringSecurityDescriptorW.argtypes = [
        ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(wintypes.LPWSTR), ctypes.c_void_p,
    ]
    advapi.ConvertSecurityDescriptorToStringSecurityDescriptorW.restype = wintypes.BOOL
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    descriptor = ctypes.c_void_p()
    # SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION.
    status = advapi.GetNamedSecurityInfoW(str(path), 1, 0x1 | 0x4, None, None, None, None, ctypes.byref(descriptor))
    if status != 0:
        fail("the permissions of %s cannot be read (Windows error %d)" % (path, status))
    text = wintypes.LPWSTR()
    try:
        if not advapi.ConvertSecurityDescriptorToStringSecurityDescriptorW(
            descriptor, 1, 0x1 | 0x4, ctypes.byref(text), None
        ):
            fail("the permissions of %s cannot be read" % path)
        return text.value
    finally:
        if text:
            kernel.LocalFree(text)
        kernel.LocalFree(descriptor)


def current_user_sid():
    """The SID of the user running this script (Windows' own whoami.exe from the system folder:
    a whoami found on PATH may be another program, such as Git's)."""
    system = os.environ.get("SystemRoot") or "C:" + os.sep + "Windows"
    result = subprocess.run(
        [str(Path(system) / "System32" / "whoami.exe"), "/user", "/fo", "csv", "/nh"],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    match = re.search(r'"(S-1-[0-9-]+)"\s*$', result.stdout.strip())
    if result.returncode != 0 or not match:
        fail("the user running this script cannot be determined (whoami)")
    return match.group(1)


def check_key_file(path):
    """Aborts when someone besides the owner can read or change the updater key file. Runs before
    the build and before anything is signed; says what to run to fix it."""
    if os.name == "nt":
        problem = key_file_problem(file_sddl(path), current_user_sid(), path)
    else:
        info = path.stat()
        problem = key_mode_problem(info.st_mode, info.st_uid, os.getuid(), path)
    if problem:
        fail(problem)


# What sign_update() hands to collect(): the `.sig`, its text as read once and the installer's
# SHA-256 that held from the Authenticode check through the updater signer.
Signed = collections.namedtuple("Signed", "signature text sha256")
# The signature verifier built before `tauri build`, and its SHA-256 at that point.
Verifier = collections.namedtuple("Verifier", "path sha256")


def sign_update(key_path, setup, version, expected_sha256, password=None, *, tools):
    """Signs the finished installer for the updater and returns what collect() needs (Signed).

    Runs after Authenticode signing, which changes the file. `expected_sha256` is the installer's
    hash taken right after the Authenticode check: the signer signs those bytes or nothing, and
    they must be the same after it. `--app-version` binds the version into the signed trusted
    comment, as `tauri build` does (`version:<version>`); the updater compares it with the
    version latest.json announces. The password goes only into the signer's environment, never
    into os.environ, so no other child process sees it. `password` is one key_password() already
    returned (several files, one prompt); without it the password is asked for here.

    `tools` is the tool_fingerprint() taken before the verifier and the build. It is compared
    right before the signer starts, which is the only process that gets the key: the signer
    (the Tauri CLI and its native binding in node_modules) must be the files that were there when
    this run began. That covers a change during the run; it does not cover a package that was
    poisoned before the fingerprint was taken (see tool_fingerprint()).
    """
    problem = unlock_variable_problem(os.environ)
    if problem:
        fail(problem)
    if sha256_hex(setup) != expected_sha256:
        fail("%s changed after its Authenticode signature was checked; nothing was signed" % setup.name)
    env = signer_environment(os.environ)
    # Tauri accepts a path or the content; the content avoids trouble with spaces in the path.
    env["TAURI_SIGNING_PRIVATE_KEY"] = key_path.read_text(encoding="utf-8").strip()
    # Always set: without the variable the signer assumes an empty password (Tauri CLI 2.12.4).
    env[KEY_UNLOCK_VARIABLE] = key_password() if password is None else password
    signature = setup.with_name(setup.name + ".sig")
    # Only a signature written by this run counts.
    signature.unlink(missing_ok=True)
    command = tauri_command("signer", "sign", "--app-version", version, str(setup))
    # Last step before the start, after the password prompt: the time someone takes to type it
    # must not lie between the comparison and the signer.
    problem = tool_change_problem(tools, tool_fingerprint())
    if problem:
        del env
        fail(problem)
    result = subprocess.run(command, cwd=ROOT, env=env, check=False, stdin=subprocess.DEVNULL)
    del env
    if result.returncode != 0:
        fail("tauri signer sign failed (exit code %d)" % result.returncode)
    if not signature.is_file():
        fail("updater signature missing: %s" % signature)
    if sha256_hex(setup) != expected_sha256:
        signature.unlink(missing_ok=True)
        fail("%s changed while it was signed for the updater" % setup.name)
    text = signature.read_text(encoding="utf-8").strip()
    # A wrong key file would sign without complaint, and every installed copy would then refuse
    # the update; caught here before anything is collected. collect() proves the signature.
    problem = signature_key_problem(text, updater_pubkey())
    if problem:
        signature.unlink(missing_ok=True)
        fail(problem)
    return Signed(signature, text, expected_sha256)


VERIFIER_NAME = "verify_update_sig"


def build_verifier():
    """Builds src-tauri/examples/verify_update_sig.rs before `tauri build` and returns it.

    `cargo run` after signing would compile, and build scripts would run, between signing and
    collecting the installer. The path comes from Cargo's own report, so CARGO_TARGET_DIR or a
    profile setting cannot send the check to another file.
    """
    command = [
        resolve_tool("cargo"),
        "build",
        "--locked",
        "--offline",
        "--message-format=json",
        "--manifest-path",
        str(CARGO_TOML),
        "--example",
        VERIFIER_NAME,
    ]
    result = subprocess.run(
        command,
        cwd=ROOT,
        env=without_updater_key(os.environ),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode != 0:
        fail("building the signature verifier failed (exit code %d)" % result.returncode)
    executable = None
    for line in (result.stdout or "").splitlines():
        try:
            message = json.loads(line)
        except ValueError:
            continue
        if not isinstance(message, dict):
            continue
        target = message.get("target")
        if (
            message.get("reason") == "compiler-artifact"
            and isinstance(target, dict)
            and target.get("name") == VERIFIER_NAME
            and "example" in (target.get("kind") or [])
            and isinstance(message.get("executable"), str)
        ):
            executable = Path(message["executable"])
    if executable is None or not executable.is_file():
        fail("cargo built no %s example" % VERIFIER_NAME)
    return Verifier(executable, sha256_hex(executable))


def update_signature_problem(verifier, setup, signature, version):
    """Checks the signature the way installed apps do: minisign's signature over the installer and
    the global signature over the trusted comment, which must carry `version:<version>`
    (src-tauri/examples/verify_update_sig.rs, the same crate and call as tauri-plugin-updater).
    The key id check above only compares labels; this proves the signature. None when it holds."""
    if not verifier.path.is_file() or sha256_hex(verifier.path) != verifier.sha256:
        return "the signature verifier changed after it was built; nothing was verified"
    command = [str(verifier.path), str(setup), str(signature), updater_pubkey(), version]
    result = subprocess.run(
        command, cwd=ROOT, env=without_updater_key(os.environ), check=False, stdin=subprocess.DEVNULL
    )
    if result.returncode != 0:
        return "the updater signature failed the verification installed apps run (reason above)"
    return None


def find_setup(built_after):
    # Tauri names the file after the internal version; take only the fresh output of this run.
    candidates = [
        path
        for path in BUNDLE_DIR.glob("Hangar_*_x64-setup.exe")
        if path.stat().st_mtime >= built_after
    ]
    if len(candidates) != 1:
        fail("expected exactly one new installer in %s, found: %d" % (BUNDLE_DIR, len(candidates)))
    return candidates[0]


# The signature text the verifier checks in collect(), next to the copies; removed right after.
VERIFY_SIGNATURE_NAME = ".updater-signature.tmp"


def collect(setup, signed, version, base_url, notes, verifier):
    """Copies the signed installer under release/ and writes the checksums and latest.json.

    The copies must have the SHA-256 that held through signing; a file changed in between (by
    anything that ran after the signer) aborts and leaves nothing behind. The verifier then
    checks the copy that is uploaded against `signed.text`, the signature latest.json announces,
    written to a file of its own: neither a changed installer nor a changed `.sig` can slip
    between what was verified and what is published.
    """
    shown = display(version)
    setup_name = "Hangar_%s_x64-setup.exe" % shown
    target = RELEASE_DIR / shown
    target.mkdir(parents=True, exist_ok=True)
    copies = [target / setup_name, target / "Hangar-Setup.exe"]

    def discard(message):
        for copy in copies:
            copy.unlink(missing_ok=True)
        fail(message)

    for copy in copies:
        shutil.copy2(setup, copy)
    if any(sha256_hex(copy) != signed.sha256 for copy in copies):
        discard("%s changed after it was signed; nothing was collected" % setup.name)
    text_file = target / VERIFY_SIGNATURE_NAME
    try:
        text_file.write_text(signed.text, encoding="utf-8")
        problem = update_signature_problem(verifier, copies[0], text_file, version)
    finally:
        text_file.unlink(missing_ok=True)
    if problem:
        signed.signature.unlink(missing_ok=True)
        discard(problem)
    write_checksums(target, [setup_name, "Hangar-Setup.exe"])

    manifest = {
        "version": version,
        "notes": notes,
        "pub_date": datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        "platforms": {
            "windows-x86_64": {
                "signature": signed.text,
                "url": "%s/%s" % (base_url.rstrip("/"), setup_name),
            }
        },
    }
    write_json(target / "latest.json", manifest)
    return target, setup_name


def release_state_dir(system=None, environ=None, home=None):
    """Where the hashes of finished releases are kept, outside the repository and the release
    folder: %LOCALAPPDATA%\\hangar-release, on Unix ~/.local/state/hangar-release."""
    system = os.name if system is None else system
    environ = os.environ if environ is None else environ
    home = Path.home() if home is None else Path(home)
    if system == "nt":
        return Path(environ.get("LOCALAPPDATA") or home / "AppData" / "Local") / "hangar-release"
    return home / ".local" / "state" / "hangar-release"


def release_file_hashes(target):
    """SHA-256 of every regular file directly in the release folder `target`, by name."""
    return {
        path.name: sha256_hex(path)
        for path in sorted(Path(target).iterdir())
        if path.is_file() and not path.is_symlink()
    }


def record_release(target, version, verifier, state=None):
    """Writes the hashes of everything in the release folder `target` (and the pinned signature
    verifier) to <state>/<X.Y.Z-Build>.json and returns that file's path.

    Called after collect() and after every --linux and --macos run, so --verify can prove right
    before the upload that nothing in the folder changed since the checks of this run. Only the
    user may change the file (mode 0600 on Unix; on Windows it inherits the permissions of
    %LOCALAPPDATA%, which by default only the user, SYSTEM and the Administrators may change;
    another account may be granted read access there). The hashes are no secret; what counts is
    that nobody else can rewrite them.
    """
    state = release_state_dir() if state is None else Path(state)
    state.mkdir(parents=True, exist_ok=True)
    data = {
        "version": version,
        "files": release_file_hashes(target),
        "verifier": {"path": str(verifier.path), "sha256": verifier.sha256} if verifier is not None else None,
    }
    path = state / (display(version) + ".json")
    temporary = path.with_name(path.name + ".tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(data, handle, indent=2)
        handle.write("\n")
    os.replace(temporary, path)
    return path


def read_record(path):
    """The record file `path` as a dict with a version and a files mapping; aborts if it is not."""
    try:
        data = read_json(path)
    except (OSError, ValueError):
        fail("the release record %s is not readable" % path)
    if not isinstance(data, dict) or not isinstance(data.get("files"), dict) or not isinstance(data.get("version"), str):
        fail("the release record %s has an unexpected shape" % path)
    return data


def find_record(base_version, state):
    """The newest record of `base_version` (the highest build number), or None."""
    best = None
    pattern = re.compile(r"^%s-(\d+)\.json$" % re.escape(base_version))
    if state.is_dir():
        for path in state.iterdir():
            match = pattern.match(path.name)
            if match and (best is None or int(match.group(1)) > best[0]):
                best = (int(match.group(1)), path)
    return best[1] if best else None


def release_state_problems(target, record):
    """How the files in `target` differ from `record`: one message per changed, added or missing
    file. Empty when the folder is exactly what was recorded."""
    expected = record["files"]
    actual = release_file_hashes(target) if Path(target).is_dir() else {}
    problems = []
    for name in sorted(expected.keys() | actual.keys()):
        if name not in actual:
            problems.append("%s is missing" % name)
        elif name not in expected:
            problems.append("%s was added after the checks" % name)
        elif actual[name] != expected[name]:
            problems.append("%s differs from the hash of the checks (changed after them)" % name)
    return problems


def check_verifier(target, record, version):
    """Runs the pinned signature verifier again over every file latest.json announces. Skipped
    (and said so) when the record names none or the program is gone; aborts when it changed."""
    pinned = record.get("verifier")
    if not isinstance(pinned, dict) or not isinstance(pinned.get("path"), str):
        print("No signature verifier is pinned in the record; the signature check is skipped.")
        return
    path = Path(pinned["path"])
    if not path.is_file():
        print("The signature verifier is gone (%s); the signature check is skipped." % path.name)
        return
    verifier = Verifier(path, pinned.get("sha256"))
    if sha256_hex(path) != verifier.sha256:
        fail("the signature verifier changed since it was built; nothing was verified")
    try:
        platforms = read_json(Path(target) / "latest.json")["platforms"]
        announced = [(entry["url"].rsplit("/", 1)[1], entry["signature"]) for entry in platforms.values()]
    except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError):
        fail("latest.json in %s is not readable" % target)
    text_file = Path(target) / VERIFY_SIGNATURE_NAME
    for name, signature in announced:
        try:
            text_file.write_text(signature, encoding="utf-8")
            problem = update_signature_problem(verifier, Path(target) / name, text_file, version)
        finally:
            text_file.unlink(missing_ok=True)
        if problem:
            fail("%s: %s" % (name, problem))
        print("Signature verified again: %s" % name)


def verify_release(base_version, state=None):
    """--verify X.Y.Z: compares the release folder with the record written after the last
    collect, then runs the pinned verifier again. Run right before the upload; aborts naming the
    record file and the files that differ."""
    if not BASE_VERSION.match(base_version):
        fail("--verify expects X.Y.Z, e.g. 0.12.224")
    state = release_state_dir() if state is None else Path(state)
    record_path = find_record(base_version, state)
    if record_path is None:
        fail("no record of %s in %s; it is written by --version, --linux and --macos" % (base_version, state))
    record = read_record(record_path)
    target = RELEASE_DIR / display(record["version"])
    problems = release_state_problems(target, record)
    if problems:
        fail(
            "the release folder %s no longer matches the record %s; do not upload it:\n  %s"
            % (target, record_path, "\n  ".join(problems))
        )
    check_verifier(target, record, record["version"])
    print("Release %s matches the record %s (%d files)." % (display(record["version"]), record_path, len(record["files"])))


def verify_line(base_version):
    """The command the printed publish steps start with."""
    return "py -3 -I tools/release.py --verify %s" % base_version


def without_linux_lines(base_version):
    """What the Windows run says about Linux: it never has the bundles, they come from CI later."""
    return [
        "Without Linux: this run builds Windows only. To add the Linux bundles, push the release "
        "commit, wait for the CI job linux-bundle of that commit, then run (before --next)",
        "  py -3 -I tools/release.py --linux %s" % base_version,
        "It signs them and prints the publish commands with every file; use those instead.",
    ]


# A bundle found for this release and its SHA-256 when it was found.
LinuxBundle = collections.namedtuple("LinuxBundle", "path sha256")


def linux_bundle_names(version):
    """Names under release/ per format: the shown version, like the installer (0.2.0+31 ->
    0.2.0-31), and the arch the way each format writes it."""
    shown = display(version)
    return {
        "AppImage": "Hangar_%s_amd64.AppImage" % shown,
        "deb": "Hangar_%s_amd64.deb" % shown,
        "rpm": "Hangar_%s_x86_64.rpm" % shown,
    }


def find_linux_bundles(folder, version):
    """The bundles in `folder` by format (any depth: the artifact keeps the appimage/, deb/ and
    rpm/ folders), or None when there is none. Aborts unless there is exactly one of each and all
    names carry `version`: a bundle of another commit would announce a build that is not this one.
    Links are skipped, the folder may come from a download."""
    folder = Path(folder)
    found = {kind: [] for kind in LINUX_PLATFORMS}
    if folder.is_dir():
        for path in sorted(folder.rglob("*")):
            kind = path.suffix[1:]
            if kind in found and path.is_file() and not path.is_symlink():
                found[kind].append(path)
    if not any(found.values()):
        return None
    bundles = {}
    for kind, paths in found.items():
        if len(paths) != 1:
            fail("expected exactly one .%s in %s, found: %d" % (kind, folder, len(paths)))
        match = LINUX_BUNDLE[kind].match(paths[0].name)
        if not match or match.group(1) not in (version, display(version)):
            fail(
                "%s is not a bundle of version %s; take the CI run of the release commit"
                % (paths[0].name, version)
            )
        bundles[kind] = LinuxBundle(paths[0], sha256_hex(paths[0]))
    return bundles


def pick_ci_run(runs_text, commit, job="linux-bundle"):
    """(run id, None) for the newest finished push run of ci.yml on main in `gh run list --json`
    output, or (None, reason). Only push runs on main: a pull request run builds code that is
    not on main, and only a finished, successful run has a trustworthy artifact."""
    try:
        runs = json.loads(runs_text)
    except ValueError:
        return None, "the output of gh run list is not readable"
    if not isinstance(runs, list):
        return None, "the output of gh run list is not readable"
    pushed = [
        run
        for run in runs
        if isinstance(run, dict) and run.get("event") == "push" and run.get("headBranch") == "main"
    ]
    if not pushed:
        return None, "no CI run of %s on main; push the release commit first (git push origin main)" % commit[:12]
    run = pushed[0]
    run_id = run.get("databaseId")
    if not isinstance(run_id, int) or isinstance(run_id, bool):
        return None, "the output of gh run list is not readable"
    if run.get("status") != "completed":
        return None, "CI run %d of %s has not finished yet; wait for the job %s" % (run_id, commit[:12], job)
    # A failed or cancelled run may still have uploaded an artifact; only a green run built what
    # the release commit says.
    conclusion = run.get("conclusion")
    if conclusion != "success":
        return None, "CI run %d of %s did not succeed (conclusion: %s); fix it and push again" % (
            run_id,
            commit[:12],
            conclusion if isinstance(conclusion, str) and conclusion else "none",
        )
    return run_id, None


def gh_run(*args):
    """Runs gh (an absolute gh.exe from PATH) without any updater key variable; aborts on failure."""
    command = [resolve_tool("gh"), *args]
    result = subprocess.run(
        command,
        cwd=ROOT,
        env=without_updater_key(os.environ),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode != 0:
        fail("gh %s failed: %s" % (" ".join(args[:2]), result.stderr.strip()))
    return result.stdout


def download_linux_bundles(commit, folder):
    """Downloads the artifact linux-bundles of the CI run of `commit` into a fresh `folder`."""
    download_artifact(commit, folder, LINUX_ARTIFACT, "linux-bundle")


def download_artifact(commit, folder, artifact, job):
    """Downloads `artifact` of the CI run of `commit` into a fresh `folder`; `job` builds it."""
    listed = gh_run(
        "run", "list",
        "--repo", GITHUB_REPO,
        "--workflow", CI_WORKFLOW,
        "--commit", commit,
        "--json", "databaseId,status,conclusion,event,headBranch",
        "--limit", "20",
    )
    run_id, problem = pick_ci_run(listed, commit, job)
    if problem:
        fail(problem)
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    print("Downloading %s of CI run %d ..." % (artifact, run_id))
    # The artifact exists only when its job got to its last step, and for 14 days.
    gh_run("run", "download", str(run_id), "--repo", GITHUB_REPO, "--name", artifact, "--dir", str(folder))


def read_release_manifest(target, version):
    """latest.json of the Windows run for `version` and its installer's name and download folder.

    --linux only adds to a finished Windows release; the download folder is the one latest.json
    already names, so GitHub and --base-url releases stay consistent without asking again.
    """
    path = target / "latest.json"
    try:
        manifest = read_json(path)
        windows = manifest["platforms"]["windows-x86_64"]
        url = windows["url"]
    except (OSError, ValueError, KeyError, TypeError):
        fail("%s is missing or has no windows-x86_64 entry; run --version first" % path)
    if manifest.get("version") != version or not isinstance(url, str) or "/" not in url:
        fail("%s does not belong to version %s; run --version first" % (path, version))
    base_url, setup_name = url.rsplit("/", 1)
    for name in (setup_name, "Hangar-Setup.exe"):
        if not (target / name).is_file():
            fail("%s is missing; run --version first" % (target / name))
    return manifest, setup_name, base_url


def collect_linux(bundles, signed, version, target, verifier):
    """Copies the bundles under release/, verifies each copy and adds all of them to
    SHA256SUMS.txt and latest.json. Same rules as collect(): the copies must have the hashes that
    held through signing, and the verifier checks the copy that is uploaded against the text
    latest.json gets. `signed` maps each format to its Signed. Returns the installer's name and
    the Linux names."""
    manifest, setup_name, base_url = read_release_manifest(target, version)
    names = linux_bundle_names(version)
    copies = {kind: target / name for kind, name in names.items()}

    def discard(message):
        for copy in copies.values():
            copy.unlink(missing_ok=True)
        fail(message)

    for kind, copy in copies.items():
        shutil.copy2(bundles[kind].path, copy)
    if any(sha256_hex(copy) != signed[kind].sha256 for kind, copy in copies.items()):
        discard("a Linux bundle changed after it was signed; nothing was collected")
    text_file = target / VERIFY_SIGNATURE_NAME
    for kind, copy in copies.items():
        try:
            text_file.write_text(signed[kind].text, encoding="utf-8")
            problem = update_signature_problem(verifier, copy, text_file, version)
        finally:
            text_file.unlink(missing_ok=True)
        if problem:
            for item in signed.values():
                item.signature.unlink(missing_ok=True)
            discard(problem)
    write_checksums(target, merged_checksum_names(target, setup_name, list(names.values())))
    for kind, platform in LINUX_PLATFORMS.items():
        manifest["platforms"][platform] = {
            "signature": signed[kind].text,
            "url": "%s/%s" % (base_url, names[kind]),
        }
    write_json(target / "latest.json", manifest)
    return setup_name, list(names.values())


def add_linux(base_version, bundles_dir, key_path, allow_dirty):
    """--linux: adds the signed AppImage, .deb and .rpm to the Windows release of `base_version`."""
    problem = unlock_variable_problem(os.environ)
    if problem:
        fail(problem)
    version = current_version()
    parsed = parse_version(version)
    if parsed is None or not parsed[1] or dotted(parsed[0]) != base_version:
        fail(
            "--linux %s needs the release state in the files (tauri.conf.json has %s); run it after "
            "--version %s and before --next" % (base_version, version, base_version)
        )
    target = RELEASE_DIR / display(version)
    read_release_manifest(target, version)
    downloaded = bundles_dir is None
    if downloaded:
        # The CI bundles belong to the commit; local changes would not be in them.
        if not allow_dirty and working_tree_dirty():
            fail("the working tree is not clean. Commit the release state first (or pass --allow-dirty).")
        bundles_dir = target / LINUX_DOWNLOAD_NAME
        download_linux_bundles(git("rev-parse", "HEAD"), bundles_dir)
    bundles = find_linux_bundles(bundles_dir, version)
    if bundles is None:
        fail(
            "no Linux bundles in %s; the release stays without Linux (publish it with the commands "
            "the --version run printed)" % bundles_dir
        )
    tools = tool_fingerprint()
    verifier = build_verifier()
    password = key_password()
    signed = {
        kind: sign_update(key_path, bundle.path, version, bundle.sha256, password=password, tools=tools)
        for kind, bundle in bundles.items()
    }
    del password
    setup_name, linux_names = collect_linux(bundles, signed, version, target, verifier)
    record_release(target, version, verifier)
    if downloaded:
        shutil.rmtree(bundles_dir, ignore_errors=True)
    print()
    print(
        "Linux added to %s: %s (updater: %s)."
        % (target, ", ".join(linux_names), ", ".join(LINUX_PLATFORMS.values()))
    )
    for line in publish_lines(base_version, version, target, setup_name, extra_release_names(target, setup_name)):
        print(line)


def without_macos_lines(base_version):
    """What the Windows run says about macOS: the bundles come from CI later, as for Linux."""
    return [
        "Without macOS: to add the macOS bundles, push the release commit, wait for the CI job "
        "%s of that commit, then run (before --next)" % MACOS_JOB,
        "  py -3 -I tools/release.py --macos %s" % base_version,
    ]


# The bundles of one architecture: the updater archive, the .dmg and the .dmg's SHA-256.
MacBundles = collections.namedtuple("MacBundles", "archive dmg dmg_sha256")


def macos_bundle_names(version, arch):
    """Names under release/: the shown version, like the installer (0.2.0+31 -> 0.2.0-31)."""
    shown = display(version)
    return "Hangar_%s_%s.app.tar.gz" % (shown, arch), "Hangar_%s_%s.dmg" % (shown, arch)


def macos_archive_problem(path):
    """Why `path` is no updater archive of Hangar.app, or None. tauri-plugin-updater 2.14.1 drops
    the first path part of every entry and puts the rest in place of the installed app, so the
    archive must hold Hangar.app and nothing beside it: no absolute or `..` paths, no AppleDouble
    `._` files, and the app's own executable. Only lists the entries, never extracts them."""
    executable = "%s/Contents/MacOS/hangar" % MACOS_APP
    found = False
    try:
        with tarfile.open(path, "r:gz") as archive:
            for member in archive:
                name = member.name.rstrip("/")
                if name.startswith("./"):
                    name = name[2:]
                parts = name.split("/")
                if name.startswith("/") or ".." in parts or any(part.startswith("._") for part in parts):
                    return "%s holds the entry %r" % (path.name, member.name)
                if parts[0] != MACOS_APP:
                    return "%s holds %r beside %s" % (path.name, member.name, MACOS_APP)
                if name == executable and member.isfile():
                    found = True
    except (OSError, tarfile.TarError, EOFError) as error:
        return "%s is no readable .tar.gz: %s" % (path.name, error)
    if not found:
        return "%s lacks %s" % (path.name, executable)
    return None


def find_macos_bundles(folder, version):
    """The archive and the .dmg per architecture in `folder` (any depth), or None when there is
    no macOS bundle at all. Aborts unless both architectures have exactly one of each, every name
    carries `version` and each archive holds Hangar.app only. Links are skipped."""
    folder = Path(folder)
    found = {(arch, kind): [] for arch in MACOS_PLATFORMS for kind in ("app.tar.gz", "dmg")}
    if folder.is_dir():
        for path in sorted(folder.rglob("*")):
            if not path.is_file() or path.is_symlink():
                continue
            match = MACOS_BUNDLE.match(path.name)
            if match is None:
                if path.name.endswith((".app.tar.gz", ".dmg")):
                    fail("%s is not a macOS bundle of Hangar; take the CI run of the release commit" % path.name)
                continue
            if match.group(1) not in (version, display(version)):
                fail(
                    "%s is not a bundle of version %s; take the CI run of the release commit"
                    % (path.name, version)
                )
            found[(match.group(2), match.group(3))].append(path)
    if not any(found.values()):
        return None
    for (arch, kind), paths in found.items():
        if len(paths) != 1:
            fail("expected exactly one %s .%s in %s, found: %d" % (arch, kind, folder, len(paths)))
    bundles = {}
    for arch in MACOS_PLATFORMS:
        archive = found[(arch, "app.tar.gz")][0]
        problem = macos_archive_problem(archive)
        if problem:
            fail(problem)
        dmg = found[(arch, "dmg")][0]
        bundles[arch] = MacBundles(archive, dmg, sha256_hex(dmg))
    return bundles


def collect_macos(bundles, signed, version, target, verifier):
    """Copies the archives and the .dmg files under release/, verifies each archive copy and adds
    all of them to SHA256SUMS.txt and the archives to latest.json. Same rules as collect_linux():
    the copies must have the hashes that held through signing, and the verifier checks the copy
    that is uploaded against the text latest.json gets. `signed` maps each arch to its Signed.
    Returns the installer's name and the macOS names."""
    manifest, setup_name, base_url = read_release_manifest(target, version)
    copies = []
    names = []
    for arch in MACOS_PLATFORMS:
        archive_name, dmg_name = macos_bundle_names(version, arch)
        copies.append((bundles[arch].archive, target / archive_name, signed[arch].sha256))
        copies.append((bundles[arch].dmg, target / dmg_name, bundles[arch].dmg_sha256))
        names += [archive_name, dmg_name]

    def discard(message):
        for _, copy, _ in copies:
            copy.unlink(missing_ok=True)
        fail(message)

    for source, copy, _ in copies:
        shutil.copy2(source, copy)
    if any(sha256_hex(copy) != expected for _, copy, expected in copies):
        discard("a macOS bundle changed after it was signed or found; nothing was collected")
    text_file = target / VERIFY_SIGNATURE_NAME
    for arch in MACOS_PLATFORMS:
        archive_name, _ = macos_bundle_names(version, arch)
        try:
            text_file.write_text(signed[arch].text, encoding="utf-8")
            problem = update_signature_problem(verifier, target / archive_name, text_file, version)
        finally:
            text_file.unlink(missing_ok=True)
        if problem:
            for item in signed.values():
                item.signature.unlink(missing_ok=True)
            discard(problem)
    write_checksums(target, merged_checksum_names(target, setup_name, names))
    for arch, platform in MACOS_PLATFORMS.items():
        archive_name, _ = macos_bundle_names(version, arch)
        manifest["platforms"][platform] = {
            "signature": signed[arch].text,
            "url": "%s/%s" % (base_url, archive_name),
        }
    write_json(target / "latest.json", manifest)
    return setup_name, names


def set_aur_fields(text, fields, separator, indent=""):
    """`text` with the value of every field replaced. Aborts unless each field stands on exactly
    one line, so a rewritten PKGBUILD never keeps an old version or checksum unnoticed."""
    for name, value in fields.items():
        pattern = re.compile(r"^%s%s%s.*$" % (indent, re.escape(name), re.escape(separator)), re.MULTILINE)
        text, count = pattern.subn(lambda match: indent + name + separator + value, text)
        if count != 1:
            fail("packaging/aur: expected exactly one line for %s, found %d" % (name, count))
    return text


def update_aur(base_version, state=None, folder=None):
    """--aur X.Y.Z: puts the version, the build and the SHA-256 of the released .deb into PKGBUILD
    and .SRCINFO. The hash comes from the record written after the checks, and the file in the
    release folder must still have it: the AUR package vouches for exactly that download."""
    if not BASE_VERSION.match(base_version):
        fail("--aur expects X.Y.Z, e.g. 0.12.224")
    state = release_state_dir() if state is None else Path(state)
    folder = AUR_DIR if folder is None else Path(folder)
    record_path = find_record(base_version, state)
    if record_path is None:
        fail("no record of %s in %s; it is written by --version, --linux and --macos" % (base_version, state))
    record = read_record(record_path)
    version = record["version"]
    parsed = parse_version(version)
    if parsed is None or not parsed[1] or dotted(parsed[0]) != base_version:
        fail("the release record %s does not belong to %s" % (record_path, base_version))
    deb_name = linux_bundle_names(version)["deb"]
    expected = record["files"].get(deb_name)
    if not isinstance(expected, str):
        fail("release %s has no %s; run --linux first" % (display(version), deb_name))
    deb = RELEASE_DIR / display(version) / deb_name
    if not deb.is_file() or sha256_hex(deb) != expected:
        fail("%s is missing or differs from the record %s" % (deb, record_path))
    build = version.split("+", 1)[1]
    url = "%s/%s" % (github_base_url(base_version), deb_name)
    files = {
        "PKGBUILD": ("=", "", {"pkgver": base_version, "_build": build, "pkgrel": "1", "sha256sums": "('%s')" % expected}),
        ".SRCINFO": (" = ", "\t", {"pkgver": base_version, "pkgrel": "1", "source": url, "sha256sums": expected}),
    }
    # Both texts before the first write, so an unexpected file never leaves only one updated.
    texts = {}
    for name, (separator, indent, fields) in files.items():
        try:
            texts[name] = set_aur_fields((folder / name).read_text(encoding="utf-8"), fields, separator, indent)
        except OSError as error:
            fail("%s is not readable: %s" % (folder / name, error))
    for name, text in texts.items():
        with open(folder / name, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
    print("packaging/aur updated to %s: %s, SHA-256 %s" % (display(version), deb_name, expected))
    print("Commit both files, then publish them to the AUR (release-rollout.md, \"AUR\").")


def add_macos(base_version, bundles_dir, key_path, allow_dirty):
    """--macos: adds the signed archives and the .dmg files to the release of `base_version`."""
    problem = unlock_variable_problem(os.environ)
    if problem:
        fail(problem)
    version = current_version()
    parsed = parse_version(version)
    if parsed is None or not parsed[1] or dotted(parsed[0]) != base_version:
        fail(
            "--macos %s needs the release state in the files (tauri.conf.json has %s); run it after "
            "--version %s and before --next" % (base_version, version, base_version)
        )
    target = RELEASE_DIR / display(version)
    read_release_manifest(target, version)
    downloaded = bundles_dir is None
    if downloaded:
        # The CI bundles belong to the commit; local changes would not be in them.
        if not allow_dirty and working_tree_dirty():
            fail("the working tree is not clean. Commit the release state first (or pass --allow-dirty).")
        bundles_dir = target / MACOS_DOWNLOAD_NAME
        download_artifact(git("rev-parse", "HEAD"), bundles_dir, MACOS_ARTIFACT, MACOS_JOB)
    bundles = find_macos_bundles(bundles_dir, version)
    if bundles is None:
        fail(
            "no macOS bundles in %s; the release stays without macOS (publish it with the commands "
            "the previous run printed)" % bundles_dir
        )
    tools = tool_fingerprint()
    verifier = build_verifier()
    password = key_password()
    signed = {
        arch: sign_update(
            key_path,
            item.archive,
            version,
            sha256_hex(item.archive),
            password=password,
            tools=tools,
        )
        for arch, item in bundles.items()
    }
    del password
    setup_name, macos_names = collect_macos(bundles, signed, version, target, verifier)
    record_release(target, version, verifier)
    if downloaded:
        shutil.rmtree(bundles_dir, ignore_errors=True)
    print()
    print(
        "macOS added to %s: %s (updater: %s)."
        % (target, ", ".join(macos_names), ", ".join(MACOS_PLATFORMS.values()))
    )
    print(
        "Signed ad hoc unless CI had an Apple Developer ID: Gatekeeper asks users to allow the app "
        "once (release-rollout.md, \"Adding macOS\")."
    )
    for line in publish_lines(base_version, version, target, setup_name, extra_release_names(target, setup_name)):
        print(line)


def publish_lines(base_version, version, target, setup_name, extra_names):
    """What --linux and --macos print for publishing: the gh commands, or the upload order for a
    self-hosted folder (taken from latest.json, like the download URL)."""
    _, _, base_url = read_release_manifest(target, version)
    files = release_files(target, setup_name, extra_names)
    if base_url != github_base_url(base_version):
        lines = ["First check that nothing changed since the checks of this run:", "  " + verify_line(base_version)]
        lines.append("Upload to %s/ in this order (latest.json last: it announces the update):" % base_url)
        return lines + ["  %d. %s" % (number, path.name) for number, path in enumerate(files, 1)]
    notes_file = target / "release-notes.md"
    lines = ["First check that nothing changed since the checks of this run:", "  " + verify_line(base_version)]
    lines.append("Then publish on GitHub (the push is a no-op when it is done already):")
    lines += [
        "  %s" % quoted(argv)
        for argv in github_release_commands(base_version, version, target, setup_name, notes_file, extra_names)
    ]
    lines.append("Older installations only poll %s; copy latest.json there as well." % LEGACY_UPDATE_URL)
    return lines


def main():
    parser = argparse.ArgumentParser(description="Build a Hangar release (installer + latest.json)")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--version",
        help="version X.Y.Z to release (the highest in the changelog); the build number comes from Git",
    )
    mode.add_argument(
        "--next",
        metavar="X.Y.Z",
        help="after a release: put the upcoming version into the files and add it empty to the changelog",
    )
    mode.add_argument(
        "--linux",
        metavar="X.Y.Z",
        help="after --version and the push: sign and add the Linux bundles of the CI run of HEAD",
    )
    mode.add_argument(
        "--macos",
        metavar="X.Y.Z",
        help="after --version and the push: sign and add the macOS bundles of the CI run of HEAD",
    )
    mode.add_argument(
        "--verify",
        metavar="X.Y.Z",
        help="right before the upload: compare the release folder with the hashes recorded after "
        "the checks and run the signature verifier again",
    )
    mode.add_argument(
        "--aur",
        metavar="X.Y.Z",
        help="after publishing: write the version and the .deb's SHA-256 into packaging/aur",
    )
    parser.add_argument(
        "--macos-bundles",
        metavar="FOLDER",
        type=Path,
        default=None,
        help="with --macos: take the archives and the .dmg files from this folder instead of downloading them",
    )
    parser.add_argument(
        "--linux-bundles",
        metavar="FOLDER",
        type=Path,
        default=None,
        help="with --linux: take the AppImage, the .deb and the .rpm from this folder instead of downloading them",
    )
    parser.add_argument("--no-build", action="store_true", help="only set the version, do not build")
    parser.add_argument("--allow-dirty", action="store_true", help="build even with uncommitted changes")
    parser.add_argument(
        "--notes",
        default=None,
        help="text the app shows for the update (default: the version's changelog entry)",
    )
    parser.add_argument(
        "--base-url",
        default=None,
        help="self-hosted download folder instead of a GitHub release (default: GitHub)",
    )
    args = parser.parse_args()
    # Windows would otherwise search the working folder for programs before PATH, also in every
    # child process (cargo, node, the signer).
    os.environ["NoDefaultCurrentDirectoryInExePath"] = "1"

    if args.next is not None:
        # Needs neither the key nor a build; it only changes files in the repo.
        prepare_next(args.next)
        return
    if args.verify is not None:
        # Needs neither the key nor a build; it only reads the release folder and the record.
        verify_release(args.verify)
        return
    if args.aur is not None:
        # Needs neither the key nor a build; it only changes files in the repo.
        update_aur(args.aur)
        return
    if args.linux_bundles is not None and args.linux is None:
        fail("--linux-bundles works only with --linux")
    if args.macos_bundles is not None and args.macos is None:
        fail("--macos-bundles works only with --macos")

    key_path = Path(os.environ.get("HANGAR_SIGNING_KEY", DEFAULT_KEY))
    if not key_path.is_file():
        fail("updater signing key missing: %s (without it there are no updates)" % key_path)
    if not (args.no_build and args.linux is None and args.macos is None):
        # Before the build, which takes minutes, and before the first prompt for the password.
        check_key_file(key_path)
    if args.linux is not None:
        if args.notes is not None or args.base_url is not None or args.no_build:
            fail("--linux takes the notes and the download folder from latest.json; --notes, --base-url and --no-build do not apply")
        add_linux(args.linux, args.linux_bundles, key_path, args.allow_dirty)
        return
    if args.macos is not None:
        if args.notes is not None or args.base_url is not None or args.no_build:
            fail("--macos takes the notes and the download folder from latest.json; --notes, --base-url and --no-build do not apply")
        add_macos(args.macos, args.macos_bundles, key_path, args.allow_dirty)
        return
    if args.base_url is not None and not args.base_url.startswith("https://"):
        fail("the base URL must start with https://; the updater requires TLS.")
    # Check before changing anything, so a wrong variable never leaves a half-done change.
    try:
        signing = windows_signing_config(os.environ)
    except SigningError as error:
        fail(str(error))

    entries, entry = find_changelog_entry(args.version)
    problem = release_problem(args.version, current_version(), entries, RELEASE_DIR)
    if problem:
        fail(problem)
    if entry is None:
        fail("no changelog entry for %s in %s" % (args.version, CHANGELOG_JSON.relative_to(ROOT)))
    if not args.no_build:
        # Before the build, which takes minutes, not only when signing.
        problem = unlock_variable_problem(os.environ)
        if problem:
            fail(problem)
        if not args.allow_dirty and working_tree_dirty():
            fail("the working tree is not clean. Commit first (or pass --allow-dirty).")
        # Not skipped by --allow-dirty: these files never show up as changes.
        check_build_inputs()

    # Check before setting the version, so a missing entry never leaves a half-done change.
    # The date belongs to the release, not to where the notes come from, so set it with --notes too.
    # The entry exists (release_problem); it needs items even with --notes, otherwise "What's New"
    # shows nothing for the released version.
    notes = args.notes
    if not args.no_build:
        entry_notes = changelog_notes(entry)
        if notes is None:
            notes = entry_notes
        date_changelog(entries, entry)
        print("Notes for latest.json:\n%s" % notes)

    version = "%s+%d" % (args.version, build_number())
    set_version(version)
    print("Version %s (shown as %s) set. Commit after the release." % (version, display(version)))
    if args.no_build:
        return

    if signing is None:
        print(
            "Note: unsigned (neither HANGAR_CERT_THUMBPRINT nor HANGAR_SIGN_COMMAND is set); "
            "Windows SmartScreen warns on the installer's first start."
        )
    else:
        print("Authenticode code signing active (setting from the environment, values are not printed).")

    tools = tool_fingerprint()
    verifier = build_verifier()
    started = time.time()
    build(signing)
    setup = find_setup(started)
    if signing is not None:
        # According to the Tauri repo it signs the program, the uninstaller and the installer; the
        # docs do not say so explicitly for NSIS, so verify here instead of trusting it.
        # Taken around the check: the updater signer must sign exactly the bytes it accepted.
        verified_sha256 = sha256_hex(setup)
        verify_signature(setup)
        if sha256_hex(setup) != verified_sha256:
            fail("%s changed while its Authenticode signature was checked" % setup.name)
        if MAIN_EXE.is_file() and MAIN_EXE.stat().st_mtime >= started:
            verify_signature(MAIN_EXE)
    else:
        verified_sha256 = sha256_hex(setup)
    # After Authenticode, which rewrites the installer: the signature covers the final bytes.
    signed = sign_update(key_path, setup, version, verified_sha256, tools=tools)
    base_url = args.base_url or github_base_url(args.version)
    target, setup_name = collect(setup, signed, version, base_url, notes or "", verifier)
    notes_file = target / "release-notes.md"
    if args.base_url is None:
        notes_file.write_text((notes or "") + "\n", encoding="utf-8")
    # After everything is in the folder: --verify compares it with these hashes before the upload.
    record = record_release(target, version, verifier)
    print()
    print("Done: %s" % target)
    print("Hashes of every file recorded in %s" % record)
    if args.base_url is None:
        print('Commit the release state first ("chore: Version %s"), then check and publish on GitHub:' % display(version))
        print("  %s" % verify_line(args.version))
        for argv in github_release_commands(args.version, version, target, setup_name, notes_file):
            print("  %s" % quoted(argv))
        print("Older installations only poll %s; copy latest.json there as well." % LEGACY_UPDATE_URL)
    else:
        print("First check that nothing changed since the checks of this run:")
        print("  %s" % verify_line(args.version))
        print("Upload to %s/ in this order:" % args.base_url.rstrip("/"))
        print("  1. %s" % setup_name)
        print("  2. Hangar-Setup.exe   (download link of the website)")
        print("  3. %s     (checksums of both installers)" % CHECKSUMS_NAME)
        print("  4. latest.json        (last: announces the update)")
    print()
    for line in without_linux_lines(args.version) + without_macos_lines(args.version):
        print(line)
    print()
    # Rule "the code always carries the upcoming version" (ADR 0002): otherwise the next dev build
    # shows the old number again while "What's New" is already collecting new items.
    print("Then: commit the release state and create the upcoming version with an empty changelog entry:")
    print("  py -3 -I tools/release.py --next %s" % suggest_next(args.version))


if __name__ == "__main__":
    main()
