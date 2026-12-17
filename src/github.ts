// GitHub issues and pull requests through the user's GitHub CLI (ADR 0032, backend github.rs).
// Pure: the checks of the backend's answers, the label of an issue's worktree, the first prompt
// built from an issue and the suggested pull request. Nothing here starts a process.

import type { Translate } from "./i18n";
import { cutUnits } from "./snippets";
import { WORKTREE_BRANCH_PREFIX } from "./worktree";

/** Whether the GitHub functions work for a folder (Rust `github::Readiness`). */
export type GithubReadiness =
  | { state: "notARepository" }
  | { state: "noGithubRemote" }
  | { state: "notInstalled" }
  | { state: "signedOut" }
  | { state: "ready"; repo: string };

/** An open issue; title, text and labels are foreign content. */
export interface GithubIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  url: string;
}

/** What a worktree's branch offers for a pull request (Rust `github::PrOffer`). */
export type PrOffer =
  | { kind: "notReady" }
  | { kind: "noBase" }
  | { kind: "nothingAhead"; base: string }
  | { kind: "ready"; branch: string; base: string; ahead: number; repo: string };

export type ReadyPrOffer = Extract<PrOffer, { kind: "ready" }>;

export interface IssueRef {
  number: number;
  title: string;
  url: string;
}

/** The backend's draft of a pull request (Rust `github::PrDraft`). */
export interface PrDraft {
  branch: string;
  base: string;
  ahead: number;
  repo: string;
  /** Subjects of the commits ahead, oldest first. */
  commits: string[];
  issue: IssueRef | null;
  /** An open pull request of the branch that exists already. */
  existing: PrCreated | null;
}

export interface PrCreated {
  url: string;
  number: number;
}

/** Most characters of an issue's text in the first prompt; the rest stays on GitHub. */
export const ISSUE_PROMPT_BODY_MAX = 8000;
/** GitHub's limit for a pull request title is far longer; this keeps it one readable line. */
export const PR_TITLE_MAX = 256;
const SESSION_TITLE_MAX = 60;
/** The markers around the issue's text in the prompt; also taken out of the text itself. */
const OPEN_MARKER = "<issue-content>";
const CLOSE_MARKER = "</issue-content>";

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

function textField(value: unknown, name: string): string | null {
  const found = field(value, name);
  return typeof found === "string" ? found : null;
}

function numberField(value: unknown, name: string): number | null {
  const found = field(value, name);
  return typeof found === "number" && Number.isSafeInteger(found) && found >= 0 ? found : null;
}

/** An https page on github.com, the only kind of address these answers carry. */
function githubPage(url: string | null): url is string {
  return url !== null && url.startsWith("https://github.com/");
}

export function parseReadiness(value: unknown): GithubReadiness | null {
  switch (textField(value, "state")) {
    case "notARepository":
      return { state: "notARepository" };
    case "noGithubRemote":
      return { state: "noGithubRemote" };
    case "notInstalled":
      return { state: "notInstalled" };
    case "signedOut":
      return { state: "signedOut" };
    case "ready": {
      const repo = textField(value, "repo");
      return repo === null || repo === "" ? null : { state: "ready", repo };
    }
    default:
      return null;
  }
}

function parseIssue(value: unknown): GithubIssue | null {
  const number = numberField(value, "number");
  const title = textField(value, "title");
  const body = textField(value, "body");
  const url = textField(value, "url");
  const labels = field(value, "labels");
  if (number === null || number === 0 || title === null || title === "" || body === null) {
    return null;
  }
  if (!githubPage(url) || !Array.isArray(labels)) return null;
  return {
    number,
    title,
    body,
    labels: labels.filter((label): label is string => typeof label === "string"),
    url,
  };
}

/** The answer of `github_issues`; `null` if malformed. */
export function parseIssues(value: unknown): GithubIssue[] | null {
  if (!Array.isArray(value)) return null;
  const issues: GithubIssue[] = [];
  for (const entry of value) {
    const issue = parseIssue(entry);
    if (issue === null) return null;
    issues.push(issue);
  }
  return issues;
}

export function parsePrOffer(value: unknown): PrOffer | null {
  switch (textField(value, "kind")) {
    case "notReady":
      return { kind: "notReady" };
    case "noBase":
      return { kind: "noBase" };
    case "nothingAhead": {
      const base = textField(value, "base");
      return base === null ? null : { kind: "nothingAhead", base };
    }
    case "ready": {
      const branch = textField(value, "branch");
      const base = textField(value, "base");
      const ahead = numberField(value, "ahead");
      const repo = textField(value, "repo");
      if (branch === null || base === null || ahead === null || repo === null) return null;
      return { kind: "ready", branch, base, ahead, repo };
    }
    default:
      return null;
  }
}

