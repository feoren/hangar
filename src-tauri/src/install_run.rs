//! One click installs a missing agent program (ADR 0045).
//!
//! The catalog's `install_windows` and `install_unix` are the vendor's own command lines, shown
//! for copying. This module turns the ones that are safe to run into an argv list; the manager
//! starts it as a visible session, never silently, and the first output line of that session is
//! the exact argv ([`crate::manager`]). Two shapes qualify, everything else stays copy-only
//! (`aider-install` chains two commands, goose downloads a script into the working folder):
//!
//! 1. A plain command without shell syntax (`npm install -g ...`): split at whitespace, started
//!    directly, no shell involved ([`crate::updates::split_command`]). `winget install <Id>` is
//!    pinned to `--id <Id> --exact --source winget`, so a name can only mean that package.
//! 2. The vendors' one-line installers, `curl -fsSL <url> | bash|sh` on macOS and Linux and
//!    `irm <url> | iex` on Windows. A pipe needs an interpreter, so the argv is the interpreter
//!    (by absolute path: `/bin/sh`, Windows PowerShell below `%SystemRoot%`, never a lookup in the
//!    PATH or the working folder) plus one script argument. The script is never the catalog
//!    text: it is rebuilt from a fixed template around the one URL that survived a strict check
//!    (ASCII, https, a short alphabet, no quote, space, backtick or shell character) and
//!    quoted; curl is held to https and TLS 1.2 or newer.
//!
//! Whoever writes the catalog still decides what Hangar offers, exactly as for `update_hint`;
//! the check only keeps a typo from becoming a different command.

use std::ffi::OsStr;

use crate::resolve::resolve_program;
use crate::updates::split_command;

/// Where Windows PowerShell 5.1 sits below the system folder.
const WINDOWS_POWERSHELL: &str = r"System32\WindowsPowerShell\v1.0\powershell.exe";
/// Used only when `SystemRoot` is missing or not an absolute path.
const DEFAULT_SYSTEM_ROOT: &str = r"C:\Windows";

/// The argv that installs from `hint` on this platform, `None` when the hint is neither of the
/// two shapes above. `windows` selects the PowerShell form of the one-line installers.
pub fn install_argv(hint: &str, windows: bool) -> Option<Vec<String>> {
    let system_root = std::env::var("SystemRoot").ok();
    install_argv_in(hint, windows, system_root.as_deref())
}

/// [`install_argv`] with the system folder given, for tests.
fn install_argv_in(hint: &str, windows: bool, system_root: Option<&str>) -> Option<Vec<String>> {
    let hint = hint.trim();
    // A line break would split the line into two commands for a shell; no hint needs one.
    if hint.chars().any(char::is_control) {
        return None;
    }
    if let Ok(argv) = split_command(hint) {
        return pinned_winget(argv);
    }
    if windows {
        let url = windows_url(hint)?;
        let root = system_root
            .filter(|root| drive_path(root))
            .unwrap_or(DEFAULT_SYSTEM_ROOT)
            .trim_end_matches(['\\', '/']);
        Some(
            [
                format!(r"{root}\{WINDOWS_POWERSHELL}"),
                "-NoProfile".to_owned(),
                "-ExecutionPolicy".to_owned(),
                "Bypass".to_owned(),
                "-Command".to_owned(),
                format!("irm '{url}' | iex"),
            ]
            .into(),
        )
    } else {
        let (url, shell) = unix_url(hint)?;
        Some(vec![
            "/bin/sh".to_owned(),
            "-c".to_owned(),
            format!("curl --proto '=https' --tlsv1.2 -fsSL '{url}' | /bin/{shell}"),
        ])
    }
}

/// `C:\dir` or `C:/dir`: a drive path, whatever platform the check runs on.
fn drive_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() > 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
}

/// `winget install <Id>` becomes `winget install --id <Id> --exact --source winget`; any other
/// winget form is not run. Other programs pass unchanged.
fn pinned_winget(argv: Vec<String>) -> Option<Vec<String>> {
    if argv.first().map(String::as_str) != Some("winget") {
        return Some(argv);
    }
    let [_, install, id] = argv.as_slice() else {
        return None;
    };
    let plain = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_');
    (install == "install"
        && id.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric())
        && id.bytes().all(plain))
    .then(|| {
        [
            "winget", "install", "--id", id, "--exact", "--source", "winget",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect()
    })
}

