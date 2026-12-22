---
title: "ADR 0049: Community gallery"
type: decision
status: accepted
superseded_by:
tags: [gallery, community, profiles, sub-agents, skills, security, account]
sources: ["[[hangar-account-api]]", "[[0015-secret-guard]]", "[[sub-agent-library]]"]
created: 2026-12-18
updated: 2026-12-20
---

# ADR 0049: Community gallery

## Context
People build good programs (profiles), sub-agents and skills and want to share them; others want
to take them with one click instead of copying text from forums. What is shared is executable in
effect: a profile starts a command, a sub-agent or skill is a prompt an agent follows. A public
upload without review would let anyone ship a profile that deletes files or a prompt that sends
keys away, published under the operator's name.

## Options
- **Open upload, community votes:** fast, but abuse reaches people before anyone looks, and the
  operator answers for it. Rejected.
- **Links to GitHub repositories only:** no hosting, but no review, no preview, no one-click
  install. Rejected.
- **Curated gallery on the website:** submissions from signed-in people wait for the operator's
  approval; the app shows the whole content before taking anything. Chosen.

## Decision
- **Kinds** (version 1): `profile` (one `[[profile]]` table of `profiles.toml`), `subagent` (one
  Claude Code sub-agent Markdown file with frontmatter), `skill` (one `SKILL.md`, no extra
  files). Text only, UTF-8, at most 64 KiB per entry.
