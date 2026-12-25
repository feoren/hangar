# Log

Append-only chronicle. Format: `## [YYYY-MM-DD] <ingest|query|lint|schema> | <title>`

## [2026-11-07] schema | Wiki created
Structure set up following the LLM Wiki pattern (Karpathy): raw/, pages/{sources,components,platforms,agents,concepts,decisions,syntheses}, overview.md, index.md, log.md, CLAUDE.md (schema).

## [2026-11-07] ingest | Foundation and ConPTY measurement
Created ADR pages/decisions/0001-foundation.md. Processed our own measurement raw/2026-11-07-conpty-cursor-query.md as the source pages/sources/conpty-cursor-query-measurement.md. Index updated.

## [2026-11-07] ingest | Tauri updater and NSIS
Read the updater docs and the NSIS template: pages/sources/tauri-updater-and-nsis.md. Created the guide pages/syntheses/release-rollout.md. Index updated.

## [2026-11-07] ingest | Agent CLI research
Filed the research report as raw/2026-11-07-agent-clis-research.md, created the source pages/sources/agent-clis-research.md and pages/agents/catalog.md. Index updated.

## [2026-11-07] ingest | Version scheme
Read the Wikipedia article on version numbers and tauri-bundler (try_add_numeric_build_number). Created ADR pages/decisions/0002-version-scheme.md and the source pages/sources/version-number-wikipedia.md.

## [2026-11-07] query | Agent catalog brought up to date
Aligned pages/agents/catalog.md with the code: detection on every list request, user profiles keep the homepage and install command from the catalog, display "Not installed (n)".

## [2026-11-07] query | ADR 0003 implemented
Set pages/decisions/0003-program-versions.md to accepted and added the implementation, measured values and the risk of the late job assignment. Index updated.

## [2026-11-07] ingest | Resume and restore
Filed our own measurement as raw/2026-11-07-resume-measurement.md (claude, codex, opencode, pi, aider with resume_args in an empty folder). Created the source pages/sources/resume-measurement.md, pages/agents/resume.md and the contract pages/syntheses/session-restore.md; extended pages/agents/catalog.md and the index.

## [2026-11-07] ingest | Notes and program updates
Created ADR pages/decisions/0004-notes-per-working-folder.md (accepted) and the contract pages/syntheses/notes.md. Filed the research raw/2026-11-07-update-sources-research.md and our own measurement raw/2026-11-07-update-sources-measurement.md; created the source pages/sources/update-sources.md, pages/agents/updates.md and the contract pages/syntheses/program-updates.md. Index extended.

## [2026-11-08] ingest | Running program updates
Extended pages/syntheses/program-updates.md with canRun, create_update_session and the execution rules (update_hint only, argv without a shell, shell syntax rejected, version cache cleared after the exit); adjusted pages/agents/updates.md. Index updated.

## [2026-11-08] ingest | Program updates: security rework
pages/syntheses/program-updates.md: the frontend no longer passes a working folder, NoDefaultCurrentDirectoryInExePath for update sessions on Windows, relative program paths rejected, the backend refuses a second concurrent update, and that lock is not a sandbox.

## [2026-11-08] ingest | Code signing for the installer
Filed the research result and our own checks (tauri build --help, config.schema.json and CHANGELOG of @tauri-apps/cli 2.12.4, Get-AuthenticodeSignature) as raw/2026-11-08-code-signing-research.md. Created the source pages/sources/code-signing-research.md; added a signing section (vendors, costs, variables, verification) to pages/syntheses/release-rollout.md; overview.md and index updated.

## [2026-11-08] ingest | .cmd launcher scripts: node in the working folder and BatBadBut
Processed our own measurement raw/2026-11-08-cmd-launcher-measurement.md (Windows 11, ConPTY, portable-pty 0.9.0) as the source pages/sources/cmd-launcher-measurement.md. Created the synthesis pages/syntheses/cmd-launcher.md (criterion .cmd/.bat target, reject instead of escape, inheritance, opting out with an empty env value). Overview and index extended.

## [2026-11-08] query | Rule "the code always carries the upcoming version"
Extended pages/decisions/0002-version-scheme.md with the rule, the sync test (src/versionSync.test.ts), the new checks in tools/release.py (--version equal to the highest changelog version and greater than the last published one) and --next. pages/syntheses/release-rollout.md: added step 5 (create the upcoming version) to the procedure. Index updated.

## [2026-11-08] schema | English wiki, index lines with a colon
Translated the wiki to English: schema, index, log, overview, decisions, components, agents, sources and syntheses; terms follow the root `glossary.md`. Pages and raw sources were renamed to English kebab-case slugs beforehand (for example `0001-grundgeruest.md` to `0001-foundation.md`), with all links adjusted. Index lines now separate name and one-liner with a colon: `- [[name]]: one-liner (sources: n, updated: YYYY-MM-DD)`. Callouts are now `> [!question] Unverified` and `> [!warning] Contradiction`; decisions follow the outline Context, Options, Decision, Consequences, Evidence. Brought up to date along the way: ADR 0004 (folder names `general` and `.trash`).

## [2026-11-08] ingest | Releases on GitHub
pages/syntheses/release-rollout.md: releases are published as GitHub releases (tag vX.Y.Z, draft first, then published with `gh`); the updater polls GitHub first and the own server as a fallback, verified in tauri-plugin-updater 2.14.1 `src/updater.rs` (endpoints in order, first valid manifest wins). Transition step for 0.1.x installations, download button URL and the `origin` remote. Index updated.

## [2026-11-08] schema | Public repository
The repository starts on GitHub with a fresh history. ADR 0002: the build number adds `buildNumberBase` (84, the commit count before the start) from `package.json`, so build numbers keep growing. Pages that referred to local working instructions now refer to `CONTRIBUTING.md` or describe the point directly.

## [2026-11-08] ingest | WSL distribution list and keyring
Processed our own measurement raw/2026-11-08-wsl-list-measurement.md (Windows 11, WSL 2.7.14.0, keyring 4.2.0) as the source pages/sources/wsl-list-measurement.md. Created the component page pages/components/keyring.md. pages/syntheses/agent-workflow-features.md: backend contracts for profiles in Settings, secrets, export, WSL and tray, and the hardened git, worktree and notification rules. Index updated.

## [2026-11-08] ingest | keyring store internals
Read the sources of windows-native-keyring-store 1.1.0, zbus-secret-service-keyring-store 1.0.1 and keyring-core 1.0.1: target names ignore case, `persistence` modifier (Local) applies on write, `get_attributes` tells "stored" without exposing the value (macOS: default implementation reads the value). Measured Local persistence with the ignored keychain test. Updated pages/components/keyring.md and pages/syntheses/agent-workflow-features.md.

## [2026-11-08] query | Session reordering and snap layouts as built
pages/syntheses/agent-workflow-features.md: "As built" notes for items 21 (reorder sessions by pointer drag and Alt+arrow) and 22 (snap layouts, picker, migration of `splitMode`), including why pointer events replace HTML5 drag and drop next to Tauri's file drop (marked unverified). Item 3 points to the replacement.

## [2026-11-08] ingest | Conversation ids and the sub-agent view
Processed our own measurement raw/2026-11-08-resume-id-measurement.md (Windows 11, Claude Code 2.1.319, without a terminal and in ConPTY) and the follow-up check raw/2026-11-08-session-id-in-use-check.md (strings of the 2.1.319 executable) as the source pages/sources/resume-id-measurement.md. pages/agents/resume.md: `session_id_args` and `resume_id_args`, why the fallback reuses the id, why a restart starts a new conversation. pages/syntheses/session-restore.md: `cliSessionId` in the workspace, `create_session` and the `resumeFallback` event (`cliSessionId`, `subAgents`). pages/syntheses/agent-workflow-features.md: item 23 as built (backend contract of `watch_sub_agents` and `unwatch_sub_agents`, polling instead of `notify`, path rules). Index updated.

## [2026-11-08] query | Sub-agent excerpt redaction and conversation id rules
Sub-agent excerpts and descriptions pass a best-effort redaction filter (`src-tauri/src/subagents/redact.rs`)
and can be switched off; locating a transcript backs off from 2 s to 30 s; `cliSessionId` must be unique in
the workspace and a live duplicate starts fresh; profiles that pick a conversation in their own args do not
inherit the id options. Pages changed: [[agent-workflow-features]], [[resume]], [[session-restore]].

## [2026-11-08] query | Acceptance review of one-click updates and the notes backend
Update plans run only a uv installed for the user's own use (standalone installer folders, cargo, or
the package `uv` of winget, Scoop, Homebrew, pipx); a uv bundled in another application's folder
yields `tool-missing` with copy text. The update outcome claims no cause after a successful update
without versions to compare. Trash records that name anything but a plain `.md` file in `.trash/`
are ignored. Pages changed: [[program-updates]], [[notes]], index.

## [2026-11-08] query | Starting a session and one-click updates as built
pages/syntheses/notes-and-start-usability.md: "As built" for findings S1 to S9 (one start target from
the active session's project, folder menu with running projects, favorites and recent folders and a
star per row, worktree decided per start, target shown in sidebar, rail, empty state, Ctrl+Shift+T
hint and quick access) and for one-click program updates (plan, reason and outcome texts, admin
note, second copies, `expectedPlan`, inline question while the program runs). Glossary: start
target, running projects, update plan, second copy, update outcome.

## [2026-11-09] query | Acceptance review of clearer attention states and the chime
Measured in headless Edge: an AudioContext created before the first click or key press in the page
stays suspended, and its pending `resume()` settles only when a later one succeeds, so the queued
chime sounds late, together with the next one. `chimeAudio.ts` therefore plays nothing before
`navigator.userActivation.hasBeenActive` and drops a chime whose resume takes longer than 500 ms.
Contrast at the peak of the breathing tint (default and custom colors, both themes): row text at
least 4.5 : 1, muted text at least 3 : 1; the light theme's "failed" chip text is darkened to
reach 5.5 : 1. Pages changed: [[agent-workflow-features]].

## [2026-11-09] query | Notes redesign and right panel as built
Recorded the 0.3.0 notes rework (quick note, list with scope chips and search, checklists, send
to terminal and terminal selection to note, one right panel with Notes and Changes tabs, overlay
below 900 px, More menu with trash, detached window over localStorage and `notes-command`), the
waiting edge hint in the sidebar and the 3 : 1 edge colors of `attentionEdges`. Pages changed:
[[notes-and-start-usability]], [[notes]].

## [2026-11-09] ingest | Notes window hardening
Recorded the send warning for app text without bracketed paste (`src/appPaste.ts`), the marked
invisible characters in the editor, the `onCloseRequested` close of the notes window (the API
awaits the handler, then calls `destroy()`) and `set_notes_on_top` as a notes window command.
Pages changed: [[notes]].

## [2026-11-09] query | Team service version 1
Filed the desk research on the open questions of ADR 0005: pre-edit hooks per agent CLI, change
observation with git as the oracle and two-stage conflict detection, team key epochs instead of
MLS, a single Rust server with WebSocket and SQLite, and the build plan in steps A to G.
Pages changed: [[team-service-v1]], [[0005-team-collaboration]].

## [2026-11-09] ingest | Claims rescan measurement and step A as built
Measured `git status --porcelain=v2` and `git diff -U0` through `Git::run` on 382 and 50 000
files (about 150 ms per rescan, 1.3 s with stale stat data) and read notify 8.2.2's Windows
completion routine (silent unwatch after an overflow). Built local claims (step A): watcher per
worktree as a trigger, coalesced git rescans, overlap levels, sidebar marker, warning block in
the Changes tab, one-time notice. Pages changed: [[claims-rescan-measurement]],
[[team-service-v1]], [[overview]].

## [2026-11-09] ingest | Step A hardening after review
Refused work trees moved by `core.worktree` (shares, whole drives) before resolving or watching,
stopped following symlinks in the watcher, dropped events from ignored top-level folders, added
a scan budget across worktrees, cached folder keys, capped overlaps per session, gave a released
worktree back when its removal fails, and showed the overlap in the collapsed rail. Read notify
8.2.2's inotify source for the ENOSPC path. Pages changed: [[team-service-v1]].

## [2026-11-09] ingest | Claude Code http hooks and step B as built
Measured Claude Code 2.1.319 http hooks given through `--settings` (request shape, deny reason
reaches the model, timeout and unreachable endpoint fail open, no http hooks on SessionStart,
UserPromptSubmit context) and filed excerpts of the hooks reference. Built the agent gate (step
B): catalog capability flags, local hook endpoint with per-session tokens, pending decisions
answered in the window, facts as prompt context. Pages changed: [[claude-http-hook-measurement]],
[[team-service-v1]].

## [2026-11-09] ingest | Claude Code --settings file and step B hardening
Measured `claude -p --settings <file>` with Claude Code 2.1.319 (file path with spaces works,
`Host` is `127.0.0.1:<port>`, "ask" in print mode does not write the file). Hardened step B after
the security and acceptance reviews: total time limits per request and separate slots for
unknown clients, 403 for browser requests and other hosts, no file system access for UNC and
device paths, names as JSON literals in reasons and facts, a per-session decision limit with
"ask" when full, a settings file for `claude.cmd`, a gate status per session, and a restore that
waits for the first gate setting. Pages changed: [[claude-settings-file-measurement]],
[[team-service-v1]].

## [2026-11-09] ingest | Step B: profiles with their own --settings
A profile or resume that already passes `--settings` now starts without the gate (status
`profileSettings`), since merging two `--settings` is not measured. Pages changed:
[[team-service-v1]].

## [2026-11-09] ingest | Step C protocol crate
Built the protocol crate `crates/hangar-team-protocol` (step C): wire types with strict decoding,
keyed hashes with independent test vectors, reservation and overlap state machines, event log
sequencing. Filed its design as a concept page. Pages changed: [[team-protocol]],
[[team-service-v1]].

## [2026-11-09] ingest | Step C rework after reviews
Reworked the protocol crate after the acceptance and security reviews: time events apart from the
outcome, release request timeout, withdrawal and cooldown, force release, connection counted
presence, device removal, rekey grace with old hashes in `task.reserve`, `staleEpoch`, HKDF key
separation, NFC and format character checks, area-only path hashes, claim detail delivery,
stricter decoding and op retry keys. Added a threat model. Pages changed: [[team-protocol]],
[[team-service-v1]].

## [2026-11-09] ingest | Step C protocol additions for the relay
Extended the protocol crate with the relay's wishes, keeping protocol version 1: end-to-end
groundwork without cryptography (device keys, membership log with a SHA-256 hash chain and test
vectors, key rotation, wrapping and fetching), `member.role_changed`, presence `offline`, and
documented answer, deduplication, `notify` and frame size rules. Pages changed: [[team-protocol]],
[[team-service-v1]].

## [2026-11-09] ingest | Step F part 1: account sign-in and projects
Built the app side of the Hangar account: device flow sign-in with polling rules, the refresh
token in the OS keychain, single-flight refresh with rotation, problem documents, origin checks
for opened pages, Settings section Account and the sidebar's Team group. Filed the API and the
client's behavior. Pages changed: [[hangar-account-api]] (new), [[team-service-v1]].

## [2026-11-09] ingest | Step F part 1 rework after reviews
Filed the website's revoke endpoint (RFC 7009), the 30 s refresh grace and the new seat counting.
The client now holds a cross-process lock and rereads the keychain before a refresh, retries a
lost refresh answer once, keeps a separate keychain entry in debug builds, revokes on sign-out,
lists other servers' stored sign-ins, bypasses proxies for loopback servers, sends normalized
pages to the window and checks relay addresses. Pages changed: [[hangar-account-api]].

## [2026-11-09] ingest | Step F part 1 follow-ups: per-build sign-in lists and lock coverage
`account.json` keeps the list of stored sign-ins per keychain service and is reread under the
process lock before each write. Storing a confirmed sign-in and ending the session after a second
401 now hold the process lock as well. The `signedOutLocally` notice no longer claims the server
was unreachable. Pages changed: [[hangar-account-api]].

## [2026-11-09] ingest | Team crypto (step E)
Built the pure crate `crates/hangar-team-crypto`: device keys and safety numbers, a signed
membership log bound to team and position, epoch commitments with HPKE wrapping, history links,
sealed and signed records and the recovery code, with RFC anchored tests and an independent
Python reference for the vectors. Needs an external cryptographic review. Pages changed:
[[team-crypto]] (new), [[team-service-v1]].

## [2026-11-09] ingest | Team crypto and protocol hardened after the security review
The relay now validates every membership log entry with the crypto crate's verifier and takes a
rotation only as one `key.rotate` with its signed entry. Devices carry a proof of possession and
need the endorsement of one of their member's devices; recovery devices only restore their
member; members manage their own devices. Epoch keys bind the rotate entry's log hash, records
carry the sender's log head and a counter, X25519 keys are validated, a key history verifies
records of removed devices, and the relay keeps up to four wrapped keys per device and epoch.
Twenty questions for the external review are filed. Pages changed: [[team-crypto]],
[[team-protocol]], [[team-service-v1]].

## [2026-11-09] ingest | Team crypto and protocol, second hardening round
The relay now caps an issuer's rights at the role of its verified ticket (entry 1 only with an
owner's ticket), takes a device removal only as `device.remove` with its signed log entry, and
checks `key.wrap` against the verified log in the crypto crate's new `relay` module (one package
per sender, target and epoch). A member has at most 16 devices and a team at most 512. The relay
requires that a device's keys in the log are the keys that device registered itself, replay
marks are kept per holder and signing key, and the state shows a re-admitted member. Pages
changed: [[team-crypto]], [[team-protocol]], [[team-service-v1]].

## [2026-11-09] ingest | Team service step F part 2a as built (team connection)
Hangar connects a shared project to the team relay: device identity, epoch secrets and the
verified log head in the keychain, the event log cursor and replay marks in a state file, a
WebSocket with ticket renewal, the relay's close codes and jittered backoff, team creation, the
first epoch, confirmation of new devices and members by safety number, key wrapping and rotation
after a removal, and a "history does not match" state for a forked or rewritten log. Tested
against an in-test relay built from both crates. Pages changed: [[team-service-v1]].

## [2026-11-09] ingest | Team connection hardened after security and acceptance review
Relay events no longer wipe keys on their own: removals need the verified log or the website;
4404 asks the website first; every wipe turns sharing off. Team state and `team.json` are kept per
keychain service; a lock file keeps a team to one window; a sign-out stops the teams at once and a sign-in restarts them; a server change stops the old server's workers; the backoff resets only after a
settled connection; the reader queue is bounded; the send counter has a clock floor; unreadable
device entries and state files stop instead of starting over. The confirmation panel shows one
request at a time with an arming delay, an inline question before rejecting and a re-admission
warning. Pages changed: [[team-service-v1]], [[team-crypto]].

## [2026-11-09] ingest | Team service step F part 2b as built (see your team)
Teammates' presence and claims: repositories are linked to a shared project in the Team view;
presence and claim details travel sealed and are opened against the verified log; the relay's
"same file" is refined to overlapping lines locally; teammate overlaps show in the sidebar marker,
the Changes tab and a one-time notice; the agent gate pauses on a teammate's file and the context
names teammates' files. Review items of part 2a: the device identity is bound to its account, an
unreadable `team.json` is an error, a new worker waits for the old one's turn. Reservations are
not built yet. Pages changed: [[team-service-v1]].

## [2026-11-09] ingest | Team service step F part 2b: review fixes
A fork is reported only for a record whose signature verifies (crypto crate, check order);
high-water marks for teammates' status and claim details survive offline, reconnects and
restarts; only records of the current epoch or newer open; peers and overlaps are bounded and
desktop notices about teammates throttled; repositories are linked per clone folder (root-only
links share nothing until a folder is ticked again); the e-mail address no longer leaves the
device; names carry the short member id; git ignores replace refs. Pages changed:
[[team-service-v1]], [[team-crypto]].

## [2026-11-09] ingest | Team service step F part 2b: security follow-up
A signed fork in a teammate's live record now sets only that device aside (named in the Team
view) until the verified log moves on; the team stops only when this device's own log
contradicts its verified head. Presence marks are kept per device (not per signing key) and
for removed devices; overlaps count only for sessions the teammate's newest signed status lists;
a status-less presence keeps the sessions; marks are written at most every 5 s; the root commit
cache is checked per scan; teammate paths in the agent's context use this device's spelling;
old root-only links can be removed. Pages changed: [[team-service-v1]], [[team-crypto]].

## [2026-11-09] ingest | Team service step F part 2b: last security review
Every divergent teammate record now fetches the log again, and divergence reported by devices of
two distinct members stops the team, since the fork is then this device's; devices of one member
never do, as which devices are heard is the relay's word. Fork detection from live records is
documented as best effort. `open_verified` reports a fork only after the epoch start check and decryption, so an
old key of a re-admitted device id cannot get the honest device set aside. Live marks compare by
key period, then counter, and go along with every state file write. The teammate path lookup
for the agent's context is bounded to 50 ms (checked before every file system call), follows no
reparse point, skips worktrees below one and non-fixed drives, and runs outside the gate's lock. Pages changed: [[team-service-v1]], [[team-crypto]].

