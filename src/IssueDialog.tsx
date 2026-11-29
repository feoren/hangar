import { useEffect, useId, useRef, useState } from "react";

import { errorText, type Profile } from "./api";
import { Badge } from "./Badge";
import { Dialog } from "./Dialog";
import { folderName } from "./folders";
import { issuePrompt, parseIssues, type GithubIssue } from "./github";
import { useT } from "./i18n";
import type { BadgeLook } from "./programPrefs";
import { CloseIcon } from "./icons";

/** Pause after the last keystroke before the search asks GitHub again. */
export const ISSUE_SEARCH_DELAY_MS = 350;

/** The issue list as it stands; one explicit state instead of loose flags. */
type Listing =
  | { kind: "loading" }
  | { kind: "loaded"; issues: readonly GithubIssue[] }
  | { kind: "failed"; message: string };

/** Picking an issue, then checking and changing the prompt before the start. */
type Step = { kind: "pick" } | { kind: "prompt"; issue: GithubIssue; prompt: string };

interface Props {
  /** The repository folder the worktree is made from. */
  folder: string;
  /** `owner/name` of its GitHub repository. */
  repo: string;
  /** Installed agent programs; the first one, or `initialAgent`, is chosen. */
  agents: readonly Profile[];
  initialAgent: string | null;
  badgeFor: (profileId: string) => BadgeLook;
  /** `github_issues` for the folder, with the search; answers `parseIssues` checks. */
  loadIssues: (search: string) => Promise<unknown>;
  onOpenLink: (url: string) => void;
  /** The chosen agent starts in a new worktree and gets the prompt as its first message. */
  onStart: (profile: Profile, issue: GithubIssue, prompt: string) => void;
  onClose: () => void;
}

/**
 * "Session from a GitHub issue": the repository's open issues with a search; a chosen one shows
 * the first prompt built from it, which the person reads and may change, and the start makes a
 * worktree with a branch named after the issue and runs the chosen agent there.
 */
export function IssueDialog(props: Props) {
  const t = useT();
  const id = useId();
  const [search, setSearch] = useState("");
  /** The last answer, with the search it belongs to; another search shows as loading. */
  const [answer, setAnswer] = useState<{ search: string; listing: Listing } | null>(null);
  const listing: Listing =
    answer !== null && answer.search === search ? answer.listing : { kind: "loading" };
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const [agentId, setAgentId] = useState<string | null>(
    () =>
      props.agents.find((agent) => agent.id === props.initialAgent)?.id ??
      props.agents[0]?.id ??
      null,
  );
  const load = useRef(props.loadIssues);
  useEffect(() => {
    load.current = props.loadIssues;
  });
  const promptField = useRef<HTMLTextAreaElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  // The dialog focuses its first field only once; each step takes the focus to its own field.
  useEffect(() => {
    if (step.kind === "prompt") promptField.current?.focus();
    else searchField.current?.focus();
  }, [step.kind]);

  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(
      () => {
        load.current(search).then(
          (value) => {
            if (!alive) return;
            const issues = parseIssues(value);
            setAnswer({
              search,
              listing:
                issues === null
                  ? { kind: "failed", message: t("error.unknown") }
                  : { kind: "loaded", issues },
            });
          },
          (error: unknown) => {
            if (alive)
              setAnswer({ search, listing: { kind: "failed", message: errorText(error) } });
          },
        );
      },
      search === "" ? 0 : ISSUE_SEARCH_DELAY_MS,
    );
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [search, t]);

  const agent = props.agents.find((profile) => profile.id === agentId);
  const choose = (issue: GithubIssue) => {
    setStep({ kind: "prompt", issue, prompt: issuePrompt(issue, props.repo, t) });
  };

  return (
    <Dialog labelledBy={`${id}-title`} className="issue-dialog" onClose={props.onClose}>
      <div className="dialog-header">
        <h2 id={`${id}-title`}>
          {t("github.issueTitle")}
          <span className="marker-dialog-session">{props.repo}</span>
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={props.onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {step.kind === "pick" ? (
        <>
          <p className="muted issue-help">
            {t("github.issueHelp", { folder: folderName(props.folder) })}
          </p>
          <input
            ref={searchField}
            className="text-input issue-search"
            type="search"
            placeholder={t("github.issueSearch")}
            aria-label={t("github.issueSearch")}
            value={search}
            spellCheck={false}
            data-autofocus
            onChange={(event) => {
              setSearch(event.currentTarget.value);
            }}
          />
          <IssueList listing={listing} onChoose={choose} />
        </>
      ) : (
        <>
          <div className="issue-chosen">
            <span className="issue-number">#{step.issue.number}</span>
            <span className="issue-chosen-title">{step.issue.title}</span>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                props.onOpenLink(step.issue.url);
              }}
            >
              {t("github.openOnGithub")}
            </button>
          </div>
          <fieldset className="settings-group issue-agents">
            <legend>{t("github.agent")}</legend>
            {props.agents.length === 0 ? (
              <p className="muted">{t("github.noAgent")}</p>
            ) : (
              <ul className="issue-agent-list">
                {props.agents.map((profile) => (
                  <li key={profile.id}>
                    <label className="check issue-agent">
                      <input
                        type="radio"
                        name={`${id}-agent`}
                        checked={profile.id === agentId}
                        onChange={() => {
                          setAgentId(profile.id);
                        }}
                      />
                      <Badge look={props.badgeFor(profile.id)} />
                      <span>{profile.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
          <label className="issue-field">
            <span>{t("github.prompt")}</span>
            <textarea
              ref={promptField}
              className="text-input issue-prompt"
              rows={12}
              value={step.prompt}
              spellCheck={false}
              onChange={(event) => {
                const prompt = event.currentTarget.value;
                setStep((current) =>
                  current.kind === "prompt" ? { ...current, prompt } : current,
                );
              }}
            />
          </label>
          <p className="muted issue-note">{t("github.promptNote")}</p>
          <div className="dialog-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setStep({ kind: "pick" });
              }}
            >
              {t("github.back")}
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={agent === undefined || step.prompt.trim() === ""}
              onClick={() => {
                if (agent !== undefined) props.onStart(agent, step.issue, step.prompt);
              }}
            >
              {t("github.startSession")}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function IssueList({
  listing,
  onChoose,
}: {
  listing: Listing;
  onChoose: (issue: GithubIssue) => void;
}) {
  const t = useT();
  switch (listing.kind) {
    case "loading":
      return <p className="muted issue-status">{t("github.issuesLoading")}</p>;
    case "failed":
      return (
        <p className="issue-problem" role="alert">
          {t("github.issuesFailed", { error: listing.message })}
        </p>
      );
    case "loaded":
      return listing.issues.length === 0 ? (
        <p className="muted issue-status">{t("github.issuesNone")}</p>
      ) : (
        <ul className="issue-list">
          {listing.issues.map((issue) => (
            <li key={issue.number}>
              <button
                type="button"
                className="issue-entry"
                onClick={() => {
                  onChoose(issue);
                }}
              >
                <span className="issue-number">#{issue.number}</span>
                <span className="issue-entry-title">{issue.title}</span>
                {issue.labels.length > 0 && (
                  <span className="issue-labels">
                    {issue.labels.map((label) => (
                      <span key={label} className="issue-label">
                        {label}
                      </span>
                    ))}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      );
  }
}
