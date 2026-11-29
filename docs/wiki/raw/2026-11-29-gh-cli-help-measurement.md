# GitHub CLI help texts (measurement)

- Date: 2026-11-29
- Platform: Windows 11 Pro 10.0.26300, x64
- Program: `gh version 2.106.0 (2026-11-25)`
- Purpose: what Hangar's GitHub functions rely on (ADR 0032). Only help texts were read; no command reached GitHub.

## `gh pr create --help` (first part)

```text
Create a pull request on GitHub.

Upon success, the URL of the created pull request will be printed.

When the current branch isn't fully pushed to a git remote, a prompt will ask where
to push the branch and offer an option to fork the base repository. Any fork created this
way will only have the default branch of the upstream repository. Use `--head` to
explicitly skip any forking or pushing behavior.

`--head` supports `<user>:<branch>` syntax to select a head repo owned by `<user>`.
Using an organization as the `<user>` is currently not supported.
For more information, see <https://github.com/cli/cli/issues/10093>

A prompt will also ask for the title and the body of the pull request. Use `--title` and
`--body` to skip this, or use `--fill` to autofill these values from git commits.
It's important to notice that if the `--title` and/or `--body` are also provided
alongside `--fill`, the values specified by `--title` and/or `--body` will
take precedence and overwrite any autofilled content.

The base branch for the created PR can be specified using the `--base` flag. If not provided,
the value of `gh-merge-base` git branch config will be used. If not configured, the repository's
default branch will be used. Run `git config branch.{current}.gh-merge-base {base}` to configure
the current branch to use the specified merge base.

Link an issue to the pull request by referencing the issue in the body of the pull
```

## `gh pr create --help` (flags used)

```text
The base branch for the created PR can be specified using the `--base` flag. If not provided,
  -B, --base branch                       The branch into which you want your code merged
  -F, --body-file file                    Read body text from file (use "-" to read from standard input)
      --dry-run[=true|false]              Print details instead of creating the PR. May still push git changes.
  -H, --head branch                       The branch that contains commits for your pull request (default [current branch])
  -t, --title string                      Title for the pull request
  -R, --repo [HOST/]OWNER/REPO   Select another repository using the [HOST/]OWNER/REPO format
  $ gh pr create --base develop --head monalisa:feature
```

## `gh auth status --help` (first part and flags)

```text
Display active account and authentication state on each known GitHub host.

For each host, the authentication state of each known account is tested and any issues are included in the output.
Each host section will indicate the active account, which will be used when targeting that host.

If an account on any host (or only the one given via `--hostname`) has authentication issues,
the command will exit with 1 and output to stderr. Note that when using the `--json` option, the command
will always exit with zero regardless of any authentication issues, unless there is a fatal error.

Any expired or near-expiry token that supports refreshing is refreshed automatically, unless `--no-refresh` is given.

To change the active account for a host, see `gh auth switch`.

For more information about output formatting flags, see `gh help formatting`.

USAGE
  gh auth status [flags]

FLAGS
  -a, --active[=true|false]       Display the active account only
  -h, --hostname string           Check only a specific hostname's auth status
      --jq expression             Filter JSON output using a jq expression
      --json fields               Output JSON with the specified fields
      --no-refresh[=true|false]   Do not automatically refresh expired tokens
  -t, --show-token[=true|false]   Display the auth token
      --template string           Format JSON output using a Go template; see "gh help formatting"

INHERITED FLAGS
```

## `gh issue list --help` (flags used)

```text
      --json fields        Output JSON with the specified fields
  -l, --label strings      Filter by label
  -L, --limit int          Maximum number of issues to fetch (default 30)
      --mention string     Filter by mention
--
  -S, --search query       Search issues with query
  -s, --state string       Filter by state: {open|closed|all} (default "open")
  -t, --template string    Format JSON output using a Go template; see "gh help formatting"
--
JSON FIELDS
  assignees, author, blockedBy, blocking, body, closed, closedAt,
```

## `gh help environment` (variables Hangar sets or removes)

```text
`GH_TOKEN`, `GITHUB_TOKEN` (in order of precedence): an authentication token that will be used when
a command targets `github.com`, a subdomain of `ghe.com`, or `github.localhost`. Setting this avoids
being prompted to authenticate and takes precedence over previously stored credentials.
--
`GH_HOST`: specify the GitHub hostname for commands where a hostname has not been provided, or
cannot be inferred from the context of a local Git repository. If this host was previously
authenticated with, the stored credentials will be used. Otherwise, setting `GH_TOKEN` or
--
`GH_REPO`: specify the GitHub repository in the `[HOST/]OWNER/REPO` format for commands
that otherwise operate on a local repository.

--
`GH_DEBUG`: set to a truthy value to enable verbose output on standard error. Set to `api`
to additionally log details of HTTP traffic.

--
`NO_COLOR`: set to any value to avoid printing ANSI escape sequences for color output.

`CLICOLOR`: set to `0` to disable printing ANSI colors in output.
--
`GH_FORCE_TTY`: set to any value to force terminal-style output even when the output is
redirected. When the value is a number, it is interpreted as the number of columns
available in the viewport. When the value is a percentage, it will be applied against
--
`GH_NO_UPDATE_NOTIFIER`: set to any value to disable GitHub CLI update notifications.
When any command is executed, gh checks for new versions once every 24 hours.
If a newer version was found, an upgrade notice is displayed on standard error.
--
`GH_NO_EXTENSION_UPDATE_NOTIFIER`: set to any value to disable GitHub CLI extension update notifications.
When an extension is executed, gh checks for new versions for the executed extension once every 24 hours.
If a newer version was found, an upgrade notice is displayed on standard error.
--
`GH_PROMPT_DISABLED`: set to any value to disable interactive prompting in the terminal.

`GH_PATH`: set the path to the gh executable, useful for when gh can not properly determine
--
`GH_SPINNER_DISABLED`: set to a truthy value to replace the spinner animation with
a textual progress indicator.
```
