// Settings, "Providers": the local model servers (ADR 0022), one card each. The card's head shows
// the server's mark, its name and its live state in a word (from the same state as the top bar's
// badges), with "Start server" where Hangar can start it (LM Studio) and the next step in one
// sentence where its program runs without it. Below sit two labelled fields, side by side where
// the card is wide: the address (its default as the placeholder; empty means the default) and the
// API key, optional for every server but Unsloth, which demands one. Both save themselves when the
// field is left or with Enter, Escape takes back what was typed: no Save buttons. Saving an
// address hands the text to the backend, which checks it, keeps it and probes the server at once.
// A key goes to the OS keychain through the backend; the window only ever learns whether one is
// stored, so a stored key shows as "Saved" with Replace and a remove icon instead of a field.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { api, type LocalServerId, type Profile } from "./api";
import { keyProblem } from "./cloudModels";
import { useT, type MessageKey, type Translate } from "./i18n";
import { AlertIcon, CheckIcon, DiscardIcon, EyeIcon, EyeOffIcon, TrashIcon } from "./icons";
import { ServerMark } from "./LocalLlmBadges";
import {
  hintText,
  LOCAL_SERVERS,
  SERVER_NAMES,
  type LocalServer,
  startFailedText,
} from "./localLlm";
import {
  addressErrorText,
  addressToSend,
  defaultOnlyPrograms,
  parseLocalAddresses,
  parseLocalServersSaved,
  type LocalAddress,
  type LocalAddresses,
} from "./localServers";
import { SettingScope, useSettingAnchor } from "./SettingsParts";
import {
  acceptLocalLlm,
  startLocalServer,
  useLocalLlm,
  useStartStatus,
  type StartStatus,
} from "./useLocalLlm";

/** What Settings need of a program: whether it is installed and which servers it cannot follow. */
type ProgramView = Pick<Profile, "name" | "installed" | "localDefaultOnly">;

/** The dot's color: green running, amber something to do, red refused or failed, grey off. */
type Tone = "ok" | "warn" | "error" | "off";

interface CardStatus {
  tone: Tone;
  /** A few words beside the name. */
  word: string;
  /** The next step in one sentence, below the head; only where there is one. */
  detail: string | null;
  /** The dot breathes while a start is under way. */
  pulse?: boolean;
}

function modelsText(server: LocalServer, t: Translate): string {
  const count = server.models.length;
  return count === 0
    ? t("localLlm.noModels")
    : count === 1
      ? t("localLlm.oneModel")
      : t("localLlm.models", { count });
}

/**
 * The state of a server in a word and, where something is to be done that the fields below do
 * not already say, a sentence. Nothing before the first probe.
 */
function cardStatus(
  id: LocalServerId,
  server: LocalServer | undefined,
  start: StartStatus | undefined,
  custom: boolean,
  t: Translate,
): CardStatus | null {
  if (server === undefined) return null;
  const name = SERVER_NAMES[id];
  if (server.running) {
    return {
      tone: "ok",
      word: `${t("localServer.status.running")} · ${modelsText(server, t)}`,
      detail: null,
    };
  }
  if (start === "starting") {
    return { tone: "warn", word: t("localServer.status.starting"), detail: null, pulse: true };
  }
  if (start === "failed") {
    return {
      tone: "error",
      word: t("localServer.status.startFailed"),
      detail: startFailedText(id, t),
    };
  }
  if (start === "slow") {
    return {
      tone: "warn",
      word: t("localServer.status.noAnswer"),
      detail: t("localLlm.startSlow", { name }),
    };
  }
  switch (server.hint) {
    case "appOnly":
      return {
        tone: "warn",
        word: t(id === "strata" ? "localServer.status.noModel" : "localServer.status.appOnly"),
        detail: hintText(id, server, t, true),
      };
    // The key field below says what to do: no second sentence up here.
    case "keyMissing":
      return { tone: "warn", word: t("localServer.status.keyMissing"), detail: null };
    case "keyRejected":
      return { tone: "error", word: t("localServer.status.keyRejected"), detail: null };
    case "keyAddress":
      return { tone: "warn", word: t("localServer.status.keyAddress"), detail: null };
    default:
      return {
        tone: "off",
        word: t(custom ? "localServer.status.unreachable" : "localServer.status.off"),
        detail: null,
      };
  }
}

/** How long "Saved" stays at a field: long enough to read, short enough not to linger. */
const FLASH_MS = 2500;

