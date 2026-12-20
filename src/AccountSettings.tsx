import { useEffect, useId, useRef, useState } from "react";

import {
  accountErrorText,
  displayName,
  failText,
  focusAfterChange,
  isSignedIn,
  minutesLeft,
  otherSignInsText,
  seatsText,
  serverHost,
  type AccountProblem,
  type AccountState,
  type AccountView,
  type FocusTarget,
} from "./account";
import { writeClipboard } from "./clipboard";
import { useT } from "./i18n";
import { CheckIcon, CloseIcon } from "./icons";
import { DisclosureRow, SettingsGroup } from "./SettingsParts";
import { SettingsSyncSection } from "./SettingsSyncSection";
import {
  checkForServer,
  checkProblemText,
  serverCheckLines,
  type CheckLine,
  type CheckOutcome,
} from "./serverCheck";
import { onFreePlan } from "./teamPlan";
import { SeePlansButton } from "./TeamPlanNote";
import { account, useAccount } from "./useAccount";
import { useClock } from "./useClock";

/** Callback refs of the main buttons, by the block they belong to. */
type Register = (target: FocusTarget) => (element: HTMLButtonElement | null) => void;

/**
 * Settings, Account: sign in with the device flow (a code to confirm in the browser), the
 * signed-in person, sign out, and the server address for self-hosting, all in one card. The
 * server address stays folded behind one line, since almost everyone uses the official service.
 * Everything else (tokens, requests, opening pages) happens in the backend.
 */

export function AccountSettings() {
  const t = useT();
  const { view, unavailable } = useAccount();
  if (view === null) {
    // No card while the first status loads; a text only when it failed.
    return (
      <>
        <p className="muted setting-group-desc">{t("account.intro")}</p>
        {unavailable && <p className="muted">{t("account.unavailable")}</p>}
      </>
    );
  }
  return (
    <SettingsGroup description={t("account.intro")}>
      <div className="setting">
        <AccountStateSection view={view} showServer={false} />
      </div>
      {isSignedIn(view) && <SettingsSyncSection />}
      <DisclosureRow
        setting="accountServer"
        label={t("account.server")}
        help={
          view.official
            ? t("account.serverOfficial")
            : t("account.serverName", { host: serverHost(view.baseUrl) })
        }
        defaultOpen={!view.official}
      >
        <ServerField view={view} />
      </DisclosureRow>
    </SettingsGroup>
  );
}

/**
 * The sign-in block of a view: sign in, the code to confirm, the signed-in person or what
 * failed. Without a heading of its own: Settings already says "Account" above it, and the Team
 * window puts its own sentence above it. `showServer` names an own server next to "Sign in"; Settings
 * leaves it out, since its server line right below already names it.
 */
export function AccountStateSection({
  view,
  showServer = true,
}: {
  view: AccountView;
  showServer?: boolean;
}) {
  const t = useT();
  const [problem, setProblem] = useState<AccountProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const buttons = useRef(new Map<FocusTarget, HTMLButtonElement>());
  const previousKind = useRef<AccountState["kind"] | null>(null);
  const pendingFocus = useRef<FocusTarget | null>(null);
  const section = useRef<HTMLElement>(null);
  const kind = view.state.kind;

  // A new block replaces the button that had the focus: move it to the new block's main button,
  // once that button is enabled again (it is disabled while the command that changed the state
  // still runs). A change from the backend while the focus is elsewhere (say, in the server
  // field) leaves it there.
  useEffect(() => {
    const target = focusAfterChange(previousKind.current, kind);
    previousKind.current = kind;
    const active = document.activeElement;
    const focusLost = active === null || active === document.body;
    if (target !== null && (focusLost || section.current?.contains(active) === true)) {
      pendingFocus.current = target;
    }
    const element =
      pendingFocus.current === null ? undefined : buttons.current.get(pendingFocus.current);
    if (element !== undefined && !element.disabled) {
      element.focus();
      pendingFocus.current = null;
    }
  }, [kind, busy]);

  const register: Register = (target) => (element) => {
    if (element === null) buttons.current.delete(target);
    else buttons.current.set(target, element);
  };

  const run = (action: () => Promise<AccountProblem | null>) => {
    setBusy(true);
    setProblem(null);
    void action()
      .then(setProblem)
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <section ref={section} className="account-state" aria-label={t("account.title")}>
      <StateBlock view={view} showServer={showServer} busy={busy} run={run} register={register} />
      {problem !== null && (
        <p className="muted error-text" role="alert">
          {accountErrorText(problem, t)}
          {problem.detail !== null && problem.kind === "server" && <> {problem.detail}</>}
        </p>
      )}
    </section>
  );
}

