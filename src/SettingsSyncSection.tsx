import { useEffect, useState, type SyntheticEvent } from "react";

import { writeClipboard } from "./clipboard";
import { getCurrentLanguage, useT } from "./i18n";
import { SwitchRow } from "./SettingsParts";
import { lastSyncText, syncProblemText, type SyncProblem, type SyncView } from "./settingsSync";
import { refresh, settingsSync, useSettingsSync } from "./useSettingsSync";

/**
 * Settings, Account: keep the settings the same on all of the person's computers (ADR 0048).
 * One switch. Turned on at a first computer it shows the sync code once; on a new computer it asks
 * for that code; with its own setup on both sides it asks what should count. Shown only while
 * signed in on a server that offers the sync, so nothing here is a promise that cannot be kept.
 */
export function SettingsSyncSection() {
  const t = useT();
  const { view, busy, problem, needsChoice, newCode } = useSettingsSync();
  const available = view?.available === true;
  // Opening the Account settings asks again, and so does coming back to the window while the
  // sync is not on offer: a computer that started without a network has no other way to learn
  // that the server offers it.
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (available) return;
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [available]);
  if (view === null || !view.available) return null;
  // The part below the switch is closed while the sync is off, and a problem that turned it off
  // (reset on another computer, a keychain that refused) would go unseen there: it is shown right
  // under the switch then, and inside only while the switch is on (at the field for the code).
  return (
    <>
      <SwitchRow
        setting="settingsSync"
        label={t("sync.title")}
        help={t("sync.help")}
        checked={view.enabled}
        disabled={busy}
        onChange={(on) => {
          void (on ? settingsSync.enable() : settingsSync.disable());
        }}
      >
        <div className="sync-body">
          {newCode !== null && <NewCode code={newCode} />}
          {view.needsCode && <EnterCode busy={busy} problem={problem} />}
          {view.pendingProfiles.length > 0 && <PendingProfiles view={view} busy={busy} />}
          {view.profilesTooLarge && <p className="muted">{t("sync.profilesTooLarge")}</p>}
          {view.refusedAgents.length > 0 && (
            <p className="muted">
              {t("sync.refusedAgents", { names: view.refusedAgents.join(", ") })}
            </p>
          )}
          {needsChoice && <Choice busy={busy} />}
          {view.enabled && !view.needsCode && !needsChoice && newCode === null && (
            <Ready view={view} busy={busy} />
          )}
          {view.enabled && problem !== null && !view.needsCode && <Problem problem={problem} />}
        </div>
      </SwitchRow>
      {!view.enabled && problem !== null && <Problem problem={problem} />}
    </>
  );
}

function Problem({ problem }: { problem: SyncProblem }) {
  const t = useT();
  return (
    <p className="muted error-text" role="alert">
      {syncProblemText(problem, t)}
    </p>
  );
}

/** The code, large, with a copy button: shown right after the sync was turned on here. */
function NewCode({ code }: { code: string }) {
  const t = useT();
  return (
    <div className="sync-block">
      <p className="sync-title">{t("sync.codeTitle")}</p>
      <CodeBox code={code} />
      <p className="muted">{t("sync.codeHelp")}</p>
      <div className="settings-row">
        <button
          type="button"
          className="primary-button"
          onClick={() => {
            settingsSync.dismissCode();
          }}
        >
          {t("sync.codeDone")}
        </button>
      </div>
    </div>
  );
}

function CodeBox({ code }: { code: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="settings-row">
      <output className="sync-code">{code}</output>
      <button
        type="button"
        className="secondary-button"
        onClick={() => {
          writeClipboard(code)
            .then(() => {
              setCopied(true);
            })
            .catch(() => {
              setCopied(false);
            });
        }}
      >
        {copied ? t("account.copied") : t("account.copyCode")}
      </button>
    </div>
  );
}

/** A new computer: the code from one that already syncs. */
function EnterCode({ busy, problem }: { busy: boolean; problem: SyncProblem | null }) {
  const t = useT();
  const [text, setText] = useState("");
  // The problem is the store's: it is shown here, at the field, and nowhere else.
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    void settingsSync.enterCode(text).then((result) => {
      if (result === null) setText("");
    });
  };
  return (
    <form className="sync-block" onSubmit={submit}>
      <p className="sync-title">{t("sync.enterTitle")}</p>
      <p className="muted">{t("sync.enterHelp")}</p>
      <div className="settings-row">
        <label htmlFor="sync-code-input" className="sr-only">
          {t("sync.codeLabel")}
        </label>
        <input
          id="sync-code-input"
          className="text-input sync-code-input"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="characters"
          placeholder="SXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
          value={text}
          aria-invalid={problem !== null ? true : undefined}
          onChange={(event) => {
            setText(event.currentTarget.value);
          }}
        />
        <button type="submit" className="primary-button" disabled={busy || text.trim() === ""}>
          {t("sync.join")}
        </button>
      </div>
      {problem !== null && (
        <p className="muted error-text" role="alert">
          {syncProblemText(problem, t)}
        </p>
      )}
      <ResetLink busy={busy} />
    </form>
  );
}

