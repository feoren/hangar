---
title: Overview
type: overview
tags: []
sources: []
created: 2026-11-07
updated: 2026-12-24
---

# Overview

No sources processed yet.

## Open questions
These points were set as assumptions at the start and still need evidence:

> [!question] Unverified
> - Target platforms and minimum versions (Windows 10 1809+ because of ConPTY, macOS 13+, Linux X11/Wayland).
> - portable-pty: resize, exit code and killing the process tree per platform (Job Objects, process groups).
> - Throughput: batching at 8 to 16 ms and backpressure at 10 MB/s of output with xterm.js.
> - macOS: load the login shell environment so that `claude`/`codex` are found on the PATH. Built
>   for macOS and Linux ([[0013-linux-release]], [[0017-macos-release]]); not yet run on a Mac.
> - Path for config and layout (so far only "the platform's usual config path") and keychain integration.

## Model address of a session
A project's `env` beats the start environment in Claude Code; a start with a local or OpenRouter
model says that it decides the route ([[0022-models-and-local-llm-servers]],
[[claude-address-measurement]]). Hermes Agent holds a local model only with its own settings off
and a fixed tool list ([[hermes-session-route-measurement]]). Still open: `CLAUDE_CODE_EXTRA_BODY` can change the model name, and versions before 2.1.212.

## Restoring sessions
Workspace and scrollback live in the local app data folder; agents resume via `resume_args`
([[session-restore]], [[resume]]). Open: the scrollback is stored unencrypted in the user profile;
two sessions of the same agent in the same folder resume the same conversation.

## Release and code signing
Installer and auto update work ([[release-rollout]]). Authenticode code signing against SmartScreen is
prepared in `tools/release.py` (environment variables, verification via `Get-AuthenticodeSignature`), but
there is no certificate yet ([[code-signing-research]]). Open: whether Tauri signs the NSIS `setup.exe`,
and whether SimplySign can be automated.

## .cmd launcher scripts on Windows
npm shims get NoDefaultCurrentDirectoryInExePath; characters that are special to cmd.exe in the path or
arguments are rejected ([[cmd-launcher]]). Open: scripts that pass arguments on via `%~1`.

## Local claims (team service step A)
Hangar watches each running session's worktree and warns when two of the user's sessions change
the same file or lines; git decides, the watcher only triggers rescans ([[team-service-v1]],
[[claims-rescan-measurement]]). Open: cost and watcher limits on macOS and Linux (inotify watch
limit, FSEvents), committed but unmerged branch changes, configurable areas.

## Team relay interop (team service step F)
One run against a self-hosted relay showed the live protocol compatible and its account API
different from the website API the app speaks ([[relay-interop-measurement]],
[[hangar-account-api]]). Open: a run that includes task reservations, and an account API the
self-hosted relay and the app share.
On 2026-11-22 a real Claude Code and a real Codex session of two people ran against
`hangar-server` 0.5.1: each held the other's claimed file, a reservation reached the other
device and Claude Code's context, and Codex gets no context ([[mixed-team-live-measurement]],
[[agent-gate-adapters]]). Open: reservation pauses with live agents, the members list the
self-hosted relay does not serve.

## Shared project notes (ADR 0006)
Phase 1 (solo mode) is built: notes encrypted in `.hangar/notes/` of the main worktree, key ring in
the keychain and in a code slot under the notes recovery code, conflicts resolved by keeping both
versions ([[0006-encrypted-project-notes]], [[notes]]). The `.gitattributes` behaviour is measured
on Windows ([[note-gitattributes-measurement]]). Open: the same measurement on macOS and Linux,
team mode (phase 2), and the external crypto review covering the notes formats.

## A model answers in a note (ADR 0052)
Hangar passes a note of Hangar Note to a local server, OpenRouter or a locked Claude Code and streams the
answer back ([[0052-ai-in-a-note]], [[claude-locked-print-measurement]],
[[claude-broken-stream-measurement]]). Open: whether LM Studio, Strata, Unsloth and Magnitude cut a
long prompt silently, a run on macOS and Linux, OpenRouter accounts that lock a plugin.

## Local dictation
Built on whisper.cpp through whisper-rs with cpal capture ([[local-dictation]]); speed and accuracy
measured on Windows ([[dictation-measurement]]). Open: the live microphone path on all three
platforms, the macOS audio-input entitlement under hardened runtime, Ctrl+Shift+Space with Asian
IMEs, right Ctrl (the default key) on macOS and Linux.
