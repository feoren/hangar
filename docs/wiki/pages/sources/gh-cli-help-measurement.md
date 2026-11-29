---
title: GitHub CLI 2.106 help texts (measurement)
type: source
tags: [github, gh, pull-request, issues, measurement]
sources: []
raw: raw/2026-11-29-gh-cli-help-measurement.md
url:
retrieved: 2026-11-29
created: 2026-11-29
updated: 2026-11-29
---

# GitHub CLI 2.106 help texts (measurement)

The help texts of `gh` 2.106.0 on Windows 11, read for [[0032-github-issues-and-pull-requests]].
Only `--help` and `gh help environment` ran; nothing reached GitHub.

## Key points

- **`gh pr create --head` skips pushing.** Without it, gh asks where to push the branch and
  offers to fork; `--head` "explicitly skip[s] any forking or pushing behavior". So Hangar pushes
  itself, after the click, and passes `--head`.
- **The URL is printed on success:** "Upon success, the URL of the created pull request will be
  printed."
- **`--base` falls back** to the branch's `gh-merge-base` config, then to the repository's
  default branch; Hangar always passes it.
- **`Closes #123` in the body** closes the issue when the pull request is merged.
- **`--body-file`**: paths referenced inside the body are relative to the file's folder, but only
  `--attach` uploads files; Hangar never passes `--attach`.
- **`gh auth status`** exits with 1 when an account on any host, or only the one given with
  `--hostname`, has an authentication problem; `--active` limits it to the active account;
  `--json` would always exit 0. The plain output shows a masked token, `--show-token` the full
  one.
- **`gh issue list`**: `--state` (default open), `--limit` (default 30), `--search`, `--json` with
  fields including `number`, `title`, `body`, `labels`, `url`.
- **Variables:** `GH_HOST` and `GH_REPO` redirect commands to another host or repository,
  `GH_DEBUG=api` logs HTTP details, `GH_FORCE_TTY` forces terminal output into a pipe;
  `GH_PROMPT_DISABLED`, `GH_NO_UPDATE_NOTIFIER`, `GH_NO_EXTENSION_UPDATE_NOTIFIER`,
  `GH_SPINNER_DISABLED` and `NO_COLOR` switch off prompts, notices, the spinner and color.
  `GH_TOKEN` and `GITHUB_TOKEN` take precedence over stored credentials.

## Significance for Hangar

`src-tauri/src/github.rs` removes `GH_HOST`, `GH_REPO`, `GH_DEBUG`, `DEBUG` and `GH_FORCE_TTY`,
sets the five quieting variables, keeps `GH_TOKEN` (the user's own way of signing in), judges
`gh auth status --hostname github.com --active` by its exit code only and never reads its
output.