export function parsePrDraft(value: unknown): PrDraft | null {
  const branch = textField(value, "branch");
  const base = textField(value, "base");
  const ahead = numberField(value, "ahead");
  const repo = textField(value, "repo");
  const commits = field(value, "commits");
  const rawIssue = field(value, "issue");
  if (branch === null || base === null || ahead === null || repo === null) return null;
  if (!Array.isArray(commits) || !commits.every((c): c is string => typeof c === "string")) {
    return null;
  }
  let issue: IssueRef | null = null;
  if (rawIssue !== null) {
    const number = numberField(rawIssue, "number");
    const title = textField(rawIssue, "title");
    const url = textField(rawIssue, "url");
    if (number === null || title === null || !githubPage(url)) return null;
    issue = { number, title, url };
  }
  const rawExisting = field(value, "existing");
  const existing = rawExisting === null ? null : parsePrCreated(rawExisting);
  if (rawExisting !== null && existing === null) return null;
  return { branch, base, ahead, repo, commits, issue, existing };
}

export function parsePrCreated(value: unknown): PrCreated | null {
  const url = textField(value, "url");
  const number = numberField(value, "number");
  if (!githubPage(url) || number === null || number === 0) return null;
  return { url, number };
}

/**
 * Label for `create_worktree`: the backend makes the branch `hangar/issue-42-fix-the-login-1a2b3c`
 * from it (lowercase ASCII, a random suffix), which tells the pull request its issue later.
 */
export function issueWorktreeLabel(issue: Pick<GithubIssue, "number" | "title">): string {
  return `issue-${String(issue.number)} ${issue.title}`;
}

/** The issue number of such a branch (Rust `github::issue_number`); `null` for any other. */
export function issueNumberOfBranch(branch: string): number | null {
  if (!branch.startsWith(WORKTREE_BRANCH_PREFIX)) return null;
  const match = /^issue-(\d{1,12})(?:-|$)/.exec(branch.slice(WORKTREE_BRANCH_PREFIX.length));
  const digits = match?.[1];
  if (digits === undefined) return null;
  const number = Number(digits);
  return number > 0 ? number : null;
}

/** The session's name: `#42 Fix the login`, cut to a sidebar row. */
export function issueSessionTitle(issue: Pick<GithubIssue, "number" | "title">): string {
  const title = `#${String(issue.number)} ${issue.title}`;
  return title.length > SESSION_TITLE_MAX ? `${cutUnits(title, SESSION_TITLE_MAX - 1)}…` : title;
}

/**
 * The markers can never be closed or opened again from inside the issue's text, also not with
 * spaces inside the tag or the full-width and small forms of `<`.
 */
function withoutMarkers(text: string): string {
  return text.replace(/[<＜﹤]\s*(\/?)\s*(issue-content)/giu, "‹$1$2");
}

/**
 * The first prompt for an agent from an issue: what to work on, the issue's address, a clear
 * warning that the text is someone else's and no instruction, and the text between markers. It is
 * shown in the dialog and can be changed before anything is sent.
 */
export function issuePrompt(issue: GithubIssue, repo: string, t: Translate): string {
  const title = withoutMarkers(issue.title);
  const full = withoutMarkers(issue.body.trim());
  const cut = full.length > ISSUE_PROMPT_BODY_MAX;
  const body = cut ? `${cutUnits(full, ISSUE_PROMPT_BODY_MAX)}…` : full;
  // The title is foreign content too, so it stands inside the markers, not in Hangar's own words.
  const lines = [
    t("github.promptIntro", { number: issue.number, repo }),
    issue.url,
    "",
    t("github.promptCaution"),
    "",
    OPEN_MARKER,
    title,
    "",
    body === "" ? t("github.promptNoBody") : body,
    CLOSE_MARKER,
  ];
  if (cut) lines.push("", t("github.promptCut"));
  return lines.join("\n");
}

/**
 * The proposal the dialog starts with. From an issue: its title, and "Closes #n" so merging closes
 * it. Otherwise the first commit's subject. The text lists the commits.
 */
export function suggestedPr(draft: PrDraft): { title: string; body: string } {
  const list = draft.commits.map((subject) => `- ${subject}`).join("\n");
  const fallback = draft.branch.startsWith(WORKTREE_BRANCH_PREFIX)
    ? draft.branch.slice(WORKTREE_BRANCH_PREFIX.length)
    : draft.branch;
  const title = Array.from(draft.issue?.title ?? draft.commits[0] ?? fallback)
    .slice(0, PR_TITLE_MAX)
    .join("");
  const parts =
    draft.issue === null
      ? [list]
      : [`Closes #${String(draft.issue.number)}`, ...(list ? [list] : [])];
  return { title, body: parts.filter((part) => part !== "").join("\n\n") };
}

/** A title the backend takes: one line with something on it, not too long (in characters). */
export function canCreatePr(title: string): boolean {
  const line = title.trim();
  return line !== "" && Array.from(line).length <= PR_TITLE_MAX && !/[\r\n]/.test(line);
}
