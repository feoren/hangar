---
title: "Hangar account API (sign-in, account, projects)"
type: component
tags: [collaboration, teams, account, oauth, device-flow, keychain, api]
sources: ["[[relay-interop-measurement]]"]
version: "API v1 (base /api/v1), as of 2026-11-09"
license: "service API; client code in this repository is MIT"
repo: "website of the official service (not public); client in src-tauri/src/account*.rs"
created: 2026-11-09
updated: 2026-11-18
---

# Hangar account API (sign-in, account, projects)

The website of the official Hangar service is identity and billing for teams. The app signs in
through the OAuth device flow, reads the account and its projects, and later fetches short-lived
tickets for the relay (step D). A self-hosted server offers the same API under its own address.
Built in step F, part 1 ([[team-service-v1]]); licensing in [[0005-team-collaboration]].

> [!question] Unverified
> The endpoint behavior below is the service's own documentation as handed to the app team on
> 2026-11-09, not a measurement against the live official service. The client was tested against
> an in-test mock (`src-tauri/tests/account.rs`).

> [!warning] Contradiction
> A self-hosted relay measured on 2026-11-09 ([[relay-interop-measurement]]) does not serve this
> API: OAuth at the root and the API under `/v1`, `/oauth/device_authorization` instead of
> `/oauth/device`, form bodies only (415 for JSON), client id `hangar` instead of
> `hangar-desktop`, no `/projects`, `/v1/tickets` `{team}` -> `{ticket, expiresIn, live}` instead
> of `/relay-ticket`, no `/oauth/revoke`, errors not RFC 9457, `/me` without `name`, no
> `invite_url`, no `/account/devices`. The documentation above stays the app's contract; the
> mismatch is reported to the relay's maintainers. Its live WebSocket protocol was compatible.

## Endpoints

Base `/api/v1`, default `https://hangar.feoren.com/api/v1`. All answers JSON with
`Cache-Control: no-store`; errors are RFC 9457 `application/problem+json` with `type`
(`urn:hangar:api:problem:<code>`), `title`, `status`, `detail`, `code`; the OAuth endpoints add
`error` and `error_description` (RFC 6749 5.2). Ids are opaque strings. Bodies are
`application/x-www-form-urlencoded` or a flat JSON object (the app sends JSON), at most 16 KiB.

