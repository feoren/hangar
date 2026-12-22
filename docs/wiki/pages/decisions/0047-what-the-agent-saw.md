---
title: "ADR 0047: What did the agent see?"
type: decision
status: accepted
superseded_by:
tags: [sessions, privacy, secrets, transcripts, claude-code]
sources: ["[[0015-secret-guard]]", "[[costs-and-handover]]", "[[codex-usage-reading]]"]
created: 2026-12-18
updated: 2026-12-18
---

# ADR 0047: What did the agent see?

## Context
An agent CLI sends what it reads, searches, lists and runs to its model provider. The person has no
view of that: which files went out, whether a `.env` or a key was among them, whether the agent left
the project folder. Hangar already reads Claude Code's transcripts (cost overview, sub-agent view,
session report), and the secret guard (ADR 0015) names kinds of secret without values.

## Decision
- **Source:** the transcript of the session's conversation and the transcripts of its sub-agents
  (the files the cost overview reads, `cost_service::transcript_files`). Each `tool_use` block of an
  assistant record is one call; the matching `tool_result` block (by `tool_use_id`) is scanned for
  secrets. Verified against the fixtures in `agent_seen.rs` and the record shapes the sub-agent
  log already parses ([[subagent-transcripts]]); not run against a live Claude Code here
  ([UNVERIFIED] on a real conversation).
- **Calls that count:** `Read`, `NotebookRead` (file, read); `Edit`, `MultiEdit`, `Write`,
  `NotebookEdit` (file, changed); `Grep` (search), `Glob`, `LS` (list); `Bash`, `PowerShell`
  (command); `WebFetch` (page), `WebSearch` (search). Other tools (sub-agent calls, MCP tools, task
  lists) send nothing that can be judged and are left out.
- **Entries:** one per kind, access and target with a count and the time of the last call. Paths
  below the project folder are shown relative with `/`, others absolute; `..` is folded lexically,
  links are not followed. Commands and addresses are masked with the transcript redaction and cut
  at 200 characters; only the first line of a command shows.
- **Marks:** *secret file* (`secret_file_name` of the secret guard plus `.npmrc`, `.pypirc`,
  `.git-credentials`, `.htpasswd`, `.aws/credentials`, `.docker/config.json`, `.kube/config`, and
  everything inside `.ssh` and `.gnupg` except public keys and `known_hosts`; a command counts when
  one of its words names such a path); *outside* the project folder (also `~`); *secret sent*
  with the kinds `secret_scan::scan` finds in the call's input or its result. Marks name kinds,
  never values. File contents and results are scanned and dropped, never kept or sent on.
- **Reading:** on demand, per session, incrementally. `SeenService` keeps a read position per
  transcript file (`Tail` from the start, 4 MiB per round, at most 32 rounds per request) for the
  16 most recently asked sessions; a request reads only what was appended. Limits: 1000 entries per
  file, 5000 per report, lines over 1 MiB are skipped by the tail reader (their call or result is
  missing). A limit or an unfinished file marks the report `partial`, and the dialog says so.
- **Window:** the entry "What did the agent see?" in the session menu (Agent), offered exactly where the
  report export is (the program keeps transcripts Hangar finds, `subAgents`). The dialog shows a
  summary, a search field, "Needs a look" first, then files and folders, commands and web; it reads
  again every 5 seconds while open. A click on a file of the project that was read or changed opens
  it in the file viewer; files outside the project and everything else are not links.
- **Not offered:** Codex CLI and every other program. Codex's rollout files cannot be tied to a
  Hangar session ([[codex-usage-reading]]), so there is nothing reliable to read; the entry is
  absent, not disabled. A shell session has no conversation.
- **Privacy:** local only. The command answers the window that asks; nothing is stored, logged or
  sent. No per-row warning on the session list: it would need a poll of every transcript for a
  hint most people never need.

## Consequences
- New glossary term: seen list. New command `session_seen`, new module `agent_seen.rs`.
- `cost_service::transcript_files` is shared (`pub(crate)`).
- Limits to remember: the list shows what Claude Code's own record says; a tool Claude Code does
  not log, or a record older than a transcript it rotated away, is missing. "Seen" means sent as a
  tool call or result, not the person's own prompts.
