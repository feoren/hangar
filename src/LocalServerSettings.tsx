// Settings, "Providers": the addresses of the local servers (ADR 0022). One field per server,
// its default as the placeholder; empty means the default. Saving hands the text to the backend,
// which checks it, keeps it and probes the server at once; the line below the field then says
// whether the server answers there and how many models it has, from the same live state as the
// top bar's badges. A server whose program runs without it says so, with a button where Hangar can
// start it (LM Studio). Below each address sits the server's key: required for Unsloth, optional
// for the others (a server run with an API key or behind a proxy). It goes to the OS keychain
// through the backend, and the window only ever learns whether one is stored.

import { Fragment, useEffect, useState } from "react";

import { api, type LocalServerId, type Profile } from "./api";
import { keyProblem } from "./cloudModels";
import { useT, type MessageKey, type Translate } from "./i18n";
import { hintText, LOCAL_SERVERS, SERVER_NAMES, type LocalServer } from "./localLlm";
import {
  addressErrorText,
  addressToSend,
  defaultOnlyPrograms,
  parseLocalAddresses,
  parseLocalServersSaved,
  type LocalAddress,
  type LocalAddresses,
} from "./localServers";
import { SettingRow, SettingsGroup } from "./SettingsParts";
import { acceptLocalLlm, startLocalServer, useLocalLlm, useStartStatus } from "./useLocalLlm";

/** What Settings need of a program: whether it is installed and which servers it cannot follow. */
type ProgramView = Pick<Profile, "name" | "installed" | "localDefaultOnly">;

/**
 * "Reachable · 4 models" or "Not reachable at this address."; where the program runs without its
 * server (or the key is missing) the friendly sentence instead; nothing before the first probe.
 */
function reachText(id: LocalServerId, server: LocalServer | undefined, t: Translate): string {
  if (server === undefined) return "";
  if (!server.running) return hintText(id, server, t, true) ?? t("providers.unreachable");
  const count = server.models.length;
  const models =
    count === 0
      ? t("localLlm.noModels")
      : count === 1
        ? t("localLlm.oneModel")
        : t("localLlm.models", { count });
  return `${t("providers.reachable")} · ${models}`;
}

function ServerAddress({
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
  // Named while another address is set: these are not offered the server's models.
  const blocked = defaultOnlyPrograms(profiles, id);
  const stored = view.address ?? "";
  const [value, setValue] = useState(stored);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const startStatus = useStartStatus()[id];
  const starting = startStatus === "starting";
  const changed = value.trim() !== stored;
  const startable = local?.[id].running !== true && local?.[id].startable === true;
  const keyStored = local?.[id].keyStored === true;

  const start = () => {
    if (starting) return;
    void startLocalServer(id);
  };

  const send = (address: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    api
      .setLocalServerAddress(id, address)
      .then((answer) => {
        const saved = parseLocalServersSaved(answer);
        if (saved === null) {
          setError("providers.address.saveFailed");
          return;
        }
        acceptLocalLlm(saved.state);
        onSaved(saved.addresses);
        // The backend's form: lower case, no trailing slash, the scheme's own port left out.
        setValue(saved.addresses[id].address ?? "");
      })
      .catch((refused: unknown) => {
        setError(addressErrorText(refused));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const status =
    error !== null
      ? t(error)
      : busy
        ? t("providers.addressChecking")
        : startStatus === "failed"
          ? t("localLlm.startFailed", { name: SERVER_NAMES[id] })
          : reachText(id, local?.[id], t);
  // While another address is set: what that costs, and a word on plain http over the network.
  // One line each: the status ends without a full stop, so run on it would read as one sentence.
  const lines = [
    { key: "status", text: status },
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
    },
  ].filter((line) => line.text !== "");
  const help = lines.map((line) => (
    <span key={line.key} className="setting-help-line">
      {line.text}
    </span>
  ));

  return (
    <SettingRow
      label={SERVER_NAMES[id]}
      help={help}
      helpIsStatus
      helpIsError={error !== null}
      control={({ labelId, helpId }) => (
        <form
          className="push-field"
          onSubmit={(event) => {
            event.preventDefault();
            if (changed) send(addressToSend(value));
          }}
        >
          <input
            type="text"
            inputMode="url"
            className="text-input push-input"
            autoComplete="off"
            spellCheck={false}
            value={value}
            placeholder={view.defaultAddress}
            aria-labelledby={labelId}
            aria-describedby={helpId}
            aria-invalid={error !== null || undefined}
            onChange={(event) => {
              setValue(event.currentTarget.value);
              if (error !== null) setError(null);
            }}
          />
          <button
            type="submit"
            className="secondary-button"
            aria-disabled={busy || !changed || undefined}
          >
            {t("providers.save")}
          </button>
          {view.address !== null && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                send(null);
              }}
            >
              {t("providers.reset")}
            </button>
          )}
          {startable && (
            <button
              type="button"
              className="secondary-button"
              aria-disabled={starting || undefined}
              onClick={start}
            >
              {starting ? t("localLlm.starting") : t("localLlm.startServer")}
            </button>
          )}
        </form>
      )}
    />
  );
}