/** Profiles from another computer that start something new here: shown with their commands. */
function PendingProfiles({ view, busy }: { view: SyncView; busy: boolean }) {
  const t = useT();
  return (
    <div className="sync-block">
      <p className="sync-title">
        {t("sync.pendingTitle", {
          names: view.pendingProfiles.map((entry) => entry.name).join(", "),
        })}
      </p>
      <ul className="sync-commands">
        {view.pendingProfiles.map((entry, index) => (
          <li key={index}>
            <strong>{entry.name}</strong>{" "}
            <span className="muted">
              {entry.isNew
                ? t("sync.pendingNew")
                : t("sync.pendingChanged", { fields: entry.keys.map((k) => k.key).join(", ") })}
            </span>
            {entry.toml !== null && <pre className="sync-toml">{entry.toml}</pre>}
            {entry.keys.map((change) => (
              <div key={change.key}>
                <code>{change.key}</code>
                {change.old !== null && (
                  <>
                    <div className="muted">{t("sync.pendingWas")}</div>
                    <pre className="sync-toml">{change.old}</pre>
                  </>
                )}
                <div className="muted">{t("sync.pendingNowValue")}</div>
                <pre className="sync-toml">{change.new ?? t("sync.pendingUnset")}</pre>
              </div>
            ))}
          </li>
        ))}
      </ul>
      <div className="settings-row">
        <button
          type="button"
          className="primary-button"
          disabled={busy}
          onClick={() => {
            if (view.pendingHash !== null) void settingsSync.acceptPending(view.pendingHash);
          }}
        >
          {t("sync.pendingAccept")}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={busy}
          onClick={() => {
            if (view.pendingHash !== null) void settingsSync.rejectPending(view.pendingHash);
          }}
        >
          {t("sync.pendingReject")}
        </button>
      </div>
    </div>
  );
}

/** The first sync of a computer that has its own setup, while the account has one too. */
function Choice({ busy }: { busy: boolean }) {
  const t = useT();
  return (
    <div className="sync-block">
      <p className="sync-title">{t("sync.choiceTitle")}</p>
      <p className="muted">{t("sync.choiceHelp")}</p>
      <div className="settings-row">
        <button
          type="button"
          className="primary-button"
          disabled={busy}
          onClick={() => {
            void settingsSync.choose("merge");
          }}
        >
          {t("sync.choiceMerge")}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={busy}
          onClick={() => {
            void settingsSync.choose("account");
          }}
        >
          {t("sync.choiceAccount")}
        </button>
      </div>
    </div>
  );
}

/** On and in step: when it last matched, the code for another computer, and the way out. */
function Ready({ view, busy }: { view: SyncView; busy: boolean }) {
  const t = useT();
  const [code, setCode] = useState<string | null>(null);
  const [problem, setProblem] = useState<SyncProblem | null>(null);
  return (
    <div className="sync-block">
      <p className="muted" role="status">
        {busy
          ? t("sync.busy")
          : view.lastSyncAt === null
            ? t("sync.never")
            : t("sync.last", { time: lastSyncText(view.lastSyncAt, getCurrentLanguage()) })}
      </p>
      {code !== null && <CodeBox code={code} />}
      {problem !== null && (
        <p className="muted error-text" role="alert">
          {syncProblemText(problem, t)}
        </p>
      )}
      <div className="settings-row">
        <button
          type="button"
          className="link-button"
          onClick={() => {
            if (code !== null) {
              setCode(null);
              return;
            }
            void settingsSync.showCode().then((result) => {
              if ("code" in result) {
                setProblem(null);
                setCode(result.code);
              } else {
                setProblem(result.problem);
              }
            });
          }}
        >
          {code === null ? t("sync.showCode") : t("sync.hideCode")}
        </button>
        <ResetLink busy={busy} />
      </div>
    </div>
  );
}

/** "Reset sync", with a confirmation in place: it deletes the account's copy. */
function ResetLink({ busy }: { busy: boolean }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button
        type="button"
        className="link-button"
        disabled={busy}
        onClick={() => {
          setAsking(true);
        }}
      >
        {t("sync.reset")}
      </button>
    );
  }
  return (
    <div className="sync-reset">
      <p className="muted">{t("sync.resetAsk")}</p>
      <div className="settings-row">
        <button
          type="button"
          className="secondary-button"
          disabled={busy}
          onClick={() => {
            setAsking(false);
            void settingsSync.reset();
          }}
        >
          {t("sync.resetConfirm")}
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setAsking(false);
          }}
        >
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