## [2026-11-09] ingest | Relay interop run and task reservations
Filed the interop run against a self-hosted relay (live protocol compatible; its account API
differs from the website API, reported to the relay's maintainers) and recorded the mismatch in
the account API page. Task reservations as built: sealed notes, first wins with a waiting
attempt, release requests with the holder's card, expiry warnings, reservations in the gate and
the agent's context, trust rows for the reservation events. Pages changed:
[[relay-interop-measurement]], [[hangar-account-api]], [[team-service-v1]], [[team-crypto]],
[[overview]].

## [2026-11-09] ingest | Task reservations: review fixes
A blocked attempt pauses its own linked session; only shared sessions can be linked; the note
record id is fixed in the crypto crate (`task_record_id`); a conflict with an unlisted holder
waits for the next log fetch. Note marks are stored and survive the end of a hold, resyncs and
restarts; notes must hash to their task and carry a plain name; the holder's card needs a signed
request and answers it once; notices need a matching hold or request; `prev` names only old
holds; unknown holders fetch the log at most every 5 s. Accepted risks recorded. Pages changed:
[[team-service-v1]], [[team-crypto]].

## [2026-11-09] ingest | Task reservations: last low findings
Note marks of running holds and signed requests are never dropped to stay within bounds; a
blocked attempt pauses its session only while the blocking hold is known; a repeated release
request keeps its answer and a replaced one makes the old note stale; holds missing from a
resync's snapshot (checked only once the snapshot is complete) and holds whose note never
opened leave a mark when they end (new `record::sealed_header` in the crypto crate; such a mark
needs a key period of the sender, counts at most 10 minutes ahead of the clock and never drops
another mark or raises the floor); conflicts with unknown holders fetch the log at
most every 5 s. Pages changed: [[team-service-v1]], [[team-crypto]].

## [2026-11-10] query | README screenshots as a release step
The README screenshots are now a tracked tool, `tools/readme-shots/` (`pnpm readme:shots`): the
real frontend with a mocked backend and a fictional scene, rendered in headless Edge, Chrome or
Chromium over the DevTools protocol, written losslessly re-encoded to `docs/images/`. The version
in the header comes from `src-tauri/tauri.conf.json`, so a run after `tools/release.py` shows the
released `X.Y.Z-Build`. Added as step 3 of the release steps. Pages changed: [[release-rollout]].

## [2026-11-10] query | Release checksums
`tools/release.py` now writes `SHA256SUMS.txt` next to the installers in `release/<version>/`:
the SHA-256 of `Hangar_X.Y.Z-Build_x64-setup.exe` and `Hangar-Setup.exe` in `sha256sum` format
with LF line endings. It is attached to the GitHub release before `latest.json`, which stays last,
and appears in the printed upload order for `--base-url`. Pages changed: [[release-rollout]].

## [2026-11-10] query | Pasting screenshots
Screenshots paste as a saved PNG's path; why `arboard` is read directly and where the files live.
Pages changed: [[agent-workflow-features]].

## [2026-11-10] query | Bounded clipboard image decoding
arboard decodes the Windows clipboard's PNG without allocation limits, so screenshots are now read
through `clipboard-win` with the size checked in the header first; files are owner only on Unix
and one paste runs at a time. Pages changed: [[agent-workflow-features]].

## [2026-11-10] query | ADR 0006: encrypted project notes
Proposed design for notes shared through the repository: `.hangar/notes/` with `vault.json`, one
`<note id>.note` per note (XChaCha20-Poly1305, per-file HKDF key, vault, note id and key id as
associated data, padded plaintext, nothing sensitive outside), a notes key ring sealed as a signed
team record `notes-keys` and re-sealed on every rotation (new key after removals), a solo mode
with a notes recovery code, main worktree rule, lossless automatic conflict resolution, threat
model, non-goals, three phases and open questions for the owner. No code changed. Pages changed:
[[0006-encrypted-project-notes]] (new), [[0004-notes-per-working-folder]].

## [2026-11-10] query | ADR 0006 accepted
The owner chose `.hangar/notes/` and a mandatory notes recovery code in solo mode; the remaining
open questions follow the proposal (owners and admins turn shared notes on, new members read
earlier notes, no automatic commits). Status set to accepted. Pages changed:
[[0006-encrypted-project-notes]].

## [2026-11-10] update | State looks per session state
Working, done, asks and pause each get their own color, pulse strength and pulse duration; the
custom "working" chip label keeps 4.5 : 1. Pages changed: [[agent-workflow-features]].

## [2026-11-10] ingest | Git with `* -text -diff -merge` for note files
Measured on Windows (git 2.56.0.windows.4, `core.autocrlf` true, false and input): note bytes
stay unconverted, `git diff` treats them as binary, a conflict leaves `UU` (modify/delete `UD`,
add/add `AA`) with stages readable through `git cat-file blob :N:<path>` and no conflict markers;
a rebase swaps stages 2 and 3. The app's conflict test confirms the resolution end to end. macOS
and Linux remain unmeasured. Pages changed: [[note-gitattributes-measurement]] (new),
[[0006-encrypted-project-notes]].

## [2026-11-10] query | Shared project notes, phase 1
Phase 1 of ADR 0006 as built: crypto module `notes` with test vectors, `project_notes.rs` (solo
mode, keychain service `hangar-notes`, code slot, main worktree rule, local trash, automatic
conflict resolution), commands `shared_notes_*` and `move_note`, the Shared and "Only on this
computer" groups and the setup dialog. Pages changed: [[notes]], [[0006-encrypted-project-notes]].

## [2026-11-10] query | Shared notes, security rework
After the security review: `vault.json` conflicts resolve only between two readable vaults whose
key rings this computer holds; stages are read as the XY code promises and `DD` is cleared; the
keychain entry is never overwritten when unreadable or newer; links and junctions for
`.hangar/notes` are refused; the main worktree must share the git common directory; the recovery
code is never saved inside a Git work tree, copies as a secret and leaves the clipboard after a
minute; a prepared setup expires after 15 minutes or when its dialog closes; scans have a byte
budget and remember unreadable files. The key ring size limit of the Windows credential store is
filed as a phase 2 blocker. Pages changed: [[0006-encrypted-project-notes]], [[notes]].

## [2026-11-11] query | Shared notes, last review items
The recovery code is also refused in any folder with a `.git` entry on the way up, even when git
reports no repository (`safe.directory`); the note metadata cache is keyed by file stamp, vault
id and the ring's key ids; search shares the scan's byte budget. Pages changed:
[[0006-encrypted-project-notes]].

## [2026-11-11] query | Sub-agent view shows one sub-agent's activity
The sub-agent view now shows one sub-agent at a time beside the terminal, as a console-like log
streamed incrementally by the watch (`focus_sub_agent`, log events with task, text, tool calls
and short results, all masked); finished sub-agents can be removed from the tree. Pages changed:
[[agent-workflow-features]].

## [2026-11-11] query | Sub-agent view security rework
The mask now strips terminal sequences before it masks, covers command line secrets (flags,
`sshpass -p`, `mysql -pX`, `curl -u`), more names, `Authorization` schemes, SecureString and
more token prefixes; transcripts open without following links; focus switches collapse and
are debounced. Pages changed: [[agent-workflow-features]].

## [2026-11-11] query | Sub-agent mask: linear runtime and more forms
A skipped loose value is passed over as a whole, so `key:` repeated no longer takes
quadratic time; glued `docker login -pX` and `curl -uX`, raw `Authorization:` keys, Unicode
spaces, escaped quotes and shell quoting are covered; FIFOs open without blocking. Known limits
(lookalike names, intermediate links, hard links) are documented. Pages changed:
[[agent-workflow-features]].

## [2026-11-11] query | One Hangar per user session
Read tauri-plugin-single-instance 2.5.5 (Windows, Linux, macOS implementations), the restart and
`cleanup_before_exit` order of tauri 2.12.5 and the Windows install path of tauri-plugin-updater
2.14.1 from the Cargo registry. Release builds register the plugin first; debug builds are exempt.
Measured the plugin's own lock tests on Windows 11 (3 passed). Pages changed: [[single-instance]] (new),
[[single-instance-lock-measurement]] (new).

## [2026-11-11] query | README screenshots per scene
`tools/readme-shots/` now renders five scenes in dark and light (overview, sub-agent log, Team
window, notes with shared and local groups, Settings appearance) with stable file names, a fixed
clock, UTC and animations frozen on a fixed frame; `--scene` picks some. Edge may relaunch itself
with exit code 0 and keep running, so the driver waits for the DevTools port instead of failing
and always sends `Browser.close`. Pages changed: [[release-rollout]].

## [2026-11-11] ingest | Sub-agent activity, tokens and tool results
Measured with Claude Code 2.1.322 on about 160 sub-agent transcripts (key names and numbers only):
the token count Claude Code shows is the context size of the newest assistant response's `usage`,
the tool use count is the number of `tool_use` blocks, each tool result's record carries a structured
`toolUseResult` (line counts, patches, file counts), and the live activity line is stored nowhere.
Pages changed: [[subagent-activity-measurement]] (new), [[subagent-transcripts]].

## [2026-11-11] ingest | Context use and window size of a session
Measured with Claude Code 2.1.322 on the 40 newest main transcripts (key names and numbers only):
the context use is in the newest `assistant` record's `usage`, the window size is stored nowhere
Hangar can read, and contexts above 600K show that Opus 5.5 and Sonnet 5 have 1M without a beta.
Hangar maps model ids to windows after the docs' model table. Codex rollouts cannot be linked to a
session yet. Pages changed: [[context-window-measurement]] (new).

## [2026-11-12] ingest | Program update checks every 30 minutes
GitHub REST docs (best practices, rate limits) and a measurement: an unauthenticated `304` still
counts against the 60 requests per hour, PyPI answers `304` too, npm `/latest` sends no `ETag`.
Hangar now checks every 30 min and on returning to the window after that long, keeps results for
25 min and failures for 15 min, re-reads the installed versions on each periodic check, sends
stored entity tags and pauses a source on `403`/`429` rate limits. Pages changed:
[[program-updates]], [[github-conditional-requests]] (new).

## [2026-11-12] ingest | App execution aliases of Store apps
libuv's AppExecLink reader and a measurement with the Store PowerShell 7.7.0: the alias is an
empty reparse-point file that starts fine but cannot be opened; the third string of its reparse
data names the package executable. Hangar now reads icons and file stamps from that executable.
Pages changed: [[app-execution-alias]] (new).

## [2026-11-12] query | Update plan for Store apps
A program found as an execution alias, or below `Program Files\WindowsApps`, is now a Store
install: no winget command and no administrator rights, reason `store-managed` ("The Microsoft
Store keeps this program up to date."). Checked before the Program Files rule that used to call
the package folder a machine-wide setup. Pages changed: [[program-updates]].

## [2026-11-12] query | Version queries in their own folder
Security review: the version query ran in the temporary folder without
`NoDefaultCurrentDirectoryInExePath`, so an npm launcher could start a `node.cmd` planted there.
Sessions and version queries now share one environment rule (`src-tauri/src/child_env.rs`) and the
queries run in `version-probe` in the app data folder. Pages changed: [[0003-program-versions]],
[[cmd-launcher]].

## [2026-11-12] query | Stricter execution alias targets
Security review: alias targets were only checked for an `X:\` prefix. They now need plain
components (no `.`, `..` or device names, after Microsoft's naming rules), a fixed local drive,
and for a Store install a `WindowsApps` folder. Pages changed: [[app-execution-alias]].

## [2026-11-12] query | What an update check sends
Security review: the stored entity tag goes back to the source as `If-None-Match`, so "nothing
that identifies the user" no longer held. The contract now names the tag and why a server could
recognize a client by it. Pages changed: [[program-updates]].

## [2026-11-12] ingest | Bundled agent icons
Simple Icons 16.37.0 data, disclaimer and license, the Primer Octicons license, three brand
guideline pages, vendor site colors and an icon count of the agent executables on Windows. Every
catalog agent now has a bundled tile: 10 marks from Simple Icons, 12 monograms drawn for Hangar;
"Automatic" prefers it over the exe icon. Pages changed: [[agent-icons]] (new), [[catalog]].

## [2026-11-12] query | File viewer window contract
Backend for a read-only file viewer: `open_file_viewer` (main window only) opens a window
`file-viewer-<n>` bound to one file of a session's folder with the file tree's path rules;
`file_viewer_content` reads exactly that file for the calling window. Pages changed:
[[file-viewer]] (new).

## [2026-11-12] query | File viewer window frontend
Frontend of the file viewer: opening from the Files tab, the lazily loaded read-only CodeMirror
view, seven viewer themes with dark and light palettes, settings sync through the `storage` event
and the "working" color along the path to changed files. Pages changed: [[file-viewer]].

## [2026-11-12] query | Commit history contract
Backend for showing committed changes in the Changes tab: `git_log` (a page of commits from HEAD,
newest first, each marked pushed when the upstream has it) and `git_commit_diff` (one commit's
changes against its first parent or the empty tree, in the shape of `git_diff` plus the header).
Pages changed: [[commit-history]] (new).

## [2026-11-12] ingest | Terminal font coverage measurement
Measured box drawing, block element, braille and symbol coverage of candidate monospace fonts:
Fontsource subsets of Google-hosted fonts lack U+2500..U+259F, the upstream Source Code Pro, IBM
Plex Mono and Victor Mono files cover them, so those three are bundled from upstream. Recorded the
0.6.0 terminal look (14 schemes with contrast floors, renamed keys, more system fonts). Pages
changed: [[terminal-font-coverage-measurement]] (new), [[agent-workflow-features]].

## [2026-11-12] query | Detachable side panel
Decided and built the detachable right panel: one backend-created `panel` window replaces the
notes-only window and shows Notes, Changes and Files. The main window pushes a validated context
(`panel-context`) and commands with `emitTo`; the panel answers through `panel_to_main`
(`sendToTerminal`, `notesChanged`, `showMain`, `showSession`, `ready`) and may open file viewers.
Size and place are remembered and checked against the monitors. Pages changed:
[[0007-detachable-side-panel]] (new), [[notes]], [[file-viewer]], [[single-instance]].

## [2026-11-12] decision | Private and team sessions
The owner replaced the per-program worktree button with a switch "Private | Team". A team session
has its own worktree, the agent gate and is shared with the team; a private one has none of it.
Team capability comes from the catalog only (`hook_format` next to the capabilities), presence
and claims stay agent-independent. Pages changed: [[0008-private-and-team-sessions]] (new),
[[team-service-v1]], [[agent-workflow-features]].

## [2026-11-12] decision | Private and team sessions, review fixes
A worktree shared by a private and a team session is not shared with the team; Team is refused
for programs without a hook format and profiles with a fixed folder; old worktree sessions of
such programs restore private; sessions without a worktree lose the gate after the upgrade.
Pages changed: [[0008-private-and-team-sessions]], [[team-service-v1]].

## [2026-11-12] ingest | Per-session edit gates for Codex, Gemini, Copilot and Qwen Code
Desk research (no hook run against a live model; local `codex --version`, `--help`, `features list`
only) on pre-edit blocking, context injection and per-session installation. Findings: Qwen Code and
Gemini CLI take a settings file through an env var (`QWEN_CODE_SYSTEM_SETTINGS_PATH`,
`GEMINI_CLI_SYSTEM_SETTINGS_PATH`) and concatenate hooks with the user hooks; Copilot CLI takes
`--plugin-dir` and cannot use a loopback http hook for `preToolUse`; Codex takes `-c` hooks but needs
`--dangerously-bypass-hook-trust`, passes the whole patch text, and reads project hooks of a linked
worktree from the root checkout. Open measurements listed in the page. Pages changed:
[[agent-hooks-per-session-research]] (new).

## [2026-11-12] ingest | Per-session edit gates for the remaining agent CLIs
Desk research (no agent installed or run) on the 17 catalog agents not covered before, against vendor
docs, GitHub sources and registry metadata. Pi, Oh My Pi, OpenCode and Droid are feasible; Cline, Amp,
Crush and Vibe only after a measurement; Aider, Goose, Kimi, Antigravity, Cursor, Kiro, ForgeCode, Kode
and Codebuff are not possible today. Pages changed: [[agent-hooks-remaining-agents-research]] (new),
index.
## [2026-11-12] ingest | Agent gate adapters for Qwen Code, Gemini CLI, Copilot CLI and Codex CLI
Built the four per-session hook recipes of the research page and turned the catalog flags on.
Measured on Windows 11 (no model call): a GUI-subsystem program works as a hook command through
cmd.exe, PowerShell and a direct start, PowerShell loses its exit code; Codex 0.167.2 registers a
`-c hooks.PreToolUse` value as an untrusted `sessionFlags` hook, and cmd.exe eats `^` through npm's
`codex.cmd`. Gemini CLI, Copilot CLI and Qwen Code were not installed and stay unmeasured. Pages
changed: [[gate-hook-helper-measurement]] (new), [[agent-gate-adapters]] (new),
[[agent-hooks-per-session-research]], [[0008-private-and-team-sessions]].

## [2026-11-12] ingest | Gate helper through PowerShell: console build and UTF-8
Acceptance review measurement: PowerShell turns the console build's exit code 2 into 1 and passes
UTF-8 stdin and stdout unchanged. The Gemini deny now leaves the helper as JSON with exit 0; a
Codex `-c`/`--config` that sets `hooks` or `hooks.PreToolUse` now counts as the profile's own
hook settings. Pages changed: [[gate-hook-helper-measurement]], [[agent-gate-adapters]],
[[team-service-v1]].

## [2026-11-12] ingest | Codex live run and gate rework
Owner's decision "measure first". One approved live Codex 0.167.2 measurement (three runs, probe
as hook command, throwaway repository deleted): the `-c` hook fires on `apply_patch`,
`HANGAR_GATE` reaches the hook, the patch carries relative paths, and only a JSON deny with exit 0
blocks the write (exit 2 plus JSON fails open). The helper answers Codex that way now. Codex is
offered from 0.167.2; Gemini CLI, Copilot CLI and Qwen Code keep their recipes with
`measured = false`. New: minimum version per format from the catalog, no team offer where an
administrator's system settings would be replaced, gate variables stripped by a child Hangar,
path limit, stdin deadline, fresh private session folders, `(`, `)` and `@` refused for cmd.exe.
Pages changed: [[codex-gate-live-measurement]] (new), [[agent-gate-adapters]],
[[agent-hooks-per-session-research]], [[0008-private-and-team-sessions]].
## [2026-11-12] query | Activity calendar git contract
Documented the `git_activity` command (own commits of the last year for the activity calendar in
the empty window): argv, limits, deduplication and what is skipped. Pages changed:
[[agent-workflow-features]].

## [2026-11-12] query | File viewer: preview, images, diff against HEAD, live refresh; tree filter and drag
Filed the contract of the new viewer commands (`file_viewer_stamp`, `file_viewer_diff`,
`file_viewer_open_link`), the image and Markdown rules, the live refresh by polling, the tree's
filter with its bounded path index (`list_session_paths`) and dragging tree rows onto a terminal.
Pages changed: [[file-viewer]], index.

## [2026-11-12] ingest | Gate adapters for Pi, Oh My Pi, OpenCode and Droid
Built the four recipes from [[agent-hooks-remaining-agents-research]]: an in-process extension
for Pi and Oh My Pi (`-e`), an OpenCode plugin in a per-session `OPENCODE_CONFIG_DIR`, and a Droid
`--settings` file running `hangar gate-hook droid pre-tool-use`. The extension and plugin ask the
endpoint with `node:http` (Node's `fetch` sends `sec-fetch-mode`, which the endpoint refuses) and
fail open. Approved live measurements: OpenCode 1.19.5 (three turns, free model) and Pi 1.5.2
(two runs ended at expired sign-ins, the third used a live Pi with a scripted model); both are
offered from those versions. Oh My Pi and Droid are not installed and stay `measured = false`.
Pages changed: [[opencode-gate-live-measurement]] (new), [[pi-gate-live-measurement]] (new),
[[agent-gate-adapters]], [[agent-hooks-remaining-agents-research]], index.

## [2026-11-12] ingest | OpenCode gate through OPENCODE_CONFIG_CONTENT; review fixes
Security review follow-up. Two approved live OpenCode 1.19.5 turns: the gate plugin named as a
`file://` URL in `OPENCODE_CONFIG_CONTENT` loads without a configuration folder or npm install, a
deny still keeps the write from happening, and a temporary plugin in the user's
`~/.config/opencode/plugins` kept loading next to it. The recipe now uses that variable
(`GATE_ENV_NAMES`, conflict with a profile's plain or keychain `OPENCODE_CONFIG_CONTENT`, not
offered where Hangar's environment sets it). Conflicts now also look at keychain variable names.
The in-process plugins look tools up as own keys only, read patch text only from the patch tools'
named fields, take paths as given, and drop `@` and expand `~` only for Pi.
Pages changed: [[opencode-gate-live-measurement]], [[agent-gate-adapters]],
[[agent-hooks-remaining-agents-research]], index.

## [2026-11-12] ingest | Local dictation research
Compared whisper.cpp (whisper-rs), Vosk, sherpa-onnx, Windows and macOS speech APIs, the Web Speech
API and microphone capture (cpal versus getUserMedia). Recommendation: whisper-rs with small q5_1 and
base q5_1, cpal in the backend, push-to-talk, consent-based model download. Latency and German quality
are unmeasured. Pages changed: [[local-dictation-research]] (new), index.
## [2026-11-12] query | Git actions in the Changes tab
Documented `git_stage`, `git_unstage`, `git_discard` and `git_commit` (session ID, literal
pathspecs on stdin, path rules, filter refusal, hooks not bypassed) and the line comments to the
agent. Pages changed: [[commit-history]], index.

## [2026-11-12] query | Git actions hardened after review
Discard refuses paths through or holding links (junctions included), stage, unstage and discard
run without repository hooks, deadlines scale with the path count (commit 600 seconds) and name
the index lock, commit messages refuse control characters, "stage changed and commit" stages
tracked files only, git's environment drops a calling agent session's markers, and diff line
comments have a keyboard path. Pages changed: [[commit-history]].
## [2026-11-12] query | Session resources and push to the phone
Filed the contracts of two 0.6.0 features: `session_resources` (CPU share of the machine and
resident memory per session process tree, read from the Job Object on Windows and `/proc` on
Linux, outlier above 90 % CPU for 30 s or 4 GiB, polled while the window is visible) and the push
commands (`push_settings`, `push_save`, `push_test`, `push_session`; ntfy or Pushover, secrets in
the keychain service `hangar-push`, https only, no redirects, 30 s debounce per session). Linux
sampling and the services' formats are marked unverified.
Pages changed: [[session-resources-and-phone-push]] (new), index.

## [2026-11-12] query | Session resources and push: review rework
Outliers now count core equivalents (0.9 cores for 30 s), answers are cached for 1 s and the
trees are read outside the session lock; processes no longer in the job are skipped. Pushes are
built in the backend from program and running number (session names only by opt-in), the ntfy
token is bound to its origin, open topics need 16 characters, and there are global (10 a minute)
and test (5 s) limits. `Cache: no` checked against the ntfy publishing docs.
Pages changed: [[session-resources-and-phone-push]].
## [2026-11-12] query | Gate rules and team-capability reasons
Filed the design of two gate additions: remembered answers ("always" or "never" for a file or
folder of one project, applied in `gate_service.rs` before the window is asked, deny wins, stored
tolerantly in `gate-rules.json`, a log of automatic answers) and `TeamBlock`, the reason a program
cannot be a team session, shown as one collapsed line under Team for fixable reasons only.
Pages changed: [[gate-rules]] (new), [[agent-gate-adapters]], index.

## [2026-11-12] ingest | System bar and session rows without tooltip
Filed the system bar contract (`system_usage`: machine CPU from GetSystemTimes or /proc/stat,
memory from GlobalMemoryStatusEx or /proc/meminfo, GPU as the busiest engine of the PDH counter
GPU Engine Utilization Percentage, one shared poll every 1.5 s, same setting as the session
resources) and the own measurement (about 2 ms per reading, Get-Counter cross-check). Session rows
lost their tooltip; overlap, gate, exit code, outlier, resources and dev server moved into the peek.
Pages changed: [[session-resources-and-phone-push]], [[system-usage-measurement]] (new), index.

## [2026-11-12] query | System bar layout and peek for sessions on screen
The system bar's gauges became tiles with the sparkline as background; measured headless at 200,
272 and 560 px in all 12 languages without overflow. The peek now also shows for the active and
pane-placed sessions (without terminal lines) and names the program and version; the context
meter and the marker dot in a session row lost their tooltips.
Pages changed: [[session-resources-and-phone-push]].

## [2026-11-13] ingest | Token usage in Claude Code transcripts, costs and handover
Measured the usage fields of a Claude Code 2.1.322 transcript (keys and counts only: 1345
assistant records, 771 ids, identical usage per id) and filed the price table's source. Filed the
contracts of the cost overview (per session and local day, ledger, price table, budget notice) and
of the session handover; Codex and the other agents show no costs.
Pages changed: [[token-usage-measurement]] (new), [[costs-and-handover]] (new), index.

## [2026-11-13] query | Agent arena
Filed the design of the agent arena: worktrees `hangar/arena-<id>-<agent>` from one commit read
once, the task pasted with Enter once a session is quiet, diff stats against the base commit with
new files counted, the test command split into argv (no shell, PATH only, time limit, process tree
ended), taking the winner over through `git apply` plus copied new files with refusal on files the
project folder changed, and forced removal only for confirmed arena worktrees. No cost column yet.
Pages changed: [[agent-arena]] (new), index.

## [2026-11-13] ingest | Notes panel split into Private and Shared
The notes panel's two groups (Shared, Only on this computer) became a segmented switch
Private | Shared with counts above the list, shown only where the project can have shared notes.
New notes and quick notes go to the chosen side, captured terminal output always to the private
notes; the choice is remembered in `localStorage`.
Pages changed: [[notes]], [[0006-encrypted-project-notes]].

## [2026-11-13] query | Account details and profile picture
The window could stay without the signed-in person's name for a whole run: `/me` was loaded once
and `account_status` retried it only when it read the keychain itself. Documented the background
load with retries, the view revision, and the profile picture contract (`avatar_url`,
`avatar_etag`, `GET /me/avatar`) with the backend's download rules and cache.
Pages changed: [[hangar-account-api]].

## [2026-11-13] query | GPU per session and memory amounts in the system bar
Session rows got three lines (state, duration, folder and branch; then CPU, RAM, GPU, run time
and context meter). The GPU numbers per session tree come from a PDH reading shared with the
system bar (gpu.rs: engine utilization, process and adapter dedicated memory), Windows only. The
system bar adds RAM and GPU memory amounts from 340 px and in the tooltip.
Pages changed: [[session-resources-and-phone-push]], index.

## [2026-11-13] query | Session row third line and system bar amounts at narrow widths
Measured the session row's third line and the system bar in Edge at 305 to 505 px; the line now
gives way in a fixed order (token count, bar, names to icons, whole parts wrap away) and the
system bar shows RAM and GPU amounts from 305 px.
Pages changed: [[session-resources-and-phone-push]]; raw: 2026-11-13-session-row-layout-measurement.md.

## [2026-11-13] ingest | HANGAR.md and the upstream check of worktree sessions
Filed the own measurement of the instruction and first prompt options of Claude Code 2.1.323,
Codex CLI 0.169.0 and Aider 0.86.2 (help texts, Codex binary strings; Gemini CLI not installed)
and the contract of HANGAR.md (catalog fields `instruction_args`, `prompt_args`, `[start_prompts]`,
length limit, cmd.exe launchers) and of the first prompt of a fresh worktree session.
Pages changed: [[agent-instruction-flags-measurement]] (new), [[agent-instructions]] (new), index.

## [2026-11-13] ingest | HANGAR.md: launchers, command line length, secrets
Filed the npm shim chain of Codex 0.169.0 (`codex.cmd` runs `node codex.js`, which resolves and
spawns the platform package's `codex.exe` with its own environment) and Claude Code 2.1.323
accepting `--append-system-prompt=<value>`. The text is never handed to a cmd.exe launcher and
Settings names such programs; the length check covers the fully quoted command line with the gate
options; the template and the Settings help warn against secrets.
Pages changed: [[agent-instruction-flags-measurement]], [[agent-instructions]].

## [2026-11-13] ingest | Terminal links
Read xterm.js 6.0.0's Linkifier and RenderService (line cache, re-query on viewport render,
reply map reset with late callbacks) and measured Windows dropping trailing dots and spaces
from file names. Filed the terminal links behavior and the allowlist decision for opening
clicked files.
Pages changed: [[xterm-linkifier]] (new), [[windows-path-normalization-measurement]] (new),
[[terminal-links]] (new), index.
## [2026-11-13] query | Files tab inserts paths per session program
Right click and drag from the Files tab now type the path the way the target session's program reads it: an @ mention for agents, quoted native paths for PowerShell and cmd, POSIX paths for Git Bash (`/c/...`) and WSL (`/mnt/c/...`); relative inside the session's folder, absolute outside, so any pane takes a drop. Paths with control characters insert nothing.
Pages changed: [[file-viewer]].
## [2026-11-13] ingest | Own names for the color schemes
Filed ADR 0009: the terminal color schemes and file viewer themes no longer carry third-party
product names (Harbor, Meridian, Studio, Anvil, Sundial, Velvet, Ember, Nocturne, Fjord, Ochre,
Neon, Heather); every 0.6.0 key migrates. Read the license files of all palette origins (MIT,
Apache-2.0 for Darcula and Tokyo Night, MIT/X11 for gruvbox) and the Monokai Pro license, which
forbids redistribution; Ember is now drawn from the classic 2006 Monokai values. Origins and
licenses in THIRD_PARTY_NOTICES.md. A trademark registry search for the new names is still open.
Pages changed: [[0009-own-color-scheme-names]] (new), [[file-viewer]], [[agent-workflow-features]], index.

## [2026-11-13] query | Session peek without CPU and RAM
The session row's third line shows CPU, RAM and GPU, so the peek no longer repeats them; it
keeps the outlier note. `resourceText` and the texts `session.resources` and
`session.resourcesMemory` are gone.
Pages changed: [[session-resources-and-phone-push]].

## [2026-11-13] query | Changes list opens collapsed
The changes list in the right panel (and a commit's files in the history) no longer opens the
last file with a diff by itself; every file starts closed and keeps the user's choice.
Pages changed: [[commit-history]].

## [2026-11-14] lint | Mask a personal path in a raw source
A history scan for secrets and private data found the local user name in the npm folder of `raw/2026-11-07-update-sources-measurement.md`. Masked it as `%APPDATA%\npm` under the masking rule and translated a leftover German note; the measurement itself is unchanged.

## [2026-11-14] ingest | Updater signing outside the build
`tools/release.py` no longer hands the updater key to `pnpm tauri build`: the build runs with `bundle.createUpdaterArtifacts: false`, and `tauri signer sign --app-version` signs the installer afterwards as the only process with the key. Measured with Tauri CLI 2.12.4 and a throwaway key that the signer writes `<file>.sig` with the same trusted comment as the build (`timestamp`, `file`, `version`) and accepts an empty password variable without asking.
Pages changed: [[release-rollout]], [[tauri-updater-and-nsis]].

## [2026-11-14] lint | Audit fixes reflected in the pages
Terminal path links now refuse links to anything but local fixed drives in every segment and no longer open SVG or XML files directly; relay tickets with plain `ws` are accepted only from a loopback server; `worktree add` runs without repository hooks and filters.
Pages changed: [[terminal-links]], [[hangar-account-api]], [[agent-workflow-features]].

## [2026-11-14] ingest | Transcript fields for the session report
Measured (key names and counts only) which Claude Code main transcript fields carry prompts, slash commands, tool calls, sub-agent runs, times and the branch, and that Codex 0.169.0 still has no flag that fixes the thread id. Filed the contract of `export_report` ("Export as report", Claude Code only).
Pages changed: [[session-report-transcripts]] (new), [[agent-workflow-features]].

## [2026-11-14] query | Queued messages and the stall hint
Filed how a queued message decides when to go out (the tracker's new `endedBy`, armed and disarmed messages, no send after a restore) and how the stall hint tells progress from a ticking spinner. Noted why the texts live beside `workspace.json` instead of in it (`deny_unknown_fields`).
Pages changed: [[queued-messages-and-stall-hint]].

## [2026-11-14] ingest | Agent prompt strings and the queue's question guard
Read short phrases from the installed Claude Code 2.1.325 and Codex 0.169.0 executables (nothing run) and how Claude Code picks its notification channel: `auto` rings no bell in Hangar's terminal, so a permission dialog ends quietly. The queue now checks the screen for a question before sending.
Pages changed: [[agent-prompt-strings-reading]], [[agent-prompt-shapes]], [[queued-messages-and-stall-hint]].

## [2026-11-14] ingest | Worktree cleanup
A dialog lists the worktrees Hangar created (its own layout only, found below the worktrees folder and in the records of the repositories Hangar knows) with state, size and last change, and removes the safe ones after the backend checked the state again; a branch goes only when merged into the default branch, deleted against the checked commit. Measured with git 2.56 that `worktree remove` on a folder deleted by hand takes away only that record, so the removal after closing a session no longer runs `worktree prune`. Causes of an entry that cannot be checked are codes the window words itself; worktrees created in this run count as in use until their session starts; ignored files keep a worktree on purpose.
Pages changed: [[agent-workflow-features]], [[worktree-remove-missing-measurement]].

## [2026-11-14] schema | Command guard decided and built
ADR 0010: the agent gate asks before a team session's agent runs a shell command that matches a rule of `command-guard.toml` (written with commented defaults on first use). Claude Code's matcher gains `Bash|PowerShell`, the Pi and OpenCode extensions send `bash` calls; Codex and private sessions stay uncovered with the reasons. Remembered answers are gate rules with scope `command`; no answer within 10 minutes denies. Shell tool input shapes are not measured live and are marked so.
Pages changed: [[0010-command-guard]], [[gate-rules]], [[agent-gate-adapters]].

## [2026-11-14] ingest | Shell tool input shapes; command guard reworked after review
Read the installed agents for their shell tool inputs (Claude Code transcripts, Pi 1.5.2 `bash.js` and `powershell.js`, OpenCode 1.19.5 binary strings) and filed them as a source. ADR 0010 reworked after the security and acceptance review: one lexer per dialect, every matching rule counts, built-in rules for commands too complex, read from stdin, too long or naming Hangar's own settings, a full queue denies, `cwd` problems no longer fail open, OpenCode's `workdir`, translated wording of Hangar's own rules, the residual risk stated.
Pages changed: [[shell-tool-input-shapes]], [[0010-command-guard]], [[agent-gate-adapters]].

## [2026-11-14] schema | Command guard: second security review
ADR 0010 updated: brace expansion capped at 8 braces and the hook threads given an 8 MiB stack (a deep expansion overflowed the stack), `hangar-config` narrowed to the config folder, `<local data>/gate` and the two settings files (Hangar's own worktrees in the data folder are ordinary projects), redirection targets checked, wildcards and 8.3 names against the protected names, shell options with values, PowerShell arguments in parentheses, `wsl` without `-e`, `start` and `Start-Process` unwrapped, empty special parameters, `--version` and `--help` no stdin scripts, a bad `cwd` dropped for edit tools too.
Pages changed: [[0010-command-guard]].

## [2026-11-14] schema | Command guard: third security review
ADR 0010 refined: a wildcard needs five letters of its own outside a plain extension to stand for one of Hangar's names, bracket classes count as wildcards, a wildcard right below the app settings folders counts, `start` unwrapping counts toward the depth limit, a single plain string in PowerShell parentheses is read as that string.
Pages changed: [[0010-command-guard]].

## [2026-11-14] ingest | Agent commands and compacting from the context meter
Read the slash command tables of the installed Claude Code 2.1.325 and Codex CLI 0.169.0
executables and Gemini CLI's command reference (not installed). The catalog gets `agent_commands`
for the three; profiles can add their own. The session menu, quick access and a compact button in
the row actions (from 80 % context use, hidden while the agent works) send them like "Send to
several". Binary strings also show that Codex refuses such commands during a turn and Claude
Code queues them; the compact button therefore also hides after a bell or during a gate decision.
Pages changed: [[agent-commands-measurement]] (new), [[agent-commands]] (new), [[catalog]], index.

## [2026-11-14] ingest | Power detection for the power saving mode
Saved Microsoft's `SYSTEM_POWER_STATUS` reference and the kernel's `sysfs-class-power` ABI to raw, with one own reading of a Windows 11 desktop (AC 1, battery flag 128). The power saving mode maps them to `noBattery`, `ac`, `battery`, `saver` or `unknown`; laptops on battery and Linux are not measured yet.
Pages changed: [[power-status-sources]], [[power-detection]].

## [2026-11-14] ingest | Project overview in the home view
New synthesis for the project overview: how folders become projects, the new `git_repo_places` command and why the existing commands did not fit, what a card shows and when git is asked. Measured with git 2.56.0.windows.4 that a linked worktree's `.git` file names an absolute git folder and its `commondir` holds `../..`.
Pages changed: [[project-overview]], [[git-worktree-commondir-measurement]].

## [2026-11-14] query | Work log and daily review
Decision on the work log behind the daily review: what is stored per session (key, title, program, folder, repository, worktree flag, times), UTC day files, 90 days, size limits, never terminal content or prompts; how the review computes run and active time as unions and which git calls collect the day's commits and files.
Pages changed: [[0011-work-log-and-daily-review]].

## [2026-11-14] query | Agent commands use the queue's question guard
After merging the queued message and the agent commands, commands also check the screen for a question or choice list (`asksQuestion` on top of `looksLikeQuestion`): the menu and quick access hide them, every send checks again, and the compact button's click into a question sends nothing and says why.
Pages changed: [[agent-commands]].

## [2026-11-14] query | Stall hint on battery
The stall hint now follows the power saving mode: `pollInterval("stall")` gives 10 s on AC and 30 s on battery, and `StallMonitor.setSampleInterval` restarts its timer without resetting the time since the last progress. It keeps its own timer on the injected clock instead of `PollTimer`.
Pages changed: [[power-detection]], [[queued-messages-and-stall-hint]].

## [2026-11-15] query | Frontend security fixes from the audit
OSC 8 links show their real target on hover; a click whose visible text names another host or looks like a path shows the address with an Open button first (`osc8Decision`). Ctrl+V and Shift+Insert ask before text that would run line by line or hides characters (setting `warnMultilinePaste`, on by default). Broadcasts, queued messages and agent commands skip a program without bracketed paste when the text has a line break or invisible characters. Dropped paths with control characters are left out, Aider's `(Y)es/(N)o` prompt counts as a question ([UNVERIFIED]), and link trimming is a single pass.
Pages changed: [[notes]], [[queued-messages-and-stall-hint]], [[terminal-links]].

## [2026-11-15] update | Git hooks off by default, capped reads, more redaction
Every git call now passes `core.hooksPath` below the git program file and `hook.<event>.enabled=false`
for every event (config-defined hooks of git 2.54+), so no repository hook runs
(shared notes staged conflicts with `git add` and could run `post-index-change`); only the commit
of the Changes panel opts in. Files below `.git`, notes and the file viewer read regular files
only, capped, without following a final link or blocking on a FIFO. The work log no longer
follows a `.git` file to another share, and the daily review asks a repository on a share only for
sessions on that share. The excerpt filter masks `.netrc` passwords, XML secret elements,
multi-word `password:` values and Slack and Discord webhook URLs. Worktree cleanup compares
resolved paths too.
Pages changed: [[agent-workflow-features]], [[commit-history]], [[0011-work-log-and-daily-review]], [[file-viewer]].

## [2026-11-15] query | Third team security review: membership, admission, key change
An owner's or admin's device reads the website's member list (`GET /api/v1/projects/{id}/members`, not offered by the website yet) and removes members it no longer names from the log, which makes the next epoch leave their devices out; roles follow the website on the owner's device. A newcomer shares nothing until the person confirms the admitting device's and the log's safety numbers (stored with the head, `StoredKeys` v2), and the log's owner must be the website's `owner_id`. A member device seals nothing while a rotation is due. Relay-triggered website checks at most every 30 s, overlaps capped per teammate device with details only under a signed status, teammate texts without control or reordering characters, plain http only to literal loopback addresses in release builds, the ntfy address in the keychain, and the first `welcome` must name the signed-in account. `account-changed` and `team-changed` are payload-free signals now (Tauri also delivers `emit_to` events to any-target listeners in other webviews); the main window reads `account_status` and the new `team_snapshot`.
Pages changed: [[team-crypto]], [[team-service-v1]], [[session-resources-and-phone-push]], [[hangar-account-api]].

## [2026-11-15] query | Hardening of process launch, command surface and update chain
Filed the security review's findings and their fixes: no program lookup in the working folder for every catalog agent, Unix close escalates to SIGKILL and never signals a reaped child, bounded session input (Busy, 1 MiB, frontend pieces and retry) and resize, update sessions always in the home folder, editor variables stripped, UNC and device folders refused, relative program paths refused, NUL in env values refused, package names start alphanumeric, git reads by session id, payload-free gate-changed, no listening in file viewers, CSP additions, requireSignedVersion, release key-id check and the Tauri CLI through node. Job Object assignment after spawn documented as accepted.
Pages changed: [[process-launch-hardening]], [[cmd-launcher]], [[program-updates]], [[commit-history]], [[0001-foundation]], [[release-rollout]].

## [2026-11-15] ingest | Stalled session input and folder errors in the user's language
A write that stalls for 30 s now throws `InputStalled`, still ends an abandoned bracketed paste, shows a translated terminal notice and keeps "Send to several" from sending Enter. `ManagerError` serializes `RemoteCwd` and `BadCwd` with a stable `[code]` prefix that the window translates.
Pages changed: [[process-launch-hardening]].

## [2026-11-15] decision | Command guard hardening after an audit
The command guard reads POSIX here-documents and PowerShell here-strings, brace expansion in every word, `$IFS` and default values, cmd substring expansions, abbreviated long options, `.`/`source` and `/dev/stdin` scripts, PowerShell `-Path:` values and pipelines into `Remove-Item`, more wrappers, `find -exec` and `trap`, and keeps the working folder before a `cd`. Claude Code's hook matcher is `*`; any tool with a command that is no edit is checked. An unreadable edit path asks instead of failing open; links into Hangar's folder are resolved; the extensions block a shell command they cannot ask about; silent connections cannot crowd out hooks, a burst of parallel hooks is never cut, and a session over its 32 connections is denied unread instead of left unanswered. A quote or `)` in a here-document inside `$(...)` no longer ends the substitution.
Pages changed: [[0010-command-guard]].

## [2026-11-15] lint | Payload-free team and account signals after the security merge
The process launch review still listed `team-changed` and `account-changed` as carrying a payload, and the account and team interface notes still named them as carrying their views; since the team security review both are payload-free signals and the main window reads `account_status` and `team_snapshot`.
Pages changed: [[process-launch-hardening]], [[hangar-account-api]], [[team-service-v1]].

## [2026-11-15] decision | Release tool: programs only from PATH, real signature verification
`tools/release.py` runs git, node, cargo and PowerShell only as absolute `.exe` programs from `PATH` outside the repository and the working folder, sets `NoDefaultCurrentDirectoryInExePath=1`, checks the installed Tauri CLI version against `pnpm-lock.yaml` and gives the signer a reduced environment without Node settings. After signing, `src-tauri/examples/verify_update_sig.rs` verifies the signature with the same `minisign-verify` call as `tauri-plugin-updater` 2.14.1, including the signed version; the key id is printed in minisign's order. The main window's updater permissions are narrowed to `allow-check` and `allow-download-and-install`; CI checks out without persisted credentials, builds with `--locked` and takes the pnpm version from `packageManager` only (pnpm/action-setup README at the pinned commit). Residual risk documented: `node_modules` is not integrity-checked.
Pages changed: [[release-rollout]], [[tauri-updater-and-nsis]].

## [2026-11-15] ingest | Second security round for links, paste and session input
OSC 8 link text is now judged as the whole word around the link (also through wrapped rows), word by word without punctuation, after NFKC and with ideographic dots; invisible characters, bare file names of another target and addresses with a user name ask or are refused. The file viewer's Markdown links get the same check. The paste question is asked again when bracketed paste went off meanwhile (residual mode lag documented), blank text sends no lone Enter, a stall drops the writes queued behind it, and dropped paths with bidi controls or line and paragraph separators are left out (zero-width joiners stay allowed for Persian, Indic and emoji file names).
Pages changed: [[terminal-links]], [[notes]], [[queued-messages-and-stall-hint]], [[process-launch-hardening]], [[agent-workflow-features]].

## [2026-11-15] update | Second security round on teams, accounts and crypto
Membership log capped at 8192 entries with 64 places kept for removing a member and rotating; a due rotation that only removes devices added after the epoch began is deferred to at most one per 10 minutes and holds no sharing; refused rotations are bounded per connection; a website promotion to admin waits for the owner's confirmation while demotions follow at once; the admission confirmation is bound to the numbers shown and armed with a delay; no binding before `/me` is known; no trust without a website owner for devices not admitted before; reports of other devices no longer stop the team; the `v1` keys migration needs an epoch secret; text cleaning drops invisible characters and line separators. Recovery derivation without team salt accepted with reasoning; relay rate limit filed as a server requirement.
Pages changed: [[team-crypto]].

## [2026-11-15] update | A full team log stays visible and names its way out
A log that reached its reserved places no longer goes unnoticed: every device reports it without stopping, requests that no longer fit stay listed as such, and owners and admins are told the way out that exists (remove the member on the website, a new project for new devices). A website without a project owner now stops new devices with its own reason, `NoWebsiteOwner`.
Pages changed: [[team-crypto]].

## [2026-11-15] update | Second security review of process launch and the command surface
The program lookup in the working folder is now decided on the resolved program (only shells keep it, also for user profiles that start an agent); the app's end sends SIGKILL synchronously on Unix; Linux session signals respect the reaping; working folders, git folders and shared notes are placed without a lookup leaving the machine (links included; a mapped network drive named directly stays allowed); the security switches and queued messages moved from `localStorage` into a main-window-only backend store; `claims-changed` and `program-update-result` became payload-free signals; the panel window reaches only the session the main window handed it; folders and Hangar's files open through ShellExecute; placeholders are filled in one pass; JetBrains askpass helpers are removed from the children's environment. The file viewer's InPrivate mode was investigated (Tauri 2.12.5, wry 0.57.1) and documented, not built.
Pages changed: [[process-launch-hardening]], [[program-updates]], [[queued-messages-and-stall-hint]], [[team-service-v1]], [[0007-detachable-side-panel]].

## [2026-11-15] decision | Repository config guard, worktree checkout, redaction and report fixes after an audit
Before every git call Hangar now reads the repository's config files and all their include targets itself (any `includeIf` condition, `git config --file --no-includes` started outside every repository, since git opens the repository's config with includes at startup even for `--file`, measured with git 2.56), refuses includes, `core.excludesFile`, `core.attributesFile`, `core.worktree`, `mailmap.file`, `diff.orderFile`, alternates and linked entries that lead to another share, and switches off the union of filter drivers and config hook names found; cached per git folder by size, modification time and link state. A worktree is added with `--no-checkout` and checked out with `reset --hard` inside it, so an `onbranch:hangar/**` smudge filter cannot run. No caller names its own `core.hooksPath` any more. Redaction covers escaped and URL-encoded JSON, qualifiers after the secret word, fullwidth separators, YAML block scalars, commas inside values, `ConvertTo-SecureString` switches first and URL passwords with `/`, and keeps numbers, booleans and calls. Reports escape `![` and `](` outside code. Project notes read files only as regular files on the open handle; a placeholder's second open goes through `ReOpenFile`, only for content tags.
Pages changed: [[agent-workflow-features]].

## [2026-11-15] decision | Command guard fails closed after a second audit
The command guard asks instead of guessing where it does not model a construct (here-document delimiters with `$`, backticks or CR, open `${`, brace expansions and nesting past their caps), reads `#` comments and `case` patterns inside `$(...)` and arithmetic contexts as bash 5.3 does, ends PowerShell words at script block braces, reads PowerShell parameters with every dash and `:value`, wrapper options as getopt does, cmd `if` conditions and `for` sets, every change of folder, Windows path parts of dots and spaces, SQL behind comments and `psql -f -`, git's value options before the subcommand in code for every git rule, `$_` in a piped `ForEach-Object` block as the listed items (only a listing call's paths count for a piped delete). No built-in rule can be remembered; an unreadable hook request of a known session is denied instead of refused; a connection whose head is read cannot be closed for a newcomer.
Pages changed: [[0010-command-guard]].

## [2026-11-15] update | Stage, unstage and discard create no hooks folder
The commands no longer create the empty `git-no-hooks` folder below the local data folder or take a path to it; git switches hooks off for them like for every other call, so a file left in that folder no longer blocks staging. The `.no-hooks` constant of the worktree folder is gone too; a dot name stays no valid slug.
Pages changed: [[commit-history]], [[agent-workflow-features]].

## [2026-11-15] update | Release script: key password prompt, build input check, verifier built first
`tools/release.py` asks for the updater key password at the console and refuses an empty one unless `--allow-unencrypted-key` is passed, and refuses to run while `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is set in the environment. It aborts when an ignored Tauri config override, Cargo config, toolchain file or `.npmrc` would change the build; git runs without fsmonitor, hooks, filters and updater key variables; the signature verifier is built before `tauri build`, and the installer SHA-256 noted after signing must match the copies under `release/`. Measured with Tauri CLI 2.12.4 and throwaway keys: a key generated with an empty password is still scrypt-encrypted, and re-encrypting it with a new password keeps the key id. The page now gives a stdlib-only re-encryption script (getpass, decrypted key only in memory, writes `<key>.new`), verified on a throwaway key: wrong current password writes nothing, the new key signs with the new password only and keeps its key id. `tauri signer sign` never prompts; without the password variable it assumes an empty password. The page also recommends releasing from a fresh `git clone --no-local`.
Pages changed: [[release-rollout]].

## [2026-11-15] update | Third security round: link decision inverted, hidden cells, gate arm delay
`osc8Decision` (terminal OSC 8 links and the file viewer's Markdown links) no longer lists signs that may surround a host; it searches every host-like run in each word and opens at once only when there is none or each is the target's site, with a named port and scheme matching. Combining marks are dropped and UTS 39 look-alikes of the dot and slash are read as such; an internationalized target host always asks. The visible word now follows a hard line break that looks like a wrap and treats invisible or same-color cells as gaps; printed addresses end where the visible text ends and show their target on hover. The viewer judges a link with the text touching it in its block. Gate cards ignore answer clicks for 600 ms after they appear. An OSC 52 write counts as the program's selection only while the program tracks the mouse.
Pages changed: [[terminal-links]], [[gate-rules]].

## [2026-11-15] update | Third security round on team membership freshness
A new member always joins the log as a member; a higher website role becomes the owner's own role change confirmation. Every admitted device reads the website's member list: when the log still names a member the list left out for 10 minutes, a device that cannot remove members stops sealing with its own notice, and without a list nothing changes. A deferred rotation no owner or admin makes stops sealing on other devices after 10 minutes. A teammate's signed newer log head the relay does not hand over shows as held back history. Paged member and project lists count as no answer. The last log place is kept for the rotation a removal makes due (crate rule, relay and clients agree), and only people the website lists are offered for admission. The 256 entry bound of rejected confirmations is documented as accepted.
Pages changed: [[team-crypto]].

## [2026-11-15] update | Third security review of the command surface
The panel and file viewer windows hold no `core:window:*` permission any more (the window plugin's commands take any window's label); the panel closes and ends itself through `close_panel_window` and `destroy_panel_window`, which act on the calling window only. `PanelScope` keeps the handed session's working folder: from the panel, shared notes are reachable only for that folder and text only for that session. The paste warning, automatic updates, HANGAR.md, the snippets and the workspace templates moved from `localStorage` into the main-window-only backend store, migrated once and stored even when empty. `answer_gate` and `command_guard_info` run off the main thread. Git and the file manager no longer inherit session markers, the gate's token or an editor's git variables (`child_env::scrub`). Folders open through the shell's `Folder` class. Bounds for session titles, note reorders and the daily review's window. The file viewer's InPrivate mode was evaluated again and not built.
Pages changed: [[process-launch-hardening]], [[0007-detachable-side-panel]], [[notes]], [[file-viewer]].

## [2026-11-15] decision | Repository config guard and redaction after a third audit
The guard now takes every folder git's `is_git_directory` would accept on the way up (a `HEAD` entry, then `objects` and `refs` of any kind in the folder `commondir` names; Windows ignores `X_OK`), reads `.git` files and `commondir` up to 1 MiB whole with only trailing line breaks removed, as git does, and refuses one it cannot read or check instead of skipping it (also in `check_git_links`); alternates files are read to depth 5 inclusive, as git reads them, with at most 256 entries; every file it opens is looked up by a walk that follows only links to local fixed drives, so a folder linked to a share in the middle of a path is refused. Redaction covers whole `.env` values, `=>`, `:=`, `<-`, subscripts, `SetEnvironmentVariable`, `setx`, fish `set -x`, Dockerfile `ENV`, name-and-token lines, YAML values on the next line, `.NET` `<add key value>` entries, more Slack and AWS prefixes, Teams webhooks, spaced key blocks, PuTTY private lines and `Your API key is <token>`.
Pages changed: [[agent-workflow-features]].

## [2026-11-15] decision | Command guard reads as the shells do after a third audit
Claude Code's `PreToolUse` hook now carries `"onFailure": "block"` for an installed Claude Code 2.1.295 or later (older or unknown versions keep the earlier settings), so a hook that cannot connect, times out or gets an error blocks the tool call; with the gate off the endpoint answers every tool hook "no decision" instead of an error. The guard reads multi-word inline scripts joined as the shell joins them, PowerShell assignments, `return`, `throw`, the call operator, backtick escapes, literal subexpressions and comma lists, cmd blocks, carets, `start` titles and glued switches, more wrappers, positional parameters of inline scripts, substitutions in bash builtins that evaluate subscripts, wildcard option words, `.git` wildcards and short names, glued SQL values and database shell escapes, git configuration naming a program; new default rules `git-push-delete`, `dropdb`, `mysqladmin-drop`. The Pi and OpenCode extensions block a shell command when their own handler fails and check any tool with a `command`. The audit's 925 inputs (350 of them passed before) and 393 everyday commands are test data under `src-tauri/tests/data/`.
Pages changed: [[0010-command-guard]].

## [2026-11-15] decision | Team removals in a full log, overdue scope and release binding after a fourth review
The first half of the membership log's reserved places takes remove device entries as well, so a stolen device can be removed when the log is full, while the last 32 places stay for removing members and changing the key; a refused removal reads `logFull`. Only a removal of a device's own member's devices makes a deferred key change overdue on that device, so one member's churn no longer pauses everybody's sharing. A member who left a log at its last place shows the new waiting reason `logFull` with the new project way out. An admission without numbers cannot be confirmed. Hangar removes the variables of a calling agent session, its gate and an editor from its own environment at startup, so programs Windows' shell opens for it inherit none of them. The release script hashes the installer right after the Authenticode check, requires that hash around the updater signer and verifies the uploaded copy against the signature text `latest.json` gets.
Pages changed: [[team-crypto]], [[release-rollout]], [[process-launch-hardening]].

## [2026-11-15] decision | Repository config guard and redaction after a fourth audit
The guard now also checks the back-links of linked worktrees: git 2.56 opens the folder each `worktrees/<id>/gitdir` of the common git folder names on `worktree list`, `add`, `remove` and on a commit (an SMB contact was measured), so a back-link to another share or device refuses the call before git runs; relative targets resolve against `worktrees/<id>`, more than 256 entries refuse the call, and the `worktrees` folder and each `gitdir` file are stamped for the cache. Every git call gets `-c submodule.recurse=false`, so a repository setting cannot take a restore into submodules whose filters were never read. The project notes check the main worktree's path text before touching it. Redaction covers `.pgpass` lines, XML entries named by a `key` or `name` attribute, config commands that set a secret key, Markdown table rows, fallback literals of secret variables, the password flags of `redis-cli`, `ldap*`, `smbclient`, `net use`, `openssl` and `twine`, `echo ... | ... --password-stdin`, and the prefixes `pypi-AgE`, `whsec_`, `AGE-SECRET-KEY-1`, `glsa_`, `HRKU-` and Telegram bot tokens.
Pages changed: [[agent-workflow-features]].

## [2026-11-15] update | Fourth security round on link judgment and main window state
Terminal and viewer links are judged by their own text and the word around them; a click opens at once only when neither misleads. Digits glued to a host's last label (also superscript, circled and subscript ones) no longer hide it. File endings that are delegated TLDs (`java`, `md`, `py`, `rs`, `sh`, `zip`) make a host unless the name is in clear file form and the target's file. The dot look-alikes come from `confusables.txt` (prototypes U+002E, U+00B7, U+0323, U+0971), mapped before NFKC, letters and marks only between ASCII letters or digits; modifier letters between them count as a dot. `cellHidden` resolves default and palette colors through the active scheme, inverse and dim, and needs both a low contrast and close channels. The discard question in the Changes panel keeps the session and folder it was asked for, names the folder and closes on a switch. Start mode, last program, folders, session restore and the notice settings moved into the main-window-only store (`main-prefs.json`), migrated once; the panel's window prefs are read strictly.
Pages changed: [[terminal-links]], [[process-launch-hardening]].

## [2026-11-15] decision | Command guard after a fourth audit
The guard now strips a cmd `@` in front of any command (also after `do`/`if`/`else`) and reads a literal `for` set as placing the loop variable (`for %d in (.git) do rd /s /q "%d"`, recursive `/r` roots too); reads `find -exec {}` as `<start>/.git` as well when the entries are not limited to a non-`.git` name; unwraps program launchers and container exec (`docker|podman|kubectl exec`, `docker run|compose`, `su -c`, `runuser --`, `npx`, `pnpm|yarn exec|dlx`, `uv|poetry|pipenv run`, `conda run`, `mise exec`, `direnv exec`, `dotenv`, `cross-env`, `op|doppler|infisical run`, `aws-vault exec`, `nix-shell --run`, `nix develop -c`, `systemd-run`, `xvfb-run`, `strace`, `gsudo`, `gtimeout`); asks about writes into the folder that holds Hangar's settings folder (the parent or an app-data root) when another argument names the identifier or a settings file, and always for extractors and mirror tools pointed there; protects Claude Code's `.claude/settings.json` and `settings.local.json` (project and home) like Hangar's own settings, in commands and edits; reads a leading `*` as able to reach `.git` under `dotglob`. False alarms removed: `git push --dry-run --force`/`-nf` (a `none` option, lifted only on a definite match that is no option's value and not negated by `--no-dry-run`), and literal `for`/`foreach`/`ForEach-Object` loops over in-project folder names. A failed Claude Code version probe is no longer cached as `None`, so the gate's fail-closed `onFailure` step is retried. New ASK and PASS rows under `src-tauri/tests/data/command_guard_audit.txt`.
Pages changed: [[0010-command-guard]].

## [2026-11-15] decision | Command guard rework after the fourth audit review
Hardened the fourth audit, fail-closed. A `for`/`foreach` loop variable is placed in its body only when the whole command writes it exactly once (its own literal header) and runs no inline script; a second write anywhere (another loop, `d=`/`+=`, `export`, `read`, `printf -v`, `mapfile`, `getopts`, PowerShell `$d =`, `$d++`, `Set-Variable`) leaves it unplaced, which `command_split` tracks by recording every write in the raw words (also after `do`/`then`, PowerShell names ignoring case, scope and braces, list assignments, bare words naming a variable to a cmdlet; a dot-sourced script or `declare -n` binds nothing). Claude Code hook settings are recognized through an NTFS data stream, a Windows 8.3 short name, a wildcard, and a split source/`.claude` folder (`cp settings.json .claude/`); any touch asks, reads included, because the content is not visible. Extractors into the config parent now also match an old-style `tar xf`, a glued `-C<dir>`/`-o<dir>`/`--directory=<dir>`, `xcopy`, a wildcard beside the parent, and the working folder being the parent. Launchers are read at every offset past their global options (`docker -H`/`--context`/`container`, compose `-f`/`-p`, `kubectl -n`, `uv --directory`, `pnpm -C`, `poetry -C`, `gsudo -u`, `strace -o`, `su --command=`/`-c<glued>`), so an unknown option cannot hide the inner command; a pipe into a container shell is a stdin script, while a lone interactive shell is not. A failed version probe is kept in a 60 s negative cache (`version::NEGATIVE_TTL`) instead of being dropped, so a hanging `--version` does not block every profile list while the gate's fail-closed step still returns after the window. New rows under `src-tauri/tests/data/command_guard_audit.txt`.
Pages changed: [[0010-command-guard]].

## [2026-11-15] update | Session rows built by the user instead of fourteen fixed styles
Settings > Appearance > "Session row" is a row builder now: four lines with a left and a right part, ten elements (title, state, program, signs, folder, branch, load, run time, context, tokens), a form per element where it makes sense, card frame and compact density. The layout is parsed strictly, planned once per layout, and stored as `rowLayout` with the other appearance settings; a stored `rowStyle` becomes its preset once. Accordion, counters and columns map to their closest layouts (no chevron, no counts on the group header, no column heading). Groups, tree guides and sub-agent rows are unchanged.
Pages changed: [[session-row-layout]].

## [2026-11-15] update | Row builder acceptance measurements
Tree guide geometry of all presets compared against main in Edge 157 headless (identical), editor drag, keyboard and focus driven over the DevTools protocol; arrow buttons at an edge are now `aria-disabled`.
Pages changed: [[session-row-layout]].

## [2026-11-15] update | Costs and handover merged with the security rounds and the row builder
`cost-usage-changed` became a signal without payload; the main window reads `cost_report`. The
handover reads the last request from its own tracker in the terminal (the last prompt bar is
gone), the changed files by session id, and its menu entry shows only while another installed
agent can take over. The cost line stays in the peek, after the row builder's load and context.
Pages changed: [[costs-and-handover]].

## [2026-11-15] update | Costs and handover security review
The daily budget and the day its notice last showed moved from localStorage into the protected
`main-prefs.json`, validated by the backend and migrated once. The price file and the ledger are
read with a byte cap instead of a size check before the read. A handover whose new agent never
turned on bracketed paste is no longer pasted; a notice offers to copy it.
Pages changed: [[costs-and-handover]].

## [2026-11-15] update | Agent arena on the hardened worktree code
After merging the security rounds the arena follows the worktree rules of main: worktrees are added with `--no-checkout` and checked out inside, discarding names no `core.hooksPath` of its own and takes a hand-deleted folder's record with `worktree remove` instead of `worktree prune`, `arena_create` refuses share and device paths and marks its worktrees as pending for the cleanup, and arena sessions get no upstream check. Taking over now requires the project folder to be the top of the repository that lists the contestant's worktree.
Pages changed: [[agent-arena]].

## [2026-11-15] ingest | Dictation measurement
Filed the whisper-rs build and speed measurement of 2026-11-12/13 as a source page: libclang and CMake requirements, the cmake crate dropping MSVC optimization flags and the `CMAKE_PROJECT_INCLUDE` fix, the AVX2 baseline, speed, RAM and hand-scored word errors of base and small q5_1.
Pages changed: [[dictation-measurement]] (new), [[local-dictation-research]] (index line), index.

## [2026-11-15] update | Local dictation as built
Hold Ctrl+Shift+Space to dictate into the session active on key down. Documented the states, commands and events, the model download (pinned revision, size, SHA-256, `.part` then rename, Hugging Face hosts only), the audio path and privacy rules, the key handling, the build and CI needs (CMake, C++ compiler, libclang, ALSA headers on Linux) and the platform notes (`NSMicrophoneUsageDescription`, entitlement and IME behavior unverified).
Pages changed: [[local-dictation]] (new), [[overview]], index.

## [2026-11-15] update | Dictation acceptance fixes
A quick tap no longer reads as a blocked microphone (no buffer yet is judged only after 500 ms), each transcript ends with one space so consecutive holds form a sentence, and the page records why the dictation choices stay in localStorage. `release.py` no longer refuses the tracked `.cargo/config.toml` as a hidden build input.
Pages changed: [[local-dictation]], [[release-rollout]].

## [2026-11-15] update | Dictation security and acceptance review
The dictation state and text go out as payload-free signals; the main window reads `dictation_status` and takes each transcript once through the new `dictation_take_text` (queue of 8). The level stays a number payload, with the reason on the page. Every dictation command checks the main window itself. Whether the key is on moved to the backend's `MainPrefs` with a one-time migration from localStorage; the model hash is checked once per run before the first load; a recording without stop ends after the cap plus 5 s and the window stops a stale one when it loads; the status names whether a microphone is there; repeated Space after an early Shift release no longer reaches the program; macOS gets the audio-input entitlement; licenses of whisper.cpp, ggml, whisper-rs and cpal listed.
Pages changed: [[local-dictation]].

## [2026-11-15] ingest | Work tree timeline
Filed the contract of the timeline in the Changes tab: snapshots live in a side repository per
repository below the app data folder (`GIT_OBJECT_DIRECTORY` plus the user's objects as an
alternate), so nothing is written into the user's git folder (measured in `nothing_is_written_into_the_users_repository`).
The key is bound to the session in the backend, steps above 50 MiB per file or 200 MiB together
are skipped, going back is refused while a session in the same work tree works and checks links,
filters, sparse entries, folders and ignored files in the way before the undo point is saved;
snapshots go after a successful close, on quit without restore, and at start for keys not in the
workspace.
Pages changed: [[work-tree-timeline]] (new), index.

## [2026-11-15] update | Agent arena: take-over and discard hardened
Paths into a git folder (any case, trailing dots or spaces, HFS+ ignorables, NTFS short names) and Windows device names are refused, new files are checked against the resolved git folder, links and submodules in the patch and links on the way are refused, new files are opened without following a link and created new, they go in before the patch and are taken back if it fails, the user confirms the exact file list (files that can run code marked), and discarding deletes the folder with `remove_dir_all` before git takes its record. Measured: Win32 trailing dot normalization, `git worktree remove --force` leaving a junction behind, `git apply -R` not restoring bytes under autocrlf.
Pages changed: [[agent-arena]].

## [2026-11-15] update | 0.8.0 integration of costs, handover, arena, dictation and timeline
Merged the four features into one branch. The session start takes one prepared worktree for the
handover and the arena (only the arena's fresh one is removed when its session fails), the
protected main window preferences carry the daily budget, its warned day and the dictation key,
and the terminal keeps the user's submitted lines in one `SubmittedLines` record that feeds both
the handover's last request and the timeline's last prompt.
Pages changed: [[costs-and-handover]].

## [2026-11-15] ingest | Timeline security rework
Measured the git behavior the jump back now relies on (`checkout-index --prefix` into a staging
folder, assume-unchanged entries, `gc` with an alternate, `File::try_lock` per handle) and filed it
as [[timeline-restore-measurement]]. The contract now describes staging plus installing each file
with a canonical check right before the write, the last look before writing (working states read
again, tree built again), symbolic link entries refused, assume-unchanged bits cleared, blob sizes
checked again, the cross-process lock for the clean-up, `gc`, the 2 GiB cap, side repositories of
missing drives kept, coded refusals, the view offered only where snapshots are taken, the prompt
kept only from the waiting state, and the residual risks.
Pages changed: [[work-tree-timeline]], [[timeline-restore-measurement]] (new), index.

## [2026-11-15] update | Timeline step prompt and prune target
The step's prompt is now the last line submitted while the agent waits for a task, fixed when the
working phase begins, so `/clear` or `/model` before the real prompt no longer names the step.
The undo point of a jump back no longer prunes the jump's target.
Pages changed: [[work-tree-timeline]].

## [2026-11-15] update | 0.8.0 integration of the timeline restore hardening
Merged the timeline's restore hardening and step prompt into the integration. The terminal's one
prompt line tracker now feeds two records: `SubmittedLines` for the handover's last request (agent
sessions only) and the timeline's `StepPrompt` (fixed when the work starts). The timeline's
`splitBackendError` with its detail line is the one kept; the arena reads its code from it.
Pages changed: [[costs-and-handover]].

## [2026-11-15] update | Prompt mouse editing: suggestion stays, selection deletes
A click in an agent's prompt no longer moves into Claude Code's faint suggestion (a Right arrow took it); the cursor stops at the end of the typed text and at the first character after the prompt mark. Backspace or Delete with a selection inside the typed text of the cursor's line deletes it (arrows to its end, one Backspace per character); elsewhere the keys behave as before. Read the suggestion's rendering from the Claude Code 2.1.325 binary.
Pages changed: [[prompt-mouse-editing]], [[claude-code-suggestion-reading]].

## [2026-11-15] update | Seven screenshot scenes per release
The README screenshots now come from seven scenes: the overview plus six for the release's most visible features; for 0.8.0 `home`, `queue`, `guard`, `review`, `worktrees` and `row-builder` replace `subagent`, `files`, `team`, `notes` and `settings`.
Pages changed: [[release-rollout]].

## [2026-11-15] update | 0.9.0 integration with the last prompt bar
Merged main (0.8.0 released, upcoming 0.9.0, last prompt bar back) into the integration. The
wave's features move to 0.9.0 in the changelog. The bar no longer keeps a tracker of its own: the
terminal's one prompt line tracker feeds the handover's `SubmittedLines`, the timeline's
`StepPrompt` and the bar, so deleting a selection in the prompt reaches all three alike.
Pages changed: [[costs-and-handover]].

## [2026-11-15] ingest | Sub-agent library and figures
Read `claude --help` of Claude Code 2.1.325 (`--agent <agent>`) and searched the binary for a name
rule (none for agents). Specified and built the sub-agent library: listing global and project
definitions, adding from text, figures (bundled, own images, clipboard) and starting Claude Code as
a definition; duplicates of one name in global and project folders are one row, project first.
Pages changed: [[sub-agent-library]] (new), [[claude-agent-flag-measurement]] (new), index.

## [2026-11-15] ingest | Sub-agent library after review
Read the Claude Code 2.1.325 binary for agent frontmatter fields (hooks and MCP servers apply to
the main-thread agent, untrusted folders skip them, a widening permissionMode is ignored). The
figure became a session's look, the figure row gave way to a start menu, project definitions are
marked and never wear a global figure, new files never overwrite and pick a free name, and the
figure store reads with limits.
Pages changed: [[sub-agent-library]], [[claude-agent-frontmatter-reading]] (new), index.

## [2026-11-15] update | Prompt editing across wrapped rows, resizable settings dialog
Click-to-move and deleting a selection in an agent's prompt now work across the rows xterm wrapped
the cursor's line onto itself (`isWrapped`), with the blank cell a wrapped wide character leaves
dropped from the counts. Prompts the agent wraps or breaks itself (Claude Code's own wrapping,
Shift+Enter) stay single line. A ConPTY recording of Claude Code 2.1.325 confirms that it ends every
prompt row with a real line break, so its prompts are not joined yet. The settings dialog can be resized by its edges and corners, grows to both sides,
is clamped to the window, snaps to device pixels and remembers its size.
Pages changed: [[prompt-mouse-editing]], [[resizable-dialogs]] (new), [[claude-prompt-wrap-measurement]]
(new, raw `2026-11-15-claude-prompt-wrap-measurement.md`), index.

## [2026-11-15] update | Prompt editing in Claude Code's own wrapped input block
Measured Right, Backspace, two blanks at a wrap, a row filled to the edge, a word split inside the word,
a wide character at the boundary, Shift+Enter and the right margin at 50 and 80 columns with Claude Code
2.1.325 through ConPTY (screen rebuilt with an emulator, never Enter). Click-to-move and deleting a
selection now treat Claude Code's input block (mark, indented rows, rules above and below) as one line,
counting a boundary as one character where the screen is certain and doing nothing where a word split,
a wide character or the cursor makes two readings possible. Hidden second blank at a wrap is the
documented residual risk. Gemini CLI is not installed and was not measured.
Pages changed: [[prompt-mouse-editing]], [[claude-prompt-wrap-measurement]].

## [2026-11-16] ingest | Crew column specification
Specified the crew column (sub-agents as still figures with speech bubbles beside the terminal, plinth
color per state, strip fallback, throttle, shared watch store, privacy). Removed the head motion of
figures from the plan. Pages changed: [[crew-column]], index.

## [2026-11-16] update | Sub-agent figures judged per session folder
The crew column and the sub-agent tree showed the neutral initial for every session as soon as
any project overrode a global definition of that name (Hangar's own `.claude/agents` did). They
now pass the session's folder to `runningFigure`, which follows `defsFor` like the session rows.
Pages changed: [[sub-agent-library]], [[crew-column]].

## [2026-11-16] update | Crew plinth carries the name
The plinth became a low round pedestal and shows the sub-agent's name instead of the state word;
the state shows by color alone on screen and stays as a word in the tooltip and accessible name.
Pages changed: [[crew-column]].

## [2026-11-16] update | Show the crew again from the session menu
A hidden crew could only come back through Settings. The session menu and quick access now
offer "Show crew" and "Hide crew" for sessions with sub-agents. Pages changed: [[crew-column]].

## [2026-11-16] update | Row preset "Hangar"
Added the owner's own session row from Hangar 0.8.0 as the first row preset, `hangar`, read from
that app's stored `rowLayout` and checked against its window. Pages changed: [[session-row-layout]].

## [2026-11-16] ingest | Sub-agent models and Codex CLI agent files
Read the sub-agent documentation of Claude Code and Codex CLI, `codex --help` and strings of the
2.1.325 and 0.169.0 binaries (model field, `CLAUDE_CODE_SUBAGENT_MODEL`, `[agents]` defaults,
`-c` overrides, effort names). Added the model per definition, a default model per program for
every session Hangar starts, Codex CLI definitions in the library and copies of the user's
definitions in Codex CLI's folder (marker, backups of replaced files). Pages changed:
[[sub-agent-models-research]] (new), [[sub-agent-library]], index.

## [2026-11-16] update | Sub-agent copies after review
Project folders: only untracked files of a definition's name are replaced (git `ls-files`), never
by a marker's source, and a linked `.codex` skips the folder; the folders come from the backend
(sessions' working folders, stored start places). Backups are named after the definition, a copy
edited by hand keeps naming the original, runs take one lock and report issues with a stable kind
that Settings shows. A marker names only a backup of its own definition, a removal reads the
marker again, and a model change never writes through a linked project agents folder. Pages
changed: [[sub-agent-library]].

## [2026-11-16] update | Seven screenshot scenes for 0.9.0
The README screenshots for 0.9.0 are the overview plus `crew`, `sub-agents`, `timeline`, `arena`,
`costs` and `dictation`; they replace `home`, `queue`, `guard`, `review`, `worktrees` and
`row-builder`. Pages changed: [[release-rollout]].

## [2026-11-17] update | ADR 0012 cross-project messages
Proposed how a session sends an instruction to the session of a partner project in another folder:
partner pairs, sending by hand or through `hangar-send`, delivery as bracketed paste after the
person's approval. Pages changed: [[0012-cross-project-messages]], index.

## [2026-11-17] update | ADR 0012 accepted
The owner accepted the cross-project messages decision; the next step is measuring per catalog
CLI that a pasted message with a header line arrives as one prompt. Pages changed:
[[0012-cross-project-messages]], index.

## [2026-11-17] ingest | Pasted message and sandbox loopback measurement
Live runs for ADR 0012 on Windows with Claude Code, Codex, Pi and Aider: paste plus separate Enter
gives one prompt; bracketed paste also comes on during the trust dialog; Codex's sandbox reaches
127.0.0.1. Pages changed: [[cross-project-paste-measurement]] (new),
[[0012-cross-project-messages]], index.

## [2026-11-17] update | ADR 0012 part 2 as built
Recorded how `hangar-send` was built: a second binary of the app crate copied into its own `PATH`
folder, scoped tokens on the hook endpoint (also without the gate), waiting messages per partner
project with a limit of 5 and a file that outlasts a restart, the hint line with `HANGAR.md`.
Tauri's bundling of the second binary is read from source, not measured. Pages changed:
[[0012-cross-project-messages]], index.

## [2026-11-17] query | README scenes for 0.10.0
The README screenshots for 0.10.0 show `partners` (Send to partner) and `messages` (a waiting
`hangar-send` message) instead of `timeline` and `costs`; `sub-agents` opens the figure picker with
the 25 bundled figures. Pages changed: [[release-rollout]].

## [2026-11-18] query | Connection test of a self-hosted server
Settings > Account tests a self-hosted server in three steps (account API `/keys`, relay `/health`,
WebSocket upgrade on `/v1/live`) and links the self-hosting guide. Pages changed:
[[hangar-account-api]].

## [2026-11-18] ingest | Linux bundling and ADR 0013
Read the Tauri updater and AppImage docs, the bundler's per-platform target filter, the
`DebConfig` of tauri-utils 2.10.2 and linuxdeploy-plugin-gtk's AppRun hook. Filed ADR 0013 (Linux
x64 release, part 1: bundle targets, CI job `linux-bundle`, login shell `PATH`, AppImage
variables for child processes, hidden Linux features). Pages changed: [[linux-bundling-reading]]
(new), [[0013-linux-release]] (new), index.

## [2026-11-18] query | Linux in the release tool
`tools/release.py --linux X.Y.Z` takes the CI artifact `linux-bundles` of the release commit (or a
folder), signs the AppImage locally, verifies the copy and adds AppImage and .deb to
`SHA256SUMS.txt` and the gh commands. Read tauri-plugin-updater 2.14.1: it tries
`linux-x86_64-<bundle type>` before `linux-x86_64`, so `latest.json` gets `linux-x86_64-appimage`
and .deb installations are not offered an AppImage. Pages changed: [[release-rollout]],
[[0013-linux-release]], index.

## [2026-11-18] ingest | Linux desktop notifications
Read the Desktop Notifications Specification 1.3, zbus 5.19 and tauri-plugin-notification 2.8
sources and the notify-rust 4.19 metadata; built `src-tauri/src/notify/` for Linux on zbus directly
and measured it in WSL against a fake server on a private session bus. Pages changed:
[[freedesktop-notifications]] (new), [[0013-linux-release]], [[agent-workflow-features]],
[[windows-toast-notifications]], index.

## [2026-11-18] ingest | First Linux build and WSL run
The linux-bundle job built the AppImage and .deb (glibc 2.34); the AppImage ran in WSLg, found the
agent CLIs on the WSL `PATH` and installed `hangar-send`. Filed
`raw/2026-11-18-linux-appimage-wsl-run.md`. Pages changed: [[0013-linux-release]].

## [2026-11-18] query | README scenes for 0.11.0
The `server-check` scene (Settings > Account, Test connection with a missing proxy rule) replaces
`arena` in the README screenshots for 0.11.0. Pages changed: [[release-rollout]].

## [2026-11-19] ingest | Main window state across restarts
Read the tao 0.37 Windows sources (`WindowFlags::apply_diff`, the `WM_WINDOWPOSCHANGED` and
`WM_SIZE` handlers) and the Tauri 2.12 plugin hooks; the main window now starts hidden and is
restored from `main-window.json` (`main_window.rs`). Pages changed: [[0007-detachable-side-panel]],
index.

## [2026-11-19] query | Link groups of sessions
ADR 0014 accepted: link groups of running agent sessions with automatic delivery inside the
group. Pages changed: [[0014-session-links]].

## [2026-11-20] query | Link groups built
ADR 0014 implemented: every agent session gets the send client, link groups in memory, member
names, introduction, automatic delivery with the loop brake and the toggle, chain marks in the
sidebar and the rail. Choices filed under "As built". Pages changed: [[0014-session-links]], index.

## [2026-11-20] query | Link groups hardened
After the security and acceptance reviews: permissions for the link commands with a contract
test in both directions, stricter readiness for the automatic Enter, the toggle and the brake
checked again when the text is fetched, claim before paste, a budget of 20 automatic deliveries,
a header that names the sender as an agent with an indented text, groups with an agent without
prompts ask first, and a `linkMessage` work log record. Pages changed: [[0014-session-links]],
[[0011-work-log-and-daily-review]].

## [2026-11-20] query | Costs live and morning summary
A "cost" row element (in no template), the link group's cost today in "Edit group", an early
budget warning (default 80 %, each level once a day; `budgetWarnedDay` becomes `budgetWarned`
with a level, old files read as `reached`), and a morning summary of yesterday on the first start
or focus of a day with a short form of the review. Pages changed: [[costs-and-handover]],
[[0011-work-log-and-daily-review]], index.

## [2026-11-20] query | Restore after a crash
An exit marker in the local data folder tells the start whether the previous run quit cleanly,
removed on every quit path (`RunEvent::Exit` and `cleanup_before_exit`, checked in the Tauri and
updater sources). After a crash the window says how many sessions came back and which did not
come back whole. Scrollback every 10 s instead of 30 s; the last prompt is deliberately not saved.
Pages changed: [[session-restore]], index.

## [2026-11-20] query | Quit signals on Unix
SIGTERM and SIGHUP now quit Hangar through `RunEvent::Exit` (`quit_signal.rs`), so a shutdown or
logoff on Linux leaves no exit marker. Known limits added: several debug builds share one marker,
a manual install over a running Hangar ends it through the Restart Manager (read from the NSIS
template of tauri-cli 2.12.4), a marker that cannot be removed shows the notice on every start.
Pages changed: [[session-restore]].

## [2026-11-20] query | Link groups: roles, history and templates
ADR 0014 extended: an optional lead per group with role-specific introductions, the alias
`hangar-send lead` and a header that names the lead; a history of the last 200 messages per
group in memory, read with `link_history`; workspace templates that link their agent sessions
with member names, the lead and "Ask before pasting". Pages changed: [[0014-session-links]],
index.

## [2026-11-20] ingest | Claude Code notification and permission hooks
Read the hooks reference (Notification, PermissionRequest, hook types per event) and measured
Claude Code 2.1.329 in print mode with a local listener: PermissionRequest reaches an http hook
right after PreToolUse, Stop follows a denial. New ADR 0016: report-only notice hooks for every
Claude Code session, private ones included, with a token of scope `Notify` and the attention
reason `permission`. Pages changed: [[claude-notification-hooks-reference]],
[[claude-permission-hooks-measurement]], [[0016-permission-notices]],
[[0008-private-and-team-sessions]], [[0014-session-links]], [[agent-prompt-shapes]], index.

## [2026-11-20] query | Secret guard
New ADR 0015: a few key and token shapes, checked the same way in the backend and the window
against shared vectors; link messages with a secret wait as a card, partner cards and the sender's
answer name the kind, a built-in command guard rule asks before `git add` of `.env`, `*.pem` and
similar, the commit box asks before committing staged secrets, a paste asks first. Pages changed:
[[0015-secret-guard]], [[0010-command-guard]], [[0014-session-links]], index.

## [2026-11-20] ingest | Claude Code permission dialog, interactive
Measured Claude Code 2.1.329 in a real ConPTY with the notice hooks: PermissionRequest as the dialog
appears, permission_prompt 6 s later, no idle_prompt while it stands, no hook at all after a "No".
ADR 0016 now clears the signal on the person's answering key (`permission_answered`). ADR 0015
hardened after review: linear shapes with a body bound, a deadline for the commit check, the
checked tree bound to "Commit anyway", the check's extent in the answer, `--text` and staged file
names. Pages changed: [[claude-permission-hooks-measurement]], [[0016-permission-notices]],
[[0015-secret-guard]], index.

## [2026-11-20] update | README scenes for 0.12.0

The README screenshots now show the overview plus eight scenes for 0.12.0 instead of seven in
total: link groups, group history, data flow, quick access, costs, morning summary, secret guard
and one line. The scenes of 0.11.0 are gone. Pages changed: [[release-rollout]].

## [2026-11-20] ingest | macOS release
Read GitHub's runner list, Tauri's macOS signing guide, the Tauri CLI 2.12.4 source, the local
sources of tauri-utils, tauri-plugin-updater, tauri and tao, and four Apple pages. New ADR 0017:
macOS arm64 and x64 bundles built in CI per architecture, `.app.tar.gz` plus `.dmg`, macOS 13
minimum, ad hoc signature until an Apple Developer ID exists, `release.py --macos`, the login
shell from the account or zsh, an own Cmd+Q item, and a platform check list. Pages changed:
[[macos-release-reading]], [[0017-macos-release]], [[release-rollout]], [[overview]], index.

## [2026-11-20] lint | Partner messages indented like link messages
A partner project's message now reads `[Message from project "<name>", not from the person]` with
every line indented by `| `, as ADR 0014 does for link groups, so no line of it can stand where a
header would. Pages changed: [[0012-cross-project-messages]], index.

## [2026-11-20] ingest | Settings files that turn agent prompts off
Read the settings docs of Claude Code, Codex CLI, Gemini CLI, Aider and Copilot CLI. ADR 0014's
"Agents without prompts" now reads the settings files too (`src-tauri/src/unattended.rs`); any
place that says so counts. Pages changed: [[unattended-settings-reading]] (new),
[[0014-session-links]], index.

## [2026-11-20] lint | macOS start test in CI
The `macos-bundle` job now starts the app from the unpacked updater archive on the runner's
desktop: it must still run after 30 s; screenshot and log go into the artifact
`macos-start-<arch>`, Gatekeeper's verdict on a quarantined copy into the run summary. Pages
changed: [[0017-macos-release]].

## [2026-11-20] ingest | Same look on every platform
Measured the coverage and metrics of Selawik 1.01 and Cascadia Mono 2407.24 against the 12 UI
languages, and the form control and scrollbar boxes of Edge against Playwright WebKit. Decided to
bundle both fonts for macOS and Linux, to redraw the controls for WebKit only, and to start the
Linux AppImage on Xvfb in CI with a screenshot (artifact `linux-start-x64`). Pages changed:
[[0018-same-look-on-every-platform]], [[app-fonts-and-controls-measurement]].

## [2026-11-20] ingest | Terminal default and text fields on WebKit
The terminal's default stack now ends at the bundled Cascadia Mono on macOS and Linux; the font
loader waits for it only where no Windows font of the stack is installed. Text fields, text areas,
date, time and color fields get Chromium's user agent look on WebKit, measured in Edge against
Playwright WebKit. Pages changed: [[0018-same-look-on-every-platform]],
[[app-fonts-and-controls-measurement]].

## [2026-11-20] ingest | Bundled Cascadia in WebKit's stacks only
Measured in Edge that Chromium draws the glyphs an installed Cascadia or Consolas lacks from the
bundled Cascadia when it stands behind them (Arabic 69.14 to 121.88px). The bundled face now
stands in WebKit's `--mono` and terminal stacks only; Chromium keeps the old stack byte for byte.
Noted that Selawik lacks the weights 500 and 650, and the DMA-BUF switch of the Linux start test.
Pages changed: [[0018-same-look-on-every-platform]], [[app-fonts-and-controls-measurement-2]].

## [2026-11-20] ingest | Platform parity for macOS and Linux
Read the objc2 notification bindings, `pmset` output, the kernel's DRM client statistics, amdgpu
sysfs, `nvml.h`, IOAccelerator statistics and tao's Linux badge code. Built macOS notifications
(`notify/macos.rs`), macOS battery state (`power.rs`), GPU figures on Linux (fdinfo, amdgpu, NVML)
and macOS (`ioreg`, machine only); the Linux launcher badge stays hidden. Pages changed:
[[platform-parity-reading]] (new), [[gpu-readings]] (new), [[power-detection]],
[[0017-macos-release]], [[0013-linux-release]], [[session-resources-and-phone-push]], index.

## [2026-11-20] ingest | Linux launcher count and macOS CPU and memory
Read the Tauri bundler's desktop file name, GLib's launch variables and libc's macOS bindings.
Hangar now sends the LauncherEntry count itself on Linux (`launcher_badge.rs`) and reads CPU and
memory of the machine and of each session on macOS (`system_usage.rs`, `proctree.rs`). Pages
changed: [[launcher-entry-and-macos-usage-reading]] (new), [[0013-linux-release]],
[[0017-macos-release]], [[session-resources-and-phone-push]], index.

## [2026-11-20] lint | Review follow-ups for the platform readers
Time limit of 2 s for `pmset` and `ioreg`, `power_state` on a blocking thread, the GPU lock not
held during a reading, the macOS notification center's first access guarded against exceptions,
autorelease pools on worker threads, AppImageLauncher files checked on the opened handle and the
launcher's desktop id worked out on the first count. Pages changed: [[0013-linux-release]],
[[0017-macos-release]], [[power-detection]], [[gpu-readings]].

## [2026-11-20] lint | NVIDIA figures from nvidia-smi instead of NVML
A failed `dlopen` of `libnvidia-ml.so.1` crashed Hangar's process with SIGSEGV on a Linux machine
without the NVIDIA driver (CI, and WSL with the library hidden); the machine figures now come from
`nvidia-smi` in a process of its own, at most every 5 s. Pages changed: [[gpu-readings]],
[[0013-linux-release]], [[session-resources-and-phone-push]], index.

## [2026-11-20] lint | Simpler message cards and the causes of cards that stayed
Card below a session row: one "Send", "Paste only", a close mark, sender and time in one line,
long texts cut with "More". Causes of cards that stayed or hung without a word, each with a test:
endless wait for a working target, no reload after an action, a message gone during the wait, a
claim nobody closed (now runs out after 120 s, no card while its automatic paste runs),
overlapping reads, arm delay per card list.
Pages changed: [[0014-session-links]], [[0012-cross-project-messages]].

## [2026-11-21] lint | Link budget starts again only on a line the person typed
A bare Enter, or arrows and Enter, on an agent's dialog no longer starts a link group's budget
again; only an Enter that sends printable text the person typed does (`ownLineKey` in
`src/links.ts`). Pages changed: [[0014-session-links]].

## [2026-11-21] lint | Dictation with a single key
Settings > Dictation picks the key: right Ctrl (default, also for stored settings without a key),
F8, F9, F10 or Ctrl+Shift+Space. Right Ctrl records after 300 ms with no other key; a shortcut
typed with it (another key, a click, the wheel) leaves no text, and a recording already running is
stopped and its text dropped in the window (`DiscardGate`), since the backend has no cancel
command. F keys belong to the app while dictation is on. Pages changed: [[local-dictation]],
[[overview]], index.

## [2026-11-21] lint | Dictation key default on the Mac
Mac keyboards mostly lack a right control key, so the Mac starts with Ctrl+Shift+Space.
Pages changed: [[local-dictation]].

## [2026-11-21] lint | Bundled sub-agent definitions
Hangar ships twelve sub-agent definitions, embedded at compile time, and places each in
`~/.claude/agents` where no definition of that name exists. A manifest in the local app data
folder keeps the hash of what Hangar wrote: unchanged copies follow new versions, edited ones
belong to the user, deleted ones are not created again, foreign files are never touched. Switch
"Provide Hangar's sub-agents", on by default; off removes the unchanged copies. Settings marks
unchanged copies "From Hangar". The bundled agents are named `hangar-<role>` and set no model;
only Hangar's own agents wear figures, every other agent shows its initial. A name that only
Hangar's copy holds reaches Codex CLI only where the name is free, never a project. Replacing and
deleting a copy move it aside first and check the moved file. A `sandbox_mode` in a Codex CLI
agent file does not override the parent's sandbox (Codex CLI documentation), so none is written.
Pages changed: [[sub-agent-library]], index.

## [2026-11-21] lint | Sub-agent list: sides and views

Settings > Sub-agents splits the list into Hangar's sub-agents and the others with a switch and
shows them as cards or as a table; one click opens an entry's details. Side and view are kept per
computer. Pages changed: [[sub-agent-library]].

## [2026-11-21] lint | Three more bundled sub-agents
Hangar now ships fifteen sub-agent definitions: `hangar-finance` (bookkeeping, tax preparation,
pricing, liquidity; never files or pays), `hangar-contracts` (contract review and drafting,
licenses, insurance; never signs or sends) and `hangar-sysadmin` (Windows, macOS and Linux
workstations and servers; read-only diagnosis first, every change with a rollback). Their default
figures are fixed by name, because the name hash would have repeated another agent's figure;
`hangar-n8n` and `hangar-comfyui` (unreleased so far) get fixed figures for the same reason, and a
test keeps every bundled agent's default figure distinct. `hangar-manager` names and reviews all
bundled roles.
Pages changed: [[sub-agent-library]].

## [2026-11-21] lint | Figures for the newer bundled sub-agents

The owner drew ten more figures: comfyui 1, contracts 1 and 2, finance 1 and 2, n8n 1 to 3 and
sysadmin 1 and 2, shrunk by `tools/figures.py` like the others (its name rule now allows digits,
for `n8n`). `hangar-comfyui`, `hangar-contracts`, `hangar-finance`, `hangar-n8n` and
`hangar-sysadmin` now wear their role's first figure through `ROLE_WORDS`; the fixed picks by name
are gone. The 31 older masters reproduce the bundled files exactly, so none changed.
Pages changed: [[sub-agent-library]].

## [2026-11-21] lint | Face crop of wide figures

A figure that fills the width of its file sits lower in it (comfyui-01, contracts-02, n8n-01 and
others, up to 67 px of 360), so the round face crop showed only hair. `FIGURE_TOPS` lists those
tops, `tools/figures.py` prints them and its test keeps the list equal to the files; the face crop
moves such a figure up by it through `--figure-lift`. `tools/figures.py` takes one source per name,
PNG before WebP, since the masters now come in both formats.
Pages changed: [[sub-agent-library]].

## [2026-11-21] lint | Versions of WSL distributions and retried version queries
A WSL entry now shows its distribution's release, read from the `OsVersion` value WSL keeps per
distribution under `HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss` (measured on Windows 11
Pro 10.0.26300 with WSL 2.7.14.0: `Ubuntu` has `Flavor = ubuntu`, `OsVersion = 26.04`, Docker
Desktop's distribution has neither); `wsl.exe` is still never started for it. The window asks for
missing versions again up to three times, 65 s apart, because a query made while npm swapped a
package (OpenCode's `@opencode/cli` replaces `bin/opencode.exe` in its postinstall, after npm has
written the launcher) found nothing and nothing asked again for the same program list.
Pages changed: [[agent-workflow-features]], [[0003-program-versions]].

## [2026-11-21] lint | Version source of OpenCode 2.x from npm
A copy of OpenCode inside a global npm install of `@opencode/cli` (2.x, what the Windows install
command sets up) checked its updates against the GitHub release of the 1.x line and never saw one.
The catalog field `npm_variants` gives such a copy the npm source of `@opencode/cli`, and the
update runs npm instead of `opencode upgrade`; `opencode-ai` and every other install keep the
GitHub source, so the decision of 2026-11-07 still holds.
Pages changed: [[updates]].

## [2026-11-22] query | README scenes for 0.13.0
The release of 0.13.0 shows Hangar's own sub-agents with their figures in the overview and adds
the scenes `sub-agents` (the settings with "From Hangar" as cards) and `waiting-message` (the
simpler card of a waiting message); `link-history` and `morning` are no longer rendered.
Pages changed: [[release-rollout]].

## [2026-11-22] query | Anonymous usage statistics with opt-in
Decision filed for the optional daily usage report: asked once, off by default, consent in the
backend, counters per UTC day, one report per day for yesterday, allowlists in one Rust file, the
color scheme and viewer theme keys mapped to the schema's 0.6.0 palette names.
Pages changed: [[0019-anonymous-usage-statistics]].

## [2026-11-22] query | Usage statistics: own dev file, steps, fewer writes
Debug builds keep their answer in a file of their own, the answer on disk wins and is checked again
right before a request, font size and shared projects go out in steps, only a failed connection,
429 and 503 are tried again, the windows may count only their own features, and the state is
written on change once a minute instead of on every count.
Pages changed: [[0019-anonymous-usage-statistics]].

## [2026-11-22] ingest | Copilot CLI, OpenCode 2.x and Gemini CLI against the gate recipes
Live runs of Hangar's gate recipes on Windows 11: Copilot CLI 1.0.114 holds edits headless and
interactive and is now team-capable; OpenCode 2.3.2 never calls the 1.x plugin, so the catalog
gains `broken_from = "2.0.0"`; Gemini CLI 0.70.0 skips a system settings file a normal user owns.
New: [[copilot-gate-live-measurement]], [[opencode2-and-gemini-gate-findings]]. Updated:
[[agent-gate-adapters]], index.

## [2026-11-22] ingest | OpenCode 2.x gate and hook research for Cursor, Cline and Gemini
Research found why the 1.x plugin fails on OpenCode 2.x (V2 API, `plugins` folder, shared
background service); a V2 plugin with `--standalone` was measured live with 2.3.2 and Hangar now
uses it from 2.0.0 (2.0.0 to 2.3.1 unmeasured). Cursor CLI has a candidate route, Cline CLI and
Gemini CLI none that leaves the user's setup alone. New: [[opencode2-gate-live-measurement]],
[[agent-hooks-cursor-cline-gemini-opencode2-research]]. Updated: [[agent-gate-adapters]],
[[opencode2-and-gemini-gate-findings]], index.

## [2026-11-22] ingest | Cursor CLI gate measurement
Cursor CLI 2026.11.19, signed in, holds `Write` and `Delete` through a `--plugin-dir` plugin whose
`preToolUse` hook runs `hangar gate-hook cursor pre-tool-use`; measured headless, interactive and
end to end. New: [[cursor-gate-live-measurement]]. Updated: [[agent-gate-adapters]],
[[agent-hooks-cursor-cline-gemini-opencode2-research]], index.

## [2026-11-22] decision | Command guard places `..` after a wildcard part
A `..` after a wildcard part now takes that part back (`*/../.git` is the project's `.git`); a
wildcard that may match `..` itself with parts after it, and a `..` right after a recursive `**`,
cannot be placed and ask. Updated: [[0010-command-guard]], index.

## [2026-11-22] lint | Reasons a worktree stays as causes
`remove_worktree`, `remove_hangar_worktree` and `prune_hangar_worktree` name why a worktree stays
as `{ cause, detail }` (`changes`, `ignored`, `partly`, `unsafeFilters`, `notCheckedInTime`,
`gitFailed`) instead of git's or Hangar's English sentence, and the window words every cause in
its 12 languages; only `gitFailed` carries git's own message. Changes are now read from the status
Hangar runs before removing, so a git with translated messages no longer hides them.
Pages changed: [[agent-workflow-features]].

## [2026-11-22] query | What "Stage all" covers
"Stage all" now leaves files in a merge conflict out and says how many are in conflict. Checked in
the code whether it stages only listed files: it stages every file of the `git_diff` answer, also
those beyond the 500 shown before "more files"; files cut from the status list at 4 MiB are not
staged. Updated: [[commit-history]], glossary, index.

## [2026-11-22] update | Queued messages move into workspace.json
Each `SavedSession` carries an optional `queuedMessage` (at most 20 000 UTF-16 units, checked on
saving and on loading, left out of the file when absent); the workspace commands answer the main
window only. The texts of `queued-messages.json` (0.10 to 0.13) and of `localStorage` move in once.
Updated: [[queued-messages-and-stall-hint]], [[session-restore]], index.

## [2026-11-22] update | Repository paths in agent prompts in git's C quoting
Line comments, `{{file}}` snippets, Files tab mentions for agents and the handover's file list
show a path with a control, separator or bidi character in git's C quoting (`visiblePath`), so a
file name cannot add lines to a prompt or reorder it; `unquotePath` reads `\v`, `\f` and literal
emoji back. Pages changed: [[commit-history]], [[file-viewer]], [[costs-and-handover]], index.

## [2026-11-22] ingest | Codex CLI sub-agent default model measurement
Codex CLI 0.171.0 run live with `codex exec`: the `-c agents.default_subagent_model` and
`-c agents.default_subagent_reasoning_effort` overrides reach a spawned sub-agent; an effort its
model does not list stops the spawn; no model takes `minimal`, every listed one `low` to `max`.
Hangar now offers `low` to `max` and drops a stored `minimal`. New:
[[codex-subagent-model-measurement]]. Updated: [[sub-agent-library]], [[sub-agent-models-research]],
index.

## [2026-11-22] ingest | Agent vendors and licenses
Vendor and license of all 22 catalog agents from their LICENSE files, npm metadata and vendor
terms; the agent descriptions in all 12 languages now follow one pattern (vendor, then "open
source (license)" only where proven), checked by `src/i18n.test.ts`. The Kimi catalog homepage
points to the current `kimi-code` repository. New: [[agent-vendors-licenses]]. Updated:
[[catalog]], index.

## [2026-11-22] ingest | Claude Code agent_id in PreToolUse
Measured with Claude Code 2.1.330 (print mode, haiku, command and http hook): a sub-agent's
`PreToolUse` input carries `agent_id` and `agent_type`, the main agent's does not, and the id
equals the sub-agent's transcript id; Codex documents neither field for `PreToolUse`. The gate now
names the waiting sub-agents on each decision and the crew column marks exactly those; a
decision that names nobody is the main agent's and nothing is guessed any more (the column exists
only for Claude Code, which sends `agent_id` since 2.1.69). New: [[claude-hook-agent-id-measurement]]. Updated: [[crew-column]],
[[claude-http-hook-measurement]], index.

## [2026-11-22] decision | Team reservations: notice for a hold that ended while away
A device that was away when its reservation ran out heard nothing after a restart or a resync,
and a resync even reserved the task again. The engine now keeps its own holds in the state file
(`ownHolds`), checks them against the relay's snapshot and tells each one that is gone once
(`endedAway`). Updated: [[team-service-v1]], index.

## [2026-11-22] decision | Team decisions as shared memory: amendment draft
Checked whether decisions can travel on the current protocol: blobs have no listing or event and
are bound to one epoch, team notes need ADR 0006 phase 2, plain text breaks end-to-end
encryption. Filed a proposed amendment (crypto crate seal path, protocol version 2 with
`blob.list`, `blob.stored`, `blob.delete`, unlogged live hints, limits, removed members, which
agents get the context, why a decision is not a note) instead of a partial build. Updated:
[[0005-team-collaboration]], [[0006-encrypted-project-notes]], [[team-service-v1]], index.

## [2026-11-22] query | Requester's device in `task.release_requested` declined
Checked whether the relay should name the requesting device (a holder) instead of the member. The
app already learns the device from the note's signature, the log has no device names to show, and
the field would break the released apps 0.9.0 to 0.13.0 (`deny_unknown_fields`, reconnect on a body
that fails to decode, replay). Not built. Pages changed: [[team-protocol]], [[team-service-v1]], index.

## [2026-11-22] ingest | Sub-agent formats of Copilot CLI, OpenCode and Gemini CLI
Measured which agent files Copilot CLI 1.0.114, OpenCode 2.3.2 and Gemini CLI 0.70.0 load, in
redirected config folders, with the vendor docs; Qwen Code is not installed. Hangar now copies
the user's sub-agents to the three global folders from those versions on. New:
[[sub-agent-formats-measurement]]. Updated: [[sub-agent-library]], index.

## [2026-11-22] decision | Gemini copies match by `name`; Markdown backups shown
Gemini CLI copies now count a file for a definition only by its `name` or Hangar's marker; a file
of the copy's file name that holds another valid name stays and is reported as `nameTaken`. The
listing carries Hangar's Markdown copies with their backups (`mdCopies`), which the definition's
row names. Updated: [[sub-agent-library]].

## [2026-11-22] ingest | Crew column redesign and paint measurement
The crew column got a round stage with a light ring in the state color instead of the block
plinth, a name tag below it, a speech bubble whose tail continues fill and edge without a seam,
typing dots before the first tool call, a breathing ring for waiting (opacity only) and a two-line
strip. Measured: 0 paints at rest in every mode. Added: [[crew-paint-measurement-2026-11-22]].
Updated: [[crew-column]].

## [2026-11-22] ingest | Message paste in OpenCode and Gemini CLI, hangar-send in the bundles
Measured Hangar's message delivery (bracketed paste with the header line, Enter 80 ms later) in
OpenCode 2.3.2 and Gemini CLI 0.70.0 in a ConPTY: one prompt each, no submit without the Enter,
Gemini CLI's trust dialog takes the paste. Listed `hangar-send` in the AppImage, .deb, .app and
.dmg of the last CI run; a copy without its executable bit is now replaced at startup. New:
[[paste-opencode-gemini-measurement]], [[hangar-send-bundles-reading]]. Updated:
[[0012-cross-project-messages]], [[0014-session-links]], index.

## [2026-11-22] ingest | Claude Code and Codex in one team project
Integration test over the in-test relay with each device's own gate and both agents' real hook
paths (recorded inputs), plus a live run of `claude -p` and `codex exec` against `hangar-server`
0.5.1 in self-host mode: claimed files and reservations hold the other person's edit in both
directions, Claude Code's context names the Codex teammate's file and reservation, Codex gets no
context and learns only from a deny. The short member id's ellipsis reaches agents as `<U+2026>`
(reproduced, red). New: raw `2026-11-22-mixed-team-live-run.md`, [[mixed-team-live-measurement]].
Updated: [[agent-gate-adapters]], [[team-service-v1]], [[overview]], index.

## [2026-11-22] decision | Reservation deny wording; ellipsis in teammate names
The gate's deny reasons name a teammate's reservation as a reserved task ("the file is in a task
a teammate reserved", `Reserved tasks: ["Fix checkout" by "#alice"]`) instead of a session
changing the file, and name both when an edit meets a claimed file and a reservation.
`gate::literal` keeps U+2026, so a shortened member id reaches agents as the window shows it.
Updated: [[agent-gate-adapters]], [[mixed-team-live-measurement]], index.

## [2026-11-22] ingest | Idle loops of the bundled figures
The bundled figures may play a calm idle loop (animated WebP, 160 x 240, 80 frames), chosen in
Settings > Sub-agents > Display ("Figures: Animated / Still", animated by default). Reduced
motion, power saving, a hidden window and a figure off screen show the still file instead; the
face crop and own images never swap. Measured size, place and CPU with three test loops. The crew
figure's button names the sub-agent in full in its tooltip. Added:
[[figure-motion-measurement-2026-11-22]]. Updated: [[sub-agent-library]], [[crew-column]], index.

## [2026-11-22] query | Shared notes phase 2: design and first build
Wrote "Phase 2 design" into [[0006-encrypted-project-notes]] (protocol version 2 with a separate
envelope version, `notes.keys` messages with compare and set, the `notes-keys` record, re-seal
with a new key after every rotation, keychain cache of the newest 12 keys, states, threat model)
and "Phase 2 as built (partial)". Updated: [[team-protocol]] (version negotiation), index.

## [2026-11-22] query | Shared notes phase 2: security review
Security review of the partial phase 2 build. [[0006-encrypted-project-notes]] now requires the
`notes-keys` sender's device to be listed in the verified log (a removed device could plant a key
under an epoch it knew), and takes "renewing" and the need for a new key from the verified log
instead of the relay's answer (a lost record, an unreadable one or a pending rotation left the old
key in use).

## [2026-11-22] query | Recently closed sessions
Filed how "Recently closed" reopens a closed session through the restore path (resume by
conversation id, fresh start on fallback), which sessions it leaves out, its storage in the main
store and the Ctrl+Shift+O shortcut. Updated: [[session-restore]], index.

## [2026-11-23] query | Recently opened sessions
Reworked "Recently closed" into the sidebar group "Recently opened" above New session: every start
records its program and folder, closing updates the entry, open ones are hidden, the first list
comes from the recent folders with the last program, rows show the folder, title or program and a
short relative time, and the × removes an entry. Updated: [[session-restore]], index.

## [2026-11-23] update | README scenes for 0.14.0
The README and the website now show the overview plus six scenes: recently-opened and home are new,
sub-agents shows the crew stage, waiting-message, link-groups and secret-guard stay; data-flow,
quick-access, costs and one-line were dropped. Updated: [[release-rollout]].

## [2026-11-23] update | Free plan is for one person
Owner's decision: Free no longer includes teams, neither on the official service nor on a
self-hosted server; teams need the Team plan or a license, existing teams keep their members. The
app hides team functions for people without a team and links to the pricing page. Updated:
[[0005-team-collaboration]], [[team-service-v1]].

## [2026-11-23] update | Adding sessions to a link group
Running agent sessions in no group can join an existing link group (`add_to_link_group`): from
"Link with …", from "Edit group" and with Ctrl+click on members of one group. Newcomers get the
full introduction, members one that names them. Updated: [[0014-session-links]].

## [2026-11-23] update | Screenshot scenes for 0.15.0
The scene `home` gave way to `link-add` (a session joins an existing link group); the overview now
shows the main bar with the support badge, and `waiting-message` shows a group's introduction to
its lead. Updated: [[release-rollout]].

## [2026-11-22] query | Shared notes phase 2: team vaults as built
Completed "Phase 2 as built" in [[0006-encrypted-project-notes]] (service plumbing, team vaults,
save rule across restarts and on version 1, UI, interop against a real relay of version 2 and one
limited to version 1; the self-hosted server gained `GET /api/v1/projects/{id}/members`).
Updated: [[notes]] (commands, states), index.

## [2026-11-24] query | Hook failed: read ECONNRESET
Traced the repeated `Stop hook failed` and `UserPromptSubmit hook failed` with `read ECONNRESET` on
another PC to the hook endpoint closing silent connections once 8 were open; reproduced in a test
and relaxed the limits for 0.16.0. Updated: [[0016-permission-notices]].

## [2026-11-24] query | Scrollback keeps no printed keys
The saved scrollback now masks every key shape of the secret guard in place (same length, prefix
kept, terminal escape sequences intact) before it is written. Updated: [[session-restore]].

## [2026-11-24] ingest | A repository's settings against Hangar's hooks
Measured with Claude Code 2.1.331 that a checked-in `.claude/settings.json` or
`settings.local.json` with `disableAllHooks`, an `allowedHttpHookUrls` list without the endpoint or
an `httpHookAllowedEnvVars` list without the token switches off or blanks the `--settings` hooks.
Hangar now reads these keys (and Codex project hooks) before a start: `repoSettings` and
`repoHooks` gate states, no Codex trust bypass where the folder has hooks, link groups ask before
pasting for an unsure member. Corrected the Codex and Gemini trust reasoning and the connection
limits in [[agent-gate-adapters]], and stated the notice token's residual risk in
[[0016-permission-notices]]. New: [[claude-repo-settings-hooks-measurement]].

## [2026-11-25] query | README scenes for 0.16.0
The 0.16.0 screenshots replace `link-add` and `recently-opened` with `team-notes` and
`home-glyphs` and show visitor figures in `sub-agents`. Updated: [[release-rollout]].

## [2026-11-25] query | Growing and merging link groups
Members can link further: "Link with …" on a member adds sessions or merges its group with
another, and Ctrl+click on members of two groups merges them, using the existing unlink and add
steps. Ctrl+click is named in the session menu. Updated: [[0014-session-links]].

## [2026-11-25] query | Sub-agent library folders the backend knows
The library listed project definitions from a worktree session's main repository and from the
chosen, not yet started target, while `open_sub_agent` and `set_sub_agent_model` refused them.
`known_folders` now adds the main repository of sessions in Hangar's worktrees; the listing names
the folders that take an open or model change (`editable`). Updated: [[sub-agent-library]].

## [2026-11-25] query | Team protocol version 3: proof of possession and blob.delete
Protocol version 3 in both crates and the app: `welcome.challenge` (only from version 3 on, left
out of the text before), `device.prove` signed under `hangar-team/v1/connection-proof` over team,
holder, key, challenge and version, sent right after `device.keys`; the relay rule
`possession::check_restricted` (unlisted devices restricted on every version, unproven listed
ones on version 3); `blob.delete` for the author, owners and admins (`relay::check_blob_delete`).
The app stores no blob yet, so it deletes none. New: [[0020-proof-of-possession-at-hello]],
[[relay-v3-server-spec]]. Updated: [[team-protocol]], [[team-crypto]],
[[0005-team-collaboration]] (decisions now need version 4), index.

## [2026-11-25] query | Protocol version 3 after the security review
Departing `welcome` with a challenge and `device.keys`/`device.prove` acknowledged there; the
app reads a pending log answer before a refused proof ends the connection; targeted unlogged
messages and join/leave side effects only for connections that count; proof rows only for a key
the log lists, closing the holder's version 2 connections (4401); arrival order per connection;
`check_blob_delete` requires a listed device; corrected the residual risks (no relay identity
binding needed, device identity per relay base). Updated: [[relay-v3-server-spec]],
[[0020-proof-of-possession-at-hello]], [[team-protocol]].

## [2026-11-25] query | Relay version 3 spec: migration numbers
The server already has migrations 0012 to 0015, among them `0014_blobs_member_index.sql` with
`relay_blobs_member`. The proof table becomes the next free migration (0016 when written), and
no index migration is needed. Updated: [[relay-v3-server-spec]], [[0020-proof-of-possession-at-hello]], index.

## [2026-11-25] query | Shared notes under old keys after a removal
Closed a security finding: a removed member who can still push could plant notes with an old
notes key. Notes this computer knew move to the new key after a removal, others under an old key
are marked and "Send to" asks first; old means every team key but the newest, justified without
new ring metadata. Found and fixed on the way: from the 13th key on, writes used the team's oldest
key (cache merged the wrong way round). Residual risk until signed authorship stated.
After review: restoring an unknown old-key note under a new id is refused, a `vault.json` move
learns notes only like a scan, and moving a marked note to this computer asks first.
Updated: [[0006-encrypted-project-notes]], [[team-crypto]], [[notes]], index.

## [2026-11-25] query | Relay version 3 spec: answers to the server implementation
A second `hello` on one connection stays refused, the proof outcome is logged without ids, and
`REQUIRE_DEVICE_PROOF` is read at the start. Updated: [[relay-v3-server-spec]].

## [2026-11-25] query | Team decisions as shared memory (protocol version 4)
Built the ADR 0005 amendment as protocol version 4 and recorded it in a new ADR: decisions sealed
with the newest notes key and signed by the device (`hangar-team-crypto::decision`, vector
`VECTOR_DECISION` recomputed in Python; the label `blob/decision` is gone), `blob.list`, `blobs`,
`blob.stored`, `blob.deleted` and the limits in the protocol crate, the engine's listing, fetch,
record, withdraw and supersede, the owner's or admin's device making the team's notes key ring on
version 4, the agent context with decisions before reservations (10 lines, 1200 characters), and
the Team view's Decisions card with "Send to session". New: [[0021-team-decisions]],
[[relay-v4-server-spec]]. Updated: [[0005-team-collaboration]] (amendment accepted),
[[team-protocol]], [[team-crypto]], index.

## [2026-11-25] query | Team decisions after the security review and acceptance
Decisions are named by writer and id, commands by blob id (M1); a former member's decisions are
marked and never reach an agent's context (M2); the context cuts texts by their length as
written and counts lines that do not fit instead of stopping (M3). Also: decision blobs over 24
KiB are not decoded, waiting decisions keep only what they wait for, listings stop above the
limit (N1); no record while a key change is pending (N2); the context names the full member id
and the relay's date (N3); every invisible character is refused (N4); forks only from current
keys and epoch (N5); the notes key ring is made only without any trace of an earlier one (N6);
Withdraw stores a signed withdrawal before it deletes and asks first (N7). New limits: 50
decisions per member, 24 KiB per decision; decision puts and listings only on version 4.
Updated: [[0021-team-decisions]], [[relay-v4-server-spec]], [[team-protocol]], [[team-crypto]].

## [2026-11-25] query | Team decisions: room at one person's limit, and N5 under an older epoch
Withdrawal records counted toward one member's 50 for 30 days and could block an owner or admin
who withdrew many: the engine now deletes the person's own spare withdrawals first, then records
(also after a relay `limit`), and names one person's limit honestly (`decisionLimitOwn`). A new
test shows a forked decision under an older epoch marks nobody (the check fails under the
mutation that drops the epoch rule). Updated: [[0021-team-decisions]], [[relay-v4-server-spec]].

## [2026-11-26] query | Running sub-agents counted on every session row
Built the sidebar count of running sub-agents per session: one backend thread counts them for
every session with a sub-agent source (folder listing and meta files only, the snapshot's own
status), sends `sub-agent-counts-changed` on a change, and the rows show a round red dot ("9+"
from ten on), the watched session from its own snapshot. Updated: [[agent-workflow-features]]
(item 23).

## [2026-11-26] query | Calmer link groups, package 1 (window only)
Introductions to a session that finished a task now wait like messages; only the first one to a
session that never finished a task keeps the few seconds for a trust dialog
(`AttentionTracker.finishedTask`, `deliveryPatience`). The group label counts messages on their
way, opens a menu (brake with "Allow to go on" as an unchanged `edit_link_group`, lead, edit,
history, unlink); two or more cards below a row form a message stack with "Send all" and
"Discard all"; only the newest introduction of a group shows; link cards lose "Paste only".
Backend needs noted for a later package. Updated: [[0014-session-links]].

## [2026-11-26] query | Calmer link groups, backend part
Built the backend of "groups: simpler and calmer, part 2": the loop brake scales with the members
(3 a minute and 10 in all per member, capped at eight members), the group view tells which part
holds and the budget left, `resume_link_group` releases it and sends what it held, one
introduction per member with a 3 second settle window, no message to members when others join
(only a new lead), merging in one backend step without dropping what waits, owed introductions
instead of a log line, `hangar-send --members`, and remembered groups (composition by workspace
key only) offered again after a restart and linked only once the person confirms. Updated:
[[0014-session-links]] (section "Calmer groups", point 3 amended), index.

## [2026-11-26] query | Calmer link groups, window wiring of package 2
The window parses the new group fields and offers, "Allow to go on" calls `resume_link_group`
(one hint), the menu names the brake's kind, the budget left and owed introductions, the merge is
one `merge_link_groups`, and a bar below the session list offers the groups of the last run
(`RelinkOfferBar.tsx`). The budget's answer to agents no longer speaks of the last minute; offers
name missing members. Updated: [[0014-session-links]].

## [2026-11-26] lint | Version scheme: the updater compares build metadata
tauri-plugin-updater 2.14.1 compares with `semver::Version`'s derived `Ord`, which includes build
metadata, so the reason "the updater ignores build metadata" was wrong; the rule that every release
raises X, Y or Z stays, now justified by SemVer precedence. Found by the Hangar Drive project.
Updated: [[0002-version-scheme]].

## [2026-11-26] lint | Link messages wait for the person's draft
An automatic link delivery sent a half-typed prompt along, because the draft was only known from
xterm's key events and pastes, dictation and IME input never counted. Recorded the cause and the
draft rule (`src/inputDraft.ts`, `autoReadiness` answers `draft`, no limit, card with the reason).
Updated: [[0014-session-links]].

## [2026-11-26] ingest | Codex CLI shell environment policy and HANGAR_SEND
Measured Codex CLI 0.172.0 on Windows with `codex sandbox`: its default shell environment policy
passes only a core set, so `hangar-send` in a Codex session found no `HANGAR_SEND`; `inherit=all`
passes it but alone also hands on names with TOKEN and KEY, which
`ignore_default_excludes=false` and `exclude` keep out. A Codex session with a send endpoint now
gets these `-c` overrides unless the person set the policy (`src-tauri/src/codex_shell_env.rs`).
New: [[codex-shell-environment-measurement]] with its raw record. Updated:
[[0012-cross-project-messages]], index.

## [2026-11-26] ingest | Correction: Codex CLI shell environment policy
The entry above misread the measurement: it ran with the owner's own `inherit = "core"` policy.
Codex 0.172.0's default passes every variable (source at `rust-v0.172.0`), so `HANGAR_SEND`
arrives and Hangar's tokens too. New measurements with a test `CODEX_HOME`: `-c` keys merge into
the file's table, `-c` arrays replace it, profile files merge over the user config, legacy
profiles stop Codex, `inherit=all` plus `include_only` of the core list adds exactly
`HANGAR_SEND`. The built behavior changed with it: an `exclude` of Hangar's tokens without a
policy, `include_only` for a core policy, no sending for a policy that cannot carry the variable.
Updated: [[codex-shell-environment-measurement]] (raw record with a correction section),
[[0012-cross-project-messages]], index.

## [2026-11-26] ingest | Codex project config fails closed
A `shell_environment_policy` in a project's `.codex/config.toml` between the working folder and
the repository root (top level or in a profile table), or such a file that cannot be read as TOML,
now means the Codex session is not offered sending; project layering is not measured. Updated:
[[codex-shell-environment-measurement]] (and its raw record).

## [2026-11-26] ingest | Private notes shared with Hangar Note
The owner decided that Hangar and Hangar Note read, change and delete the private notes at the
same time, in place. Built Hangar's side of the contract notes-shared 1: scope lock, atomic
writes with a rename retry, SHA-256 note versions with a conflict choice in the editor, a folder
watcher for changes made elsewhere, tolerant index parsing, link and stream name hardening.
Created [[0025-notes-shared-with-hangar-note]]; updated [[notes]] (contract of `read_note`,
`write_note`, `delete_note`), [[0004-notes-per-working-folder]] in the index, index.

## [2026-11-26] ingest | notes-shared 1: security review and shared rules
Closed the findings of the security review of Hangar's side: a failed save keeps its text and is
tried again, the lock is refused as a hard link and checked for identity after locking, moves
never replace a file, a version check reads at most 1 MiB + 1 byte, no process-wide wait for a
busy scope, bounded adoption, moves keep a source changed elsewhere, errors without paths. Wrote
the rules both apps follow, with the `stable_id` test vector, into
[[0025-notes-shared-with-hangar-note]] ("Shared rules") and [[notes]]; compare-and-write is
stated as a duty of both apps, not as a guarantee.

## [2026-11-26] ingest | notes-shared 1: second security review
A failed save is handed on without the editor when the person leaves its note or types in
another, stops early at a refusal, lands in General as a last resort and is logged by the backend
without content when even that fails (`note_save_given_up`); stale temporary files are cleaned
only in a real trash folder; moves on Unix take regular files only; the lock identity uses the
128-bit file ID on Windows. Updated [[0025-notes-shared-with-hangar-note]].

## [2026-11-27] ingest | notes-shared 1: save coordinator
The notes panel's single slot for unsaved text kept producing races (a save on its way lost when
the person switched notes and typed). Saving moved to `src/noteSaves.ts`: one slot per note with
its own retries, a brief wait on leaving, copies of unanswered conflicts made once, the General
copy as the last step, and a quit that tries once and copies at once. Updated
[[0025-notes-shared-with-hangar-note]].

## [2026-11-27] ingest | notes-shared 1: fourth security review
The save coordinator shows a note's text still on its way when it is reopened, reports nothing
for a dropped note, and removes an empty leftover copy only at the empty version; moving and
exporting a note wait for its save and refuse with a short hint while it is not on disk. Updated
[[0025-notes-shared-with-hangar-note]].

## [2026-11-27] ingest | Model choice per start and local LLM servers
New decision [[0022-models-and-local-llm-servers]]: the vendor models of Claude Code, Codex CLI and
Gemini CLI and the models of a running Ollama or LM Studio can be picked per start; Hermes Agent
and OpenClaw join the catalog. Facts from the official docs of Ollama, LM Studio, Claude Code,
Codex CLI, Gemini CLI, Aider, Hermes Agent and OpenClaw (URLs in the decision).

## [2026-11-27] ingest | Models per start: catalog page, restore without a lost model
[[catalog]] gains the fields `models`, `model_args` and `local` and the entries Hermes Agent and
OpenClaw. [[0022-models-and-local-llm-servers]] now says that a stored model a file cannot use
costs only the model, that a restore whose model is gone starts with the program's default, and
that `codex resume` takes `-m`, `--oss` and `--local-provider` (source read in the Codex
repository).

## [2026-11-27] ingest | Output rate of a Claude Code session
Own measurement [[output-rate-measurement]] (raw `2026-11-27-output-rate-measurement.md`): final
`output_tokens` on every record of a response, `user` records as the start of a response,
response times and output rates of three main transcripts. [[context-window-measurement]] notes
the poll that now runs every second while a transcript grows.

## [2026-11-27] query | Local models per agent
Checked every catalog agent without a `local` entry, and Hermes against Ollama, in the official
docs and source: which interactive sessions start against Ollama or LM Studio from argv and env
alone. Offered now: Hermes Agent (Ollama as its custom endpoint), Qwen Code and Oh My Pi (both
servers), Copilot CLI (Ollama). New: [[local-models-per-agent]]. Updated: [[catalog]],
[[0022-models-and-local-llm-servers]], index.

## [2026-11-27] query | Local models: {model} in env, Goose
The `local` rule now accepts `{model}` in the args or in at least one env value. Goose joins
against Ollama (`GOOSE_PROVIDER`, `GOOSE_MODEL`, `OLLAMA_HOST`, no args); Goose with LM Studio and
Kimi Code CLI stay out (provider id undocumented; first-launch `/login` not ruled out). Updated:
[[0022-models-and-local-llm-servers]], [[local-models-per-agent]], [[catalog]], index.

## [2026-11-27] query | Local models: review of the new entries
Re-read the cited sources for Hermes, Copilot CLI, Qwen Code, Oh My Pi and Goose; every entry
holds. Added from source: Hermes' TUI refusal of `--base-url` and its first-run prompt when no
provider is configured, Qwen Code's startup auth dialog only without a resolved auth type, and
Goose keeping the saved provider and model on a resume (its source has `--provider` and
`--model` on `goose session`, its docs do not). Updated: [[local-models-per-agent]].

## [2026-11-27] update | Output rate stays on the row
The row's output rate no longer fades: once a session had a measured response, the rate of the
last window with one stays, flagged as not live (dimmed on the row, "Last response" in the peek),
in every state; it survives a fresh read and another conversation id. Below a 260 px title line
the state word gives up its fixed cell before the rate steps back (225 px), so the rate shows at
the default sidebar width. Updated: [[output-rate-measurement]].

## [2026-11-27] update | Reasoning effort per start
ADR 0022 amended: a vendor model may carry `efforts` and `default_effort`, a program `effort_args`
with `{effort}`. Claude Code offers `--effort` low to max for Fable, Opus and Sonnet (not Haiku,
not documented), Codex CLI the levels and default of its own model list through `-c
model_reasoning_effort=<level>`. The flyout opens a model's levels in a submenu; the badge names
the level. Updated: [[0022-models-and-local-llm-servers]].

## [2026-11-27] ingest | Hangar status line
ADR 0023: Claude Code, Qwen Code and Codex CLI started from Hangar show Hangar's status line
(`hangar status-line`, Codex's built-in items in Hangar's order), every other agent a Hangar bar
above the terminal. Measured Codex's `tui.status_line` override, its item ids and the renderer's
timing. New: [[0023-hangar-status-line]], [[status-line-measurement]].

## [2026-11-27] schema | Status line in the owner's look
ADR 0023 amended: the renderer now matches the owner's Claude Code status line (emoji labels,
`[model]`, ` | `, e-mail, cold cache word in the interface language, cache miss causes).
Pages changed: [[0023-hangar-status-line]].

## [2026-11-28] ingest | notes-shared 1: reading rules of Hangar Note's ADR 0005
Hangar reads the shared folder as Hangar Note does since its security review of 2026-11-27: at
most 5000 notes per scope and 5000 records per trash, no index above the 4 MiB read limit
written (`[notes_index_full] `), the first of two entries with the same ID or file name wins, and
titles from `folder.json` and `trash.json` are cleaned of invisible and direction characters in
memory, an unusable one replaced by the file's name while the ID stays. The scope lock opens with
the same share mode as Hangar Note's; on Unix it gained `O_NONBLOCK`. Updated
[[0025-notes-shared-with-hangar-note]].

## [2026-11-28] ingest | notes-shared 1: security review of 2026-11-28
Four low findings fixed: a rename or restore checks the index size before the file moves (N1);
the first write into a note just made expects the empty version and later ones the version
answered, a changed one gets a new note instead of being overwritten (N2); the legacy migration
follows no link, moves without replacing and runs under the scope lock, skipping a held scope
(N3); listing, searching and migrating scopes take Hangar Note's `scope_keys` bound (N4). Hangar
Drive as a third writer of the notes folder noted. Updated [[0025-notes-shared-with-hangar-note]].

## [2026-11-28] query | README scenes for 0.17.0
The 0.17.0 screenshots replace `team-notes`, `home-glyphs`, `waiting-message` and `secret-guard`
with `model-menu`, `status-line`, `team` and `team-decisions`; `link-groups` now shows two
groups picked with Ctrl+click to merge, `sub-agents` the red count on the row, and the overview
model pills, the output rate, the status line and the Hangar bar. Updated: [[release-rollout]].

## [2026-11-28] ingest | ADR 0024: back up project folders with Hangar Drive
Filed the contract agreed with the separate Hangar Drive app: detection through its
`hangar-drive` scheme, the add-folder link with a checked local folder (Hangar Drive confirms),
its public `folders.json` read on window focus and matched part by part, the session menu entry
and the quiet line on each project card, the threat model and what was not verified live
(Hangar Drive's side not built yet). New: [[0024-hangar-drive-integration]]. Updated: index.

## [2026-11-28] ingest | ADR 0024 amended: Hangar Drive 0.2.0 rules
Hangar now offers Hangar Drive only when its scheme is registered and its public `folders.json`
(under `data_local_dir`) carries `drive-folders 1` with `setUp: true`, since 0.1.0 drops links
silently. Mirrored the refusals of Hangar Drive's security review: parts starting with a dot, the
home folder and its direct children, hidden or system folders on Windows (the folder and its
parents below home). The link fires once per click; Hangar Drive's growing pauses stay its own.
Threat model: the list is information, never a permission. Evidence: a read-only check against
Hangar Drive 0.2.0. Pages changed: [[0024-hangar-drive-integration]], index.

## [2026-11-28] lint | Notes ADR renumbered to 0025
Merging main brought [[0022-models-and-local-llm-servers]], [[0023-hangar-status-line]] and
[[0024-hangar-drive-integration]], so the notes decision moved from 0022 to 0025. Renamed the page
to [[0025-notes-shared-with-hangar-note]] and pointed every wikilink and every "ADR 0022" that
meant the notes decision (code comments, tests, wiki) at 0025; mentions of the models decision
stay 0022. Earlier entries of this log link the new name. Pages changed:
[[0025-notes-shared-with-hangar-note]], [[0004-notes-per-working-folder]], [[notes]], index.

## [2026-11-28] ingest | Hangar Note's local channel, contract 1 (Hangar as a client)
Read Hangar Note's contract (`local-channel.md`, its ADR 0002 sections "Detection and start",
"Local channel", "Phases") and its channel, install and CLI code, read only. Checked in the Tauri
2.12.7 source that `app_local_data_dir` is `data_local_dir/<identifier>`. Filed the decision:
detection through `install.json`, start through the command line as checked argv, a client that
sends its token only after a proven hello on the same connection, typed error codes, "Open in
Hangar Note" in the notes menus. The contract's known answers are pinned as tests; one read-only
search ran proven against the running Hangar Note 0.2.0+53. Routing the daily review, capture and
search is left for step 2. Pages changed: [[0026-hangar-note-channel]], index.

## [2026-11-28] lint | Hangar Note channel: findings of the security review
Recorded the hardening after the review: shares and device paths refused by their text before any
look, the program checked for type, owner and mode on Unix, `install.json` and `endpoint.json`
read as regular files with `O_NOFOLLOW | O_NONBLOCK`, a 1 KiB hello body, strict header lines, the
start folder, the unwiped hasher state as an accepted limit; the unsaved text check of "Open in
Hangar Note"; and the rules for routing the daily review, capture and search later. Pages
changed: [[0026-hangar-note-channel]].

## [2026-11-28] ingest | Contract amendment notes-shared 1 (N5, N6, H1)
Recorded the amendment agreed with Hangar Note: temporary names carry at most 64 bytes of the
target's name, one device name rule (COM0, LPT0, superscripts, CONIN$, CONOUT$) for notes and
exports, and U+2028 and U+2029 count as control characters in titles. Pages changed:
[[0025-notes-shared-with-hangar-note]].

## [2026-11-29] ingest | Link messages to a member at its prompt during background work
Recorded the cause of link messages that never reached a Claude Code member with a background
sub-agent: its transcript shows the turns ending (`stop_hook_summary`) while the background
agent's progress line kept the attention state "working", so the delivery waited without a limit
for quiet output. Filed the fix: the existing notice hooks also feed an "at prompt" signal
(`Stop` in, a new turn, a tool or a dialog out), read with `agents_at_prompt`, which makes the
target ready without quiet output. Whether a turn Claude Code starts on its own sends
`UserPromptSubmit` stays unverified. Pages changed: [[0014-session-links]],
[[0016-permission-notices]], index.

## [2026-11-29] lint | Prompt signal: sub-agents, PreToolUse, Enter check, claim
Recorded the review's findings on the prompt signal: events with `agent_id` (background
sub-agents) change neither the prompt nor the main agent's dialog signal, and a cut-off body
still gives the event and `agent_id`; the notice hooks also report `PreToolUse`, which takes the
prompt away before a tool's dialog; the delivery looks for a dialog again before its Enter; an
automatic claim takes the target's prompt until the next `Stop`, in the backend and the window.
Pages changed: [[0014-session-links]], [[0016-permission-notices]].

## [2026-11-29] lint | Prompt signal: held pastes and prompts given back
A paste whose Enter stayed back (`held`) now counts as the person's draft, so no later delivery
sends it along. A claim that sent no Enter gives the prompt back, in the window and, on the
message's hold, in the backend, unless a notice of that session came since the claim. Pages
changed: [[0014-session-links]], [[0016-permission-notices]].

## [2026-11-29] ingest | Routing the capture and the daily review to Hangar Note
Read Hangar Note's additions to contract 1 (`notesRoot` in the hello and in `install.json`,
`source` and an optional `folder` for `capture`) in its `local-channel.md` and its working tree,
read only; they were not committed yet. Filed the decision: the capture and the daily review go to
Hangar Note when its proven hello names Hangar's notes, Hangar's own way only when nothing can have
been written, "Save in Hangar instead" once after an unconfirmed answer, a stopped Hangar Note
started with `hangar-note capture` (text on stdin) only when `install.json` names Hangar's notes.
Recorded the corrected code of a proven 200 that is not understood (not confirmed, not refused).
Pages changed: [[0027-routing-notes-to-hangar-note]], [[0026-hangar-note-channel]], index.

## [2026-11-29] lint | Capture start: started only once a new app proves itself
After the review: a started `hangar-note capture` counts as started only while it runs and a new
run's `endpoint.json` answers a proven hello; until then its exit code is awaited for up to 40 s
(Hangar Note's client waits up to 37 s itself), else not confirmed. One "Save in Hangar instead"
notice per capture, and a "Handing over" hint. Pages changed: [[0027-routing-notes-to-hangar-note]].

## [2026-11-29] ingest | Hangar family in the settings, new note from the sidebar
Recorded the Hangar family in Settings > Updates (Hangar Note and Hangar Drive, "Open" or "Learn
more", fixed product pages through `family_open_page`), the new start of Hangar Drive's window
(its scheme's program without arguments, Windows only; Hangar Drive's single instance and start
behavior read in its code) and Hangar Note's logo beside a session, which starts `quick --folder`
in the session's local folder (Hangar Note's `cli.rs` and `requests.rs` read), with its place
setting. Pages changed: [[0024-hangar-drive-integration]], [[0026-hangar-note-channel]], index.

## [2026-11-29] ingest | Hangar's own install file
Recorded the contract Hangar writes for Hangar Note and Hangar Drive: `install.json`
`{version: 1, exe, appVersion}` in `app_local_data_dir` (paths per platform checked in Tauri 2.12.5
and `dirs` 7 source), atomic and only on change, release builds only, the AppImage image file as
the program, left behind on uninstall. Pages changed: [[0028-hangar-install-file]] (new),
[[0026-hangar-note-channel]] (reference), index.

## [2026-11-29] ingest | ADR 0031: read waiting sessions aloud
Recorded the decision to read waiting sessions aloud through the webview's speech synthesis:
what is spoken per reason, once per state with interrupting, quiet hours, background only,
naming by program and number, the voice filter, storage in localStorage, and the open check of
`speechSynthesis` in WebView2, WKWebView and WebKitGTK. Pages changed:
[[0031-read-questions-aloud]], index.

## [2026-11-29] ingest | Limit rescue and start at the limit reset
Filed the decision: the status line renderer writes Claude Code's limits per conversation into
Hangar's status line folder, the app reads them for its Claude Code sessions, a fixed 90 % share
offers the handover to another installed program, and a reached limit offers a queued message
with a start time at the reset plus 2 minutes, kept in the workspace. Pages changed:
[[0029-limit-rescue]], index.

## [2026-11-29] query | Session recap and test light (ADR 0030)
Recorded the decision for "Where was I?" and the test light: test runs found in the window's
output pass from a table of runner patterns, the recap as an explicit type stored with its
session in `workspace.json`, checked by the secret guard on both sides, and two new row elements
spelled out in the peek. Measured the Vitest 5.1.0 and cargo test summary lines. Pages changed:
[[0030-session-recap-and-test-light]], index.

## [2026-11-29] lint | Session recap and test light: findings of the review
A test run now ends at a runner's start line or the user's input, the 60 s gap is only a
fallback; the recap is placed at the start of the load's line by default and shows while the
session does not work and after a restart; consequences corrected (double drawn part lines,
summaries an agent shows as text). Pages changed: [[0030-session-recap-and-test-light]], index.

## [2026-11-29] query | Sync roots and the sibling environment (ADR 0028 addendum)
Recorded Hangar Drive's three rules for the Hangar family: no Hangar Note or Hangar Drive started
from a sync root (a `.hangar-drive` directory in a folder above the canonical program; any failed
check counts; verbatim and UNC roots), Hangar's own `install.json` written only from outside a
sync root, and siblings started with the user's own environment (`CreateEnvironmentBlock` on
Windows, a short list of named variables elsewhere), never Hangar's. Noted that a checkout of this
repository can itself be a sync root, so the tests judge only their own folders. Pages
changed: [[0028-hangar-install-file]], [[0024-hangar-drive-integration]],
[[0026-hangar-note-channel]], index.

## [2026-11-29] lint | Add-folder link on Windows starts Hangar Drive itself
The review found that the add-folder link still went through `ShellExecuteW`, so Hangar Drive
inherited Hangar's environment and missed the second sync root look. Recorded that Hangar now
starts the scheme's program with the link as its one argument, only for the open command
`"<exe>" "%1"`, and the Linux route through `xdg-open` as a known limit. Pages changed:
[[0028-hangar-install-file]], [[0024-hangar-drive-integration]].

## [2026-11-29] ingest | GitHub issues and pull requests (ADR 0032)
Read gh 2.106.0's help texts (filed as a measurement) and recorded the decision: GitHub through
the user's GitHub CLI, issues as sessions in an issue worktree with an editable first prompt that
marks the issue's text as foreign content, and pull requests pushed only after the click in the
dialog. Pages changed: [[gh-cli-help-measurement]], [[0032-github-issues-and-pull-requests]],
index.

## [2026-11-29] ingest | gh pr create outside a repository (review of ADR 0032)
Measured with gh 2.106.0, no credentials and a proxy that refuses every connection, that
`gh pr create --repo --head` runs outside a git repository; the open question of the ADR is
settled. The review also put the issue title inside the prompt's markers, widened the cleaned
characters and limited the push to the branch. Pages changed:
[[gh-pr-create-outside-repo-measurement]], [[0032-github-issues-and-pull-requests]], index.

## [2026-11-29] lint | GitHub pull requests: findings of the review
The push now checks every push URL against the pull request's repository and refuses programs or
rewrites the repository's own config names for a push; a branch already pushed in the terminal is
not pushed again; a "signed in" counts 60 minutes and ends on a sign-in error of gh; old body
files are cleared; the offers ask only changed sessions, batched. Pages changed:
[[0032-github-issues-and-pull-requests]].

## [2026-11-29] query | Set up a project in one click (ADR 0033)
Recorded the decision for "Set up project": a project `HANGAR.md` that the existing instruction
handover passes after the global one, a template as a data file in the config folder with a
bundled default, check commands detected per project kind, roles named instead of copied, and a
plan per file that the dialog previews before anything is written. Pages changed:
[[0033-project-setup]], [[agent-instructions]], index.

## [2026-11-29] query | Trust for a project HANGAR.md (ADR 0033)
Review found that any cloned repository's `HANGAR.md` would reach the agents as a system
instruction, above the weight of its `CLAUDE.md`. Recorded the fix: only texts whose SHA-256 the
backend allowed (written by Hangar or read in the review dialog) are handed over, as a copy of the
checked bytes; links are never read. Pages changed: [[0033-project-setup]],
[[agent-instructions]], index.

## [2026-11-29] lint | Project setup: findings of the security review
Only the project root's `HANGAR.md` counts at the start as in the dialogs; the copy handed over
holds the delivered text without comments, and comments are removed to a fixed point; texts with
invisible or reordering characters cannot be passed on; an unreadable trust store is never
overwritten and stale copies are removed; residual risk of a process writing to the config
folder recorded. Pages changed: [[0033-project-setup]], [[agent-instructions]], index.

## [2026-11-29] lint | Project setup: second security review
Comment removal is capped at 8 passes and a text that still holds a comment counts as hiding
content; the invisible or reordering block now also covers controls, fillers, separators and
the variation selectors beyond U+FE0F, and U+FE00 to U+FE0F and the zero width joiner are judged
by their neighbours. Pages changed: [[0033-project-setup]].

## [2026-11-29] query | Search across closed sessions (ADR 0034)
Recorded the decision to keep the plain text of closed sessions for the search across
sessions: its own store beside the restore scrollback, cleaned and masked before cutting, bounded
per entry, in total and by age, searched in the backend with cancellation, opened in a read-only
view with "Reopen session", on by default. Pages changed: [[0034-search-closed-sessions]], index.

## [2026-11-29] lint | Search across closed sessions: notice after the first kept history
Added the one notice after the first kept history (unencrypted for 30 days, Keep or Turn off and
delete), stored as `noticeSeen` in the store's settings and reported once by the backend. Pages
changed: [[0034-search-closed-sessions]].

## [2026-11-29] ingest | Hangar's own local channel for Hangar Note
Built Hangar's side of contract 1, phase 2, after Hangar Note's `local-channel` page: the server
with its own proof label, owner-only `endpoint.json`, the contract's checks and slots, and the
routes `sessions`, `send` (a waiting card only, never Enter) and `events` (a long poll, at most 4
at once). Known answers computed with Python and pinned in the tests. Pages changed:
[[0035-hangar-channel-for-hangar-note]], index.

## [2026-11-29] lint | Channel review findings and Hangar Drive's hand-over
After the review of Hangar's channel: a shell takes no `send` (`invalid`), a stopped channel ends
its accept thread, `endpoint.json`'s rename waits up to 500 ms for a reader, and the Unix folder
filter's platform limit is named. After Hangar Drive's session: `folders.json` is read under
`config_local_dir` (Linux differed), and folders with a character Hangar Drive drops a link for are
no longer offered (one list in Rust and TypeScript). Pages changed:
[[0035-hangar-channel-for-hangar-note]], [[0024-hangar-drive-integration]].

## [2026-11-30] lint | README scenes for 0.18.0 and two CI-only test failures

The six scenes beside the overview now show 0.18.0: `github-issue`, `pull-request`, `usage-limit`,
`where-was-i`, `family` and `split`. The first CI run of 0.18.0 found two platform facts the local
checks could not: on a runner signed in as the built-in Administrator (RID 500), Windows writes that
account as `LA` in SDDL instead of its SID, and on macOS CoreFoundation sets
`__CF_USER_TEXT_ENCODING` in every process that loads it. Pages changed: [[release-rollout]].

## [2026-11-30] update | Release folder outside the repository
`tools/release.py` takes the release folder from `HANGAR_RELEASE_DIR` (environment or `.env`),
falling back to `release/` in the repository, so the releases of all projects can live in one
folder outside the repositories. Pages changed: [[release-rollout]].

## [2026-11-30] query | Team routes for Hangar Note (accepted)
Drafted the wire contract of `team/status`, `team/open` and `team/seal` in Hangar's channel as an
answer to Hangar Note's draft `team-routes-contract.md`, with answers to its ten questions, the
event kind `team-changed`, and the decision to adopt Hangar Note's "shared-vault 1" lock after
reading that shared project notes are locked only inside Hangar's process. Agreed with Hangar
Note and reviewed for security; nothing built yet.
Pages changed: [[0036-team-routes-for-hangar-note]], index.

## [2026-11-30] query | Notes panel as a companion of Hangar Note (accepted)
Designed, with the owner's five decisions and Hangar Note's answers on its command line and tokens,
how the notes panel works while Hangar Note is installed: a click opens the note there, "New note"
creates it there, "Edit in Hangar" in a row menu, send, drag and capture stay in Hangar, the list
takes Hangar Note's look through scoped tokens, and two settings (open in, hide the panel). Found
that the panel has no drag and no row menu today; both are new in this design. Nothing built yet.
Pages changed: [[0037-notes-panel-companion]], index.

## [2026-11-30] update | Notes panel as a companion of Hangar Note (built)
Built ADR 0037 and reviewed it before the commit: the panel's mode in `src/notesMode.ts`, the row
menu, the pointer drag onto a terminal, `hangar_note_new`, the `commands` list in `install.json`
and the two settings. Recorded the deviations from the design in a new "As built" section, among
them the folder allowlist that now applies to every Hangar Note launch, which is also an addendum
to the start rules of Hangar Note's channel.
Pages changed: [[0037-notes-panel-companion]], [[0026-hangar-note-channel]], index.

## [2026-11-30] lint | Known answers of the team routes and the length of `by`
Pinned one 200 and one refusal of `team/status`, `team/open` and `team/seal` as tests in
`src-tauri/src/hangar_channel/tests.rs` (`known_answer_team_*`), proofs recomputed with Python.
Hangar now cuts `by` to 256 characters (`project_notes::MAX_BY_CHARS`); recorded in point 9.
Pages changed: [[0036-team-routes-for-hangar-note]].

## [2026-11-30] lint | Cursorless `events` poll lost a change during its wait
A poll with `cursor` `null` asked the log with no cursor at every look, so it never saw an event
logged during its wait and returned a cursor already past it (reported by Hangar Note for
`team-changed`). `NoteSends::wait` now fixes the start at the head of the log when the poll is
accepted; tests in `note_sends.rs` and `hangar_channel/tests.rs` for `team-changed` and
`sessions-changed`. ADR 0036 states no cursorless rule of its own and is unchanged.
Pages changed: [[0035-hangar-channel-for-hangar-note]], index.

## [2026-11-30] update | Cloud providers as a model source (OpenRouter)
New decision [[0038-cloud-model-providers]] (accepted, built on [[0022-models-and-local-llm-servers]])
and synthesis [[cloud-models-per-agent]]: OpenRouter for Claude Code, Codex CLI, Aider, Qwen Code
and Goose; Codex CLI's `-c` provider measured with 0.172.0 (provider taken, 401 from
`/api/v1/responses` with a dummy key); OpenRouter's model list measured (469 models, 409 with
tools, 20 `~` aliases dropped by the id rule). Goose's provider id read from its source at v1.61.1.
Pages changed: [[0038-cloud-model-providers]], [[cloud-models-per-agent]], index.

## [2026-11-30] update | OpenRouter after review: key, restore, pinned addresses, efforts
[[0038-cloud-model-providers]] amended: no process starts without a readable key (also restarts
and restores, which now stay as a placeholder with a translated notice); Aider and Goose get
OpenRouter's address pinned (`--set-env OPENROUTER_API_BASE`, `OPENROUTER_HOST`, new protocol
`origin`); labels lose bidi, zero-width and BOM characters; the model list is single flight;
reasoning efforts `low`, `medium`, `high` for models with `reasoning` in Claude Code and Codex CLI;
no OpenRouter section in the menu without a key. [[cloud-models-per-agent]]: Aider's dotenv
order, ConfigArgParse, LiteLLM's `OPENROUTER_API_BASE`, Goose's `OPENROUTER_HOST`, and what is
known and Unverified about efforts through OpenRouter (sources 17 to 26).
Pages changed: [[0038-cloud-model-providers]], [[cloud-models-per-agent]], index.

## [2026-12-01] update | OpenRouter top models
[[0038-cloud-model-providers]] amended with "Top models": a self-refreshing "Top 20" submenu from
the Data API's week ranking of tool calls (`rankings-daily`, `period=week`, `modality=tool_calling`),
fetched with the user's key from the keychain, mapped to model ids through `canonical_slug` and the
variant suffix, `top-weekly` list as fallback, stored in the config folder, refreshed after 6 hours,
attributed under CC BY 4.0. [[cloud-models-per-agent]]: the Data API's parameters, answer, limits and
license (sources 27 to 29) and a measurement of `/api/v1/models` (canonical slugs, variants,
`most-popular` against `top-weekly`); the Data API itself is Unverified (no key).
Pages changed: [[0038-cloud-model-providers]], [[cloud-models-per-agent]], index.

## [2026-12-01] update | OpenRouter top models: fallback sort and citation
The fallback list now uses `sort=top-weekly` (defined in the OpenAPI schema as "tokens processed
in the last week") instead of the undefined `most-popular`; the attribution follows OpenRouter's
citation line "Source: OpenRouter (openrouter.ai/rankings), as of ..."; `asOf` is kept between
1970 and 9999-12-31. Pages changed: [[0038-cloud-model-providers]], [[cloud-models-per-agent]].

## [2026-12-01] update | Data API measured live, scenes of 0.19.0
The preview fetched OpenRouter's weekly ranking with the owner's key and stored 20 model ids from
the source `ranking`. The README scenes of 0.19.0 are `openrouter`, `notes-panel`,
`github-issue`, `usage-limit`, `where-was-i` and `split`.
Pages changed: [[cloud-models-per-agent]], [[release-rollout]].

## [2026-12-02] query | Hook failed: read ECONNRESET, cause measured
The repeated `PreToolUse:Bash hook failed: read ECONNRESET` came from the AdGuard ad blocker's
network filter, which reset loopback connections to the hook endpoint; a minimal server failed the
same way and both were clean with AdGuard stopped. No change in Hangar.
Updated: [[0016-permission-notices]].

## [2026-12-02] update | Agent icons are all monograms
A license review found that ten agent icons showed vendor marks from Simple Icons recolored and
scaled onto a brand-colored tile. They are replaced by monograms drawn for Hangar, so all 24 agent
icons are monograms now; the sub-agent figures gained notices on their AI origin.
Pages changed: [[catalog]], [[agent-icons]], index.

## [2026-12-02] ingest | Third-party notices generated from the lock files
THIRD_PARTY_NOTICES.md now covers every shipped Rust crate (cargo-about 0.9.3) and npm production
package (`pnpm licenses`) besides the fonts and the hand-written color scheme and dictation parts,
generated by `tools/third_party_notices.py`, checked in CI and shown in Settings > Updates.
Pages changed: [[third-party-notices]] (new), [[third-party-notices-measurement]] (new, raw
`raw/2026-12-02-third-party-notices-measurement.md`).

## [2026-12-03] update | Addresses of the local model servers
Ollama and LM Studio may sit at another port or on another computer in the network: Settings >
Providers takes one address per server (http or https, host and optional port, no credentials,
path, query or fragment), kept in `local-servers.json` in the local app data folder. The probe,
`{base}` of every start and every restore use it; entries without `{base}` (Codex CLI, Hermes
Agent with LM Studio) are offered only at the default address. Pages changed:
[[0022-models-and-local-llm-servers]], [[local-models-per-agent]].

## [2026-12-03] update | Local server addresses after review
A restore of a local model that no longer fits (another address the program cannot reach, a
lost `local` entry, a refused id) is now refused instead of starting with the program's own,
usually cloud, model. Settings name the programs that only reach the default address. Model
names from local servers lose bidi and zero-width characters like cloud names; IPv4-mapped IPv6
loopback counts as this machine, `*.localhost` no longer does. Open: keys from the user's
environment per program. Pages changed: [[0022-models-and-local-llm-servers]].

## [2026-12-03] update | Sub-agent count beside the title
On the owner's request the count of running sub-agents on a session row is now a red dot with
white digits right after the title, in every row layout, instead of a calm accent pill on the
program's badge or the row's corner. It shares the title's room (`.session-name`), so the
row's right parts keep their places; the rail keeps it on the badge's corner, in the same red.
Contrast of the digits: 5.22 : 1 (dark), 5.36 : 1 (light). Pages changed:
[[agent-workflow-features]], [[0014-session-links]].

## [2026-12-03] update | README scenes for 0.20.0

The README and the website show the overview plus six scenes: `local-servers` (Settings >
Providers with an Ollama address on another computer) and `licenses` (the Open-source licenses
dialog searching for xterm) are new; `openrouter`, `github-issue`, `usage-limit` and
`notes-panel` stay; `where-was-i` and `split` are gone. The mock's lead session is now called
"Webhooks", since the red sub-agent dot beside the title cut "Webhook retries" short; the overview
scene now checks that no session title in the sidebar is cut off. Pages changed:
[[release-rollout]].

## [2026-12-04] update | zbus 6 measured and deferred
Tried a port of `src-tauri/src/notify/dbus.rs` and `src-tauri/src/launcher_badge.rs` to zbus 6
(6.6.0), which has no blocking API (every call through `zbus::block_on`). Measured the trial
`dbus.rs` in WSL against a fake notification server (raw/2026-12-04-zbus6-port-measurement.md):
owner, click, close, launcher signal and the owner's loss all arrived, 10 of 10 runs. Deferred
anyway: keyring's Secret Service store and tauri-plugin-single-instance still pull zbus 5, so it
would add a second D-Bus stack, and it was not tried on a real desktop. The code stays on zbus 5;
Dependabot ignores zbus majors for `/src-tauri`. Pages changed: [[freedesktop-notifications]],
[[0013-linux-release]].

## [2026-12-04] update | sha2 0.11 wipes the note channel's hashers
`src-tauri` moved to `sha2` 0.11 with its `zeroize` feature, so the hashers of the Hangar Note
channel's proof key and HMAC now wipe their state and block buffer on drop; a test pins the
feature. Pages changed: [[0026-hangar-note-channel]].

## [2026-12-04] ingest | Claude Code StopFailure measurement

Measured Claude Code 2.1.337 in print mode against a mock server that answers `/v1/messages` with
LM Studio's broken chat template text (HTTP 500 and HTTP 400): `StopFailure` fires instead of
`Stop`, `error` is `server_error` (500, after 10 retries) or `unknown` (400), `error_details` is
absent, `last_assistant_message` holds "API Error: <status> <body>" with the server's words.
Hangar now registers `StopFailure` as a notice hook, counts it as the end of a turn and shows a
failure notice above the session, with the template case explained. Pages changed:
[[claude-stopfailure-measurement]] (new), [[0016-permission-notices]].

## [2026-12-04] ingest | LM Studio chat template rejects a system message
Filed the owner's screenshot of a Claude Code session against LM Studio: the model's GGUF chat
template raises "System message must be at the beginning." on every prompt, LM Studio answers
HTTP 500 and Claude Code calls it temporary. The fix is on the server; Hangar's failure notice now
says so. Pages changed: [[lmstudio-template-system-message]] (new).

## [2026-12-04] update | macOS test job on the Intel image
CI's `check` job runs its macOS leg on `macos-26-intel`, because GitHub gave its `macos-latest`
leg no arm64 runner on 2026-12-03 and cancelled it after 15 minutes (an arm64 bundle job of an
earlier run that day failed the same way); its cache key now names the runner architecture. The
ADR names the two runs and that the unit and integration tests no longer run on arm64. Pages
changed: [[0017-macos-release]].

## [2026-12-05] update | A model keeps a bundled sub-agent Hangar's
The manifest of the bundled `hangar-*` definitions now hashes a copy without its frontmatter's
`model` field, so a model chosen in Settings (or written by hand) no longer turns Hangar's copy
into the user's: it stays "From Hangar", gets new versions with the model's lines carried over as
they stood, and its Codex CLI copy stays careful. Old manifests match unchanged, as no shipped
text ever had a `model` line. A `<name>.md` without a manifest entry that holds the current text
(a model aside) is adopted; why that keeps "a foreign file is never touched" is on the page, as
are the shared agents folder of the main and the preview instance and the fact that the Markdown
copies carry no `tools`, so read-only roles are read-only there only by their prompt. Pages
changed: [[sub-agent-library]].

## [2026-12-05] update | The bundled sub-agents read right in any project
The fifteen bundled `hangar-*` texts were rewritten: short descriptions (about 3,600 characters for
all fifteen instead of about 9,500), "use proactively" only for tester, security and manager, house
rules that defer to the project's own rules and name the instruction files of every target
program, no role named by its file name, one git rule for all. `hangar-researcher` moved from a
`tools` allowlist to `disallowedTools: Write, Edit, NotebookEdit` (Claude Code documentation read
the same day). The page now says which tool fields stay and why, and its two notes on read-only
roles name `disallowedTools`. Pages changed: [[sub-agent-library]].

## [2026-12-05] update | Earlier bundled texts are taken back
A `hangar-*.md` without a manifest entry is now also adopted when it holds a text Hangar shipped
before (`SHIPPED` in `bundled_agents.rs`, from the history of `src-tauri/bundled-agents`), and
then updated in the same run with LF line ends and the user's model kept; the copy hash ignores
CRLF as well as the `model` field. This heals the copies 0.20.x dropped from the manifest over a
model choice: on the owner's machine `hangar-researcher.md` and `hangar-tester.md` held the old
text with `model: sonnet` and CRLF in no manifest, and all fifteen files match a listed hash
(measured read-only). Rule on the page: whoever changes a shipped text adds its new hash and keeps
the old ones; a test names a missing one. Pages changed: [[sub-agent-library]].

## [2026-12-05] update | Arena names the file and the way out
A winner that turns a project folder into a file (`docs/a.md` removed, `docs` new) used to end in a
false `conflict` answer: the copy found the folder where the new file should go. It now refuses with
`arena_folder_became_file` and the relative path, like `arena_file_became_folder`; both deliver the
path as a detail line (`[code] text\n<path>`) and the window shows it in its own sentence. The
"too many files" hint sits on a row of its own, names the contestant's branch and says to commit in
the worktree and merge it; the page warns that discarding the worktree first deletes the branch
(`branch -D`) and with it the commits. Pages changed: [[agent-arena]].

## [2026-12-05] update | A row layout for each line count
The row builder now keeps one layout each for 4, 3, 2 and 1 lines (`src/rowLines.ts`) and a shown
count, picked in the editor's new switch, in the group menu and under View; the "One line" switch
and `oneLineRows.ts` are gone. The page records the standard row of each count and why, why the
editor offers only presets that fit instead of folding longer ones, and the one-time migration of
`rowLayout` and `rowLayoutBefore` to the count of the lines each uses, so the sidebar looks as
before. Pages changed: [[session-row-layout]].

## [2026-12-05] ingest | Hangar without git or Node.js
Read from the code what the window showed when git or Node.js is missing (raw git error in the Changes tab and arena, the shell's error for an npm shim; a real npm shim read on the owner's machine) and filed the new behavior: one cached availability state with a refresh on focus, hidden git areas, `node_missing` before an npm agent starts. Pages added: [[missing-git-and-node]].

## [2026-12-05] update | npm shims and the PATH of a running process
Read real npm shims: `opencode.cmd` starts a native program, `codex.cmd` needs Node.js (raw/2026-12-05-npm-shim-node-measurement.md). The Node.js check now reads the shim. Filed the Microsoft Learn statement that a process keeps its environment block and children inherit it, so the texts ask for a restart of Hangar. Open: macOS placeholder git. Pages added: [[npm-shim-node-measurement]]. Pages changed: [[missing-git-and-node]].

## [2026-12-05] update | A box instead of the link group's bracket
In the expanded sidebar a link group's members that follow each other now sit in a box in the
group's color with a head (chain, "Link group · N", messages on their way, chevron), instead of
the thin bracket beside the tree guide, which got lost there; the owner chose the box on
2026-12-05. The tree guide runs on through the box, the box folds to its head (waiting and working
counts, waiting messages), the fold survives a restart under a key from the member names, and the
frame is dashed while the brake holds. A group that forms or grows pulls its members together
once at the topmost member's place; after that the person's order stands, with one box per run.
Pages changed: [[0014-session-links]].

## [2026-12-05] ingest | Slash command tables of Claude Code 2.1.337 and Codex 0.174.0
Measured the installed executables (strings only, no session): Claude Code has `/effort`,
`/plan`, `/diff`, `/memory`, `/mcp`, `/rewind`, `/resume` besides the first five, but no `/review`;
Codex 0.174.0 has `/plan`, `/diff`, `/review`, `/permissions`, `/mcp`, `/init`, `/resume`. The
built-in lists grew to 12 (Claude Code) and 11 (Codex) entries with ten new label keys, most used
first, replacing commands last; `/clear` and `/new` ask first, `/resume` and `/rewind` open
the program's own chooser. Pages changed: [[agent-commands]],
[[agent-commands-extended-measurement]].

## [2026-12-05] ingest | OpenRouter and local servers through a probe server
Copilot CLI, Hermes Agent, Pi and OpenCode were started against a local probe server with dummy keys
and isolated homes (raw record, source page). Copilot CLI, Hermes Agent and Pi are now offered for
OpenRouter, Oh My Pi and Kimi Code CLI from their docs; OpenCode was left out (silent model
substitution, shared `OPENCODE_CONFIG_CONTENT`, 1.x and 2.x). The catalog gained `model_sources_not`
with seven fixed reasons and Settings > Providers a table of agents against sources. Pages changed:
[[provider-probe-measurement]], [[cloud-models-per-agent]], [[local-models-per-agent]],
[[0022-models-and-local-llm-servers]], [[0038-cloud-model-providers]].

## [2026-12-05] ingest | Agent skills research and the skills area
Research on the Agent Skills format, the folders and switches of 13 CLIs, installers and security was filed (raw record, source page). ADR 0039 decides a Settings > Skills area for version 1: read-only inventory from the catalog's new `skill_dirs`, switches only for Claude Code and Codex CLI, own groups, agents as workers; installer and manifest later. Pages changed: [[skills-research]], [[0039-skills-area]], [[skills-area]].

## [2026-12-05] ingest | Claude Code managed settings and CLAUDE_CONFIG_DIR
Read the docs for where managed settings lie and how they rank (raw record, source page). The skills area now reads managed `skillOverrides` (no switch for such a skill), follows `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, follows links into known skills folders and sets a damaged groups file aside. Pages changed: [[claude-managed-settings-reading]], [[skills-area]], [[0039-skills-area]].

## [2026-12-05] query | Second brain
Decided and built the project's second brain: a 3D brain of folders, files and notes with note
links and files changed together, live agents as cores and impulses, own WebGL2 renderer. After
the owner's review it moved out of the home view into its own view in the body, opened from a
button beside home and above the session, with a project chooser and an optional minimap docked
in the sidebar; the backend command now takes a folder, read only when the backend knows it
(sessions, favorites, recent places). Measured layout (57 ms for 1500
neurons), impulse step (0.09 ms) and the frame rates in Chrome on the README mock. Pages changed:
[[0040-second-brain]].

## [2026-12-05] query | Second brain: review fixes
The minimap draws 10 frames a second whatever moves; a folder read again keeps its last graph
and asks once more after "still being read"; the minimap comes back after a lost GPU context;
the light theme draws far points and the dust as fine ink; narrow views step back so the brain
fits. Pages changed: [[0040-second-brain]].

## [2026-12-05] query | Second brain: row button, quieter synapses, group heights
A brain button in each session row's hover actions opens the brain on that session's folder;
synapses are drawn at about half their alpha and impulses run at 2.4 instead of 0.75 units per
second, at the owner's request; the docked minimap's section takes its height from a splitter
like Recently opened and New session. Pages changed: [[0040-second-brain]].

## [2026-12-05] query | Second brain: shapes
Six shapes for the second brain (brain, galaxy, tree, sphere, double helix, nebula), chosen in the
settings and switched in the big view, neurons gliding into the new shape; `project_brain` sends
the time a file last changed for the helix. Layout times measured (nebula 105 ms for 1490
neurons). Pages changed: [[0040-second-brain]].

## [2026-12-05] query | Costs beyond Claude prices
The cost overview prices Claude Code runs against OpenRouter from OpenRouter's model list, names
running programs whose usage Hangar cannot read instead of showing zero, and shows what the stored
OpenRouter key spent (in credits). Codex and Gemini CLI stay unread; the next steps are filed.
Pages changed: [[openrouter-usage-reading]] (new), [[codex-usage-reading]] (new),
[[costs-and-handover]].

## [2026-12-06] query | Second brain: search that flies, today's afterglow, the card
The search ranks a neuron's own name first and flies the camera to the best match (Enter and the
arrows step on, a jump under reduced motion); files changed on the local day glow softly after,
kept apart from the impulses so they cost no frames; a click opens a card at the neuron that
follows a drag and passes the file on as `@path` to an agent of the project or starts a new
session with it. Pages changed: [[0040-second-brain]].

## [2026-12-06] query | Folding the sub-agent tree
The sidebar's sub-agent tree folds through a head line with the groups' chevron and the number of
sub-agents; folded, it marks quiet ones (`stale`), the only status besides running and finished.
The fold is kept per session by workspace key in the layout and survives a restart. Pages changed:
[[agent-workflow-features]].

## [2026-12-06] query | Findable settings, simple mode and shortcut overview
One catalog of every setting feeds a search in the Settings header, a simple mode with 15
essential settings (on by default, "Show all settings" remembered) and single settings in quick
access, which also lists recently used entries first. A shortcut overview opens with "?" outside
terminals and fields. Pages changed: [[0041-findable-settings-and-shortcuts]] (new).

## [2026-12-06] ingest | Claude Code menu by use, own commands
The Claude Code command menu follows the owner's use counts: `/compact`, `/model`, `/doctor`,
`/login`, `/context`, `/usage`, `/rewind`, `/resume`, then `/exit` and `/clear`, which ask first.
`/doctor`, `/login` and `/exit` measured as commands in the 2.1.337 binary, the use counted in the
local transcripts; filed as a raw record and source. The label keys `effort` and `memory` stay
valid for own profiles. A new section "Deine Befehle" lists the person's own skills and command
files, read from frontmatter only with the skills area's rules. Pages changed:
[[claude-code-menu-commands-measurement]] (new), [[agent-commands]],
[[agent-commands-extended-measurement]], [[skills-area]], [[0039-skills-area]].

## [2026-12-05] decision | Daily use with many sessions
Away sentence per row, waiting tour with a button, pinned sessions and calm mode filed as an ADR.
Pages changed: [[0042-many-sessions-daily-use]] (new).

## [2026-12-06] decision | Pins and marker icons beside the workspace
`pinned` and `icon` moved from `workspace.json` into the companion file `session-marks.json`, so
every Hangar up to 0.20 still reads the workspace; the recently opened list keeps the icon.
Pages changed: [[0042-many-sessions-daily-use]].

## [2026-12-06] query | Appearances and accent color
Seven appearances instead of light and dark (the light one revised from white to light gray), an
accent color in five choices, a system pair, Hangar's terminal palette per appearance and a test
that computes every token pair's contrast for every appearance with every accent. Pages changed:
[[0043-appearances-and-accent]] (new).

## [2026-12-06] query | Appearances: review fixes
"System" in the appearance menus names what it would show, not the fixed appearance on screen; the
state colors' defaults and their breath follow the appearance's own `--ok` and `--error`; the
appearances are in quick access and in the settings catalog; `data-accent` is gone (no rule read
it). Pages changed: [[0043-appearances-and-accent]].

## [2026-12-06] decision | What a pane of the split view shows
Recorded ADR 0044: a split pane can show a session, the active session's sub-agents or the
second brain, each view in at most one pane and one pane always left for the sessions, stored per
snap layout in the layout. Pages changed: [[0044-pane-content]], index.

## [2026-12-06] update | Pane content: narrow panes and the sub-agents notice
ADR 0044 now records that the brain steps back to fit a narrow pane up to its own `FIT_MAX`, apart
from the zoom limit, and that the sub-agents pane tells a program without sub-agents from one that
lacks them for now through a new `subAgents` flag in `ProfileView`. Pages changed:
[[0044-pane-content]], index.

## [2026-12-06] query | Hardening of the release and tool scripts
`tools/release.py` now refuses to run without `-I`, fingerprints the Tauri CLI before the build and
compares it before the signer starts, aborts when the key file is readable by anyone besides the
owner, SYSTEM and the Administrators (failing closed on a foreign owner, a missing access list and
unreadable entries), reads the key password from the Windows credential manager
(then the console; the unencrypted-key flag is gone), records the release hashes after each collect
for the new `--verify X.Y.Z`, also checks `pnpm-workspace.yaml` and `.npmrc` above the repository,
takes only successful CI runs and single-quotes the printed PowerShell commands. `ci-linux.sh`
refuses to empty `/`, the home folder or a folder without its marker file `.hangar-ci-copy`
(an existing copy folder needs that file once: `touch ~/hangar-ci/.hangar-ci-copy`) and skips
`.env.*`. The README screenshot tool talks to the browser over a pipe instead of a TCP port, and
the notices tool no longer finds programs in the working folder. Pages changed:
[[release-rollout]] (new section "Script checks").

## [2026-12-06] ingest | Project plugins of OpenCode and Pi, gate security wave
Measured without model requests whether OpenCode 2.4.4 and Pi 1.8.0 load plugins a project brings
along into the process that runs Hangar's gate (OpenCode: yes, unasked, from every folder above,
before Hangar's; Pi: after project trust, working folder only). Such a folder now gets no gate.
Filed the gate fixes of the same wave: block only for `hangar-too-long` with the count of what is
not shown, shell commands that are no text blocked, `HANGAR_GATE` read once at load, cleanup
never following junctions. Pages changed: [[opencode-pi-project-plugins-measurement]] (new),
[[agent-gate-adapters]], [[0010-command-guard]].

## [2026-12-06] ingest | Easy start
Filed [[0045-easy-start]]: the guided first start, empty views with their next step and the
one-click install. Checked the vendors' own pages for the two commands that matter most: Claude
Code's setup page lists `curl -fsSL https://claude.ai/install.sh | bash` and
`irm https://claude.ai/install.ps1 | iex` and says to open a new terminal afterwards (PATH);
Codex's README lists `curl -fsSL https://chatgpt.com/codex/install.sh | sh` and
`powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"`.
Pages changed: [[0045-easy-start]] (new), [[catalog]].

## [2026-12-06] query | Owner-only data folders on Unix
On Linux Tauri creates the app data folder with the umask's mode when it builds the window, so
Hangar Drive refused the notes below it under `umask 002`. A plugin now creates the app data
folder and `notes/` with 0700 before any window and pulls existing own, real folders to 0700;
links, files and foreign folders stay as they are. Pages changed: [[0004-notes-per-working-folder]].

## [2026-12-06] query | Model presets in the start flyout
The flyout of a program row gets "Fast and cheap", "Thorough" and "Local and private" as one-click
picks, resolved from the program's own model list and the running local servers, with preferences
in `src/modelPresets.json`. Pages changed: [[0022-models-and-local-llm-servers]].

## [2026-12-06] ingest | Simplicity wave: overview and trust
Filed what the "Einfachheit: Übersicht und Vertrauen" work added to existing knowledge: the
calm today card and the turn count of the daily review, a cost hint per session (off by default,
why), the timeline slider over the steps, and the push events split into questions and approvals
(on) against finished turns and programs (off), with the migration of an older `push.json`. A
decision at the agent gate counts as a question for the push. Pages changed: [[0011-work-log-and-daily-review]],
[[costs-and-handover]], [[work-tree-timeline]], [[session-resources-and-phone-push]].

## [2026-12-06] query | README scenes for 0.21.0
The README screenshots now show the features of 0.21.0: the Second Brain, the split view with a
sub-agent's log, the themes, the skills settings, the model quick picks, the today card, the guided
first start and the command menu. The six scenes of 0.20.0 are gone. Pages changed:
[[release-rollout]].

## [2026-12-07] ingest | Llama (llama.app) and Strata as local servers
Read the Llama API page (`llama.app/docs/api`) and Strata's `docs/AI_REFERENCE.md` and
`docs/DETAILS.md`; measured Claude Code 2.1.339, Codex CLI 0.174.0 and Aider 0.86.2 against a local
probe server. Filed: the two servers, how each is found (Llama by `/v1/models`, Strata only by its
own `strata:` metrics so a foreign service on port 8080 never counts), which agents are offered,
the carried-over reasons, the marks and their licenses, and what stays [UNVERIFIED]. Pages
changed: [[0022-models-and-local-llm-servers]], [[local-models-per-agent]], [[catalog]].

## [2026-12-07] ingest | Traffic light for local models
Read LM Studio's REST docs (`GET /api/v1/models`: `size_bytes`, `architecture`, `max_context_length`)
and filed the design: the light per local model, the need formula and its assumptions, the sources
of sizes and of the video memory per platform, what is unverified (macOS, Linux on real hardware,
llama.app and Strata sizes). Pages changed: [[local-model-fit]] (new), [[0022-models-and-local-llm-servers]].

## [2026-12-07] ingest | Installing models from Hugging Face
Read Hugging Face's API (list with `expand[]`, `Link` cursor, recursive tree, rate limit headers)
and Ollama's Hub page, LM Studio's download and status REST pages; measured Ollama 0.40.21 on
Windows with two tiny models (pull stream shape, delete, error inside a 200 stream, closing the
connection ends the pull) and removed both again. Filed: the dialog's rules (what is offered and
what not), the variant grouping and recommendation, the two programs' protocols, the installation
state, the security checks, and what stays [UNVERIFIED] (LM Studio against a real server, resume
after a cancel, Ollama's minimum version, error texts on other versions). Pages changed:
[[model-install]] (new), [[0022-models-and-local-llm-servers]], [[local-model-fit]].

## [2026-12-08] ingest | Model install: LM Studio and Ollama measured
Ran LM Studio's download and status endpoints against its local server with a 26.7 MB model
(start, status with a fractional speed, same job on a second ask, `already_downloaded`, unknown job
and quantization errors, quantization names without `UD-`), measured that an Ollama pull resumes
after its connection was closed, and that Hugging Face's registry refuses sharded tags for Ollama.
Test models removed again. Pages changed: [[model-install]].

## [2026-12-08] ingest | Model install: what each program can take
Ollama is offered no sharded variants and told how many were left out; LM Studio gets `UD-` names
without the prefix (and only the plain name where both exist); an LM Studio job that stalls ends
with its own error; the variant cache keeps parsed results. Pages changed: [[model-install]].

## [2026-12-08] query | Calmer crew: cards, order, results, sizes, side
The crew column got compact cards as the default size, rows and the earlier figures as choices,
a side setting and a calm look (always in calm mode, which now keeps the crew). Waiting sub-agents
stand first and alone carry a highlight and a View button to the gate's decision card; the main
agent heads the team, flat below it, since the transcript names no parent. File chips come from
the newest tool calls collected in memory and are display only (no outside way into the second
brain). Finished sub-agents say their result sentence for a minute and then leave the crew and the
tree; ones finished before Hangar saw them never show. Pages changed: [[crew-column]].

## [2026-12-08] query | Crew: fold, file chips into the brain, cost per sub-agent

The crew column folds to a 40 px bar with the count and a waiting dot (`Layout.crewFolded`, not a
setting). File chips open the second brain at the session's folder and search the file
(`focusPath` on `BrainPage`). The sub-agent snapshot carries `cost` per agent, summed per
transcript file by the cost overview and left out while a response has no price. Pages changed:
[[crew-column]].

## [2026-12-08] query | Second brain: eight shapes, seven designs, panning
Eight new shapes (city, solar system, coral reef, mycelium, crystal, constellations, atom,
swarm), each with its own dust from the project, all in the shared frame. Designs as a data
table, free to combine with any shape, stored as `brainDesign`; Thermal colors by age. A right
drag or two fingers pan within a limit; double-click, Home or 0 bring the first view back. Calm
mode stills the brain. Pages changed: [[0040-second-brain]].

## [2026-12-08] update | Resizable dialogs, model menu rows, Add model cards
Every `Dialog` is now resizable through a frame around its panel; the model menu got grouped rows
with size, a "loaded" tag, dots plus word, an order by fit and a filter; "Add model" shows one card
per repo with a light summary and the recommended variant, and a variant table with quality words.
Pages changed: [[local-model-fit]], [[model-install]], [[resizable-dialogs]] (from the settings
dialog to every dialog).

## [2026-12-08] ingest | Unsloth and hints for an off server
Unsloth is the fifth local server (marker `/api/liveness`, key in the OS keychain, three agents), and
an off server now says when its program runs without it (process list, LM Studio startable). Pages
changed: [[0022-models-and-local-llm-servers]], [[local-models-per-agent]], [[catalog]].

## [2026-12-08] ingest | Unsloth: key bound to its address
The Unsloth key is sent only to the address it was entered for, Aider is not offered for Unsloth,
and a start of LM Studio's server runs one at a time. Pages changed:
[[0022-models-and-local-llm-servers]], [[local-models-per-agent]], [[catalog]].

## [2026-12-09] decision | Work states
"Recently opened" also keeps groups of sessions with their panes and link group and opens them
again with one click. Pages changed: [[0046-work-states]], [[0014-session-links]] (unchanged, used).

## [2026-12-09] ingest | A key for every local server
Ollama, LM Studio, Llama and Strata may have an API key like Unsloth (account `local_<server>`,
bound to the address, sent only after a 401 or 403); what each server's docs and source say about
keys is filed with the per-agent catalog table. Pages changed: [[0022-models-and-local-llm-servers]],
[[local-models-per-agent]], [[catalog]].

## [2026-12-09] update | Keys for local servers: retry rule, keyless entries, Add model
A server that refuses the key is not asked with it again until a refresh; programs that pass no key
are not offered for a server that answers only with one; "Add model" and removal send the bound
key after a 401 or 403 (`keyRefused`). Pages changed: [[0022-models-and-local-llm-servers]],
[[local-models-per-agent]], [[catalog]].

## [2026-12-09] update | Skills area: the window
The Settings page is a list of cards now: one line per skill, details on request, a filter beside
the search. Pages changed: [[skills-area]].

## [2026-12-09] update | Twelve appearances, nine second brain designs
Sage, Blossom, Ocean, Plum and Espresso join the appearances, Aurora and Kintsugi the designs of the
second brain. Pages changed: [[0043-appearances-and-accent]], [[0040-second-brain]].

## [2026-12-09] update | Security review of the whole project
Four reviews (processes and guards, file and IPC boundary, network and teams, supply chain) and the
fixes: snapshots run no submodule filter, project links are checked before they are followed, a
team vault stays locked when its file says solo, team decisions end with the team, a refused local
key is not sent again, unknown programs ask before pasting, bundles for publishing use no cache.
Pages changed: [[0006-encrypted-project-notes]], [[0014-session-links]], [[0021-team-decisions]],
[[0022-models-and-local-llm-servers]], [[claude-repo-settings-hooks-measurement]],
[[opencode-pi-project-plugins-measurement]], [[timeline-restore-measurement]], [[agent-arena]],
[[agent-gate-adapters]].

## [2026-12-09] update | README screenshots for 0.22.0
The overview plus seven scenes: crew, second brain, work states, local models, local servers,
themes and skills. Pages changed: [[release-rollout]].

## [2026-12-10] update | Motion inside the second brain's shapes
Planets circle the sun by Kepler's third law with their moons, the sun turns, electrons circle on
their orbit planes, the galaxy turns with a faster bulge and swaying arms; the rest stays still,
with the reasons. Pages changed: [[0040-second-brain]].

## [2026-12-13] ingest | Code signing vendors read again
Prices and requirements from the vendors' own pages; Certum Open Source fits the local build best.
Pages changed: [[code-signing-research]].

## [2026-12-13] ingest | Hangar on GNOME and KDE in a virtual machine
Both desktops on Wayland and X11 work; closing minimizes where no notification area icons are shown.
Pages changed: [[0013-linux-release]], [[agent-workflow-features]].

## [2026-12-17] maintenance | Bug sweep across the app
A file chosen in the detached panel's tree now reaches the main window (`fileChosen`), so a snippet's `{{file}}` works there too; the notes panel saves and titles an open note when the focus leaves it but keeps it open, so later input still expects the version read last.
Pages changed: [[notes]].

## [2026-12-18] ingest | Software rendering in a Linux VM
Measured Hangar in a VM without 3D acceleration and how WebKitGTK names its renderer; Hangar now saves energy where it draws without a graphics processor.
Pages changed: [[software-rendering]], [[software-rendering-measurement]], [[power-detection]].

## [2026-12-18] schema | Settings sync and community gallery decided
Decided settings sync through the account with end-to-end encryption and a curated community gallery, both with their server API for the website.
Pages changed: [[0048-settings-sync]], [[0049-community-gallery]].

## [2026-12-18] update | Crew column redesign
Cards became lit portraits that show the state at the figure, commands are said in words, numbers moved to the tooltip, the org-chart lines went, and each size holds its own number of sub-agents.
Pages changed: [[crew-column]].

## [2026-12-18] decision | What did the agent see?
ADR 0047: a list per Claude Code session of the files, folders, commands and web pages the conversation sent to its provider, with marks for secret files, outside paths and secrets in calls or results; Codex and other programs are left out because their logs cannot be tied to a session.
Pages changed: [[0047-what-the-agent-saw]].

## [2026-12-18] ingest | Hangar Backup in the Hangar family
Recorded Hangar Backup's line in Settings > Updates: only "Learn more", opened through `open_web_url` with the GitHub repository until the product site has its page.
Pages changed: [[0026-hangar-note-channel]].

## [2026-12-18] ingest | Seen model in "Recently opened"
The list now names the model a session really ran with (newest transcript response), the chosen model stays first and the only start option; programs whose model Hangar cannot read show none.
Pages changed: [[session-restore]].

## [2026-12-18] update | Community gallery built
The gallery of ADR 0049 is in the app: list, search, whole content before taking, new file only, second confirmation for entries that can run things, sharing with the secret guard and home folder replaced, "My entries" with status and pending update. Deviations (install record file, no update diff, sharing inside the gallery window) are in the ADR's "As built" section.
Pages changed: [[0049-community-gallery]].

## [2026-12-20] update | Community gallery: stricter review and record
Comments can no longer hide list entries in the front matter, fenced shell blocks and unknown fields are risky, TOML escapes are checked as read, more home folder forms become `~`, comments stay out of a shared profile, and a taken profile is noted as not started before it appears.
Pages changed: [[0049-community-gallery]].

## [2026-12-20] update | Community gallery: front matter as Claude Code reads it
Measured with `claude plugin validate` 2.1.353 how Claude Code reads the head of a sub-agent or skill (cut at the first `---`, second reading with quoted values, all fields dropped when still invalid); Hangar now takes only a fixed set of value forms, and unknown fields have their own sentence.
Pages changed: [[0049-community-gallery]].

## [2026-12-20] update | Community gallery: Unicode spaces in the front matter
A space other than U+0020 at the edge of a value, list entry or block line is refused, because Hangar's reader cuts it and YAML does not; the review's tools were compared with a separate YAML reader on random heads.
Pages changed: [[0049-community-gallery]].

## [2026-12-18] build | Settings sync built
Built the settings sync of ADR 0048: sealed bundle of portable settings, profiles and own sub-agents on the account, merged per item, with the sync recovery code, in Settings > Account. Recorded what is built and what is left out on purpose.
Pages changed: [[0048-settings-sync]], [[hangar-account-api]].

## [2026-12-18] review | Settings sync hardened after review
Held back start commands of other computers until confirmed, turned the sync off on a computer when the copy was reset elsewhere, always wrote the first copy, kept unreadable files out of deletions, bound the code to the account and retried after problems that pass.
Pages changed: [[0048-settings-sync]].

## [2026-12-20] review | Settings sync, fifth round
Kept the ledger entry of held-back things so an unanswered offer is not replaced, showed problems of a switched-off sync, reported unsendable settings as present, checked files again before writing, limited sub-agents without false deletions, and rechecked the account before deleting the code.
Pages changed: [[0048-settings-sync]].

## [2026-12-20] review | Settings sync, sixth round
Split unsendable settings (too large) from misread ones, handed the account's state back for misread keys every run, kept the note per account with the cut value, and never replaced a profiles file that does not parse.
Pages changed: [[0048-settings-sync]].

## [2026-12-20] review | Settings sync, seventh round
Told deleted from never-had for misread settings, kept changes made during a run, stored the notes per account with a limit, tested a real account switch, and added a test that every setting is decided.
Pages changed: [[0048-settings-sync]].

## [2026-12-18] ingest | Restart after a declined resume
Claude Code asks before it resumes a conversation of another account and its preselected answer exits with code 1; Restart now resumes that conversation again instead of starting an empty one. A restart that keeps the conversation id also keeps the sub-agent watch running.
Pages changed: [[resume]], [[agent-workflow-features]].

## [2026-12-20] decision | Bodies for the second brain
The shapes get lit bodies as triangle meshes (brain, city and tree first), shaded neurons, ribbons of a real width, folder names and a measured first view; each design gained a surface of its own. Eleven shapes still wait for their bodies.
Pages changed: [[0040-second-brain]].

## [2026-12-22] decision | Every shape of the second brain has its body
The eleven remaining shapes got their bodies (gas for galaxy and nebula, meshes for the rest). The city has houses, round towers and gardens, the school is spread, the sky has stars and figures without crossing lines, ink is brighter on dark paper, gas is thinner on light. Times, triangles and the lost context were checked again.
Pages changed: [[0040-second-brain]].

## [2026-12-22] decision | What a body of the second brain may cost
A body has at most 200,000 triangles and 64 parts however many folders the project has, and layout with body aims at 60 ms. Planets, corals, mushrooms and branches get coarser as folders multiply; small planets of an orbit share a part. Before and after measured at up to 700 folders.
Pages changed: [[0040-second-brain]].

## [2026-12-22] update | The app menu in six groups
The menu behind the three-line button gained "Session" (what acts on the active session) and "Tools" (quick access, sending to several, quick note, arena, gallery, costs, daily review, worktree cleanup); snap layouts and text size became submenus of View. The arrangement is data in `src/appMenuGroups.ts`, and submenus stay inside the window. Places named in the pages follow it.
Pages changed: [[0011-work-log-and-daily-review]], [[0044-pane-content]], [[0049-community-gallery]], [[agent-arena]], [[agent-workflow-features]], [[costs-and-handover]].

## [2026-12-22] decision | Two drawings of the second brain, the bodies as a digital model
The look from before the bodies is back as a choice in the settings (Points of light), pixel for pixel, behind one interface with the new one (Hologram). The bodies lost their natural colors, highlights and soft shading: glass in the design's colors, edges traced from a picture of normals and depth, height lines, a grid or dots on the surface, gas as a raster of lights.
Pages changed: [[0040-second-brain]].

## [2026-12-22] ingest | Agent gate end to end for eleven more agents
Measured with Hangar's own endpoint; ten are offered for team sessions, Antigravity waits for its terminal interface. Corrected the older research on Kode and Goose.
Pages changed: [[agent-gate-end-to-end-measurement]], [[agent-gate-adapters]], [[agent-hooks-remaining-agents-research]], index.

## [2026-12-22] review | Agent gate, rework
Closed four ways past the gate (Qwen notebooks, Cline's per-file waiting time and bare patches, a Vibe hook that does not start), resolved OpenClaw paths as OpenClaw does, raised Droid's floor to 1.38.1 and documented which agents run a tool when the hook fails.
Pages changed: [[agent-gate-adapters]], [[agent-gate-end-to-end-measurement]].

## [2026-12-22] ingest | Magnitude as the sixth local model server
Measured 0.3.48 on Windows with five agent programs. It answers unknown model names with another model, so Hangar checks the model list before every process start.
Pages changed: [[magnitude-measurement]], [[0022-models-and-local-llm-servers]], [[local-models-per-agent]], index.

## [2026-12-22] update | The session menu with three submenus
The menu on a session could reach over 20 entries. What is needed often or in a hurry stays on the first level (at most 13 rows); linking, partner message and handover moved to "Collaboration", sub-agents, crew, what the agent saw and the report to "Agent", pull request, setup, Hangar Drive and Hangar Note to "Project". Nothing was dropped and no condition changed. Submenus of the floating menu now open to the left at the right window edge instead of covering their menu.
Pages changed: [[0014-session-links]], [[0033-project-setup]], [[0047-what-the-agent-saw]], [[agent-workflow-features]], [[costs-and-handover]].

## [2026-12-22] ingest | Downloading and removing models in Magnitude
Measured 0.3.48's command line tool; Hangar uses it instead of the internal RPC and removes only Magnitude's own downloads.
Pages changed: [[magnitude-download-measurement]], [[model-install]], [[0022-models-and-local-llm-servers]], index.

## [2026-12-22] decision | Kimi Code team sessions through a switched entry
Measured 2.10.2 on Windows: its `PreToolUse` hook holds edits, but only from the person's own configuration, so Hangar writes its entry there on request. Codebuff left the catalog.
Pages changed: [[kimi-gate-live-measurement]], [[0050-kimi-gate-entry]], [[agent-gate-adapters]], index.

## [2026-12-22] update | Server menu in the top bar
Each local server badge opens a menu; Hangar starts five servers from their documented places (not Strata, which serves only with a chosen model), opens the app of those it installs no models for and offers no stop. Measured on Windows: Ollama, LM Studio and Strata.
Pages changed: [[local-server-start-measurement]], [[0022-models-and-local-llm-servers]], index.

## [2026-12-22] decision | One language at a time
Split `src/i18n.ts` into one file per language; a window loads only the one it shows. The start bundle fell from 3,004 kB to 611 kB with German. Pages that named `src/i18n.ts` as the place of the texts now name `src/i18n/`.
Pages changed: [[0051-one-language-at-a-time]], [[catalog]], [[0014-session-links]], [[0018-same-look-on-every-platform]], [[0036-team-routes-for-hangar-note]], [[0037-notes-panel-companion]], [[missing-git-and-node]], [[agent-vendors-licenses]], [[local-dictation-research]], [[agent-workflow-features]], [[session-resources-and-phone-push]], index.

## [2026-12-22] ingest | A project's settings against the start's model address
Measured Claude Code and Codex CLI against two probe servers. A start with a local or OpenRouter model now tells Claude Code that the start decides the route, so settings files cannot redirect it.
Pages changed: [[claude-address-measurement]], [[0022-models-and-local-llm-servers]], [[0038-cloud-model-providers]], overview, index.

## [2026-12-22] ingest | Local models for more agents: adapters for OpenCode, Pi and Oh My Pi
Twelve agent programs against a probe server. OpenCode, Pi, Oh My Pi, Goose, Qwen Code, Copilot CLI and Aider now take more local servers; OpenCode is checked with `opencode models` before every start; Vibe and further Hermes servers stay out because a resumed conversation or a running gateway keeps its earlier setting.
Pages changed: [[local-adapter-measurement]], [[0022-models-and-local-llm-servers]], [[local-models-per-agent]], index.

## [2026-12-22] ingest | A local session stays local
Hostile settings against two probe servers. OpenCode, Oh My Pi, Copilot CLI and Aider are held at the local model; Goose, Qwen Code and Hermes are no longer offered; Claude Code and Kimi remain open.
Pages changed: [[local-leak-measurement]], [[local-adapter-measurement]], [[0022-models-and-local-llm-servers]], [[local-models-per-agent]], [[cloud-models-per-agent]], index.

## [2026-12-22] ingest | Checks before the start bring Goose and Qwen Code back
Goose and Qwen Code are offered again, Kimi Code now with all six servers; a settings file that would move the session stops the start, Kimi never resumes a chosen model, Aider is pinned without a model entry.
Pages changed: [[local-guard-measurement]], [[0022-models-and-local-llm-servers]], [[local-models-per-agent]], [[cloud-models-per-agent]], index.

## [2026-12-22] ingest | Where a local model lies: VRAM, RAM, disk
Measured Ollama's `/api/ps` with a model on the card, shared and in RAM; read what the other five servers report. Each model now carries an expected split and, when loaded and reported, the real one; Magnitude's comes from its command line tool.
Pages changed: [[memory-split-measurement]], [[local-model-fit]], [[0022-models-and-local-llm-servers]], [[model-install]], index.

## [2026-12-22] update | The new model search
The dialog that finds and installs models was redesigned: what runs well first, one button per card, a memory bar, all downloads above the list. Documented how the list grows, where the focus goes and what decides that a model is installed.
Pages changed: [[model-install]].

## [2026-12-22] ingest | Hermes Agent holds a local model by its arguments
Three start forms measured. `--ignore-user-config` with `--base-url` is offered for the five servers without a required key; OpenRouter and Unsloth stay out. The earlier "not possible" held only for variables and the classic REPL.
Pages changed: [[hermes-session-route-measurement]], [[local-adapter-measurement]], [[0022-models-and-local-llm-servers]], [[local-models-per-agent]], [[cloud-models-per-agent]], index.

## [2026-12-22] ingest | Hermes Agent: tools with a model of their own
With the default tools, image analysis on a server without `vision` went to OpenRouter. The offered
start now passes a fixed `--toolsets` list; measured with vision, compression and typed commands.
Pages changed: [[hermes-session-route-measurement]], [[0022-models-and-local-llm-servers]], [[local-models-per-agent]], [[overview]].

## [2026-12-22] ingest | .rpm, updates of the Linux packages, AUR
Built .deb and .rpm on Ubuntu 22.04 and ran install and update in Debian, Ubuntu, Fedora and
openSUSE root file systems; read how the updater plugin installs packages and why Hangar does it
itself; built `hangar-desktop-bin` on Arch. The polkit dialog on a desktop is still open.
Pages changed: [[linux-packages-measurement]], [[linux-bundling-reading]], [[0013-linux-release]], [[release-rollout]], index.

## [2026-12-22] ingest | macOS: ready for the first release
UTF-8 locale for sessions, no update from a read-only or translocated app, a CI start test with a
real session, keychain and updater tests, notarization of the .dmg. Nothing run on a Mac yet.
Pages changed: [[macos-signing-reading]], [[0017-macos-release]], [[release-rollout]], index.

## [2026-12-22] ingest | Hangar on Linux distributions
The 0.23.0 bundles installed and driven in containers of sixteen distributions and on desktops in virtual machines, with the update dialog. Two flaws found and fixed: the notification without an icon, the window that grew at every start on GNOME with Wayland.
Pages changed: [[linux-distributions-measurement]], [[linux-distributions]], [[freedesktop-notifications]], [[0007-detachable-side-panel]], [[0013-linux-release]], index.

## [2026-12-22] update | Linux update after the desktop tests
Exit 127 keeps the update on offer, a failed installation shows its reason, no tooltip while installing. Measured why the tooltip stayed and what the package managers print last; found why removing the .rpm leaves folders.
Pages changed: [[linux-update-notices-measurement]] (new), [[linux-packages-measurement]], [[linux-distributions]], [[0013-linux-release]], [[release-rollout]], index.

## [2026-12-22] update | README scenes for 0.23.0
Seven scenes beside the overview: model menu, model search, server menu, crew, Second Brain as a city, gallery and "What did the agent see?". The headless mock has to report a graphics card, or the crew's figures stand still to save power.
Pages changed: [[release-rollout]].

## [2026-12-23] update | Restart and introductions of resumed sessions
Restart keeps a resumed conversation also after the process was stopped in Hangar. A group linked again after a restart introduces itself to resumed Claude Code sessions without a click, by their empty input line (measured with 2.1.357).
Pages changed: [[resume]], [[agent-prompt-shapes]], [[0014-session-links]].

## [2026-12-23] update | Security review
The HTML export escapes markup that shares a cell with a joining character and forbids scripts by CSP. The settings folder is owner-only on Unix. The AppImage tools of the CI build are pinned by checksum.
Pages changed: [[0004-notes-per-working-folder]], [[0013-linux-release]].

## [2026-12-23] update | Command guard and redaction, second review round
The guard now follows pipes across line breaks, wrappers that change the folder, late launcher words, PowerShell separators, short option groups and script text in wrappers; a work budget replaces the fixed limit. The redaction covers numbered `.env` lines, CDATA and five more token prefixes and stays linear.
Pages changed: [[0010-command-guard]].

## [2026-12-23] update | AppImage on Ubuntu 24.04, statistics name every agent
The AppImage is built on 24.04, because 22.04 no longer updates the WebKitGTK it carries; the packages stay on 22.04. Tried in containers, not yet in CI. The usage statistics list all 23 agents of the catalog.
Pages changed: [[0013-linux-release]], [[0019-anonymous-usage-statistics]], [[linux-distributions]], [[release-rollout]].

## [2026-12-24] update | Session rows show the current state
Claude Code's status line redraw every 30 s (at most 15 ms of output) no longer counts as work: output nobody asked for has to keep coming for 2.5 s. The context use is unknown after a compaction until the next response. Messages Hangar delivers are no task, and a new task clears the test light.
Pages changed: [[0030-session-recap-and-test-light]], [[context-window-measurement]].

## [2026-12-24] ingest | A model answers in a note of Hangar Note
Four additive routes on the local channel, with local servers, OpenRouter and a locked Claude Code. Measured
which agent programs can answer a foreign text without starting anything; Gemini CLI and Codex CLI cannot.
Pages changed: [[0052-ai-in-a-note]] (new), [[claude-locked-print-measurement]] (new), index.

## [2026-12-24] ingest | Broken answers in Claude Code's stream
Seventeen answers against a fake provider: a broken answer is reported as a success. Read how llama.cpp and
OpenRouter treat a prompt that is too long. The contract names every refusal, `truncated` and `lengthChecked`.
Pages changed: [[claude-broken-stream-measurement]] (new), [[0052-ai-in-a-note]], [[overview]], index, glossary.

## [2026-12-24] update | A note's text goes only where the list said
`chat/models` names a `target` per model and `chat/start` must repeat it; an address changed in between is
refused as `target-changed`, or ends the run as `unreachable` right before sending.
Pages changed: [[0052-ai-in-a-note]].

## [2026-12-24] ingest | What sends Claude Code to another address
Twenty-nine starts against a fake provider: the state file's `env` block and a profile with a `base_url`
move the request without any variable, and the block can move the profile's folder. All of it now closes
Claude for notes, checked again before each run.
Pages changed: [[claude-redirect-measurement]] (new), [[0052-ai-in-a-note]], index.

## [2026-12-24] decision | A bonsai, a true double helix, and a switch for the turning
The tree of the second brain became a bonsai and the helix took the measures of DNA, both one plan
for both drawings; the galaxy's spiral turns in about 40 s and the camera stays in front of it. The
turning can be switched off and has a speed.
Pages changed: [[0040-second-brain]].

## [2026-12-24] decision | The galaxy turns fast inside and ever slower outward
The owner wanted the rotation of a galaxy without dark matter. Its two arms became a density wave, so
they never wind up; a folder is now a ring instead of an arm.
Pages changed: [[0040-second-brain]].

## [2026-12-24] ingest | Hermes Agent runs OpenRouter models with its own key
Provider and model reach a session of the running gateway; only a key did not. Hermes is offered for
OpenRouter again and answers with the key stored in itself.
Pages changed: [[hermes-openrouter-measurement]], [[0038-cloud-model-providers]],
[[0022-models-and-local-llm-servers]], [[cloud-models-per-agent]], [[local-models-per-agent]],
[[catalog]].

## [2026-12-25] ingest | /clear, Hermes' missing key and its fallback
`/clear` gives Claude Code a new conversation id, which Hangar now takes from the next prompt. Hermes
says itself whether it holds a key for OpenRouter, so a start without one stops with the command to store
it; its fallback providers stay the user's own setting.
Pages created: [[claude-clear-measurement]], [[hermes-key-and-fallback-measurement]].
Pages changed: [[0038-cloud-model-providers]], [[cloud-models-per-agent]], [[resume]],
[[hermes-openrouter-measurement]], [[context-window-measurement]], [[output-rate-measurement]],
[[session-report-transcripts]], [[team-service-v1]], [[session-restore]], [[agent-workflow-features]].

## [2026-12-25] ingest | One CPU limit for all sessions
A hard CPU rate on an outer Job Object holds for all session jobs inside it. Memory gets a warning
instead of a limit, so no build aborts.
Pages created: [[0053-resource-limits]], [[shared-cpu-limit-measurement]].
Pages changed: [[session-resources-and-phone-push]].

## [2026-12-25] ingest | Snippet picker and the index copy of the timeline
All snippets show in a window of their own with search, preview, names and pins. The timeline's copy of
the index keeps its time, so a change of equal size is no longer missed on Linux and macOS.
Pages changed: [[agent-workflow-features]], [[work-tree-timeline]].

## [2026-12-25] ingest | Gaps in snippets, sending from the picker
Snippets can ask for a value (`{{?Topic}}`), Ctrl+Enter in the picker sends, and "Send to several" uses
the same picker.
Pages changed: [[agent-workflow-features]].

## [2026-12-25] ingest | "Send to several" and open questions
Sessions that show a question get no text, since its Enter would answer the question.
Pages changed: [[agent-workflow-features]].

## [2026-12-25] ingest | README screenshots for 0.24.0
The scenes are now snippets, broadcast, guard, limits, second-brain and hermes beside the overview.
Pages changed: [[release-rollout]].
