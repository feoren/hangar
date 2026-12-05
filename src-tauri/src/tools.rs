//! Whether the two programs Hangar leans on outside the agents are installed: git (branch line,
//! changes, history, worktrees, arena, snapshots, claims, GitHub) and Node.js (the agents that
//! npm installs are scripts it runs).
//!
//! One state for the window instead of a check per feature: [`availability`] answers from a
//! cache, so the PATH is not searched on every call. A tool found stays found for the run. A
//! missing one is looked up again only when the window asks for a refresh (it does so when it
//! regains focus). That finds a tool installed into a folder the PATH already names (a
//! portable copy, a version manager's shim folder). A new PATH entry is not seen: Windows hands
//! a process its environment at start and a running process never re-reads the registry, and its
//! children inherit the old PATH, so the texts tell the user to restart Hangar. The search is the
//! one every other call uses ([`crate::resolve`] on the process PATH, which on macOS and Linux
//! already holds the login shell's PATH, `login_path.rs`).

use std::ffi::OsStr;
use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;

/// One program: found on PATH or not. An enum, not a flag, so a state with more cases (found but
/// too old) fits later without changing the window's reading of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolState {
    Available,
    Missing,
}

impl ToolState {
    fn of(found: bool) -> Self {
        if found {
            Self::Available
        } else {
            Self::Missing
        }
    }
}

/// What the window learns (`tool_availability`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Availability {
    pub git: ToolState,
    pub node: ToolState,
}

impl Availability {
    fn complete(self) -> bool {
        self.git == ToolState::Available && self.node == ToolState::Available
    }
}

/// Looks both programs up on `path` (injectable, so a test needs no change to the system).
pub fn probe(path: Option<&OsStr>, pathext: Option<&OsStr>) -> Availability {
    let found = |name: &str| crate::resolve::resolve_program(name, path, pathext).is_some();
    Availability {
        git: ToolState::of(found("git")),
        node: ToolState::of(found("node")),
    }
}

/// Whether Node.js can run a script installed by npm at `program`: `node` on PATH, or the one the
/// npm prefix itself carries next to the shims (the Windows installer of Node.js puts both in one
/// folder).
pub fn node_for(program: &Path, path: Option<&OsStr>, pathext: Option<&OsStr>) -> bool {
    if crate::resolve::resolve_program("node", path, pathext).is_some() {
        return true;
    }
    program.parent().is_some_and(|dir| {
        crate::resolve::resolve_program(&dir.join("node").to_string_lossy(), path, pathext)
            .is_some()
    })
}

/// How much of a program is read to tell what it starts; the `node` line of an npm shim sits
/// within the first few hundred bytes.
const HEAD_BYTES: usize = 1024;

/// Whether the shim `program` starts Node.js, by its first bytes. Only a positive sign counts:
/// a native program (npm's shim of a package that ships an `.exe`, such as `opencode.cmd`), a
/// file that cannot be read and an unknown layout never block a start.
/// - `.cmd` and `.bat` (Windows): npm's shim runs `%dp0%\node.exe` or `node` (`_prog=node`).
/// - Anything else (macOS, Linux): the link is followed and the first line must be a `#!` line
///   naming `node` (`#!/usr/bin/env node`).
pub fn shim_needs_node(program: &Path) -> bool {
    use std::io::Read;
    let real = std::fs::canonicalize(program).unwrap_or_else(|_| program.to_path_buf());
    let mut head = Vec::with_capacity(HEAD_BYTES);
    let read = std::fs::File::open(&real)
        .and_then(|file| file.take(HEAD_BYTES as u64).read_to_end(&mut head));
    read.is_ok() && head_needs_node(program, &head)
}

/// The pure part of [`shim_needs_node`]: `head` are the first bytes of `program`.
pub fn head_needs_node(program: &Path, head: &[u8]) -> bool {
    let text = String::from_utf8_lossy(head);
    let batch = program
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    if batch {
        return text.contains("%dp0%\\node.exe") || text.contains("_prog=node");
    }
    let Some(first) = text.lines().next().and_then(|line| line.strip_prefix("#!")) else {
        return false;
    };
    first
        .split(|c: char| c.is_whitespace() || c == '/' || c == '\\')
        .any(|word| word == "node")
}

static CACHE: Mutex<Option<Availability>> = Mutex::new(None);

/// The remembered answer; looked up now when there is none yet, or when `refresh` is set and
/// something was missing. A complete answer is never looked up again.
pub fn availability(refresh: bool) -> Availability {
    let path = std::env::var_os("PATH");
    let pathext = std::env::var_os("PATHEXT");
    availability_in(&CACHE, refresh, || {
        probe(path.as_deref(), pathext.as_deref())
    })
}

