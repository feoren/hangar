// The work states in the sidebar's "Recently opened" group (workStates.ts, ADR 0046): one row per
// remembered group of sessions, above the single sessions. One click opens it again as it was.

import { useId, useState } from "react";

import { Badge } from "./Badge";
import { Dialog } from "./Dialog";
import { folderName } from "./folders";
import { shortAge } from "./format";
import { useT } from "./i18n";
import { CloseIcon, EditIcon, LinkIcon } from "./icons";
import type { BadgeLook } from "./programPrefs";
import { MAX_NAME_CHARS, workStateName, type WorkState } from "./workStates";

/** Programs shown as icons on a row; more are only counted by the sessions' number. */
const SHOWN_PROGRAMS = 4;

/** The distinct programs of an entry, in tab order. */
export function stateProgramIds(state: WorkState): string[] {
  const ids: string[] = [];
  for (const session of state.sessions) {
    if (!ids.includes(session.profileId)) ids.push(session.profileId);
  }
  return ids;
}

/**
 * One row per entry, two lines: the name (the person's, else its folders) with the link mark if
 * its sessions were linked, below it the number of sessions and how long ago. Left, the program
 * icons: one program as its badge, several as a small mosaic. The tooltip lists the sessions. The
 * whole row opens it; the pencil renames and the × removes, both shown on hover and focus.
 */
export function WorkStateList({
  entries,
  badgeFor,
  programName,
  language,
  now,
  onOpen,
  onRename,
  onRemove,
}: {
  entries: readonly WorkState[];
  badgeFor: (profileId: string) => BadgeLook;
  programName: (profileId: string) => string;
  language: string;
  now: number;
  onOpen: (state: WorkState) => void;
  onRename: (state: WorkState) => void;
  onRemove: (state: WorkState) => void;
}) {
  const t = useT();
  if (entries.length === 0) return null;
  return (
    <ul className="profile-list recent-list work-state-list">
      {entries.map((state) => {
        const name = workStateName(state);
        const programs = stateProgramIds(state);
        const age = shortAge(state.savedAt, now, language);
        const tooltip = [
          name,
          ...state.sessions.map(
            (session) =>
              `${programName(session.profileId)}: ${session.title} (${folderName(session.cwd)})`,
          ),
        ].join("\n");
        return (
          <li key={state.id} className="profile-row recent-row work-state-row">
            <button
              type="button"
              className="profile recent-open"
              title={tooltip}
              aria-label={t("workState.open", { name })}
              onClick={() => {
                onOpen(state);
              }}
            >
              {programs.length === 1 ? (
                <Badge look={badgeFor(programs[0] ?? "")} />
              ) : (
                <span className="work-state-mosaic" aria-hidden="true">
                  {programs.slice(0, SHOWN_PROGRAMS).map((id) => (
                    <Badge key={id} look={badgeFor(id)} />
                  ))}
                </span>
              )}
              <span className="recent-text">
                <span className="recent-head">
                  <span className="recent-folder">{name}</span>
                  {state.link === true && (
                    <span
                      className="work-state-link"
                      role="img"
                      aria-label={t("workState.linked")}
                      title={t("workState.linked")}
                    >
                      <LinkIcon size={12} />
                    </span>
                  )}
                </span>
                <span className="recent-detail">
                  <span className="recent-name">
                    {t("workState.count", { count: state.sessions.length })}
                  </span>
                  <span className="recent-age">
                    <span aria-hidden="true"> · </span>
                    {age}
                  </span>
                </span>
              </span>
            </button>
            <button
              type="button"
              className="icon-button recent-remove work-state-rename"
              aria-label={t("workState.rename", { name })}
              title={t("workState.rename", { name })}
              onClick={() => {
                onRename(state);
              }}
            >
              <EditIcon size={12} />
            </button>
            <button
              type="button"
              className="icon-button recent-remove"
              aria-label={t("workState.remove", { name })}
              title={t("workState.remove", { name })}
              onClick={() => {
                onRemove(state);
              }}
            >
              <CloseIcon size={12} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Rename an entry; an empty name gives it the names of its folders back. */
export function RenameWorkStateDialog({
  state,
  onRename,
  onClose,
}: {
  state: WorkState;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const [name, setName] = useState(workStateName(state));
  return (
    <Dialog labelledBy={`${id}-title`} className="template-dialog small" onClose={onClose}>
      <h2 id={`${id}-title`}>{t("workState.renameTitle")}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          // The shown name comes from the folders until one is typed; confirming it unchanged must
          // not fix it, or it stays when the folders change.
          const derived = state.name === undefined && name === workStateName(state);
          onRename(derived ? "" : name);
        }}
      >
        <label className="template-name">
          <span>{t("workState.name")}</span>
          <input
            className="text-input"
            type="text"
            value={name}
            maxLength={MAX_NAME_CHARS}
            spellCheck={false}
            autoComplete="off"
            data-autofocus
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
            onFocus={(event) => {
              event.currentTarget.select();
            }}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="primary-button">
            {t("templates.renameButton")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
