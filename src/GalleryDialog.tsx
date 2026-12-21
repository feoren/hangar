import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "./api";
import { Dialog } from "./Dialog";
import {
  GALLERY_KINDS,
  GALLERY_TAGS,
  MAX_REPORT,
  commandLine,
  kindLabel,
  parseDetail,
  parseInstalled,
  parseInstalledOne,
  parsePage,
  parseProblem,
  problemText,
  reviewLines,
  reviewWarnings,
  shortDigest,
  takenState,
  type GalleryDetail,
  type GalleryInstalled,
  type GalleryKind,
  type GalleryPage,
  type GalleryQuery,
  type GallerySummary,
} from "./gallery";
import { GalleryMine } from "./GalleryMine";
import { GalleryShare } from "./GalleryShare";
import { announceTaken, type GalleryView } from "./galleryStore";
import { useT, type MessageKey, type Translate } from "./i18n";
import { ChevronLeftIcon, CloseIcon, SearchIcon } from "./icons";

interface Props {
  view: GalleryView;
  /** A kind to start the list with. */
  kind: GalleryKind | null;
  onClose: () => void;
  /** Leaves the gallery for the sign-in (Settings, Account). */
  onSignIn: () => void;
}

type Screen =
  { name: "browse" } | { name: "entry"; id: string } | { name: "mine" } | { name: "share" };

const KIND_FILTER_KEYS: Readonly<Record<GalleryKind, MessageKey>> = {
  profile: "gallery.kindProfile",
  subagent: "gallery.kindSubagent",
  skill: "gallery.kindSkill",
};

/** A pause after the last keystroke before the list is asked again. */
const SEARCH_DELAY_MS = 250;

/** What a failed call says, in the window's words. */
function failure(error: unknown, t: Translate): string {
  return problemText(parseProblem(error), t);
}

function Row({
  entry,
  installed,
  onOpen,
}: {
  entry: GallerySummary;
  installed: readonly GalleryInstalled[];
  onOpen: () => void;
}) {
  const t = useT();
  const state = takenState(installed, entry);
  return (
    <li>
      <button type="button" className="gallery-row" onClick={onOpen}>
        <span className="gallery-row-head">
          <span className="gallery-row-name">{entry.name}</span>
          <span className="gallery-row-kind">{kindLabel(entry.kind, t)}</span>
          {state.kind === "same" && <span className="gallery-mark">{t("gallery.taken")}</span>}
          {state.kind === "older" && (
            <span className="gallery-mark gallery-mark-new">{t("gallery.updateAvailable")}</span>
          )}
        </span>
        {entry.summary !== "" && <span className="gallery-row-summary">{entry.summary}</span>}
        <span className="gallery-row-meta">
          {t("gallery.meta", {
            author: entry.authorName === "" ? "?" : entry.authorName,
            version: entry.version,
            count: entry.downloads,
          })}
        </span>
      </button>
    </li>
  );
}

