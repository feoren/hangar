import { useEffect, useState } from "react";

import { parseAccountView } from "./account";
import { api } from "./api";
import {
  GALLERY_KINDS,
  GALLERY_TAGS,
  MAX_DESCRIPTION,
  MAX_NAME,
  MAX_SUMMARY,
  commandLine,
  entryLanguage,
  hasHiddenCharacters,
  parseDraft,
  parseMine,
  parseProblem,
  parseSubmitted,
  problemText,
  reviewWarnings,
  shareConfirmText,
  shareBlocker,
  toggleTag,
  type GalleryDraft,
  type GalleryKind,
  type GalleryMine,
} from "./gallery";
import { getCurrentLanguage, useT, type MessageKey } from "./i18n";
import { ChevronLeftIcon } from "./icons";
import { parseSkills } from "./skills";
import { parseLibrary } from "./subAgentLibrary";

interface Props {
  initialKind: GalleryKind | null;
  onBack: () => void;
}

interface Choice {
  value: string;
  label: string;
}

const KIND_KEYS: Readonly<Record<GalleryKind, MessageKey>> = {
  profile: "gallery.kindProfile",
  subagent: "gallery.kindSubagent",
  skill: "gallery.kindSkill",
};

/** The Claude Code skills folder the backend reads from; only a skill lying there is shared. */
const SKILLS_DIR = ".claude/skills";

/** The person's own items of one kind that can be shared, by the name the backend looks up. */
async function ownItems(kind: GalleryKind): Promise<Choice[]> {
  if (kind === "profile") {
    const profiles = await api.listProfiles();
    return profiles
      .filter((profile) => profile.editable === true)
      .map((profile) => ({ value: profile.id, label: profile.name }));
  }
  if (kind === "subagent") {
    const library = parseLibrary(await api.subAgentLibrary([]));
    if (library === null) return [];
    return library.defs
      .filter((def) => def.scope === "global" && !library.bundled.includes(def.name))
      .map((def) => ({ value: def.name, label: def.name }));
  }
  const skills = parseSkills(await api.skillsLibrary([]));
  if (skills === null) return [];
  return skills.skills
    .filter((skill) =>
      skill.places.some(
        (place) => place.scope === "global" && place.dir === SKILLS_DIR && place.link === null,
      ),
    )
    .map((skill) => ({ value: skill.name, label: skill.name }));
}

/**
 * Shares one of the person's own profiles, sub-agents or skills: pick it, read exactly what would
 * go out (the home folder replaced, a profile without its folder and environment values, nothing
 * that looks like a key), describe it, accept MIT-0 and send it for review. The text comes from the
 * file in the backend, which scans it again at the moment of sending.
 */