/// Whether the programs the argv needs exist: its own, and for the unix one-liner `curl` on the
/// PATH plus the absolute shell it pipes into (`/bin/bash` is missing on some systems, e.g.
/// NixOS). Without them the start would only fail, so the window offers copying instead.
pub fn tools_found(argv: &[String], path: Option<&OsStr>, pathext: Option<&OsStr>) -> bool {
    let found = |name: &str| resolve_program(name, path, pathext).is_some();
    let Some(program) = argv.first() else {
        return false;
    };
    let absolute_exists = |name: &str| std::path::Path::new(name).is_file();
    let script = argv
        .get(1)
        .filter(|flag| *flag == "-c")
        .and_then(|_| argv.get(2))
        .filter(|script| script.starts_with("curl "));
    let piped_shell_found = script
        .and_then(|script| script.rsplit(" | ").next())
        .is_none_or(absolute_exists);
    let program_found = if program.starts_with('/') {
        absolute_exists(program)
    } else {
        found(program)
    };
    program_found && piped_shell_found && (script.is_none() || found("curl"))
}

/// A URL that may go into a script: https, a host of letters, digits, dots and hyphens, and
/// only characters that no shell reads as syntax.
fn safe_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split('/').next().unwrap_or("");
    !host.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        && url
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~:/?=".contains(&b))
}

/// `curl <flags> <url> | bash|sh`, the flags in any place before the pipe.
fn unix_url(hint: &str) -> Option<(&str, &str)> {
    let tokens: Vec<&str> = hint.split_whitespace().collect();
    let [first, middle @ .., pipe, shell] = tokens.as_slice() else {
        return None;
    };
    if *first != "curl" || *pipe != "|" || !matches!(*shell, "bash" | "sh") {
        return None;
    }
    let is_flag = |token: &str| {
        token.len() > 1
            && token.starts_with('-')
            && token[1..].bytes().all(|b| b.is_ascii_alphabetic())
    };
    let mut urls = middle.iter().filter(|token| !is_flag(token));
    let url = urls.next()?;
    (urls.next().is_none() && safe_url(url)).then_some((*url, *shell))
}

/// The URL of a token, without the single quotes PowerShell allows around it, when it is safe.
fn unquote(token: &str) -> Option<&str> {
    let bare = match token.strip_prefix('\'') {
        Some(rest) => rest.strip_suffix('\'')?,
        None => token,
    };
    safe_url(bare).then_some(bare)
}