function Browse({
  initialKind,
  installed,
  onOpen,
}: {
  initialKind: GalleryKind | null;
  installed: readonly GalleryInstalled[];
  onOpen: (id: string) => void;
}) {
  const t = useT();
  const [kind, setKind] = useState<GalleryKind | null>(initialKind);
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("");
  const [newest, setNewest] = useState(false);
  const [result, setResult] = useState<{
    key: string;
    entries: GallerySummary[];
    next: number | null;
    error: string | null;
  } | null>(null);
  const [moreError, setMoreError] = useState("");
  const asked = useRef(0);
  const key = JSON.stringify([kind, search, tag, newest]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(text);
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [text]);

  const fetchPage = useCallback(
    (page: number, done: (page: GalleryPage | null, error: string | null) => void) => {
      asked.current += 1;
      const mine = asked.current;
      const query: GalleryQuery = { kind, q: search, tag, newest, page };
      api
        .galleryList(query)
        .then((value) => {
          if (mine !== asked.current) return;
          const parsed = parsePage(value);
          done(parsed, parsed === null ? t("gallery.err.badResponse") : null);
        })
        .catch((error: unknown) => {
          if (mine !== asked.current) return;
          done(null, failure(error, t));
        });
    },
    [kind, search, tag, newest, t],
  );

  useEffect(() => {
    fetchPage(1, (parsed, error) => {
      setMoreError("");
      setResult({ key, entries: parsed?.entries ?? [], next: parsed?.nextPage ?? null, error });
    });
  }, [fetchPage, key]);

  const current = result?.key === key ? result : null;
  const entries = current?.entries ?? [];
  const next = current?.next ?? null;
  const state = current === null ? "loading" : current.error === null ? "ready" : "failed";
  const message = current?.error ?? "";
  const more = (page: number) => {
    fetchPage(page, (parsed, error) => {
      if (parsed === null) {
        setMoreError(error ?? "");
        return;
      }
      setResult((previous) =>
        previous === null
          ? previous
          : {
              ...previous,
              entries: [...previous.entries, ...parsed.entries],
              next: parsed.nextPage,
            },
      );
    });
  };

  return (
    <>
      <div className="gallery-tools">
        <label className="gallery-search">
          <SearchIcon />
          <input
            className="gallery-search-input"
            type="search"
            value={text}
            placeholder={t("gallery.searchPlaceholder")}
            aria-label={t("gallery.search")}
            spellCheck={false}
            onChange={(event) => {
              setText(event.currentTarget.value);
            }}
          />
        </label>
        <span className="segmented" role="radiogroup" aria-label={t("gallery.kindLabel")}>
          {[null, ...GALLERY_KINDS].map((value) => (
            <label key={value ?? "all"} className="segment">
              <input
                type="radio"
                name="gallery-kind"
                checked={kind === value}
                onChange={() => {
                  setKind(value);
                }}
              />
              <span>{value === null ? t("gallery.kindAll") : t(KIND_FILTER_KEYS[value])}</span>
            </label>
          ))}
        </span>
        <span className="gallery-selects">
          <select
            className="select gallery-select"
            value={tag}
            aria-label={t("gallery.tagLabel")}
            onChange={(event) => {
              setTag(event.currentTarget.value);
            }}
          >
            <option value="">{t("gallery.tagAll")}</option>
            {GALLERY_TAGS.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <select
            className="select gallery-select"
            value={newest ? "new" : "popular"}
            aria-label={t("gallery.sortLabel")}
            onChange={(event) => {
              setNewest(event.currentTarget.value === "new");
            }}
          >
            <option value="popular">{t("gallery.sortPopular")}</option>
            <option value="new">{t("gallery.sortNew")}</option>
          </select>
        </span>
      </div>
      <div className="gallery-body">
        {state === "loading" && entries.length === 0 && (
          <p className="muted gallery-status">{t("gallery.loading")}</p>
        )}
        {state === "failed" && <p className="gallery-status gallery-problem">{message}</p>}
        {moreError !== "" && <p className="gallery-problem">{moreError}</p>}
        {state === "ready" && entries.length === 0 && (
          <p className="muted gallery-status">{t("gallery.empty")}</p>
        )}
        {entries.length > 0 && (
          <ul className="gallery-list">
            {entries.map((entry) => (
              <Row
                key={entry.id}
                entry={entry}
                installed={installed}
                onOpen={() => {
                  onOpen(entry.id);
                }}
              />
            ))}
          </ul>
        )}
        {next !== null && state === "ready" && (
          <button
            type="button"
            className="secondary-button gallery-more"
            onClick={() => {
              more(next);
            }}
          >
            {t("gallery.more")}
          </button>
        )}
      </div>
    </>
  );
}

function Review({ detail }: { detail: GalleryDetail }) {
  const t = useT();
  const warnings = reviewWarnings(detail.review, t);
  return (
    <section className="gallery-review" aria-label={t("gallery.reviewTitle")}>
      {detail.review.kind === "profile" && (
        <p className="gallery-command">
          <span className="muted">{t("gallery.review.profileStarts")}</span>
          <code>{commandLine(detail.review.command, detail.review.args)}</code>
        </p>
      )}
      {reviewLines(detail.review, t).map((line) => (
        <p key={line} className="gallery-review-line">
          {line}
        </p>
      ))}
      {warnings.map((line) => (
        <p key={line} className="gallery-warning" role="alert">
          {line}
        </p>
      ))}
      <p className="gallery-review-line muted">{t("gallery.review.nothingStarts")}</p>
    </section>
  );
}

function Report({ id }: { id: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  if (state === "sent") return <p className="muted gallery-status">{t("gallery.reportSent")}</p>;
  if (!open) {
    return (
      <button
        type="button"
        className="link-button"
        onClick={() => {
          setOpen(true);
        }}
      >
        {t("gallery.report")}
      </button>
    );
  }
  return (
    <div className="gallery-report">
      <textarea
        className="text-input gallery-textarea"
        rows={3}
        maxLength={MAX_REPORT}
        value={reason}
        placeholder={t("gallery.reportReason")}
        aria-label={t("gallery.reportReason")}
        onChange={(event) => {
          setReason(event.currentTarget.value);
        }}
      />
      {error !== "" && <p className="gallery-problem">{error}</p>}
      <div className="gallery-inline-actions">
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            setOpen(false);
          }}
        >
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={state === "sending" || reason.trim() === ""}
          onClick={() => {
            setState("sending");
            setError("");
            api
              .galleryReport(id, reason)
              .then(() => {
                setState("sent");
              })
              .catch((failed: unknown) => {
                setState("idle");
                setError(failure(failed, t));
              });
          }}
        >
          {t("gallery.reportSend")}
        </button>
      </div>
    </div>
  );
}