export function GalleryShare({ initialKind, onBack }: Props) {
  const t = useT();
  const [kind, setKind] = useState<GalleryKind>(initialKind ?? "subagent");
  const [loaded, setLoaded] = useState<{ kind: GalleryKind; list: Choice[] } | null>(null);
  const [chosen, setChosen] = useState("");
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<GalleryDraft | null>(null);
  const [mine, setMine] = useState<GalleryMine[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [replaces, setReplaces] = useState("");
  const [consent, setConsent] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .accountStatus()
      .then((value) => {
        if (alive) setSignedIn(parseAccountView(value)?.state.kind === "signedIn");
      })
      .catch(() => {
        if (alive) setSignedIn(false);
      });
    api
      .galleryMine()
      .then((value) => {
        const parsed = parseMine(value);
        if (alive && parsed !== null) setMine(parsed);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    ownItems(kind)
      .then((list) => {
        if (alive) setLoaded({ kind, list });
      })
      .catch(() => {
        if (alive) setLoaded({ kind, list: [] });
      });
    return () => {
      alive = false;
    };
  }, [kind]);

  // Until the list of this kind has arrived there is none; a choice that is not in it falls back to its first.
  const items = loaded?.kind === kind ? loaded.list : null;
  const pick = items?.some((item) => item.value === chosen) ? chosen : (items?.[0]?.value ?? "");

  const preview = () => {
    setBusy(true);
    setError("");
    api
      .galleryShareDraft(kind, pick)
      .then((value) => {
        const parsed = parseDraft(value);
        if (parsed === null) {
          setError(t("gallery.err.badResponse"));
          return;
        }
        setDraft(parsed);
        setName(parsed.suggestedName);
        setSummary(parsed.suggestedSummary);
        setDescription("");
        setTags([]);
        setConsent(false);
        setConfirmed(false);
        const earlier = mine.find(
          (entry) => entry.kind === kind && entry.name === parsed.suggestedName,
        );
        setReplaces(earlier?.id ?? "");
      })
      .catch((failed: unknown) => {
        setError(problemText(parseProblem(failed), t));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const typed = [name, summary, description].join("\n");
  const hidden = hasHiddenCharacters(typed);
  const warnings = draft === null ? [] : reviewWarnings(draft.review, t);
  const blocker = shareBlocker({
    name,
    summary,
    description,
    tags,
    consent,
    needsConfirm: warnings.length > 0,
    confirmed,
  });
  const ready = draft !== null && blocker === null;

  const send = () => {
    if (draft === null) return;
    setBusy(true);
    setError("");
    api
      .gallerySubmit(kind, pick, draft.sha256, {
        name: name.trim(),
        summary: summary.trim(),
        description: description.trim(),
        tags,
        language: entryLanguage(getCurrentLanguage()),
        replaces: replaces === "" ? null : replaces,
      })
      .then((value) => {
        if (parseSubmitted(value) === null) setError(t("gallery.err.badResponse"));
        else setSent(true);
      })
      .catch((failed: unknown) => {
        setError(problemText(parseProblem(failed), t));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  if (sent) {
    return (
      <div className="gallery-body">
        <p className="gallery-done" role="status">
          {t("gallery.shareSent")}
        </p>
        <div className="gallery-actions">
          <button type="button" className="primary-button" onClick={onBack}>
            {t("gallery.tabMine")}
          </button>
        </div>
      </div>
    );
  }

  if (draft === null) {
    return (
      <div className="gallery-detail">
        <button type="button" className="link-button gallery-back" onClick={onBack}>
          <ChevronLeftIcon />
          {t("gallery.back")}
        </button>
        <h3 className="gallery-title">{t("gallery.shareTitle")}</h3>
        {signedIn === false && <p className="gallery-warning">{t("gallery.signIn")}</p>}
        <span className="segmented" role="radiogroup" aria-label={t("gallery.shareWhat")}>
          {GALLERY_KINDS.map((value) => (
            <label key={value} className="segment">
              <input
                type="radio"
                name="gallery-share-kind"
                checked={kind === value}
                onChange={() => {
                  setKind(value);
                }}
              />
              <span>{t(KIND_KEYS[value])}</span>
            </label>
          ))}
        </span>
        {items === null && <p className="muted gallery-status">{t("gallery.loading")}</p>}
        {items !== null && items.length === 0 && (
          <p className="muted gallery-status">{t("gallery.shareNone")}</p>
        )}
        {items !== null && items.length > 0 && (
          <select
            className="select gallery-pick"
            value={pick}
            aria-label={t("gallery.sharePick")}
            onChange={(event) => {
              setChosen(event.currentTarget.value);
            }}
          >
            {items.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        )}
        {error !== "" && (
          <p className="gallery-problem" role="alert">
            {error}
          </p>
        )}
        <div className="gallery-actions">
          <button
            type="button"
            className="primary-button"
            disabled={busy || pick === "" || signedIn !== true}
            onClick={preview}
          >
            {t("gallery.sharePreview")}
          </button>
        </div>
      </div>
    );
  }

  const earlier = mine.filter((entry) => entry.kind === kind);
  return (
    <div className="gallery-detail">
      <button
        type="button"
        className="link-button gallery-back"
        onClick={() => {
          setDraft(null);
          setError("");
        }}
      >
        <ChevronLeftIcon />
        {t("gallery.back")}
      </button>
      <h3 className="gallery-title">{t("gallery.shareTitle")}</h3>
      <p className="gallery-review-line">{t("gallery.sharePublic")}</p>
      {draft.homeReplaced && <p className="muted">{t("gallery.shareHome")}</p>}
      {draft.notes.map((note) => (
        <p key={note} className="gallery-warning">
          {note === "absolutePath"
            ? t("gallery.shareNoteAbsolutePath")
            : t("gallery.shareNotePrivateAddress")}
        </p>
      ))}
      {draft.removed.length > 0 && (
        <p className="muted">{t("gallery.shareRemoved", { fields: draft.removed.join(", ") })}</p>
      )}
      {draft.review.kind === "profile" && (
        <p className="gallery-command">
          <span className="muted">{t("gallery.review.profileStarts")}</span>
          <code>{commandLine(draft.review.command, draft.review.args)}</code>
        </p>
      )}
      {warnings.map((line) => (
        <p key={line} className="gallery-warning" role="alert">
          {line}
        </p>
      ))}
      <pre className="gallery-content" tabIndex={0}>
        {draft.content}
      </pre>

      <div className="gallery-form">
        <label className="gallery-field">
          <span>{t("gallery.shareName")}</span>
          <input
            className="text-input"
            value={name}
            maxLength={MAX_NAME}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
          />
        </label>
        <label className="gallery-field">
          <span>{t("gallery.shareSummary")}</span>
          <input
            className="text-input"
            value={summary}
            maxLength={MAX_SUMMARY}
            onChange={(event) => {
              setSummary(event.currentTarget.value);
            }}
          />
        </label>
        <label className="gallery-field">
          <span>{t("gallery.shareDescription")}</span>
          <textarea
            className="text-input gallery-textarea"
            rows={4}
            value={description}
            maxLength={MAX_DESCRIPTION}
            onChange={(event) => {
              setDescription(event.currentTarget.value);
            }}
          />
        </label>
        <fieldset className="gallery-field gallery-tag-field">
          <legend>{t("gallery.shareTags")}</legend>
          <span className="gallery-tags">
            {GALLERY_TAGS.map((tag) => (
              <label
                key={tag}
                className={tags.includes(tag) ? "gallery-tag gallery-tag-on" : "gallery-tag"}
              >
                <input
                  type="checkbox"
                  checked={tags.includes(tag)}
                  onChange={() => {
                    setTags((current) => toggleTag(current, tag));
                  }}
                />
                <span>{tag}</span>
              </label>
            ))}
          </span>
        </fieldset>
        {earlier.length > 0 && (
          <label className="gallery-field">
            <span>{t("gallery.shareReplaces")}</span>
            <select
              className="select"
              value={replaces}
              onChange={(event) => {
                setReplaces(event.currentTarget.value);
              }}
            >
              <option value="">{t("gallery.shareNew")}</option>
              {earlier.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {hidden && (
        <p className="gallery-problem" role="alert">
          {t("gallery.err.contentEncoding")}
        </p>
      )}
      {warnings.length > 0 && (
        <label className="check gallery-confirm">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => {
              setConfirmed(event.currentTarget.checked);
            }}
          />
          <span>{shareConfirmText(draft.review, t)}</span>
        </label>
      )}
      <label className="check gallery-confirm">
        <input
          type="checkbox"
          checked={consent}
          onChange={(event) => {
            setConsent(event.currentTarget.checked);
          }}
        />
        <span>{t("gallery.shareConsent")}</span>
      </label>
      {error !== "" && (
        <p className="gallery-problem" role="alert">
          {error}
        </p>
      )}
      {blocker !== null && !busy && <p className="muted gallery-needs">{t(blocker)}</p>}
      <div className="gallery-actions">
        <button type="button" className="primary-button" disabled={!ready || busy} onClick={send}>
          {busy ? t("gallery.sending") : t("gallery.shareSend")}
        </button>
      </div>
    </div>
  );
}
