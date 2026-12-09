// Settings, "Providers": the addresses of the local model servers (LocalServerSettings.tsx, ADR
// 0022) and the OpenRouter key (ADR 0038), entered once. The key goes straight to the OS keychain
// through the backend; the window only ever learns whether one is stored, so the field stays
// empty after saving and says "stored" instead. Without a key the start menu shows no OpenRouter
// section at all: this is the way in. Below them, the table of which agent can use which source.

import { useState } from "react";

import { api, type CloudProviderId, type Profile } from "./api";
import { KEY_PAGES, keyProblem, PROVIDER_NAMES } from "./cloudModels";
import { useT, type MessageKey } from "./i18n";
import { LocalServerSettings } from "./LocalServerSettings";
import { ModelSourceTable } from "./ModelSourceTable";
import { SettingRow, SettingsGroup } from "./SettingsParts";
import { acceptProviderKeys, useProviderKeys } from "./useCloudModels";

type Status = { kind: "saved" | "removed" } | { kind: "error"; text: MessageKey };

function ProviderKey({ provider }: { provider: CloudProviderId }) {
  const t = useT();
  const keys = useProviderKeys();
  const stored = keys?.[provider] === true;
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const name = PROVIDER_NAMES[provider];

  const run = (work: () => Promise<unknown>, done: "saved" | "removed", failed: MessageKey) => {
    if (busy) return;
    setBusy(true);
    setStatus(null);
    work()
      .then((answer) => {
        acceptProviderKeys(answer);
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
    run(() => api.setProviderKey(provider, value.trim()), "saved", "providers.saveFailed");
  };

  const help =
    status?.kind === "error"
      ? t(status.text)
      : status?.kind === "removed"
        ? t("providers.removed")
        : stored
          ? t(status?.kind === "saved" ? "providers.saved" : "providers.keyStored")
          : keys === null
            ? // Not known yet (no answer from the keychain): say nothing rather than "none".
              ""
            : t("providers.keyMissing");

  return (
    // The whole group is one catalog entry: the key and the row that leads to it belong together,
    // so simple mode and a search jump show or hide them as one.
    <SettingsGroup setting="providerKey" title={name} description={t("providers.openrouterHelp")}>
      <SettingRow
        label={t("providers.key")}
        help={help}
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
              placeholder={stored ? t("providers.replacePlaceholder") : "sk-or-…"}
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
                  run(() => api.deleteProviderKey(provider), "removed", "providers.removeFailed");
                }}
              >
                {t("providers.remove")}
              </button>
            )}
          </form>
        )}
      />
      <SettingRow
        label={t("providers.getKey", { provider: name })}
        help={`${t("providers.getKeyHelp")} ${t("providers.revokeHint")}`}
        control={() => (
          <button
            type="button"
            className="link-button"
            onClick={() => {
              api.openWebUrl(KEY_PAGES[provider]).catch(() => undefined);
            }}
          >
            {t("providers.openKeyPage")}
          </button>
        )}
      />
    </SettingsGroup>
  );
}

export function ProviderSettings({ profiles }: { profiles: readonly Profile[] }) {
  return (
    <>
      <LocalServerSettings profiles={profiles} />
      <ProviderKey provider="openrouter" />
      <ModelSourceTable profiles={profiles} />
    </>
  );
}
