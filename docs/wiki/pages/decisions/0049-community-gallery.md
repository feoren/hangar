---
title: "ADR 0049: Community gallery"
type: decision
status: accepted
superseded_by:
tags: [gallery, community, profiles, sub-agents, skills, security, account]
sources: ["[[hangar-account-api]]", "[[0015-secret-guard]]", "[[sub-agent-library]]"]
created: 2026-12-18
updated: 2026-12-18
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
