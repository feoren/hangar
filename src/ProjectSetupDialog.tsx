import { useEffect, useState } from "react";

import { api, errorText } from "./api";
import { Dialog } from "./Dialog";
import { useT, type MessageKey } from "./i18n";
import { CloseIcon } from "./icons";
import {
  choicesFor,
  choosable,
  initialChoice,
  parseOutcomes,
  parsePlan,
  type BlockedReason,
  type PlannedFile,
  type SetupPlan,
  type WriteOutcome,
} from "./projectSetup";

interface Props {
  /** A folder the backend knows: a session's working folder or its repository. */
  folder: string;
  onClose: () => void;
  /** Files were written: the caller asks for the folder's status again. */
  onWritten: () => void;
  /** Opens the review of the project's HANGAR.md, whose text the agents do not get yet. */
  onReview: () => void;
}

const ACTION_LABELS: Record<PlannedFile["action"], MessageKey> = {
  create: "setup.create",
  append: "setup.append",
  unchanged: "setup.unchanged",
  blocked: "setup.blocked",
};

const BLOCKED_HINTS: Record<BlockedReason, MessageKey> = {
  folder: "setup.blocked.folder",
  link: "setup.blocked.link",
  noFolder: "setup.blocked.noFolder",
  tooLarge: "setup.blocked.tooLarge",
  notText: "setup.blocked.notText",
  unreadable: "setup.blocked.unreadable",
};

/**
 * "Set up project" (ADR 0033): every file the setup would create or add to, with its preview,
 * before anything is written. New files start chosen, additions to existing files only when
 * ticked; unchanged and blocked files are listed but cannot be chosen. The backend plans again
 * and writes only previews it still has.
 */
export function ProjectSetupDialog({ folder, onClose, onWritten, onReview }: Props) {
  const t = useT();
  const [plan, setPlan] = useState<SetupPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<WriteOutcome[] | null>(null);

  useEffect(() => {
    let live = true;
    api
      .projectSetupPlan(folder)
      .then((value) => {
        if (!live) return;
        const parsed = parsePlan(value);
        if (parsed === null) {
          setError(t("setup.loadFailed", { error: t("error.unknown") }));
          return;
        }
        setPlan(parsed);
        setChosen(initialChoice(parsed));
        setShown(parsed.files.find(choosable)?.path ?? null);
      })
      .catch((e: unknown) => {
        if (live) setError(t("setup.loadFailed", { error: errorText(e) }));
      });
    return () => {
      live = false;
    };
  }, [folder, t]);

  const toggle = (path: string) => {
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const write = async () => {
    if (plan === null) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = parseOutcomes(await api.projectSetupApply(folder, choicesFor(plan, chosen)));
      if (parsed === null) setError(t("setup.loadFailed", { error: t("error.unknown") }));
      else setOutcomes(parsed);
      onWritten();
    } catch (e: unknown) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const editTemplate = () => {
    api.openProjectSetupTemplate().catch((e: unknown) => {
      setError(errorText(e));
    });
  };

  const selectable = plan?.files.filter(choosable) ?? [];
  const chosenCount = selectable.filter((file) => chosen.has(file.path)).length;
  const written = outcomes?.filter((outcome) => outcome.result !== "failed").length ?? 0;

  return (
    <Dialog labelledBy="setup-title" className="project-setup" onClose={onClose}>
      <div className="dialog-header">
        <h2 id="setup-title">{t("setup.title")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {plan === null && error === null && (
        <p className="muted" role="status">
          {t("setup.loading")}
        </p>
      )}
      {plan !== null && (
        <>
          <p>{t("setup.intro", { project: plan.project })}</p>
          <p className="muted">{t("setup.deliveryHint")}</p>
          {plan.template.problem !== null && (
            <p className="error-text">
              {t("setup.templateProblem", { problem: plan.template.problem })}
            </p>
          )}
          <ul className="setup-facts">
            <li>
              {plan.checks.length === 0
                ? t("setup.noChecks")
                : t("setup.checks", {
                    commands: plan.checks.map((check) => check.command).join(", "),
                  })}
            </li>
            {plan.roles.length > 0 && <li>{t("setup.roles", { roles: plan.roles.join(", ") })}</li>}
            {plan.found.length > 0 && <li>{t("setup.found", { files: plan.found.join(", ") })}</li>}
            {plan.instructions !== null && !plan.instructions.allowed && (
              <li>
                {t("setup.review.pending")}{" "}
                <button type="button" className="link-button" onClick={onReview}>
                  {t("setup.review.offerAction")}
                </button>
              </li>
            )}
          </ul>
          <ul className="setup-files">
            {plan.files.map((file) => {
              const canChoose = choosable(file) && outcomes === null;
              const hint =
                file.action === "blocked"
                  ? t(BLOCKED_HINTS[file.reason])
                  : file.action === "append"
                    ? t("setup.appendHint")
                    : null;
              const id = `setup-file-${file.path.replace(/[^A-Za-z0-9]/g, "-")}`;
              return (
                <li key={file.path} className="setup-file" data-action={file.action}>
                  <div className="setup-file-line">
                    <input
                      id={id}
                      type="checkbox"
                      checked={choosable(file) && chosen.has(file.path)}
                      disabled={!canChoose || busy}
                      onChange={() => {
                        toggle(file.path);
                      }}
                    />
                    <label htmlFor={id} className="setup-file-path selectable">
                      {file.path}
                    </label>
                    <span className="setup-file-action">{t(ACTION_LABELS[file.action])}</span>
                    {file.preview !== "" && (
                      <button
                        type="button"
                        className="link-button"
                        aria-expanded={shown === file.path}
                        onClick={() => {
                          setShown((current) => (current === file.path ? null : file.path));
                        }}
                      >
                        {t("setup.preview")}
                      </button>
                    )}
                  </div>
                  {hint !== null && <div className="setup-file-hint">{hint}</div>}
                  {shown === file.path && file.preview !== "" && (
                    <pre className="setup-preview selectable">{file.preview}</pre>
                  )}
                </li>
              );
            })}
          </ul>
          {selectable.length === 0 && outcomes === null && <p>{t("setup.nothing")}</p>}
        </>
      )}
      {outcomes !== null && (
        <div role="status">
          <p>{t("setup.done", { count: written })}</p>
          {outcomes.map((outcome) =>
            outcome.result === "failed" ? (
              <p key={outcome.path} className="error-text">
                {t("setup.failed", { file: outcome.path, reason: outcome.reason })}
              </p>
            ) : null,
          )}
        </div>
      )}
      {error !== null && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="link-button setup-template" onClick={editTemplate}>
          {t("setup.editTemplate")}
        </button>
        <button type="button" className="secondary-button" onClick={onClose}>
          {outcomes === null ? t("common.cancel") : t("common.close")}
        </button>
        {outcomes === null && plan !== null && selectable.length > 0 && (
          <button
            type="button"
            className="primary-button"
            data-autofocus
            disabled={busy || chosenCount === 0}
            aria-busy={busy}
            onClick={() => void write()}
          >
            {busy ? t("setup.writing") : t("setup.write")}
          </button>
        )}
      </div>
    </Dialog>
  );
}
