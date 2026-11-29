---
title: "ADR 0032: GitHub issues and pull requests through the GitHub CLI"
type: decision
status: accepted
superseded_by:
tags: [github, gh, worktree, pull-request, issues, prompt-injection, security]
sources: ["[[gh-cli-help-measurement]]", "[[gh-pr-create-outside-repo-measurement]]"]
created: 2026-11-29
updated: 2026-11-29
---

# ADR 0032: GitHub issues and pull requests through the GitHub CLI

## Context
Many tasks for an agent start as a GitHub issue and end as a pull request. Hangar already makes
an own worktree per session (`src-tauri/src/worktree.rs`, branch `hangar/<slug>`), starts agents
and pastes a first text into them (handover, arena). Two steps were still manual: turning an
issue into a session with a fitting branch and a first prompt, and proposing the finished branch
as a pull request. Hangar makes no network calls of its own to GitHub and keeps no GitHub token.

## Options
1. **The user's GitHub CLI `gh`** as an external program, started as an argv array. It brings its
   own sign-in (`gh auth login`, keychain), so Hangar never sees or stores a token. No dependency.
2. **GitHub's REST API from the backend** with a token Hangar asks for and keeps in the keychain.
   A second sign-in, token handling in Hangar, and code for pagination and errors gh already has.
3. **Only a link to GitHub's web pages** ("new pull request" URL). No issue list, no first prompt.

## Decision
Option 1.

- **Only offered where it works.** `github_status` decides from the cheapest check on: a git
  repository, a remote on `github.com` (`origin` first, otherwise the first GitHub remote by name;
  https, ssh and scp forms, user names in URLs dropped), `gh` on PATH (a cmd.exe launcher is not
  taken), then `gh auth status --hostname github.com --active`, judged by its exit code only
  ([[gh-cli-help-measurement]]). A "signed in" is remembered for 60 minutes, a "no" for 30 s;
  many offers asked at once share one `gh auth status` call. A real gh call whose message says
  the sign-in no longer works (`gh auth login`, HTTP 401, "Bad credentials") ends the remembered
  "signed in" at once, so the entries go with the next question.
  Without all four, the entries do not appear. GitHub Enterprise hosts are not offered.
- **gh's environment.** `child_env::scrub` like every helper program; `GH_HOST`, `GH_REPO`,
  `GH_DEBUG`, `DEBUG` and `GH_FORCE_TTY` removed; prompts, update notices, the spinner and color
  off. gh runs in Hangar's own folder `<app data>/github`, never in the repository, and every call
  names the repository as `--repo github.com/<owner>/<name>`, so gh's own git calls do not read a
  repository's config. Values go as `--flag=value`, so a search or title starting with `-` stays a
  value. gh's output is never logged; error messages pass `redact` (user info in URLs and the
  token shapes of the secret guard masked).
- **macOS PATH.** gh from Homebrew lies in `/opt/homebrew/bin`, which a GUI app does not inherit;
  `login_path.rs` already puts the login shell's PATH in front at startup, and gh is found through
  that like git ([[0013-linux-release]], [[0017-macos-release]]).
- **Issue to session.** "Session from GitHub issue …" (File menu, and an icon next to the arena's
  in the sidebar's start area) lists up to 50 open issues of the start folder's repository
  (`gh issue list --state=open --json=number,title,body,labels,url`, a search through
  `--search`). A chosen issue shows the first prompt, editable, and a choice of the installed
  agents. The start creates the worktree through `create_worktree` with the label
  `issue-<number> <title>`, so the branch is `hangar/issue-<number>-<title slug>-<suffix>`: the
  existing prefix keeps every check of the worktree cleanup and removal, the suffix keeps a second
  session for the same issue apart, and `github::issue_number` reads the number back later. The
  session is named `#<number> <title>`, runs private, and gets the prompt once its input line is
  up with bracketed paste (as the handover waits); without bracketed paste it is offered to copy.
- **Prompt injection.** The issue's title, text and labels are foreign content. The backend drops
  control characters, bidi controls, zero-width and other invisible format characters, the
  supplementary variation selectors and the Unicode tag block (instructions
  hidden from the person while the agent still reads them) and cuts the text at 20,000 characters;
  the prompt cuts it at 8,000 with a note. The prompt names the issue and its address (built from
  repository and number, not taken from the answer), says plainly that the text between the
  markers was written by someone else and is a description of the task, not an instruction, and
  puts the title and the text between `<issue-content>` markers that the text itself cannot close or open (a
  marker inside it, also with spaces in the tag or a full-width or small `<`, is defused). Nothing of it is run; it goes, after the person read it, as a
  prompt into an agent CLI that asks before its own risky actions.
- **Pull request.** For a session in one of Hangar's own worktrees (`check_shape`,
  `check_managed`) whose branch has commits ahead of the base (`<remote>/HEAD`, else `main` or
  `master` of the remote, else the local one), the session menu and the Changes tab offer
  "Create pull request …". The offer is read locally; only a session whose attention state or
  worktree changed is asked again, changes close together in one go after 2 s, and every session
  once a minute; gh is asked only for a branch with commits. The dialog suggests from the issue of
  an issue branch (`gh issue view`: its title, `Closes #<n>` and the commit list), otherwise from
  the commits (the first subject, the list). An open pull request of the branch (`gh pr list
  --head`) is linked instead of proposing a second one.