/** One statement below a field; `ok` wears a check, `warn` the warning sign, `sr` is only read. */
interface HelpLine {
  key: string;
  text: string;
  tone?: "ok" | "warn" | "sr";
}

/** A field's help below it: separate statements one line each, read out when they change. */
function FieldHelp({
  id,
  lines,
  error,
}: {
  id: string;
  lines: readonly HelpLine[];
  error: boolean;
}) {
  return (
    <div
      id={id}
      className={error ? "server-field-help error-text" : "server-field-help"}
      role="status"
    >
      {lines
        .filter((line) => line.text !== "")
        .map((line) =>
          line.tone === "warn" || line.tone === "ok" ? (
            <span key={line.key} className={`server-field-line server-${line.tone}`}>
              {line.tone === "warn" ? <AlertIcon size={14} /> : <CheckIcon size={14} />}
              <span>{line.text}</span>
            </span>
          ) : (
            <span key={line.key} className={line.tone === "sr" ? "sr-only" : "server-field-line"}>
              {line.text}
            </span>
          ),
        )}
    </div>
  );
}

/** A field's label line: the name and a tag beside it. */
function FieldHead({
  inputId,
  labelId,
  label,
  tag,
}: {
  inputId: string;
  labelId: string;
  label: string;
  tag?: ReactNode;
}) {
  return (
    <div className="server-field-head">
      <label id={labelId} htmlFor={inputId} className="server-field-label">
        {label}
      </label>
      {tag}
    </div>
  );
}

/** True for `FLASH_MS` after `show()`: a short, calm confirmation. */
function useFlash(): [boolean, () => void] {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (shown === 0) return;
    const timer = window.setTimeout(() => {
      setShown(0);
    }, FLASH_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [shown]);
  return [
    shown !== 0,
    () => {
      setShown((count) => count + 1);
    },
  ];
}

/** The scheme the backend asks for; anything else is named at the field without a round trip. */
const SCHEME = /^https?:\/\//i;

function AddressField({
  id,
  titleId,
  view,
  profiles,
  onSaved,
}: {
  id: LocalServerId;
  titleId: string;
  view: LocalAddress;
  profiles: readonly ProgramView[];
  onSaved: (addresses: LocalAddresses) => void;
}) {
  const t = useT();
  const local = useLocalLlm();
  const base = useId();
  const inputId = `${base}-input`;
  const labelId = `${base}-label`;
  const helpId = `${base}-help`;
  // Named while another address is set: these are not offered the server's models.
  const blocked = defaultOnlyPrograms(profiles, id);
  const stored = view.address ?? "";
  const [value, setValue] = useState(stored);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [saved, flashSaved] = useFlash();
  // The text last refused: leaving the field again does not send it a second time.
  const refused = useRef<string | null>(null);
  const keyStored = local?.[id].keyStored === true;

  const send = (address: string | null, typed: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    api
      .setLocalServerAddress(id, address)
      .then((answer) => {
        const result = parseLocalServersSaved(answer);
        if (result === null) {
          refused.current = typed;
          setError("providers.address.saveFailed");
          return;
        }
        refused.current = null;
        acceptLocalLlm(result.state);
        onSaved(result.addresses);
        // The backend's form: lower case, no trailing slash, the scheme's own port left out.
        setValue(result.addresses[id].address ?? "");
        flashSaved();
      })
      .catch((reason: unknown) => {
        refused.current = typed;
        setError(addressErrorText(reason));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  /** Saves what was typed when it differs from the stored address and was not refused already. */
  const commit = () => {
    const text = value.trim();
    if (busy || text === stored || text === refused.current) return;
    if (text !== "" && !SCHEME.test(text)) {
      refused.current = text;
      setError("providers.address.scheme");
      return;
    }
    send(addressToSend(value), text);
  };

  const lines: HelpLine[] = [
    {
      key: "status",
      text: error !== null ? t(error) : busy ? t("providers.addressChecking") : "",
    },
    {
      key: "saved",
      text: saved && error === null && !busy ? t("localServer.saved") : "",
      tone: "ok",
    },
    {
      key: "defaultOnly",
      text:
        view.address !== null && error === null && blocked.length > 0
          ? t("providers.defaultOnly", { programs: blocked.join(", ") })
          : "",
    },
    {
      key: "plainHttp",
      // A key goes with the requests (always for Unsloth, where one is stored for the others): the
      // warning names it.
      text:
        view.plainRemote && error === null
          ? id === "unsloth" || keyStored
            ? t("providers.keyPlainHttp", { name: SERVER_NAMES[id] })
            : t("providers.plainHttp")
          : "",
      tone: "warn",
    },
  ];

  return (
    <div className="server-field">
      <FieldHead inputId={inputId} labelId={labelId} label={t("localServer.address")} />
      <span
        className={view.address !== null ? "server-input-wrap with-icon" : "server-input-wrap"}
        onBlur={(event) => {
          // Leaving the frame saves; moving between the field and its reset icon does not, so a
          // click on the icon resets instead of saving what was typed first.
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          commit();
        }}
      >
        <input
          id={inputId}
          type="text"
          inputMode="url"
          className="text-input server-input server-address-input"
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={view.defaultAddress}
          aria-labelledby={`${titleId} ${labelId}`}
          aria-describedby={helpId}
          aria-invalid={error !== null || undefined}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            refused.current = null;
            if (error !== null) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape" && (value !== stored || error !== null)) {
              // The first Escape takes back what was typed; the next one closes the dialog.
              event.stopPropagation();
              setValue(stored);
              setError(null);
              refused.current = null;
            }
          }}
        />
        {view.address !== null && (
          <button
            type="button"
            className="server-field-icon"
            aria-label={t("localServer.resetAddress")}
            title={t("localServer.resetAddress")}
            onMouseDown={(event) => {
              // Keeps the focus in the field, so leaving it does not save what was typed first.
              event.preventDefault();
            }}
            onClick={() => {
              send(null, "");
            }}
          >
            <DiscardIcon size={14} />
          </button>
        )}
      </span>
      <FieldHelp id={helpId} lines={lines} error={error !== null} />
    </div>
  );
}