function StateBlock({
  view,
  showServer,
  busy,
  run,
  register,
}: {
  view: AccountView;
  showServer: boolean;
  busy: boolean;
  run: (action: () => Promise<AccountProblem | null>) => void;
  register: Register;
}) {
  const t = useT();
  const state = view.state;
  const devices = (
    <button
      type="button"
      className="link-button account-link"
      onClick={() => {
        run(() => account.open({ kind: "devices" }));
      }}
    >
      {t("account.devicesPage")}
    </button>
  );
  switch (state.kind) {
    case "idle":
      return (
        <>
          {state.notice === "sessionEnded" && (
            <p className="muted error-text" role="status">
              {t("account.sessionEnded")}
            </p>
          )}
          {state.notice === "signedOut" && (
            <p className="muted" role="status">
              {t("account.signedOut")}
            </p>
          )}
          {state.notice === "signedOutLocally" && (
            <p className="muted" role="status">
              {t("account.signedOutLocally")} {devices}
            </p>
          )}
          {otherSignInsText(view, t) !== null && (
            <p className="muted">{otherSignInsText(view, t)}</p>
          )}
          <div className="settings-row">
            <button
              ref={register("signIn")}
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() => {
                run(account.signIn);
              }}
            >
              {t("account.signIn")}
            </button>
            {showServer && !view.official && (
              <span className="muted">
                {t("account.serverName", { host: serverHost(view.baseUrl) })}
              </span>
            )}
          </div>
        </>
      );
    case "waitingForUser":
      return <WaitingBlock state={state} run={run} register={register} />;
    case "signedIn":
      return (
        <>
          {state.user === null ? (
            <p>{t("account.signedIn")}</p>
          ) : (
            <div className="account-person">
              <span className="account-name">
                {t("account.signedInAs", { name: displayName(state.user) })}
              </span>
              {displayName(state.user) !== state.user.email && (
                <span className="muted">{state.user.email}</span>
              )}
              {onFreePlan(state.user) ? (
                // Free is for one person: "1 of 1 seats" would say nothing, the plan says it all.
                <span className="muted">
                  {t("account.freePlan")} <SeePlansButton />
                </span>
              ) : (
                seatsText(state.user, t) !== null && (
                  <span className="muted">
                    {t("account.ownSeats", { seats: seatsText(state.user, t) ?? "" })}
                  </span>
                )
              )}
            </div>
          )}
          <div className="settings-row">
            <button
              ref={register("signOut")}
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => {
                run(account.signOut);
              }}
            >
              {t("account.signOut")}
            </button>
          </div>
          <p className="muted account-help">
            {t("account.signOutHelp")} {devices}
          </p>
        </>
      );
    case "failed":
      return (
        <>
          <p className="error-text" role="alert">
            {failText(state.reason, t)}
            {state.reason.detail !== null && (
              <span className="muted account-detail"> {state.reason.detail}</span>
            )}
          </p>
          <div className="settings-row">
            <button
              ref={register("tryAgain")}
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() => {
                run(account.signIn);
              }}
            >
              {t("account.tryAgain")}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => {
                run(account.cancelSignIn);
              }}
            >
              {t("common.cancel")}
            </button>
          </div>
        </>
      );
  }
}

/** The code to confirm, large, with copy, open again and cancel. */
function WaitingBlock({
  state,
  run,
  register,
}: {
  state: Extract<AccountState, { kind: "waitingForUser" }>;
  run: (action: () => Promise<AccountProblem | null>) => void;
  register: Register;
}) {
  const t = useT();
  const now = useClock(15_000);
  const labelId = useId();
  const [copied, setCopied] = useState(false);

  return (
    <div className="account-waiting">
      <p id={labelId}>{t("account.codeIntro")}</p>
      <output className="account-code" aria-labelledby={labelId}>
        {state.userCode}
      </output>
      <p className="muted account-manual">
        {t("account.codeManual", { page: state.verificationUri })}
      </p>
      <div className="settings-row">
        <button
          ref={register("copyCode")}
          type="button"
          className="secondary-button"
          onClick={() => {
            writeClipboard(state.userCode)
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
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            run(() => account.open({ kind: "verification" }));
          }}
        >
          {t("account.openAgain")}
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            run(account.cancelSignIn);
          }}
        >
          {t("common.cancel")}
        </button>
      </div>
      <p className="muted" role="status">
        {t("account.waiting", { minutes: minutesLeft(state.expiresAt, now) })}
      </p>
    </div>
  );
}

