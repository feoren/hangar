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
  kept in the OS keychain (service `hangar-sync`, account = server address). It is shown once as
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
