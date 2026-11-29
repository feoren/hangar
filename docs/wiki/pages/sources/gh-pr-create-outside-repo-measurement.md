---
title: gh pr create outside a git repository (measurement)
type: source
tags: [github, gh, pull-request, measurement]
sources: []
raw: raw/2026-11-29-gh-pr-create-outside-repo-measurement.md
url:
retrieved: 2026-11-29
created: 2026-11-29
updated: 2026-11-29
---

# gh pr create outside a git repository (measurement)

gh 2.106.0 on Windows 11, measured for [[0032-github-issues-and-pull-requests]] with no
credentials and a proxy that refuses every connection, so nothing reached GitHub.

## Key points

- **Outside a repository with `--repo` and `--head`, gh goes on** to its first API request
  (`POST https://api.github.com/graphql`); the missing repository is no error. So Hangar's own
  working folder for gh is enough.
- **`--title=-t ...`** is taken as the title: the `--flag=value` form keeps a value starting with
  `-` a value.
- **`--body-file`** is read before any network request; a missing file fails at once.
- Not covered: GitHub's answer itself (creating a pull request was never tried).

## Significance for Hangar

Settles the first open question of ADR 0032; the end to end call against GitHub stays a manual
check.
