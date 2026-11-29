# gh pr create outside a git repository (measurement)

- Date: 2026-11-29
- Platform: Windows 11 Pro 10.0.26300, x64
- Program: `gh version 2.106.0 (2026-11-25)`
- Purpose: the open question of ADR 0032, whether `gh pr create --repo ... --head ...` runs in a
  folder that is not a git repository. Nothing reached GitHub: `GH_CONFIG_DIR` was an empty
  folder, `GH_TOKEN` a placeholder that is no token, and `HTTPS_PROXY`/`HTTP_PROXY` pointed at
  `http://127.0.0.1:9`, where nothing listens, so every network request fails before it leaves
  the machine.

## The folder is no repository

```text
$ git rev-parse --show-toplevel
fatal: not a git repository (or any of the parent directories): .git
```

## Body file missing

```text
$ gh pr create --repo=github.com/octo/hello --head=hangar/issue-1-x-abc123 --base=main "--title=-t dash title" --body-file=nonexistent.md
open nonexistent.md: Das System kann die angegebene Datei nicht finden.
exit=1
```

## Body file present

```text
$ gh pr create --repo=github.com/octo/hello --head=hangar/issue-1-x-abc123 --base=main "--title=-t dash title" --body-file=body.md
Post "https://api.github.com/graphql": proxyconnect tcp: dial tcp 127.0.0.1:9: connectex: Es konnte keine Verbindung hergestellt werden, da der Zielcomputer die Verbindung verweigerte.
exit=1
```

gh read the flags (a title starting with `-` in the `--title=` form was taken as the value),
did not stop at the missing repository, and went on to its first API request, which the dead
proxy refused.