type KeyStatus = { kind: "saved" | "removed" } | { kind: "error"; text: MessageKey };

/**
 * The server's API key, saved when the field is left or with Enter. Unsloth demands one, for the
 * others it is only needed where the server asks for it. A stored key shows as "Saved" with
 * Replace and a remove icon; the field opens again where the server refuses it or its address
 * changed since.
 */
function KeyField({
  id,
  titleId,
  plainRemote,
}: {
  id: LocalServerId;
  titleId: string;
  plainRemote: boolean;
}) {
  const t = useT();
  const local = useLocalLlm();
  const server = local?.[id];
  const base = useId();
  const inputId = `${base}-input`;
  const labelId = `${base}-label`;
  const tagId = `${base}-tag`;
  const aboutId = `${base}-about`;
  const helpId = `${base}-help`;
  // Unsloth always wants a key; another server says so when it answers only with one.
  const unsloth = id === "unsloth";
  const required = unsloth || server?.keyNeeded === true || server?.hint === "keyMissing";
  const stored = server?.keyStored === true;
  const name = SERVER_NAMES[id];
  const [value, setValue] = useState("");
  const [visible, setVisible] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<KeyStatus | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  // Where the focus goes once the field and the stored line swapped places.
  const focusNext = useRef<"input" | "replace" | null>(null);
  // A stored key the server takes shows as stored; a refused one, or one for another address,
  // needs a new one: the field opens.
  const needsNew = server?.hint === "keyRejected" || server?.hint === "keyAddress";
  const showField = !stored || replacing || needsNew;

  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === "input" && showField) input.current?.focus();
    if (next === "replace" && !showField) replaceButton.current?.focus();
  }, [showField]);

  // "Saved" and "Removed" are said once, then the line is quiet again.
  useEffect(() => {
    if (status === null || status.kind === "error") return;
    const timer = window.setTimeout(() => {
      setStatus(null);
    }, FLASH_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [status]);

  const run = (work: () => Promise<unknown>, done: "saved" | "removed", failed: MessageKey) => {
    if (busy) return;
    setBusy(true);
    setStatus(null);
    work()
      .then((answer) => {
        acceptLocalLlm(answer);
        setValue("");
        setVisible(false);
        setReplacing(false);
        setStatus({ kind: done });
      })
      .catch(() => {
        focusNext.current = null;
        setStatus({ kind: "error", text: failed });
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const save = () => {
    if (busy) return;
    const problem = keyProblem(value);
    if (problem !== null) {
      const texts: Record<typeof problem, MessageKey> = {
        empty: "providers.keyEmpty",
        spaces: "providers.keySpaces",
        long: "providers.keyTooLong",
      };
      setStatus({ kind: "error", text: texts[problem] });
      return;
    }
    run(() => api.setLocalServerKey(id, value.trim()), "saved", "providers.saveFailed");
  };

  const remove = () => {
    focusNext.current = "input";
    run(() => api.deleteLocalServerKey(id), "removed", "providers.removeFailed");
  };

  const closeReplace = () => {
    setReplacing(false);
    setValue("");
    setVisible(false);
    setStatus(null);
  };

  // The warning names the key as soon as one is typed for a server on another computer over plain
  // http, before it is saved; where the address already names it (Unsloth, a stored key) it is not
  // said twice.
  const typedPlain =
    plainRemote && value.trim() !== "" && !unsloth && !stored
      ? t("providers.keyPlainHttp", { name })
      : "";
  const hint =
    server?.hint === "keyAddress"
      ? // The address changed since the key was entered: it is kept but not sent.
        t("localLlm.hint.keyAddress", { name })
      : server?.hint === "keyRejected"
        ? t("localServer.keyRejected", { name })
        : server?.hint === "keyMissing"
          ? t("localServer.keyNeeded", { name })
          : "";
  const lines: HelpLine[] = [
    { key: "error", text: status?.kind === "error" ? t(status.text) : "" },
    { key: "removed", text: status?.kind === "removed" ? t("providers.removed") : "" },
    // The stored line says it already; a screen reader hears it once.
    { key: "saved", text: status?.kind === "saved" ? t("providers.saved") : "", tone: "sr" },
    { key: "hint", text: status?.kind === "error" ? "" : hint },
    // Where to get Unsloth's key is news; "optional" explains itself (and is read with the field).
    {
      key: "where",
      text: unsloth && showField && !stored && hint === "" ? t("localServer.keyRequiredShort") : "",
    },
    { key: "plain", text: typedPlain, tone: "warn" },
  ];
  const about = t(required ? "localServer.keyRequiredAbout" : "localServer.keyOptionalShort");

  return (
    <div className="server-field">
      <FieldHead
        inputId={inputId}
        labelId={labelId}
        label={t("localServer.key")}
        tag={
          <span
            id={tagId}
            className={required ? "server-tag required" : "server-tag"}
            title={about}
          >
            {t(required ? "localServer.required" : "localServer.optional")}
          </span>
        }
      />
      <span id={aboutId} className="sr-only">
        {about}
      </span>
      {showField ? (
        <span
          className={stored ? "server-input-wrap with-icons" : "server-input-wrap with-icon"}
          onBlur={(event) => {
            // The eye and the remove icon sit inside the frame: moving between them and the field
            // is not leaving it, but leaving from any of them saves what was typed.
            const to = event.relatedTarget;
            if (to instanceof Node && event.currentTarget.contains(to)) return;
            if (value.trim() === "") {
              // Nothing typed: nothing to save; a replacement not begun closes again.
              if (replacing && !needsNew) closeReplace();
              return;
            }
            save();
          }}
        >
          <input
            ref={input}
            id={inputId}
            type={visible ? "text" : "password"}
            className="text-input server-input server-key-input"
            autoComplete="off"
            spellCheck={false}
            value={value}
            placeholder={
              stored
                ? t("providers.replacePlaceholder")
                : unsloth
                  ? "sk-unsloth-…"
                  : t("localServer.keyPlaceholder")
            }
            aria-labelledby={`${titleId} ${labelId} ${tagId}`}
            aria-describedby={`${aboutId} ${helpId}`}
            aria-invalid={status?.kind === "error" || undefined}
            onChange={(event) => {
              setValue(event.currentTarget.value);
              if (status?.kind === "error") setStatus(null);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                focusNext.current = "replace";
                save();
              } else if (event.key === "Escape") {
                if (value !== "") {
                  event.stopPropagation();
                  setValue("");
                  setStatus(null);
                } else if (replacing && !needsNew) {
                  event.stopPropagation();
                  focusNext.current = "replace";
                  closeReplace();
                }
              }
            }}
          />
          <span className="server-field-icons">
            <button
              type="button"
              className="server-field-icon"
              aria-label={t("localServer.showKey")}
              title={t("localServer.showKey")}
              aria-pressed={visible}
              aria-controls={inputId}
              onMouseDown={keepFocus}
              onClick={() => {
                setVisible((current) => !current);
              }}
            >
              {visible ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
            </button>
            {stored && (
              <button
                type="button"
                className="server-field-icon"
                aria-label={t("localServer.removeKey")}
                title={t("localServer.removeKey")}
                onMouseDown={keepFocus}
                onClick={remove}
              >
                <TrashIcon size={14} />
              </button>
            )}
          </span>
        </span>
      ) : (
        <span className="server-key-stored" title={t("providers.keyStored")}>
          <span className="server-key-ok">
            <CheckIcon size={14} />
            <span>{t("localServer.saved")}</span>
          </span>
          <button
            ref={replaceButton}
            type="button"
            className="link-button server-key-replace"
            aria-describedby={labelId}
            onClick={() => {
              focusNext.current = "input";
              setStatus(null);
              setReplacing(true);
            }}
          >
            {t("localServer.replace")}
          </button>
          <button
            type="button"
            className="server-field-icon"
            aria-label={t("localServer.removeKey")}
            title={t("localServer.removeKey")}
            onClick={remove}
          >
            <TrashIcon size={14} />
          </button>
        </span>
      )}
      <FieldHelp id={helpId} error={status?.kind === "error"} lines={lines} />
    </div>
  );
}

/**
 * Keeps the focus in the field when one of its icons is clicked. WebKit on macOS does not focus a
 * button on click, so leaving the field would otherwise see no target and save a half-typed value.
 */
function keepFocus(event: React.MouseEvent): void {
  event.preventDefault();
}

function ServerCard({
  id,
  view,
  profiles,
  onSaved,
}: {
  id: LocalServerId;
  view: LocalAddress;
  profiles: readonly ProgramView[];
  onSaved: (addresses: LocalAddresses) => void;
}) {
  const t = useT();
  const local = useLocalLlm();
  const server = local?.[id];
  const start = useStartStatus()[id];
  const titleId = useId();
  const status = cardStatus(id, server, start, view.address !== null, t);
  const starting = start === "starting";
  const startable = server?.running !== true && server?.startable === true;
  const running = server?.running === true;

  return (
    <article
      className={running ? "server-card running" : "server-card"}
      aria-labelledby={titleId}
      data-server={id}
    >
      <div className="server-card-head">
        <span className="server-card-mark">
          <ServerMark id={id} size={18} />
        </span>
        <div className="server-card-title">
          <div className="server-card-line">
            <h5 id={titleId} className="server-card-name">
              {SERVER_NAMES[id]}
            </h5>
            <span className="server-status" role="status">
              {status !== null && (
                <>
                  <span
                    className={
                      status.pulse === true
                        ? `server-dot tone-${status.tone} pulse`
                        : `server-dot tone-${status.tone}`
                    }
                    aria-hidden="true"
                  />
                  <span>{status.word}</span>
                </>
              )}
            </span>
          </div>
          {status?.detail != null && <p className="server-card-detail">{status.detail}</p>}
          {/* Below the sentence that offers it ("... or start it here"), at every width. */}
          {startable && (
            <button
              type="button"
              className="secondary-button server-card-start"
              aria-disabled={starting || undefined}
              onClick={() => {
                if (!starting) void startLocalServer(id);
              }}
            >
              {starting ? t("localLlm.starting") : t("localLlm.startServer")}
            </button>
          )}
        </div>
      </div>
      <div className="server-card-fields">
        <AddressField id={id} titleId={titleId} view={view} profiles={profiles} onSaved={onSaved} />
        <KeyField id={id} titleId={titleId} plainRemote={view.plainRemote} />
      </div>
    </article>
  );
}

export function LocalServerSettings({ profiles }: { profiles: readonly ProgramView[] }) {
  const t = useT();
  const titleId = useId();
  const anchor = useSettingAnchor("localServers");
  const [addresses, setAddresses] = useState<LocalAddresses | null>(null);

  useEffect(() => {
    let live = true;
    api
      .localServers()
      .then((value) => {
        if (live) setAddresses(parseLocalAddresses(value));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  // Outside Tauri, or before the backend answered: no fields that could not save.
  if (addresses === null || !anchor.shown) return null;
  // Built like a settings group (SettingsParts.tsx `SettingsGroup`), with one card per server in
  // place of the group's single card.
  return (
    <section
      className={anchor.flash ? "setting-group setting-flash" : "setting-group"}
      data-setting="localServers"
      aria-labelledby={titleId}
    >
      <h4 id={titleId} className="setting-group-title">
        {t("providers.localTitle")}
      </h4>
      <p className="muted setting-group-desc">{t("providers.localHelp")}</p>
      <SettingScope>
        <div className="server-cards">
          {LOCAL_SERVERS.map((id) => (
            <ServerCard
              key={id}
              id={id}
              view={addresses[id]}
              profiles={profiles}
              onSaved={setAddresses}
            />
          ))}
        </div>
      </SettingScope>
    </section>
  );
}