fn availability_in(
    cache: &Mutex<Option<Availability>>,
    refresh: bool,
    lookup: impl FnOnce() -> Availability,
) -> Availability {
    let mut cached = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match *cached {
        Some(known) if known.complete() || !refresh => known,
        _ => *cached.insert(lookup()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;
    use std::cell::Cell;
    use std::ffi::OsString;

    fn exe(name: &str) -> String {
        if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.to_owned()
        }
    }

    fn touch(dir: &Path, name: &str) {
        std::fs::write(dir.join(exe(name)), b"").expect("write the stand-in program");
    }

    fn path_of(dir: &Path) -> OsString {
        std::env::join_paths([dir]).expect("join PATH")
    }

    #[test]
    fn a_path_without_the_programs_reports_both_missing() {
        let empty = TempDir::new("tools-empty");
        let found = probe(Some(&path_of(empty.path())), None);
        assert_eq!(found.git, ToolState::Missing);
        assert_eq!(found.node, ToolState::Missing);
        assert_eq!(probe(None, None).git, ToolState::Missing);
    }

    #[test]
    fn each_program_is_found_on_its_own() {
        let dir = TempDir::new("tools-git-only");
        touch(dir.path(), "git");
        let found = probe(Some(&path_of(dir.path())), None);
        assert_eq!(found.git, ToolState::Available);
        assert_eq!(found.node, ToolState::Missing);
        touch(dir.path(), "node");
        assert!(probe(Some(&path_of(dir.path())), None).complete());
    }

    #[test]
    fn node_next_to_the_npm_shim_counts() {
        let dir = TempDir::new("tools-node-beside");
        let elsewhere = TempDir::new("tools-node-path");
        let shim = dir.path().join(exe("agent"));
        let path = path_of(elsewhere.path());
        assert!(!node_for(&shim, Some(&path), None));
        touch(dir.path(), "node");
        assert!(node_for(&shim, Some(&path), None));
        touch(elsewhere.path(), "node");
        assert!(node_for(&dir.path().join("other"), Some(&path), None));
    }

    /// `%APPDATA%\npm\opencode.cmd` of `@opencode/cli`, as read on Windows (wiki raw page).
    const OPENCODE_SHIM: &str = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe\"   %*\r\n";
    /// The tail of `%APPDATA%\npm\codex.cmd`, a shim that runs a script.
    const NODE_SHIM: &str = "IF EXIST \"%dp0%\\node.exe\" (\r\n  SET \"_prog=%dp0%\\node.exe\"\r\n) ELSE (\r\n  SET \"_prog=node\"\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n";

    #[test]
    fn a_shim_that_starts_a_native_program_needs_no_node() {
        assert!(!head_needs_node(
            Path::new("opencode.cmd"),
            OPENCODE_SHIM.as_bytes()
        ));
        assert!(head_needs_node(
            Path::new("codex.CMD"),
            NODE_SHIM.as_bytes()
        ));
    }

    #[test]
    fn a_unix_script_needs_node_only_with_a_node_shebang() {
        let script = Path::new("agent");
        assert!(head_needs_node(
            script,
            b"#!/usr/bin/env node\nrequire('x')\n"
        ));
        assert!(head_needs_node(script, b"#!/usr/local/bin/node\n"));
        assert!(!head_needs_node(script, b"#!/bin/sh\nexec native\n"));
        assert!(!head_needs_node(script, b"console.log('no shebang')\n"));
        assert!(!head_needs_node(script, b"MZ\x90\x00 binary"));
        assert!(!head_needs_node(script, b"#!/usr/bin/env nodemon\n"));
    }

    #[test]
    fn an_unreadable_program_never_blocks() {
        let dir = TempDir::new("tools-shim-read");
        assert!(!shim_needs_node(&dir.path().join("missing.cmd")));
        let shim = dir.path().join("codex.cmd");
        std::fs::write(&shim, NODE_SHIM).expect("write the shim");
        assert!(shim_needs_node(&shim));
        let native = dir.path().join("opencode.cmd");
        std::fs::write(&native, OPENCODE_SHIM).expect("write the shim");
        assert!(!shim_needs_node(&native));
    }

    #[test]
    fn a_found_tool_is_remembered_and_a_missing_one_is_looked_up_only_on_refresh() {
        let cache = Mutex::new(None);
        let lookups = Cell::new(0);
        let missing = Availability {
            git: ToolState::Missing,
            node: ToolState::Available,
        };
        let all = Availability {
            git: ToolState::Available,
            node: ToolState::Available,
        };
        let answer = |refresh: bool, next: Availability| {
            availability_in(&cache, refresh, || {
                lookups.set(lookups.get() + 1);
                next
            })
        };
        assert_eq!(answer(false, missing), missing);
        // Without a refresh the remembered answer stays, however often it is asked.
        assert_eq!(answer(false, all), missing);
        assert_eq!(lookups.get(), 1);
        // The window regained focus after git was installed.
        assert_eq!(answer(true, all), all);
        assert_eq!(lookups.get(), 2);
        // Complete answers are final.
        assert_eq!(answer(true, missing), all);
        assert_eq!(lookups.get(), 2);
    }
}