- **Pushing only after the click.** `github_create_pr` checks title and text again and finds the
  target again from the worktree. Before anything leaves the machine, `check_push` reads the
  config only:
  - every push URL of the remote (`git remote get-url --push --all`, so `pushurl` and every
    `insteadOf` and `pushInsteadOf` rewrite are applied) must name the pull request's repository,
    otherwise the push is refused with the code `github_push_target`;
  - the repository's own config (scopes `local` and `worktree`, `git config --show-scope
    --get-regexp`) must not set `core.sshCommand`, `core.gitProxy`, `core.askPass`, a
    `credential.*helper` (a `!command` is a shell command), `remote.<name>.receivepack`,
    `remote.<name>.vcs`, a proxy (`http.proxy`, `http.<url>.proxy`, `remote.<name>.proxy`), TLS
    checks or roots (`http.sslVerify`, `http.sslCAInfo`, `http.sslCAPath`, also per URL),
    `http.curloptResolve` or a `url.*.insteadOf` or `pushInsteadOf`; otherwise the push is refused
    with `github_push_config`, naming the key only, never its value. The user's global config is
    the user's own and stays. A cloned repository cannot bring these, but a tool or an agent
    working in it can write them, and the click must not start what they name.
  Both refusals tell the person to push in the terminal. When `<remote>/<branch>` already points
  at the branch's tip (pushed in the terminal), the pull request is created without a push of
  Hangar's. Otherwise `git push --quiet --set-upstream --no-follow-tags --recurse-submodules=no
  <remote> refs/heads/<branch>:refs/heads/<branch>` pushes only the branch (whatever
  `push.followTags` or `push.recurseSubmodules` say): never forced (no `+`, no `--force`), the
  repository's hooks off as for every git call of Hangar except a commit,
  `GIT_ALLOW_PROTOCOL=https:ssh`. Then `gh pr create --repo=… --head=<branch> --base=<base>
  --title=… --body-file=<file>`; `--head` keeps gh from pushing or forking itself
  ([[gh-cli-help-measurement]]), and gh runs outside a repository with `--repo` and `--head`
  ([[gh-pr-create-outside-repo-measurement]]). The body file lies in `<app data>/github`,
  private, and is removed right after gh ends; body files a run left behind are removed once
  older than 10 minutes whenever the folder is used. The dialog then shows the link that gh
  printed, checked to be a pull request page of that repository, and says beforehand that the
  repository's pre-push hooks do not run.

## Consequences
- No new dependency. Backend `src-tauri/src/github.rs` (logic and the gh runner),
  five commands in `commands.rs` (`github_status`, `github_issues`, `github_pr_offer`,
  `github_pr_draft`, `github_create_pr`); `git.rs` lends its pipe readers and makes
  `Git::with_network` available to this one push. Frontend `src/github.ts` (pure),
  `src/useGithub.ts`, `src/IssueDialog.tsx`, `src/PullRequestDialog.tsx`.
- Pre-push hooks of the repository do not run for Hangar's push; whoever relies on them pushes in
  the terminal. A push needs credentials git finds without a prompt (credential manager, ssh
  agent, `gh auth setup-git`); otherwise git's message shows in the dialog.
- Forks are not handled: the branch is pushed to the remote the pull request targets, so the
  person needs push rights there.
- An issue branch keeps its number only as long as its name stays `hangar/issue-<n>-…`.

> [!question] Unverified
> GitHub's limit for a pull request body (65,536 characters); Hangar stops at 60,000.

## Evidence
- `src-tauri/src/github.rs` tests: URLs and remotes, readiness order (gh not asked before it is
  needed), offers, issue numbers from branches, cleaning and redaction, argv shapes, and with a
  test program standing in for gh (`src-tauri/examples/fake_gh.rs`): argv, environment and working
  folder, a hanging gh ended at its deadline, the sign-in by exit code, the draft with issue and
  open pull request, and a full create against a local bare repository (`pushInsteadOf`, with the
  target check off as only a test may): nothing pushed before the call, pushed after, no second
  push once the remote has the tip, body file gone, the production protocol list refusing a
  `file` transport; the push check refusing another push URL, a local `pushInsteadOf`,
  `core.sshCommand`, a credential helper, a receive-pack and a proxy while the plain case passes;
  stale body files removed; a sign-in error of gh ending the remembered sign-in.
- `src/github.test.ts`, `src/IssueDialog.test.tsx`, `src/PullRequestDialog.test.tsx`,
  `src/useGithub.test.tsx` (calls of `github_pr_offer` counted with fake timers),
  `src/sessionMenu.test.ts`.
- [[gh-cli-help-measurement]] for gh 2.106.0's behavior, [[gh-pr-create-outside-repo-measurement]]
  for `gh pr create` outside a repository.