type KeyStatus = { kind: "saved" | "removed" } | { kind: "error"; text: MessageKey };

/**
 * The key of a server, below its address; the field stays empty after saving. Unsloth demands one,
 * for the others it is only needed where the server asks for it.
 */
function ServerKey({ id, plainRemote }: { id: LocalServerId; plainRemote: boolean }) {
  const t = useT();
  const local = useLocalLlm();
  const stored = local?.[id].keyStored === true;
  const placeholder = id === "unsloth" ? "sk-unsloth-…" : t("providers.key");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<KeyStatus | null>(null);

  const run = (work: () => Promise<unknown>, done: "saved" | "removed", failed: MessageKey) => {
    if (busy) return;
    setBusy(true);
    setStatus(null);
    work()
      .then((answer) => {
        acceptLocalLlm(answer);
        setValue("");
        setStatus({ kind: done });
      })
      .catch(() => {
        setStatus({ kind: "error", text: failed });
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const save = () => {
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

  // The warning names the key as soon as one is typed for a server on another computer over plain
  // http, before it is saved; where the address row already names it (Unsloth, a stored key) it
  // is not said twice.
  const typedPlain =
    plainRemote && value.trim() !== "" && id !== "unsloth" && !stored
      ? t("providers.keyPlainHttp", { name: SERVER_NAMES[id] })
      : "";
  const state =
    status?.kind === "error"
      ? t(status.text)
      : status?.kind === "removed"
        ? t("providers.removed")
        : local?.[id].hint === "keyAddress"
          ? // The address changed since the key was entered: it is kept but not sent.
            t("localLlm.hint.keyAddress", { name: SERVER_NAMES[id] })
          : stored
            ? t(status?.kind === "saved" ? "providers.saved" : "providers.keyStored")
            : local === null || id !== "unsloth"
              ? // Not known yet, or a key nobody has to have: say nothing rather than "none".
                ""
              : t("providers.keyMissing");

  return (
    <SettingRow
      label={`${SERVER_NAMES[id]} · ${t("providers.key")}`}
      help={[
        t(id === "unsloth" ? "providers.unslothHelp" : "providers.keyOptionalHelp"),
        state,
        typedPlain,
      ]
        .filter((line) => line !== "")
        .map((line) => (
          <span key={line} className="setting-help-line">
            {line}
          </span>
        ))}
      helpIsStatus
      helpIsError={status?.kind === "error"}
      control={({ labelId, helpId }) => (
        <form
          className="push-field"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <input
            type="password"
            className="text-input push-input"
            autoComplete="off"
            spellCheck={false}
            value={value}
            placeholder={stored ? t("providers.replacePlaceholder") : placeholder}
            aria-labelledby={labelId}
            aria-describedby={helpId}
            aria-invalid={status?.kind === "error" || undefined}
            onChange={(event) => {
              setValue(event.currentTarget.value);
              if (status?.kind === "error") setStatus(null);
            }}
          />
          <button
            type="submit"
            className="secondary-button"
            aria-disabled={busy || value.trim() === "" || undefined}
          >
            {t("providers.save")}
          </button>
          {stored && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                run(() => api.deleteLocalServerKey(id), "removed", "providers.removeFailed");
              }}
            >
              {t("providers.remove")}
            </button>
          )}
        </form>
      )}
    />
  );
}

export function LocalServerSettings({ profiles }: { profiles: readonly ProgramView[] }) {
  const t = useT();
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
  if (addresses === null) return null;
  return (
    <SettingsGroup
      setting="localServers"
      title={t("providers.localTitle")}
      description={t("providers.localHelp")}
    >
      {LOCAL_SERVERS.map((id) => (
        <Fragment key={id}>
          <ServerAddress id={id} view={addresses[id]} profiles={profiles} onSaved={setAddresses} />
          <ServerKey id={id} plainRemote={addresses[id].plainRemote} />
        </Fragment>
      ))}
    </SettingsGroup>
  );
}