/** Server address for self-hosting, with the guide, and the connection test for an own server. */
function ServerField({ view }: { view: AccountView }) {
  const t = useT();
  const [text, setText] = useState(view.official ? "" : view.baseUrl);
  // The server can change while the dialog is open (here, or from the backend): show the new one.
  const [shownBase, setShownBase] = useState(view.baseUrl);
  // A test result belongs to the server it ran against: it is shown only while that server is set.
  const [check, setCheck] = useState<CheckOutcome | null>(null);
  const [checking, setChecking] = useState(false);
  if (shownBase !== view.baseUrl) {
    setShownBase(view.baseUrl);
    setText(view.official ? "" : view.baseUrl);
    setCheck(null);
  }
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [guideProblem, setGuideProblem] = useState<AccountProblem | null>(null);

  const runCheck = () => {
    setChecking(true);
    setCheck(null);
    void account
      .checkServer()
      .then((result) => {
        setCheck(result);
      })
      .finally(() => {
        setChecking(false);
      });
  };

  const apply = (value: string | null) => {
    setBusy(true);
    setStatus(null);
    void account
      .setBaseUrl(value)
      .then((problem) => {
        if (problem === null) {
          setStatus({ ok: true, text: t("account.serverSaved") });
          if (value === null) setText("");
        } else {
          setStatus({ ok: false, text: accountErrorText(problem, t) });
        }
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <div className="account-server">
      <p id="account-server-help" className="muted account-server-help">
        {t("account.serverHelp")}{" "}
        <button
          type="button"
          className="link-button account-link"
          onClick={() => {
            setGuideProblem(null);
            void account.open({ kind: "selfHostingGuide" }).then(setGuideProblem);
          }}
        >
          {t("account.serverGuide")}
        </button>
      </p>
      {guideProblem !== null && (
        <p className="muted error-text" role="alert">
          {accountErrorText(guideProblem, t)}
        </p>
      )}
      <form
        className="settings-row account-server-row"
        onSubmit={(event) => {
          event.preventDefault();
          apply(text.trim() === "" ? null : text.trim());
        }}
      >
        <label htmlFor="account-server" className="sr-only">
          {t("account.server")}
        </label>
        <input
          id="account-server"
          className="text-input account-server-input"
          type="url"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          placeholder="https://hangar.example.com/api/v1"
          value={text}
          aria-describedby="account-server-help account-server-status"
          aria-invalid={status !== null && !status.ok ? true : undefined}
          onChange={(event) => {
            setText(event.currentTarget.value);
          }}
        />
        <button type="submit" className="secondary-button" disabled={busy}>
          {t("account.serverApply")}
        </button>
        {!view.official && (
          <button
            type="button"
            className="link-button"
            disabled={busy}
            onClick={() => {
              apply(null);
            }}
          >
            {t("account.serverOfficial")}
          </button>
        )}
      </form>
      <p
        id="account-server-status"
        className={status !== null && !status.ok ? "muted error-text" : "muted"}
        role="status"
      >
        {status?.text ?? ""}
      </p>
      {!view.official && (
        <>
          <p className="muted account-help">{t("account.serverData")}</p>
          <div className="settings-row">
            <button
              type="button"
              className="secondary-button"
              disabled={checking || busy}
              onClick={runCheck}
            >
              {checking ? t("account.checking") : t("account.check")}
            </button>
          </div>
          <div role="status" aria-live="polite">
            <ServerCheckOutcome outcome={check} baseUrl={view.baseUrl} />
          </div>
        </>
      )}
    </div>
  );
}

/**
 * What a test run gave for the server `baseUrl` set now: the steps, or why the test did not run.
 * A result of another address (it changed while the test ran) shows nothing.
 */
export function ServerCheckOutcome({
  outcome,
  baseUrl,
}: {
  outcome: CheckOutcome | null;
  baseUrl: string;
}) {
  const t = useT();
  if (outcome === null) return null;
  if ("problem" in outcome) {
    return <p className="muted error-text">{checkProblemText(outcome.problem, t)}</p>;
  }
  const check = checkForServer(outcome.check, baseUrl);
  return check === null ? null : <ServerCheckList lines={serverCheckLines(check, t)} />;
}

/** The steps of a connection test: a mark, what was found and, for a failure, what to do. */
export function ServerCheckList({ lines }: { lines: CheckLine[] }) {
  return (
    <ul className="server-check">
      {lines.map((line) => (
        <li key={line.step} className={`server-check-line server-check-${line.state}`}>
          <span className="server-check-mark">
            {line.state === "ok" && <CheckIcon size={14} />}
            {line.state === "failed" && <CloseIcon size={14} />}
          </span>
          <span className="server-check-text">
            <span>{line.text}</span>
            {line.hint !== null && <span className="muted server-check-hint">{line.hint}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