function Entry({
  id,
  installed,
  onBack,
  onTaken,
}: {
  id: string;
  installed: readonly GalleryInstalled[];
  onBack: () => void;
  onTaken: (entry: GalleryInstalled) => void;
}) {
  const t = useT();
  const [detail, setDetail] = useState<GalleryDetail | null>(null);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [state, setState] = useState<"idle" | "taking" | "done">("idle");
  const [takenAs, setTakenAs] = useState("");

  useEffect(() => {
    let alive = true;
    api
      .galleryEntry(id)
      .then((value) => {
        if (!alive) return;
        const parsed = parseDetail(value);
        if (parsed === null) setError(t("gallery.err.badResponse"));
        else setDetail(parsed);
      })
      .catch((failed: unknown) => {
        if (alive) setError(failure(failed, t));
      });
    return () => {
      alive = false;
    };
  }, [id, t]);

  const taken = detail === null ? null : takenState(installed, detail);
  const risky = detail?.review.risky === true;

  const take = () => {
    if (detail === null) return;
    setState("taking");
    setError("");
    api
      .galleryTake(detail.id, detail.sha256, confirmed)
      .then((value) => {
        const entry = parseInstalledOne(value);
        if (entry !== null) {
          setTakenAs(entry.name);
          onTaken(entry);
          announceTaken(entry);
        }
        setState("done");
      })
      .catch((failed: unknown) => {
        setState("idle");
        setError(failure(failed, t));
      });
  };

  return (
    <div className="gallery-detail">
      <button type="button" className="link-button gallery-back" onClick={onBack}>
        <ChevronLeftIcon />
        {t("gallery.back")}
      </button>
      {detail === null && error === "" && (
        <p className="muted gallery-status">{t("gallery.loading")}</p>
      )}
      {detail === null && error !== "" && <p className="gallery-problem">{error}</p>}
      {detail !== null && (
        <>
          <h3 className="gallery-title">{detail.name}</h3>
          <p className="muted gallery-facts">
            {kindLabel(detail.kind, t)}
            {" \u00b7 "}
            {t("gallery.meta", {
              author: detail.authorName === "" ? "?" : detail.authorName,
              version: detail.version,
              count: detail.downloads,
            })}
            {" \u00b7 "}
            {t("gallery.license")}
          </p>
          {detail.tags.length > 0 && (
            <p className="gallery-tags">
              {detail.tags.map((name) => (
                <span key={name} className="gallery-tag">
                  {name}
                </span>
              ))}
            </p>
          )}
          {detail.summary !== "" && <p>{detail.summary}</p>}
          {detail.description !== "" && <p className="gallery-description">{detail.description}</p>}
          <Review detail={detail} />
          <h4 className="settings-subhead">{t("gallery.contentTitle")}</h4>
          <pre className="gallery-content" tabIndex={0}>
            {detail.content}
          </pre>
          <p className="muted gallery-digest">
            {t("gallery.digest", { digest: shortDigest(detail.sha256) })}
          </p>
          {taken?.kind === "same" && (
            <p className="muted">{t("gallery.alreadyTaken", { version: taken.version })}</p>
          )}
          {taken?.kind === "older" && (
            <p className="muted">
              {t("gallery.newerVersion", { have: taken.have, version: detail.version })}
            </p>
          )}
          {risky && (
            <label className="check gallery-confirm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => {
                  setConfirmed(event.currentTarget.checked);
                }}
              />
              <span>{t("gallery.confirmRisky")}</span>
            </label>
          )}
          {error !== "" && (
            <p className="gallery-problem" role="alert">
              {error}
            </p>
          )}
          {state === "done" && (
            <p className="gallery-done" role="status">
              {t("gallery.takenAs", { name: takenAs })}
            </p>
          )}
          <div className="gallery-actions">
            <Report id={detail.id} />
            <button
              type="button"
              className="primary-button"
              data-autofocus
              disabled={state !== "idle" || (risky && !confirmed)}
              onClick={take}
            >
              {state === "taking" ? t("gallery.taking") : t("gallery.take")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The community gallery (ADR 0049): entries other people shared, to read and take, and the
 * person's own. Browsing needs no account. Taking shows the whole content first and only ever
 * creates a new file; nothing is started.
 */
export function GalleryDialog({ view, kind, onClose, onSignIn }: Props) {
  const t = useT();
  const [screen, setScreen] = useState<Screen>(
    view === "mine" ? { name: "mine" } : { name: "browse" },
  );
  const [installed, setInstalled] = useState<GalleryInstalled[]>([]);
  // Shown as long as the window is open: the record is also why programs lack version and icon.
  const [recordError, setRecordError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    api
      .galleryInstalled()
      .then((value) => {
        const parsed = parseInstalled(value);
        if (alive && parsed !== null) setInstalled(parsed);
      })
      .catch((error: unknown) => {
        if (alive) setRecordError(error);
      });
    return () => {
      alive = false;
    };
  }, []);

  const onTaken = useCallback((entry: GalleryInstalled) => {
    setInstalled((current) => [...current.filter((item) => item.id !== entry.id), entry]);
  }, []);

  const tab = screen.name === "entry" ? "browse" : screen.name === "share" ? "mine" : screen.name;

  return (
    <Dialog labelledBy="gallery-title" className="gallery-dialog" onClose={onClose}>
      <div className="dialog-header">
        <h2 id="gallery-title">{t("gallery.title")}</h2>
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
      <span className="segmented gallery-tabs" role="radiogroup" aria-label={t("gallery.title")}>
        {(["browse", "mine"] as const).map((name) => (
          <label key={name} className="segment">
            <input
              type="radio"
              name="gallery-tab"
              checked={tab === name}
              onChange={() => {
                setScreen(name === "mine" ? { name: "mine" } : { name: "browse" });
              }}
            />
            <span>{name === "browse" ? t("gallery.tabBrowse") : t("gallery.tabMine")}</span>
          </label>
        ))}
      </span>
      {recordError !== null && (
        <p className="gallery-problem" role="alert">
          {problemText(parseProblem(recordError), t)}
        </p>
      )}
      {(screen.name === "browse" || screen.name === "entry") && (
        <div hidden={screen.name !== "browse"}>
          <Browse
            initialKind={kind}
            installed={installed}
            onOpen={(id) => {
              setScreen({ name: "entry", id });
            }}
          />
        </div>
      )}
      {screen.name === "entry" && (
        <Entry
          id={screen.id}
          installed={installed}
          onBack={() => {
            setScreen({ name: "browse" });
          }}
          onTaken={onTaken}
        />
      )}
      {screen.name === "mine" && (
        <GalleryMine
          onShare={() => {
            setScreen({ name: "share" });
          }}
          onSignIn={() => {
            onClose();
            onSignIn();
          }}
        />
      )}
      {screen.name === "share" && (
        <GalleryShare
          initialKind={kind}
          onBack={() => {
            setScreen({ name: "mine" });
          }}
        />
      )}
    </Dialog>
  );
}
