import { useEffect, useState } from "react";

import { api } from "./api";
import { useT, type MessageKey } from "./i18n";
import { SettingsGroup, SwitchRow } from "./SettingsParts";

const STATES = ["off", "on", "changed"] as const;

/** Rust `EntryProblem` (kimi_hook.rs) with the text for each. */
const PROBLEMS = {
  unreadable: "settings.kimiHookUnreadable",
  notToml: "settings.kimiHookNotToml",
  invalidHooks: "settings.kimiHookInvalidHooks",
  layout: "settings.kimiHookLayout",
  writeFailed: "settings.kimiHookWriteFailed",
  inUse: "settings.kimiHookInUse",
} as const satisfies Record<string, MessageKey>;

type Problem = keyof typeof PROBLEMS;

/** Rust `EntryView` (kimi_hook.rs). */
export interface KimiHook {
  offered: boolean;
  state: (typeof STATES)[number] | null;
  problem: Problem | null;
  file: string;
}

function isProblem(value: unknown): value is Problem {
  return typeof value === "string" && Object.hasOwn(PROBLEMS, value);
}

export function parseKimiHook(value: unknown): KimiHook | null {
  if (typeof value !== "object" || value === null) return null;
  const offered: unknown = Reflect.get(value, "offered");
  const file: unknown = Reflect.get(value, "file");
  const rawState: unknown = Reflect.get(value, "state");
  const rawProblem: unknown = Reflect.get(value, "problem");
  const state = STATES.find((entry) => entry === rawState) ?? null;
  const problem = isProblem(rawProblem) ? rawProblem : null;
  if (typeof offered !== "boolean" || typeof file !== "string") return null;
  if (state === null && problem === null) return null;
  return { offered, state, problem, file };
}

/**
 * The switch that lets Kimi Code run as a team session: Kimi takes hooks only from the person's
 * own configuration, so Hangar writes its entry there only on request. Nothing without Kimi Code.
 */
export function KimiHookSetting({ onChanged }: { onChanged: () => void }) {
  const t = useT();
  const [hook, setHook] = useState<KimiHook | null>(null);
  const [failed, setFailed] = useState<Problem | null>(null);
  useEffect(() => {
    let current = true;
    api
      .kimiHook()
      .then((value) => {
        if (current) setHook(parseKimiHook(value));
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  if (hook?.offered !== true) return null;

  const change = (on: boolean) => {
    setFailed(null);
    api
      .setKimiHook(on)
      .then((value) => {
        setHook(parseKimiHook(value));
        onChanged();
      })
      .catch((error: unknown) => {
        setFailed(isProblem(error) ? error : "writeFailed");
      });
  };

  const notes = [
    t("settings.kimiHookHelp"),
    t("settings.kimiHookFile", { file: hook.file }),
    ...(hook.state === "changed" ? [t("settings.kimiHookChanged")] : []),
  ];
  return (
    <SettingsGroup setting="kimiHook">
      {hook.problem === null ? (
        <>
          <SwitchRow
            label={t("settings.kimiHook")}
            help={<span className="selectable">{notes.join(" ")}</span>}
            checked={hook.state !== "off"}
            onChange={change}
          />
          {failed !== null && (
            <p className="selectable setting-help error-text" role="status">
              {t(PROBLEMS[failed], { file: hook.file })}
            </p>
          )}
        </>
      ) : (
        // No switch over a file Hangar will not write.
        <p className="selectable setting-help error-text" role="status">
          {t(PROBLEMS[hook.problem], { file: hook.file })}
        </p>
      )}
    </SettingsGroup>
  );
}
