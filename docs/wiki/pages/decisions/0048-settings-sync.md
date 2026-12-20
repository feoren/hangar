---
title: "ADR 0048: Settings sync through the Hangar account"
type: decision
status: accepted
superseded_by:
tags: [account, sync, settings, profiles, sub-agents, crypto]
sources: ["[[hangar-account-api]]", "[[0006-encrypted-project-notes]]"]
created: 2026-12-18
updated: 2026-12-18
---

# ADR 0048: Settings sync through the Hangar account

## Context
A person who works on two computers sets Hangar up twice: programs, their own sub-agents, colors,
shortcuts. A new laptop should be ready in a minute. The Hangar account (device flow, rotating
tokens, [[hangar-account-api]]) already identifies the person on every device. The server must
never be able to read what it stores: profiles hold commands and environment variable names,
sub-agents hold the person's instructions.

## Options
- **A synced folder** (Seafile, OneDrive): no server work, but nothing merges, two running apps
  overwrite each other, and many people have none. Rejected.
- **Plain storage on the account:** simple, but the operator could read commands and prompts.
  Rejected.
- **End-to-end encrypted bundle on the account with a recovery code:** the same pattern as the
  solo notes vault ([[0006-encrypted-project-notes]]). Chosen.

## Decision
- **What travels** (one bundle, version 1): the portable settings (an allowlist in
  `settingsSync.ts`, never device-bound ones such as window size, layout, favorites and recent
  folders, the server address, microphone or local server addresses), `profiles.toml` (profiles
  whose program path is absolute and missing on the receiving device are kept but marked "not
  installed here" by the existing check), and the person's own global sub-agent definitions
  (`~/.claude/agents/*.md` that are not Hangar's own crew). Never: secrets (keychain), notes,
  sessions, scrollback, work states, project files.
- **Bundle:** a JSON object of items `{ "id", "kind", "value", "modifiedAt", "deleted" }`, one per
  setting key, profile file and sub-agent file, at most 1 MiB before encryption. Merge per item:
  the newer `modifiedAt` wins; a deletion is an item with `deleted: true` kept for 90 days.
- **End-to-end encryption:** a random 256-bit sync key per account, made on the first device and
  kept in the OS keychain (service `hangar-sync`, account `<server>#<account id>`, see "Binding to the account"). It is shown once as
  a sync recovery code (the notes code format with its own label `S`, 8 groups of 4). A new
  device asks for the code once. The bundle is padded to 4 KiB blocks and sealed with
  XChaCha20-Poly1305 under a key derived by HKDF-SHA256 from the sync key with the label
  `hangar-sync v1` and the account id as associated data. The server sees size (in blocks), time
  and revision only. A lost code means starting over: "Reset sync" deletes the server copy and
  makes a new key.
- **Server API** (the account API, Bearer access token, base `/api/v1`):

  | Method, path | Answer |
  | --- | --- |
  | `GET /sync` | 200 `{"revision": <int>, "updated_at": "<RFC 3339>", "blob": "<base64url>"}`, 404 problem `sync_empty` without a copy |
  | `PUT /sync` | body `{"blob": "<base64url>", "base_revision": <int or null>}`; 200 `{"revision"}`; 409 problem `sync_conflict` with the current `revision` when `base_revision` is not the stored one (`null` only when empty) |
  | `DELETE /sync` | 204, also when empty |

  `blob` at most 1.5 MiB decoded (base64url of the sealed bytes), revisions count up from 1, one
  copy per account, every plan, 30 writes per hour per account (429 with `Retry-After`). Revisions
  keep counting after a `DELETE` (agreed with the website on 2026-12-18): on an empty copy a `PUT`
  with `base_revision: null` gets the last revision plus one, any other `base_revision` gets 409
  with `revision: null`, so an old device never silently overwrites a fresh start. `DELETE`
  counts toward the 30 writes. The website's build (2026-12-18) answers 429 with
  `Retry-After: 3600`, takes `PUT` only as `application/json` and a body of at most 2112 KiB. The
  body limit of 16 KiB of the account API does not apply to `PUT /sync`. No server-side reading,
  no history kept beyond the current copy.
- **When:** at start and when the window gains focus (at most every 5 minutes) it reads; after a
  change it writes 10 s later (debounced). On 409 it reads, merges and writes again, at most 3
  times. Signed out, without the code or on a server without `/sync` (404 for the path itself,
  problem type other than `sync_empty`) the feature is hidden or says so; nothing is offered that
  cannot work.
- **Settings > Account:** a switch "Keep settings the same on all my computers", the code with
  "Show once", "Enter code" on a new device, the last sync time, "Reset sync". A first sync on a
  device that already has its own setup asks: "Take the settings from the account" or "Keep
  these and merge" (default merge).

## Consequences
- New glossary terms: settings sync, sync recovery code.
- New commands in the app for reading, writing and the code; the crypto lives in the app
  (`settings_sync.rs`), not in `hangar-team-crypto`, so the relay's vendored copy is untouched.
- The website builds the three endpoints and a line on the account page ("Settings sync: last
  updated ..., delete"). Self-hosted servers do not offer it; the app hides it there.
- Risk: a person who loses every device and the code loses the synced copy (by design).

## Evidence
- Account API, tokens and keychain use: [[hangar-account-api]].
- Recovery code format and XChaCha20-Poly1305 sealing as used for the solo notes vault:
  `crates/hangar-team-crypto/src/notes.rs`, [[team-crypto]].

## As built
Built in 0.23.0. Backend: `settings_sync.rs` (pure: bundle, merge, code, sealing),
`settings_sync_files.rs` (`profiles.toml` and own sub-agents on disk), `settings_sync_service.rs`
(keychain, account client, conflict loop, state file `settings-sync.json`),
`settings_sync_commands.rs`. Window: `settingsSync.ts` (allowlist), `useSettingsSync.ts` (store and
runner), `SettingsSyncSection.tsx` (Settings > Account). Tests: unit tests in the three modules,
`src-tauri/tests/settings_sync.rs` against a mock of the three endpoints.

- **The code carries 128 bits, not 256.** The notes code format (8 groups of 4) holds a version
  byte, 16 bytes and a 3 byte checksum. Those 16 random bytes are the sync key; the 256-bit
  XChaCha20-Poly1305 key is derived from them by HKDF-SHA256 (info `hangar-sync v1`). The code's
  version byte is `0xC8` (first character `S`), its checksum label `hangar-sync/v1/recovery-code`;
  a notes or team code is refused as "not a sync code". The crypto crate is untouched (its code
  helpers are crate-private), so the format is re-implemented in `settings_sync.rs` and tested
  against `NotesRecoveryCode`.
- **Sealed layout:** `0x01 || nonce (24) || ciphertext`, associated data `field("hangar-sync v1")
  || field(account id) || field(0x01)` with the account id from `/me`; a copy of another account
  does not open. The plaintext is `u32 length || JSON || zeros` in blocks of 4096. The bundle is
  at most 1 MiB, a setting 64 KiB, `profiles.toml` 512 KiB, a sub-agent 256 KiB.
- **Items:** `setting:<key>` (JSON text), `profiles`, `agent:<name>`; `modifiedAt` in Unix
  milliseconds. Ties converge: deletion, then the larger value. The device keeps a ledger (hash,
  time, deleted flag per item) in `settings-sync.json`, so it stamps only what it changed itself
  and turns a thing that disappeared into a deletion. A setting key this version does not list
  (a newer Hangar's) is never deleted.
- **Only changed settings travel.** The window sends the allowlisted settings that differ from
  their defaults; back to the default is a deletion. Otherwise a new computer would push its
  untouched defaults over the account's values. `profiles.toml` equal to the first-start template
  is "nothing" for the same reason. Remote values go through `parseSettings`, so an unknown
  value becomes the default.
- **First sync with its own setup:** the run answers `needsChoice` and changes nothing until the
  person chooses. "Keep and merge" (default): this device's things count as new, so they win
  conflicts; "Take from account": they count as time 0, so the account wins conflicts. Things
  only this device has stay in both cases and are uploaded.
- **Not synced, on purpose:** everything the backend keeps (security switches, paste warning,
  updates, HANGAR.md, status line, snippets, notices, budget, dictation key), the language, and
  the settings tied to this machine (power saving, tray, scrollback, program versions and update
  checks, sub-agent excerpts, Hangar Drive and Note places, speech and dictation); window size,
  layout, favorites, recent folders, server addresses, secrets, notes, sessions. Hangar's own crew
  (`BUNDLED`) is never read or written; neither is a linked or non-regular file.
- **Writes of files:** a remote `profiles.toml` must parse and is written under the Settings edit
  lock, then the window reloads the profiles; a deletion returns the file to the template. A
  sub-agent must parse as a definition, is written atomically in its own file (a new one never
  replaces another file) and a deletion removes only that file.
- **Conflicts:** 409 reads again (a `revision: null` answer reads as empty, 404 `sync_empty`, and
  the next write carries `base_revision: null`), merges and writes again, at most 3 times, then
  `conflict`. A run that would write nothing new does not write (30 writes an hour).
- **Server without the feature:** the first `GET /sync` decides per server and run of the app;
  404 with problem `sync_empty` (code or type) means "can, nothing stored", any other 404 means
  "cannot", and the section stays hidden.
- **Code later:** besides showing the code once after turning it on, the section has "Show code"
  (read from the keychain, main window only), so a third computer can be set up without having
  written it down at the start.
- **Known limits:** a file change on disk (`profiles.toml` edited by hand, a sub-agent saved
  outside Hangar) travels with the next run (start, focus after 5 minutes, a settings change or a
  change of the profile list), not at once. A copy that cannot be opened with the device's code
  (reset on another computer) asks for the code again. Not measured against the live website;
  tested against the mock.
- **Write limit:** a 429 on `PUT` or `DELETE /sync` carries `Retry-After` (3600 by default). The
  service remembers it and refuses every run and reset (`rateLimited`, no request at all) until it
  has passed; the window shows a note and the debounce tries again later.
- **Start commands are never taken over silently.** A `profiles.toml` from another computer that
  adds a profile or changes anything of an existing one beyond its label (`id`, `name`, `icon`,
  `sub_agents`, `models`: so `command`, `args`, `cwd`, `env`, `secret_env`, `version_args`,
  `resume_args`, `session_id_args`, `resume_id_args`, `update_hint`, install and update fields and
  every other key) is held back in `settings-sync.json` and offered in Settings > Account with
  the command lines ("Changed on another computer: ..., apply?"). Until the person says yes the
  old file stays, so nothing is queried, restored or started with the new command and no secret
  of the keychain reaches it. Apply writes the held text only over the file it was offered
  against (a file edited meanwhile is left alone); "Keep mine" remembers the hash of the declined
  text so it is not offered again, a different text is. A label change travels without a
  question. Own sub-agents that set `hooks`, `mcpServers` or `permissionMode` are not taken over
  at all (listed by name in the section), neither new nor as a replacement; one whose frontmatter
  name differs from its file name, a crew name and a Windows device name are skipped, and a
  folder off this machine is never written or removed from. What was left out keeps its ledger
  entry, so it is neither undone nor sent back as a change of this computer.
- **Reset on another computer.** A device that has synced before and finds the copy empty (read
  404 `sync_empty`, or a 409 with `revision: null`) does not upload: it turns the sync off,
  deletes its code and ledger and reports `resetElsewhere`. Only a device that never synced
  writes into an empty copy.
- **The first copy is always written**, an empty bundle too, so a second computer finds a copy
  and asks for the code instead of making a code of its own.
- **Unreadable is not removed.** `Files::read` reports files that exist but cannot be taken (a
  link, too large, not parseable, wrong name inside). They are no deletion, are not overwritten
  by a remote copy and keep their ledger entry.
- **Binding to the account.** The keychain entry and `settings-sync.json` are named
  `<server>#<account id>`; another account on the same server and computer starts clean and
  never reaches the code. The code stays in the keychain at sign-out (it is only reachable while
  signed in to that account); "Show code" needs a sign-in.
- **A `modifiedAt` more than a day ahead of this clock counts as 0 (the oldest)** when a copy is
  read and the copy is written again without it, so a wrong clock elsewhere cannot win every
  merge for good.
- **Retry.** After a network or server problem the window tries again in 5 minutes, after a
  conflict in 2, after a 429 when `Retry-After` has passed (at most 24 hours; the backend refuses
  every write until then without a request). A wrong code, an ended sign-in and a reset
  elsewhere do not retry.
- **Not done (optional N4):** remembering the highest revision seen to refuse an older copy. A
  server restored from a backup would then lock every device until a reset, and the sealed copy
  is already authenticated per account.
- **Second review round.** Sub-agents from another computer pass an allowlist, not a blocklist:
  every top-level frontmatter line must be a bare `name`, `description`, `tools`,
  `disallowedTools`, `model`, `color` or `maxTurns`; quoted keys, `? key`, merge keys, flow
  mappings, unknown keys and odd line breaks refuse the text (existing files stay). The
  confirmation lists per profile whether it is new or which parts changed (command, arguments,
  working folder, environment, update, model start), the old and new command line, the folder and
  the new environment values (superseded by the third round: no value is cut any more, values are
  shown whole or the file is not offered; only a profile's display name is cut at 80
  characters). Confirm and decline carry the hash of the shown text; another text changes nothing
  and returns the current offer. A remote `modifiedAt` more than a day ahead counts as 0 (the
  oldest) and the copy is written again without it. The account id is checked again before each
  write.
- **Third review round.** The confirmation shortens no value and hides nothing (a profile's name
  in the heading is cut at 80 characters, with an ellipsis, after invisible characters are written
  out): a new
  profile as its whole start part in TOML, an existing one as each differing key with its old and
  new TOML value (so every argument of `version_args`, `resume_args`, `update_hint`,
  `agent_commands`, `local`/`remote` and the names of `secret_env` are there), in a scrollable
  box. Chosen over per-field summaries because a summary has to guess which fields matter. A
  value over 4,000 characters, a profile over 16,000 or more than 20 changed profiles is not
  offered at all and not written (no silent cut). Invisible, direction and control characters
  (`start_model::hidden`, now also covering `text::is_invisible`, line and paragraph separators)
  are written as `\u{XXXX}`. The answer's hash covers the offered text and the local file it
  would replace. Frontmatter: tab-indented lines, indented lines before the first key and
  repeated keys refuse a sub-agent.
- **Fifth review round.** (1) A thing held back (an offered profile, a refused sub-agent, a file
  not written) that this device has and the ledger does not know gets a ledger entry with the hash
  of the local value and the time that went into the run (0 after "Take from account"). Without
  it the next run took the local file for new, let it win and replaced the account's copy while the
  offer was still unanswered. (2) A problem that turned the sync off (`resetElsewhere`, `keychain`)
  is shown right under the switch while it is off, once; inside the section only while it is on.
  (3) The window reports a value over 60,000 characters as `unreadableKeys`, like an unreadable
  file: present, never a deletion, and the account's value is not applied over it (values read
  differently are the sixth round's). (4) Changes to `profiles.toml` and sub-agents are written only over the text
  that was read when the run began, checked again inside the edit lock; a file edited meanwhile is
  skipped and travels with the next run. (5) More than 256 sub-agents: the first 256 by name travel,
  the rest are unreadable, not removed. (6) Before the code is deleted after an empty copy or
  `needs_code` is set after a copy that does not open, the account id and the server address are
  checked to be the run's own again.
- **Sixth review round.** Values of another computer that this version reads differently (an
  unknown value that became the default, a partly understood one that was cut, a number pulled into
  its limits) are "misread". The window keeps per key the canonical text of what the value became,
  per `<server>#<account id>` (`SyncView.scope`, stored in the window's storage; a note never
  applies to another account). While the local value is exactly that text the key is sent as
  `misreadKeys`, not as a setting: it is not deleted and the cut value does not replace the
  original on the account. A real change here counts as the person's own and releases the key.
  With every run the backend hands back the account's current state of each misread key (the
  merged value, or nothing when it is deleted or unknown) and the ledger follows the merged state;
  the window judges each delivery again: understood, deleted or unknown applies and releases the
  key, still misread keeps the note and applies only what differs. So a later version that
  understands the value, a new value or a deletion from another computer, and an account change
  all reach the key. Only `unreadableKeys` (too large) still blocks the account's value. A
  `profiles.toml` that does not parse is never replaced by an offer or a remote copy, neither
  before nor between read and apply (checked inside the lock).
- **Seventh review round.** (1) For a misread key the backend tells "deleted" (a tombstone: the
  window returns to the default) from "the account never had it" (`unknown: true`: the window
  keeps its value and only forgets the note). (2) A key whose value was changed in the window since
  the run began is skipped when the run's answer is applied, for held and ordinary keys alike, so an
  older account value never overwrites a newer change made meanwhile (it travels with the next
  run). (3) The notes are stored per account, the eight most recently used accounts, so signing in
  to another account and back keeps them; this device's ledger and state file still hold only one
  account, so after the way back the first sync asks "keep and merge / take" again, and a misread
  value is still never sent while its note stands. (4) `tests/settings_sync.rs` signs out, signs
  in as another account, answers `needsChoice` and returns. (5) Checked against main at 0.23.0:
  no setting or storage key was added since the base; `settingsSync.test.ts` now fails for any
  setting that is neither synced, kept by the backend nor on the device-bound list.
- **Two front matter checks on purpose.** `frontmatter_allowed` here is looser than the gallery's
  `strict_frontmatter` ([[0049-community-gallery]]): the gallery takes files of strangers and shows a
  review of them, while the sync takes only the person's own files out of a copy sealed with their
  code. The strict forms would refuse definitions the person wrote and uses.
