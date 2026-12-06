import { useId, useState } from "react";

import type { Profile } from "./api";
import { Dialog } from "./Dialog";
import { folderName } from "./folders";
import { useT } from "./i18n";
import { chosenAgent, welcomeAgents } from "./welcome";

/** What the guided start ends with: the program and the folder of the first session. */
export interface WelcomeChoice {
  profile: Profile;
  /** `null`: no folder chosen, the session starts where Hangar starts new sessions. */
  folder: string | null;
}

interface Props {
  profiles: readonly Profile[];
  /** Opens the system's folder picker; `null` when nothing was chosen. */
  onPickFolder: () => Promise<string | null>;
  /** Installs a missing program in a visible session; the dialog closes so it can be watched. */
  onInstall: (profileId: string) => void;
  /** The end: a first session to start, or `null` (skipped, or nothing to start). */
  onFinish: (choice: WelcomeChoice | null) => void;
}

const STEPS = 3;

/**
 * The guided first start: folder, agent, first session. Skippable at every step, shown once on a
 * new installation (welcome.ts). Only what works is offered: installed agents, and the missing
 * ones Hangar can install itself.
 */
export function WelcomeDialog({ profiles, onPickFolder, onInstall, onFinish }: Props) {
  const t = useT();
  const idBase = useId();
  const [step, setStep] = useState(0);
  const [folder, setFolder] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const { ready, installable } = welcomeAgents(profiles);
  const agent = chosenAgent(ready, agentId);
  const last = step === STEPS - 1;

  const pick = () => {
    onPickFolder()
      .then((picked) => {
        if (picked !== null) setFolder(picked);
      })
      .catch(() => undefined);
  };

  return (
    <Dialog
      labelledBy={`${idBase}-title`}
      className="welcome"
      onClose={() => {
        onFinish(null);
      }}
    >
      {step === 0 && <p className="welcome-greeting">{t("welcome.title")}</p>}
      <p className="welcome-step muted" role="status">
        {t("welcome.step", { step: step + 1, total: STEPS })}
      </p>
      <h2 id={`${idBase}-title`} className="welcome-title" tabIndex={-1} data-autofocus>
        {step === 0 && t("welcome.folder.title")}
        {step === 1 && t("welcome.agent.title")}
        {step === 2 && t("welcome.start.title")}
      </h2>

      {step === 0 && (
        <div className="welcome-body">
          <p>{t("welcome.folder.text")}</p>
          <p className="welcome-folder selectable" title={folder ?? undefined}>
            {folder === null ? t("welcome.folder.none") : folderName(folder)}
          </p>
          <button type="button" className="secondary-button" onClick={pick}>
            {folder === null ? t("welcome.folder.choose") : t("welcome.folder.change")}
          </button>
        </div>
      )}

      {step === 1 && (
        <div className="welcome-body">
          {ready.length > 0 && (
            <fieldset className="welcome-agents">
              <legend>{t("welcome.agent.text")}</legend>
              {ready.map((profile) => (
                <label key={profile.id} className="welcome-choice">
                  <input
                    type="radio"
                    name={`${idBase}-agent`}
                    checked={agent?.id === profile.id}
                    onChange={() => {
                      setAgentId(profile.id);
                    }}
                  />
                  <span>{profile.name}</span>
                </label>
              ))}
            </fieldset>
          )}
          {installable.length > 0 && (
            <>
              <p className="welcome-install-intro">{t("welcome.agent.install")}</p>
              <ul className="welcome-installs">
                {installable.map((profile) => (
                  <li key={profile.id}>
                    <span>{profile.name}</span>
                    <button
                      type="button"
                      className="secondary-button"
                      aria-label={t("install.buttonFor", { name: profile.name })}
                      onClick={() => {
                        onInstall(profile.id);
                      }}
                    >
                      {t("install.button")}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="muted">{t("welcome.agent.restart")}</p>
            </>
          )}
          {ready.length === 0 && installable.length === 0 && <p>{t("welcome.agent.none")}</p>}
        </div>
      )}

      {step === 2 && (
        <div className="welcome-body">
          <p>
            {agent === null
              ? t("welcome.start.noAgent")
              : folder === null
                ? t("welcome.start.textHome", { agent: agent.name })
                : t("welcome.start.text", { agent: agent.name, folder: folderName(folder) })}
          </p>
        </div>
      )}

      <div className="welcome-actions">
        <button
          type="button"
          className="link-button"
          onClick={() => {
            onFinish(null);
          }}
        >
          {t("welcome.skip")}
        </button>
        <span className="welcome-nav">
          {step > 0 && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setStep(step - 1);
              }}
            >
              {t("welcome.back")}
            </button>
          )}
          {last ? (
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                onFinish(agent === null ? null : { profile: agent, folder });
              }}
            >
              {agent === null ? t("welcome.start.done") : t("welcome.start.go")}
            </button>
          ) : (
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                setStep(step + 1);
              }}
            >
              {t("welcome.next")}
            </button>
          )}
        </span>
      </div>
    </Dialog>
  );
}