- **Entry fields:** `id`, `kind`, `name` (60), `summary` (200), `description` (Markdown, 4000),
  `tags` (up to 5 of a fixed list), `author_name` (the account's display name), `language`,
  `content`, `sha256` of `content`, `version` (counts up on an approved update), `downloads`,
  `created_at`, `updated_at`, `license` (`MIT-0` for everything, accepted on submit).
- **Server API** (base `/api/v1`):

  | Method, path | Auth | Answer |
  | --- | --- | --- |
  | `GET /gallery?kind=&q=&tag=&sort=popular\|new&page=` | none | `{"entries": [...without content...], "next_page"}`, 30 per page, approved only |
  | `GET /gallery/{id}` | none | the entry with `content` and `sha256` |
  | `POST /gallery/{id}/install` | none | 204, counts a download (at most once per IP and day) |
  | `POST /gallery` | Bearer | submit: `kind`, `name`, `summary`, `description`, `tags`, `language`, `content`, `replaces` (optional id of the person's own entry); 201 `{"id", "status": "pending"}` |
  | `GET /gallery/mine` | Bearer | the person's entries with `status` (`pending`, `approved`, `rejected` with `reason`) |
  | `DELETE /gallery/{id}` | Bearer | the person's own entry; 204 |
  | `POST /gallery/{id}/report` | Bearer | `reason` (500); 204 |

  Submissions: 10 per day per account, the body limit raised to 80 KiB for `POST /gallery`.
  The website checks the kind's shape, refuses content with a key shape of the secret guard
  ([[0015-secret-guard]], the same vectors) and absolute home paths, and shows the operator a
  review queue with the full content, approve or reject with a reason. Reports go to the same
  queue; a reported entry stays visible until the operator acts.
- **Problems as the website built them (2026-12-18):** 400 `invalid_request` with `field`; 413
  `too_large`; 422 `secret_found` with `kinds` (never the match); 422 `home_path`; 422
  `invalid_content` with `problems` (`shape`, `encoding`; `encoding` also for invisible and
  bidirectional characters U+200B to U+200F, U+2028 to U+202E, U+2060 to U+2069 and U+FEFF,
  refused in `name`, `summary` and `description` too); 404 `entry_not_found` for an entry (a
  bare 404 means the path is unknown); 429 `rate_limited` with `Retry-After: 86400`. Reports:
  at most 20 a day per account and one open report per account and entry. `GET /gallery/mine`
  shows a pending update as `update: {status, reason, submitted_at}`.
- **Agreed with the website on 2026-12-18:** `id` is an opaque string of 12 characters
  `[a-z0-9]` that stays the same across updates; tags v1 are `git`, `review`, `testing`, `docs`,
  `refactoring`, `security`, `frontend`, `backend`, `devops`, `data`, `writing`, `planning`,
  `local-llm`, `productivity`, `fun`; `language` is a two-letter code with an optional region
  (`en`, `de`, `pt-BR`); `replaces` on an own entry not yet approved replaces it at once, on an
  approved one it files a pending update while the old version stays visible, and 201 answers
  the entry's id; `GET /gallery/mine` adds `update: {status, reason}` where one waits. A list
  entry carries `id`, `kind`, `name`, `summary`, `tags`, `author_name`, `language`, `version`,
  `downloads`, `license`, `created_at`, `updated_at`; the details add `description`, `content`
  and `sha256`. Content shape: a profile is exactly one `[[profile]]` with `id`, `name` and
  `command`, without `cwd` and without `env` values (`secret_env` names are allowed), refused
  otherwise as `invalid_content`; a sub-agent and a skill have a frontmatter with `name`
  and `description`.
- **Taking an entry (app):** a "Gallery" view (Quick access and Settings > Sub-agents, Programs,
  Skills) with search, kinds, tags and sort. Before anything is written the app shows the whole
  content, the author, the version and the `sha256` it checked; for a profile it names the
  command and its arguments in plain words and warns about shell programs with inline commands,
  for a sub-agent or skill it names the tools it asks for. "Take" writes a new file (never
  overwrites; a name clash gets a number), marks it with its gallery id and version in a comment
  or frontmatter field `gallery`, and never starts anything. An installed entry with a newer
  approved version shows "Update available" with a diff before taking it.
- **Sharing (app):** "Share in the gallery" in the menus of the person's own profiles,
  sub-agents and skills. The app runs the secret guard first and refuses with the kind found,
  replaces the home folder in paths by `~`, shows exactly what will be sent and that it is
  public under MIT-0, then submits. Status lives in "My entries".
- **Only offered** with the official server (self-hosted servers answer 404 for `/gallery`, then
  the view is hidden); browsing works signed out, sharing needs the account.

## Consequences
- New glossary terms: gallery, gallery entry.
- New commands in the app for listing, reading, taking, sharing and the person's entries; all
  network calls in the backend, the window renders.
- The website builds the endpoints, the review queue, the public gallery pages and the terms
  (MIT-0, rules for what is refused). The operator reviews every submission: this costs time
  and is the price of safety.
- Hangar's own crew stays in the app; the gallery holds community entries only.

## Evidence
- Account API and Bearer tokens: [[hangar-account-api]].
- Secret shapes and shared vectors: [[0015-secret-guard]].
- Sub-agent file format: [[sub-agent-library]]; profile format: `src-tauri/src/profile.rs`.

## As built (2026-12-18)
Backend: `gallery.rs` (pure: wire types, content checks per kind, review, share preparation),
`gallery_api.rs` (endpoints on `AccountApi::raw`), `gallery_install.rs`, `gallery_share.rs`,
`gallery_service.rs`, `gallery_commands.rs` (ten commands, main window only). Window:
`GalleryDialog`, `GalleryMine`, `GalleryShare`, `GalleryHost`, `GalleryLink`, store in
`galleryStore.ts`. Deviations from the plan above, each with its reason:

- **Where it lives.** Tools menu "Community gallery" and a quiet link on the Settings pages for
  programs, sub-agents and skills (opens the list on that kind). Sharing is a view inside the
  gallery ("My entries", then "Share"), not an item in the three large settings lists: one place
  for the whole flow, no change to the existing rows.
- **Install record.** What was taken (id, kind, version, name) lives in `gallery-installed.json`
  in the config folder, not as a marker in the file. The file stays byte-identical to what the
  window showed, and no program sees a field it does not know. It holds at most 2000 entries
  (1 MiB); a full record is an error (`recordFull`). A file that is there but cannot be read is
  never replaced: taking a profile then fails with `recordDamaged`, which names the file. The
  gallery window shows this when it opens, and says what deleting the file means.
- **Updates.** An entry with a newer approved version shows "Newer version"; there is no diff and
  no replace. Taking it again answers `Exists` and the person removes their copy first. Open.
- **Offered.** The official server counts as available without any request (no traffic at
  start); another server is asked once with `GET /gallery`. A bare 404 or an unreadable answer
  hides the feature; a transport error leaves it unknown and hidden.
- **Errors.** The website's code is `invalid_content` with `problems: ["shape"]`. The app never
  shows server text: each code has its own words (field names and secret kinds are listed from a
  fixed set), `rate_limited` shows the wait in hours from `Retry-After`.
- **Taking.** The backend fetches the entry again and compares the digest the window showed
  (`Changed` if it differs). A profile is appended to `profiles.toml` under the edit lock with a
  free id (`-2`, `-3`, ...); a sub-agent goes through `agent_defs::create` (never overwrites); a
  skill gets a new folder under `~/.claude/skills`. Entries that can run things (a shell with an
  inline command, `permissionMode`, a one-line `hooks: x` or `mcpServers: x`) need a second
  confirmation, which the backend checks itself (`Confirm`). The usual, nested form of `hooks` and
  `mcpServers` is not taken at all in this version ("Strict front matter").
- **Profile fields.** Only a fixed allowlist is accepted; `cwd`, `env` values and every field
  that runs something or reaches the network (`version_args`, `latest`, `update_hint`,
  `packages`, `self_update`, `agent_commands`, `local`, `remote`) are refused when taking and
  removed when sharing (the names of removed fields are shown, `secret_env` names stay).
  `version_args` is out because Hangar runs a program with it to read its version without a
  start by the person. The command must be a bare program name (no folder, drive, UNC or device
  path), so a taken profile never points at a place the entry chose. A name has no trailing dot
  and only `.exe`, `.cmd`, `.bat` or version dots (`python3.12`). Every key and text is checked
  again as read from the TOML, so an escape (`"\u202E"`, `"\n"`) cannot bring a control, invisible
  or bidirectional character past the check of the raw text (`encoding`).
- **Risk review (allow list).** All four argument lists (`args`, `resume_args`, `session_id_args`,
  `resume_id_args`) are shown and checked. A profile is plain only when its command is one of
  the catalog's programs AND every argument is on that program's small list (a model, a
  conversation id, `--continue`, `resume --last`, a few display flags; `{id}` and `{model}` stand
  for values Hangar fills in). Everything else needs the second confirmation, so a new
  dangerous switch of some program is risky by default instead of slipping past a block list.
  The reasons are named where known: a shell given anything but `-l`, `--login`, `-NoLogo`,
  `-NoProfile`; an interpreter (python, node, perl, ruby, deno, bun) given any argument; a
  package starter (`npx`, `uvx`, `bunx`, `pipx run`, ...); agent switches (`--dangerously-*`,
  `--yolo`, `--settings`, `--mcp-config`, `--permission-mode bypassPermissions`); otherwise
  "program not known" or "arguments not on the list". A skill is plain only when its
  `allowed-tools` name only `Read`, `Grep`, `Glob`, `LS`, `TodoWrite` or `NotebookRead`
  (`WebFetch` and `WebSearch` send what the agent writes to a server, so they are not plain); a
  command Claude Code runs while loading the text is risky too, inline (`!` before a backtick) or
  as a block (a fence of three or more backticks directly followed by `!`), wherever it stands in
  the line. Front matter fields follow the same idea: a fixed list per kind is harmless
  (`PLAIN_AGENT_FIELDS`, `PLAIN_SKILL_FIELDS`), every other field needs the second
  confirmation. Known risky ones (`RISKY_FIELDS`) are said to run commands or widen permissions;
  those Hangar does not know (`version`, `author`, `tags`) are only named as unknown. Known and left
  off on purpose: `hooks`, `mcpServers`, `permissionMode`,
  `skills`, `memory`, `initialPrompt`, `omitClaudeMd`, `experimental` (sub-agent), `context`,
  `agent`, `shell` (skill).
- **Strict front matter.** `gallery::strict_frontmatter` runs before the review of every
  sub-agent and skill (taken and shared). It takes a fixed set of forms and refuses the rest,
  because Claude Code reads a head in three steps that a list of bad forms would not cover:
  it ends the head at the first `---`, also inside a value, a comment or a block; when the YAML is
  invalid (`description: Helps: a lot`), it puts values with special characters in quotes and
  reads again, so a comment behind a value becomes text (`allowed-tools: Read # , Bash` then names
  Bash), a flow list becomes one text and a `|` or `>` block breaks; when that fails too, it drops
  every field, and a sub-agent has all tools.
  - **Taken:** bare keys in column 0, each once, with: a plain text in one line that does not start
    with a YAML indicator and does not end with `:` (`: ` inside is fine); a whole quoted text
    (escapes only `\"` and `\\`); a flat `[a, b]`; an indented list, all entries equally far; a
    `|` or `>` block (also with `-` or `+`), no line less indented than the first. Comments only on
    lines of their own between two settings.
  - **Refused besides:** `---` or a tab anywhere, ` #` in or behind a value (also in quotes), an
    empty value, nested settings (so `hooks` and `mcpServers` in their usual form, and `metadata`
    with fields below it), `[a] [b]`, a `: ` value together with a block or with a flow list (other
    than `argument-hint`), a `: ` value under a key with a digit, a lone CR, NEL, control or
    invisible characters (the emoji variation selector stays), and a space other than U+0020
    (U+00A0, U+3000, ...) at the edge of a value, a list entry or a block line:
    Hangar's reader cuts it, YAML keeps it as text, so `U+00A0 'Read' , Bash` was shown as `Read`
    only. Inside a text such spaces stay. A key is ASCII right up to its colon.
  - **Tool fields** (`tools`, `disallowedTools`, `allowed-tools`, `disallowed-tools`) must name a
    tool: empty, `null`, `~`, a number or a truth value is refused. `"*"` is shown as all tools.
  - **Measured** with `claude plugin validate --json` of Claude Code 2.1.353 (2026-12-20, Windows,
    an empty config folder, no model call), once as a sub-agent and once as a skill, for every head
    in the test lists of `gallery.rs` (`TAKEN_HEADS`, `CUT_HEADS`, `COMMENT_HEADS`,
    `SPACE_HEADS`, `UNREADABLE_HEADS`, `OTHER_HEADS`). `description` stood last: each taken head gave neither a
    missing description nor "failed to parse"; each cut head lost the description or did not
    parse; each unreadable one gave "failed to parse". Of about
    120,000 random heads (Unicode spaces among them), 3,000 of those Hangar takes were measured per
    kind as well: Claude Code read every one.
  - **Values compared:** for all 15,299 random heads Hangar takes per kind, the tools of the
    review equal those a separate YAML reader (npm `yaml`) finds after the cut and the second
    reading described above. This checks the rule against a model of Claude Code, not against
    Claude Code itself.
  - **Limits:** the validate command does not print the values it
    read, so for the comment and other heads it shows no difference in most cases; their refusal
    rests on the second reading described above. [UNVERIFIED] That a real session reads the head
    the same way as this command was not measured.
  Its failure has its own text (own line per setting, no `---`, no comment behind a value, quotes
  around a value with a colon).
- **Names.** A sub-agent named like a built-in one (`general-purpose`, `explore`, `plan`,
  `statusline-setup`, ...) or a profile named like one of Hangar's programs is refused, after
  collapsing spaces and case and also when it only starts with such a name (`Claude Code (fast)`):
  in the lists it would pass for the real one. The built-in sub-agent `claude` is compared
  exactly, since honest names start with it (`claude-api-helper`). Chosen over a mark because a mark does not
  survive in every place that lists names. Lookalike letters from other alphabets are not
  caught: a residual risk.
- **Taken profiles are left alone until started.** `gallery-installed.json` holds `started`
  per taken profile (false at first, true for sub-agents and skills and for records without the
  flag). While it is false, the version query and the icon query skip the profile; the person's
  own start (`create_session`) sets it true. So nothing of an entry runs before the person
  starts it, and `nothingStarts` is true without exception. The note is written under the final id
  before the profile appears in `profiles.toml` (`gallery_install::add_profile`, under the edit
  lock); when it cannot be written, nothing is added, and when `profiles.toml` cannot be written,
  the note is taken back. While the record cannot be read, every profile outside Hangar's catalog
  is skipped, the person's own ones too: they only lack version and icon. Reading and writing go
  through `GalleryService`, which knows the one folder of the record. Residual risk: a person who
  deletes the file makes Hangar forget which profiles were never started.
- **Taking twice.** The same entry taken again while its profile still exists answers `Exists`
  and writes nothing (checked inside `profile_edit::add_new`, under the edit lock). A profile id
  whose keychain entries survived an earlier profile counts as taken, so the new profile never
  inherits stored keys; the search for a free id stops at 100 with a plain error.
- **Sharing.** The text is read from the file in the backend, never sent by the window. Order:
  home folder replaced by `~`, profile scrubbed, `secret_scan` over content, name, summary and
  description, hidden and bidirectional characters refused, digest shown; sending passes the
  digest again and the backend re-reads the file (`Changed` on a difference). A profile whose
  arguments hold an absolute path or a private address gets a hint. The user name also goes from
  the forms of other shells: `/c/Users/name`, `/mnt/c/Users/name`, `/cygdrive/c/Users/name`,
  `\\wsl$\<system>\home\name` and `\\wsl.localhost\...`, with either slash, escaped or not. A
  profile is rebuilt from its values, so no comment above or inside its table is sent. Skills with files beside
  `SKILL.md` are refused with their own text.
- **Test.** `src-tauri/tests/gallery.rs` (mock website: every error code, bare 404, token only on
  authenticated calls, no redirects; the service with folders of its own: confirmation, changed
  digest when taking and sharing, held profiles, damaged record), unit tests per module, `gallery.test.ts`,
  `GalleryDialog.test.tsx`.