| Method, path | Auth | Purpose |
| --- | --- | --- |
| `POST /oauth/device` | none | RFC 8628 3.1: `client_id=hangar-desktop`, `scope=team`, optional `device_name` (100), `platform` (40); answers `device_code`, `user_code` (`XXXX-XXXX`), `verification_uri`, `verification_uri_complete`, `expires_in` 600, `interval` 5 |
| `POST /oauth/token` | none | `grant_type=urn:ietf:params:oauth:grant-type:device_code` or `refresh_token`; access token `hgat_...` (900 s), refresh token `hgrt_...` |
| `POST /oauth/revoke` | none | RFC 7009, form fields `token`, `token_type_hint` (`refresh_token` or `access_token`), `client_id=hangar-desktop`; 200 with an empty body (also for unknown tokens); 400 `invalid_client` or `invalid_request` (an unknown hint counts as `invalid_request`). Revoking a refresh token removes the whole device grant |
| `GET /me` | Bearer | `id`, `email`, `name`, `locale`, `seats_account_total`, `seats_account_used`, `avatar_url`, `avatar_etag` (see Profile picture) |
| `GET /me/avatar` | Bearer | the person's own picture (see Profile picture); 404 problem document without one |
| `GET /users/{id}/avatar` | Bearer | the picture of a person sharing at least one project with the caller (or the caller); 404 otherwise, also when not allowed. `{id}` is the `id` of `/me`. Not used by the app yet |
| `GET /projects` | Bearer | `{"projects":[...]}`: `id`, `name`, `role` (owner, admin, member), `owner_id`, `plan`, `seats_account_total`, `seats_account_used` (the owner's account), `pending_invitations` (owner and admin only), `invite_url` |
| `GET /projects/{id}/members` | Bearer | needed by the app, not offered by the website yet (2026-11-15): `{"members":[{"id","role"}]}` for a member of the project (`id` as in `/me` and `owner_id`; the list includes the owner and the caller, or the app ignores it), 404 otherwise. An owner's or admin's device removes members the list does not name from the team's log ([[team-crypto]]); without the endpoint that step is skipped |
| `POST /relay-ticket` | Bearer | `{"project_id"}` -> `{"ticket","expires_at","relay_url"}`; 404 for non-members and unknown projects |
| `GET /keys` | none | public Ed25519 keys (not used by the app yet) |
| `GET/POST /devices` | none | reserved, 501 |
| `GET`, `PUT`, `DELETE /sync` | Bearer | the sealed settings copy of the account (ADR 0048, `settings_sync_service.rs`): `{"revision","updated_at","blob"}`, 404 problem `sync_empty` when nothing is stored; `PUT {"blob","base_revision"}` answers 409 `sync_conflict` with the stored `revision` (`null` when empty); revisions count on after a delete. Answers may be 2 MiB, so these calls read up to 3 MiB (the other endpoints 512 KiB) |

`seats_account_used` (in `/me` and `/projects`) counts members only, the owner included; pending
invitations are not part of it (changed by the website on 2026-11-09).

A missing, wrong, expired or revoked bearer token, or a locked account: 401 with
`WWW-Authenticate: Bearer realm="hangar", error="invalid_token"`.

## Profile picture

Contract agreed with the website on 2026-11-13 (the picture is uploaded only on the website; the
app has no upload path).

- `/me` adds `avatar_url`: `<server origin>/api/v1/me/avatar?v=<16 hex>` or `null`, and
  `avatar_etag`: the picture's SHA-256 as 64 hex digits or `null`. A new picture changes both;
  `null` means no picture (the window shows initials).
- `GET /me/avatar` answers the image bytes, square 256x256, `Content-Type: image/webp` (fallback
  `image/png`), `ETag: "<sha256>"`, `Cache-Control: private, max-age=86400`, and 304 on a
  matching `If-None-Match`. No picture: 404 `application/problem+json`.

> [!question] Unverified
> The app was tested against the mock in `src-tauri/tests/account.rs`, not against the live
> website.

## Device flow and tokens

- Polling errors: `authorization_pending` (ask again after `interval`), `slow_down` (add 5 s for
  all further polls), `access_denied`, `expired_token`, `invalid_grant` (unknown or already
  redeemed), `invalid_client`, `invalid_scope`.
- **Refresh tokens rotate.** Every refresh returns a new pair and spends the old refresh token.
  Presenting a spent one revokes the whole device (all its tokens); two concurrent refreshes of
  the same app count as such a reuse. Refreshes must therefore be serialized.
- **Grace of 30 s.** A just-rotated refresh token presented again within 30 s, while its successor
  was never used, gets a fresh pair once (for an answer lost on the way). Any other reuse revokes
  the device.
- `POST /oauth/revoke` removes the device grant; connected devices are also listed and revoked on
  the account page `/account/devices` of the server's origin.
- Seats count per account of a project's owner (ADR 0005, licensing).

## How Hangar uses it

- **Modules:** `account.rs` (pure: server address and origin checks, wire types, problem
  documents, polling rules, the window's view), `account_api.rs` (reqwest client),
  `account_service.rs` (state machine, tokens, single-flight refresh, keychain), commands in
  `commands.rs`. Types mirror in `src/account.ts`.
- **Server address:** https, or http only on `127.0.0.1` or `[::1]` (and `localhost` in debug
  builds only: a name may resolve elsewhere); no user info,
  query or fragment; at most 512 characters. Stored in `account.json` in the config folder. The
  official address is the default; Settings can change it for self-hosting.
- **State machine** (`AccountState`): `idle` (optional notice `signedOut`, `signedOutLocally`
  or `sessionEnded`), `waitingForUser` (`userCode`, `verificationUri`, `verificationUriComplete`,
  `expiresAt`, `interval`), `signedIn` (`user` once `/me` answered), `failed` (`denied`, `expired`,
  `refused`, `network`, `server`, `foreignPage`, `keychain`, `badResponse`, with the server's
  cleaned text). A refresh token in the keychain at start means `signedIn`.
- **Polling:** waits `interval` seconds (default 5, clamped to 1 to 120), adds 5 s on
  `slow_down` for good, backs off after network errors and 5xx or 429 (doubling, at most 60 s),
  stops before the code expires and when cancelled (a raised flow id plus a wake-up, so a waiting
  poll ends at once).
- **Pages:** the confirmation page opens only when it and `verification_uri` have the server's
  own scheme, host and port; otherwise the flow fails with `foreignPage` and nothing opens. The
  same rule holds for `invite_url` (owners and admins only) and the devices page. The window names
  the page (`verification`, `devices`, `invite` with a project id), never a URL; the backend opens
  it through `desktop::open_url` (explorer.exe, `open`, `xdg-open`; on Windows an address with a
  comma or quote is refused because explorer.exe splits its command line at commas).
- **Tokens:** the refresh token lives only in the OS keychain (service `hangar-account`, in debug
  builds `hangar-account-dev`, so a dev build never shares the installed app's rotating token;
  account = the server address, so each server keeps its own sign-in) and in memory as
  `Zeroizing`; the access token only in memory. It is treated as expired 30 s early. No token appears in
  `Debug`, an error, a log line or an event; the device code stays in the backend.
- **Single flight:** one async mutex is held across every refresh, sign-in, sign-out and server
  change. A caller that saw an expired or refused token refreshes only when no newer token set
  exists (a generation counter); otherwise it uses the new one. A 401 is answered with one
  refresh and one retry; a second 401 or `invalid_grant` on refresh signs out locally with
  `sessionEnded` and deletes the keychain entry.
- **Several processes:** two Hangar processes on one keychain entry (two instances of the same
  build) each have their own gate. A refresh therefore also holds the lock file `account.lock` in
  the config folder (`std::fs::File::try_lock`, polled, at most 40 s) and reads the keychain under
  it: a token another process stored is redeemed instead of the remembered, spent one. A missing
  entry means another process signed out: `sessionEnded`. Every other write of the keychain entry
  (storing a confirmed sign-in, signing out, ending the session after a second 401) and every
  write of `account.json` holds the lock too, always taken after the in-process gate. Storing a
  sign-in, signing out, ending a session and changing the server go ahead without it when it
  cannot be had in time (logged); only the list update after a keychain read is skipped then.
  Test: two services on one store and one config folder refresh at the same time, the mock sees
  no reuse and no grace use.
- **Lost answers:** a refresh that fails transiently (network, timeout, 5xx, 429) is repeated once
  after a second with the same token, which the server's grace answers with a fresh pair. Should
  that fail too, a later attempt presents a spent token and the device is revoked.
- **Rotation and the keychain:** the rotated refresh token is written to the keychain right after
  the refresh. Should that write fail, the running app keeps working from memory (the stored,
  spent token is then ignored), but the next start presents the spent token and the server
  revokes the device (logged, not shown).
- **Sign-out:** revokes the newest refresh token through `/oauth/revoke` (form, 5 s at most), then
  deletes it locally. Success: notice `signedOut` (the device is gone from the account). Any
  failure (unreachable, or refused, for example `invalid_client`) still signs out locally, with
  notice `signedOutLocally`, worded neutrally ("the server did not confirm the sign-out"), and a
  link to the devices page.
- **Other servers:** `account.json` lists the servers with a stored sign-in per keychain service
  (`signedInByService`, for example `hangar-account` and `hangar-account-dev`), since the keychain
  cannot list its entries and debug and release builds share the file but not their entries. The
  file is reread under the process lock before each write, so another process's list is kept; the
  single `signedIn` list of the first versions is ignored. Tests: two services on one config
  folder, and two processes of one build that write in turn. The view carries `otherSignIns`;
  after a sign-out Settings names those hosts and says to switch there to sign out.
- **Person's details:** `/me` loads in the background whenever the state is `signedIn` without a
  user: after a sign-in, on every `account_status` and after every project list, however the
  sign-in was read (the token path reads the keychain without publishing). One load makes up to
  5 attempts with a doubling pause from 1 s; the next status or project list starts another. A
  load for an earlier sign-in (`epoch`) is dropped. Failures are logged with the HTTP status and
  the problem's `code` only, never its text (it may name the person) and never a token. Fixed on 2026-11-13: before, one failed `/me` (or a
  sign-in first read on the token path) left the window without the person's name for the whole
  run, since `account_status` only loaded `/me` when it read the keychain itself.
- **View order:** every published view carries a rising `revision`; command answers carry the
  current one. Events and command answers reach the window on different channels, so the window
  keeps a view only when its revision is not lower than the one on screen. It listens for
  `account-changed` before its first `account_status`, and while signed in without a user asks
  again after 20 s, 60 s and 180 s. A malformed user no longer drops the whole view; it reads as
  `signedIn` without a user.
- **Profile picture:** downloaded only by the backend, with the access token and only when
  `avatar_url` lies on the base's own origin and below its API path, for example `/api/v1/`
  (`BaseUrl::same_api`; dot segments, also percent-encoded, are resolved by the parser first, so
  the token never reaches another application on the same host); no redirects (a 3xx is an
  error); at most 1 MiB, also for a chunked answer without `Content-Length`; only `image/png`, `image/jpeg` and `image/webp` whose first bytes match the
  `Content-Type` header. One copy (`avatar.img` plus `avatar.json` with server, account id, etag
  and type) lives in `account-avatar` in the app's local data folder; it is reused without a
  request when its etag equals `avatar_etag`, otherwise requested with `If-None-Match` (304 keeps
  it). The request does not go through the general 401 handling, whose second 401 ends the
  sign-in: a 401 gets one ordinary refresh and one more try, and a second 401 only drops the
  picture. The views carry only `user.avatarVersion` (rises with every change, `null` without a
  picture); the window fetches the picture as a `data:` URL through `account_avatar` when the
  marker changes, so every status and event stays small. The window never gets the remote
  address or a token (the CSP allows `data:` images only). A 404 or `avatar_url: null` removes the copy, so does a
  sign-out or an ended session. A failed download keeps what is shown and retries with the next
  `/me`. A wrong type of `avatar_url` or `avatar_etag` counts as missing and never fails `/me`.
- **Server text:** problem texts, project names, plans and the person's name reach the window
  without control characters and bidirectional marks (they could reorder what is read), at most
  300 characters.
- **Limits:** 15 s per request (connect and total), answers at most 512 KiB, no redirects,
  https-only client unless the base is loopback http; a loopback base never goes through a proxy.
- **Pages in the window:** `verificationUri` and `verificationUriComplete` are the addresses as
  checked and normalized by the origin check, never the server's raw text.
- **Relay tickets:** `relay_url` must be `wss`, or `ws` only on the loopback and only when the
  base that issued the ticket is itself a loopback server (a real server answering with
  `ws://127.0.0.1` would hand the ticket in plain text to whatever listens there), without user
  info or fragment; `team_relay` repeats the check right before connecting; otherwise the ticket is refused as malformed. A same-site check against the base is
  not done (it would need the public suffix list).
- **Interface:** commands `account_status`, `account_sign_in`, `account_cancel_sign_in`,
  `account_sign_out`, `account_projects`, `account_avatar` (the picture as a `data:` URL or
  `null`), `account_set_base_url(baseUrl | null)`,
  `account_open(page)` (main window only; `page` also `selfHostingGuide`, the fixed address of
  hangar-server's public repository), `account_check_server() -> ServerCheck` (main window only, see
  below); the payload-free event `account-changed`, after
  which the window reads `account_status() -> AccountView { baseUrl,
  official, devicesUrl, state, otherSignIns, revision }` (`user` in `signedIn`: `id`, `email`,
  `name`, `locale`, `seatsAccountTotal`, `seatsAccountUsed`, `avatarVersion`); errors as `{ kind, detail }`. `relay_ticket` is a typed client
  function, not a command yet.

## Connection test of a self-hosted server

`src-tauri/src/server_check.rs`, shown in Settings > Account only for a server other than the
official one. Three steps, each with an explicit result enum; no step sends a token or a ticket.

1. **Account API:** `GET <base>/keys` (hangar-server's public ticket key, no sign-in) must answer
   200 with a JSON object holding a `keys` array. A JSON 404 means a Hangar server without the
   account API at this path; anything else (an HTML page above all) means no Hangar server answers.
2. **Relay:** signed in, the relay of a ticket for the first project (`relay_url`, the ticket is
   dropped unread); otherwise derived as hangar-server derives it from `PUBLIC_URL` (base with
   `/api/v1` replaced by `/v1/live`). `GET <relay>/health` must answer 200 with
   `{"status":"ok","version":...}`; a 404, a redirect or another 200 body means the proxy does
   not forward `/` to the container; 503 with `{"status":"error"}` means the database does not
   answer.
3. **Live channel:** a WebSocket upgrade on `/v1/live` (`team_relay::connect`, closed right after
   the handshake). 400 or 426 means the proxy drops `Upgrade` and `Connection` (axum 0.8 answers
   400 for a missing header and 426 without an upgrade state, `axum-0.8.9/src/extract/ws.rs`).
   Skipped unless step 2 passed.

Limits: 8 s per step, 64 KiB per answer, no redirects, https and wss only, plain http and ws only
for a loopback base. One test at a time: a second call while one runs fails at once with the
error kind `checkRunning`. The result carries the `baseUrl` it ran against; the window shows it
only while that address is still set.
