// Settings > Updates > Open-source licenses: the licenses and copyright notices of everything
// Hangar ships (THIRD_PARTY_NOTICES.md, built into the backend). Plain text in one scrolling box,
// as the file reads; the search field keeps only the parts that hold every word typed. A portal to
// the page, so the settings dialog underneath keeps its own focus trap.

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { api, errorText } from "./api";
import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import { filterSections, noticeSections, type NoticeSection } from "./licenses";

type Loaded =
  | { kind: "loading" }
  | { kind: "ready"; sections: readonly NoticeSection[] }
  /** `message` is `null` when the backend answered without text. */
  | { kind: "error"; message: string | null };

export function LicensesDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [query, setQuery] = useState("");

  useEffect(() => {
    let alive = true;
    api
      .thirdPartyNotices()
      .then((text) => {
        if (!alive) return;
        setLoaded(
          typeof text === "string" && text !== ""
            ? { kind: "ready", sections: noticeSections(text) }
            : { kind: "error", message: null },
        );
      })
      .catch((error: unknown) => {
        if (alive) setLoaded({ kind: "error", message: errorText(error) });
      });
    return () => {
      alive = false;
    };
  }, []);

  const shown = useMemo(
    () => (loaded.kind === "ready" ? filterSections(loaded.sections, query) : []),
    [loaded, query],
  );
  const searching = query.trim() !== "";

  return createPortal(
    <Dialog labelledBy="licenses-title" className="licenses" onClose={onClose}>
      <div className="dialog-header">
        <h2 id="licenses-title">{t("settings.licenses")}</h2>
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
      <p className="licenses-intro muted">{t("licenses.intro")}</p>
      <div className="licenses-search">
        <input
          className="text-input"
          type="search"
          placeholder={t("licenses.search")}
          aria-label={t("licenses.search")}
          aria-controls="licenses-text"
          value={query}
          spellCheck={false}
          data-autofocus
          onChange={(event) => {
            setQuery(event.currentTarget.value);
          }}
        />
        <span className="licenses-count muted" role="status">
          {searching && loaded.kind === "ready"
            ? shown.length === 0
              ? t("licenses.none")
              : t("licenses.results", { count: shown.length })
            : ""}
        </span>
      </div>
      {loaded.kind === "loading" && <p className="muted">{t("licenses.loading")}</p>}
      {loaded.kind === "error" && (
        <p className="error-text" role="alert">
          {t("licenses.error", { reason: loaded.message ?? t("licenses.empty") })}
        </p>
      )}
      {loaded.kind === "ready" && (
        <pre
          id="licenses-text"
          className="licenses-text"
          tabIndex={0}
          aria-label={t("settings.licenses")}
        >
          {shown.map((section) => section.text).join("\n\n")}
        </pre>
      )}
    </Dialog>,
    document.body,
  );
}
