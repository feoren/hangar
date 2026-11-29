import { useEffect, useId, useRef, useState } from "react";

import { errorText } from "./api";
import { Dialog } from "./Dialog";
import {
  canCreatePr,
  parsePrCreated,
  parsePrDraft,
  suggestedPr,
  type PrCreated,
  type PrDraft,
} from "./github";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import { shortBranch } from "./worktree";

/** Where the dialog stands; one explicit state instead of loose flags. */
type Phase =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "editing"; draft: PrDraft; problem: string | null }
  | { kind: "creating"; draft: PrDraft }
  | { kind: "created"; created: PrCreated }
  /** The branch has an open pull request already: a link instead of a second proposal. */
  | { kind: "exists"; created: PrCreated };

interface Props {
  /** Title of the session whose branch is proposed. */
  sessionTitle: string;
  /** `github_pr_draft` for the session's worktree; answers `parsePrDraft` checks. */
  loadDraft: () => Promise<unknown>;
  /** `github_create_pr`: pushes the branch, then creates the pull request. Only on the click. */
  create: (title: string, body: string) => Promise<unknown>;
  onOpenLink: (url: string) => void;
  onCopyLink: (url: string) => void;
  onClose: () => void;
}

/**
 * "Create pull request": a suggested title and text from the issue the session was started from,
 * otherwise from its commits, both editable. Nothing leaves the machine until the button that
 * says it pushes is clicked; then the link to the new pull request shows.
 */
export function PullRequestDialog(props: Props) {
  const t = useT();
  const id = useId();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const loadDraft = useRef(props.loadDraft);
  useEffect(() => {
    loadDraft.current = props.loadDraft;
  });

  useEffect(() => {
    let alive = true;
    loadDraft.current().then(
      (value) => {
        if (!alive) return;
        const draft = parsePrDraft(value);
        if (draft === null) {
          setPhase({ kind: "failed", message: t("error.unknown") });
          return;
        }
        if (draft.existing !== null) {
          setPhase({ kind: "exists", created: draft.existing });
          return;
        }
        const suggested = suggestedPr(draft);
        setTitle(suggested.title);
        setBody(suggested.body);
        setPhase({ kind: "editing", draft, problem: null });
      },
      (error: unknown) => {
        if (alive) setPhase({ kind: "failed", message: errorText(error) });
      },
    );
    return () => {
      alive = false;
    };
  }, [t]);

  const submit = (draft: PrDraft) => {
    if (!canCreatePr(title)) return;
    setPhase({ kind: "creating", draft });
    props.create(title.trim(), body).then(
      (value) => {
        const created = parsePrCreated(value);
        setPhase(
          created === null
            ? { kind: "editing", draft, problem: t("error.unknown") }
            : { kind: "created", created },
        );
      },
      (error: unknown) => {
        setPhase({ kind: "editing", draft, problem: errorText(error) });
      },
    );
  };

  return (
    <Dialog labelledBy={`${id}-title`} className="pr-dialog" onClose={props.onClose}>
      <div className="dialog-header">
        <h2 id={`${id}-title`}>
          {t("github.prTitle")}
          <span className="marker-dialog-session">{props.sessionTitle}</span>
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
      {phase.kind === "loading" && <p className="muted">{t("github.prLoading")}</p>}
      {phase.kind === "failed" && (
        <>
          <p className="issue-problem" role="alert">
            {t("github.prFailed", { error: phase.message })}
          </p>
          <div className="dialog-actions">
            <button type="button" className="secondary-button" onClick={props.onClose}>
              {t("common.close")}
            </button>
          </div>
        </>
      )}
      {(phase.kind === "editing" || phase.kind === "creating") && (
        <>
          <p className="muted pr-route">
            {t("github.prRoute", {
              branch: shortBranch(phase.draft.branch),
              base: phase.draft.base,
              repo: phase.draft.repo,
              count: phase.draft.ahead,
            })}
          </p>
          <label className="issue-field">
            <span>{t("github.prTitleField")}</span>
            <input
              className="text-input"
              value={title}
              maxLength={256}
              spellCheck={false}
              data-autofocus
              disabled={phase.kind === "creating"}
              onChange={(event) => {
                setTitle(event.currentTarget.value);
              }}
            />
          </label>
          <label className="issue-field">
            <span>{t("github.prBody")}</span>
            <textarea
              className="text-input issue-prompt"
              rows={10}
              value={body}
              spellCheck={false}
              disabled={phase.kind === "creating"}
              onChange={(event) => {
                setBody(event.currentTarget.value);
              }}
            />
          </label>
          <p className="muted issue-note">{t("github.prPushNote")}</p>
          {phase.kind === "editing" && phase.problem !== null && (
            <p className="issue-problem" role="alert">
              {phase.problem}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="secondary-button" onClick={props.onClose}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={phase.kind === "creating" || !canCreatePr(title)}
              onClick={() => {
                submit(phase.draft);
              }}
            >
              {phase.kind === "creating" ? t("github.prCreating") : t("github.prCreate")}
            </button>
          </div>
        </>
      )}
      {(phase.kind === "created" || phase.kind === "exists") && (
        <>
          <p className="pr-created" role="status">
            {phase.kind === "created"
              ? t("github.prCreated", { number: phase.created.number })
              : t("github.prExists", { number: phase.created.number })}
          </p>
          <p className="pr-link">{phase.created.url}</p>
          <div className="dialog-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                props.onCopyLink(phase.created.url);
              }}
            >
              {t("github.copyLink")}
            </button>
            <button
              type="button"
              className="primary-button"
              data-autofocus
              onClick={() => {
                props.onOpenLink(phase.created.url);
              }}
            >
              {t("github.openOnGithub")}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