/// `irm|iwr [-useb] <url> | iex`, `iex (irm <url>)`, each optionally inside
/// `powershell [-ExecutionPolicy Bypass] -c|-Command "..."`.
fn windows_url(hint: &str) -> Option<&str> {
    let inner = match hint.strip_prefix("powershell ") {
        Some(rest) => {
            let (flags, quoted) = rest.split_once('"')?;
            let script = quoted.strip_suffix('"')?;
            let flags: Vec<String> = flags
                .split_whitespace()
                .map(str::to_ascii_lowercase)
                .collect();
            let known = match flags.as_slice() {
                [command] => command == "-c" || command == "-command",
                [policy, value, command] => {
                    policy == "-executionpolicy"
                        && value == "bypass"
                        && (command == "-c" || command == "-command")
                }
                _ => false,
            };
            if !known {
                return None;
            }
            script
        }
        None => hint,
    };
    let tokens: Vec<&str> = inner.split_whitespace().collect();
    match tokens.as_slice() {
        [fetch, url, "|", "iex"] if matches!(*fetch, "irm" | "iwr") => unquote(url),
        [fetch, "-useb", url, "|", "iex"] if matches!(*fetch, "irm" | "iwr") => unquote(url),
        ["iex", "(irm", url] => unquote(url.strip_suffix(')')?),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(parts: &[&str]) -> Option<Vec<String>> {
        Some(parts.iter().map(|part| (*part).to_owned()).collect())
    }

    /// The unix one-liner as the manager runs it, for a url and the shell the catalog names.
    fn unix(url: &str, shell: &str) -> Option<Vec<String>> {
        argv(&[
            "/bin/sh",
            "-c",
            &format!("curl --proto '=https' --tlsv1.2 -fsSL '{url}' | /bin/{shell}"),
        ])
    }

    fn windows_script(url: &str) -> Option<Vec<String>> {
        argv(&[
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &format!("irm '{url}' | iex"),
        ])
    }

    fn on_unix(hint: &str) -> Option<Vec<String>> {
        install_argv_in(hint, false, None)
    }

    fn on_windows(hint: &str) -> Option<Vec<String>> {
        install_argv_in(hint, true, Some(r"C:\Windows"))
    }

    #[test]
    fn a_plain_command_is_split_without_a_shell() {
        let expected = argv(&["npm", "install", "-g", "@google/gemini-cli"]);
        assert_eq!(on_windows("npm install -g @google/gemini-cli"), expected);
        assert_eq!(on_unix("npm install -g @google/gemini-cli"), expected);
    }

    #[test]
    fn winget_is_pinned_to_one_exact_package_of_its_own_source() {
        let expected = argv(&[
            "winget",
            "install",
            "--id",
            "GitHub.Copilot",
            "--exact",
            "--source",
            "winget",
        ]);
        assert_eq!(on_windows("winget install GitHub.Copilot"), expected);
        for hint in [
            "winget install",
            "winget install a b",
            "winget upgrade GitHub.Copilot",
            "winget install --source msstore GitHub.Copilot",
            "winget install -x",
            "winget install Git/Hub",
            "winget install a@b",
        ] {
            assert_eq!(on_windows(hint), None, "{hint}");
        }
    }

    #[test]
    fn the_unix_one_liner_is_rebuilt_quoted_and_held_to_https() {
        assert_eq!(
            on_unix("curl -fsSL https://claude.ai/install.sh | bash"),
            unix("https://claude.ai/install.sh", "bash")
        );
        // Flags in another place and another set: the same template comes out.
        assert_eq!(
            on_unix("curl https://cursor.com/install -fsS | bash"),
            unix("https://cursor.com/install", "bash")
        );
        assert_eq!(
            on_unix("curl -LsSf https://mistral.ai/vibe/install.sh | bash"),
            unix("https://mistral.ai/vibe/install.sh", "bash")
        );
        assert_eq!(
            on_unix("curl -fsSL https://pi.dev/install.sh | sh"),
            unix("https://pi.dev/install.sh", "sh")
        );
        // A `?` in the url is quoted, so no shell can read it as a wildcard.
        assert_eq!(
            on_unix("curl -fsSL https://example.com/install?channel=stable | sh"),
            unix("https://example.com/install?channel=stable", "sh")
        );
    }

    #[test]
    fn the_windows_one_liners_are_rebuilt_from_their_url() {
        assert_eq!(
            on_windows("irm https://claude.ai/install.ps1 | iex"),
            windows_script("https://claude.ai/install.ps1")
        );
        assert_eq!(
            on_windows("irm 'https://cursor.com/install?win32=true' | iex"),
            windows_script("https://cursor.com/install?win32=true")
        );
        assert_eq!(
            on_windows("iex (irm https://hermes-agent.nousresearch.com/install.ps1)"),
            windows_script("https://hermes-agent.nousresearch.com/install.ps1")
        );
        assert_eq!(
            on_windows("iwr -useb https://openclaw.ai/install.ps1 | iex"),
            windows_script("https://openclaw.ai/install.ps1")
        );
        assert_eq!(
            on_windows(
                "powershell -ExecutionPolicy ByPass -c \"irm https://chatgpt.com/codex/install.ps1 | iex\""
            ),
            windows_script("https://chatgpt.com/codex/install.ps1")
        );
        assert_eq!(
            on_windows("powershell -c \"irm https://pi.dev/install.ps1 | iex\""),
            windows_script("https://pi.dev/install.ps1")
        );
    }

    #[test]
    fn powershell_is_taken_from_the_system_folder_not_the_path() {
        let hint = "irm https://claude.ai/install.ps1 | iex";
        let program = |root: Option<&str>| {
            install_argv_in(hint, true, root).and_then(|argv| argv.into_iter().next())
        };
        let expected = |root: &str| {
            Some(format!(
                r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe"
            ))
        };
        assert_eq!(program(Some(r"D:\Windows")), expected(r"D:\Windows"));
        assert_eq!(program(Some(r"D:\Windows\")), expected(r"D:\Windows"));
        // Missing or not an absolute drive path: the default, never a relative lookup.
        assert_eq!(program(None), expected(r"C:\Windows"));
        assert_eq!(program(Some("Windows")), expected(r"C:\Windows"));
        assert_eq!(program(Some(r"\\server\share")), expected(r"C:\Windows"));
    }

    #[test]
    fn anything_else_stays_copy_only() {
        for hint in [
            "python -m pip install aider-install && aider-install",
            "Invoke-WebRequest -Uri \"https://example.com/a.ps1\" -OutFile \"a.ps1\"; .\\a.ps1",
            "curl -fsSL http://example.com/install.sh | bash",
            "curl -fsSL https://example.com/install.sh | sudo bash",
            "curl -fsSL https://example.com/a.sh https://example.org/b.sh | bash",
            "curl -fsSL https://example.com/a.sh;rm -rf x | bash",
            "curl -fsSL https://exa mple.com/a.sh | bash",
            "curl -fsSL https://example.com/$(id) | bash",
            "curl -fsSL https://example.com/`id` | bash",
            "curl -fsSL https://exämple.com/a.sh | bash",
            "curl -fsSL https://example.com/ä.sh | bash",
            "curl -fsSL https://example.com/a.sh\n| bash",
            "curl -fsSL https://example.com/a.sh\r\n| bash",
            "curl -fsSL https://example.com/a.sh\u{7}| bash",
            "irm https://example.com/a.ps1 | iex; calc",
            "irm 'https://example.com/it''s' | iex",
            "irm https://example.com/a.ps1 | Out-File x",
            "irm https://example.com/a.ps1 | iex | y",
            "irm https://example.com/`a.ps1 | iex",
            "irm https://exämple.com/a.ps1 | iex",
            "irm https://example.com/ä.ps1 | iex",
            "irm https://example.com/a.ps1\n| iex",
            "powershell -File \"irm https://example.com/a.ps1 | iex\"",
            "",
        ] {
            assert_eq!(on_windows(hint), None, "windows: {hint:?}");
            assert_eq!(on_unix(hint), None, "unix: {hint:?}");
        }
    }

    #[test]
    fn a_hint_of_the_other_platform_is_not_run() {
        assert_eq!(on_unix("irm https://claude.ai/install.ps1 | iex"), None);
        assert_eq!(
            on_windows("curl -fsSL https://claude.ai/install.sh | bash"),
            None
        );
    }

    #[test]
    fn urls_need_https_and_a_plain_alphabet() {
        assert!(safe_url("https://claude.ai/install.sh"));
        assert!(safe_url("https://cursor.com/install?win32=true"));
        assert!(!safe_url("http://claude.ai/install.sh"));
        assert!(!safe_url("https://"));
        assert!(!safe_url("https://a b.com/x"));
        assert!(!safe_url("https://a.com/x'y"));
        assert!(!safe_url("https://a.com/x&y"));
        assert!(!safe_url("https://a.com/x`y"));
        assert!(!safe_url("https://a.com/x\ny"));
        assert!(!safe_url("https://a.com/\u{e4}"));
        assert!(!safe_url("https://\u{e4}.com/x"));
        assert!(!safe_url("https://a_b.com/x"));
    }

    #[test]
    fn tools_are_looked_up_on_the_given_path() {
        let nothing = std::env::join_paths::<[&str; 0], &str>([]).unwrap();
        let plain = argv(&["npm", "install", "-g", "x"]).unwrap();
        assert!(!tools_found(&plain, Some(&nothing), None));
        assert!(!tools_found(&[], Some(&nothing), None));
        assert!(!tools_found(&plain, None, None));
    }

    #[test]
    fn the_unix_one_liner_needs_curl_and_an_existing_absolute_shell() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join(".tmp")
            .join("install-run-tools");
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["curl", "curl.exe"] {
            std::fs::write(dir.join(name), b"marker").unwrap();
        }
        let path = std::env::join_paths([std::fs::canonicalize(&dir).unwrap()]).unwrap();
        let pathext = std::ffi::OsString::from(".exe");
        let script = |shell: &str| {
            vec![
                "/bin/sh".to_owned(),
                "-c".to_owned(),
                format!("curl --proto '=https' --tlsv1.2 -fsSL 'https://a.com/i' | {shell}"),
            ]
        };
        let missing = script("/bin/definitely-missing-shell");
        assert!(!tools_found(&missing, Some(&path), Some(&pathext)));
        // The shell exists only on unix hosts; on Windows the whole shape is never built.
        if std::path::Path::new("/bin/sh").is_file() {
            assert!(tools_found(&script("/bin/sh"), Some(&path), Some(&pathext)));
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
