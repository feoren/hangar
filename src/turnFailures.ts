// Turns of Claude Code that ended on an API error, as its `StopFailure` notice hook tells the
// backend (ADR 0016): the session shows a short notice until its next prompt or until the person
// closes it. The backend keeps the server's words cleaned and cut (turn_failures.rs); here they
// are only checked and turned into the notice's text. Pure.

import type { MessageKey, Translate } from "./i18n";

/** The kinds of API error Claude Code names in `StopFailure`'s `error` field. */
export const FAILURE_KINDS = [
  "rate_limit",
  "authentication_failed",
  "oauth_org_not_allowed",
  "account_on_hold",
  "billing_error",
  "invalid_request",
  "model_not_found",
  "server_error",
  "max_output_tokens",
  "cloud_credential_error",
  "unknown",
] as const;

export type FailureKind = (typeof FAILURE_KINDS)[number];

export interface TurnFailure {
  kind: FailureKind;
  /** The server's own words, already cleaned and cut by the backend; `null`: none came. */
  detail: string | null;
  /** The local server's chat template refused the request: trying again does not help. */
  template: boolean;
}

/**
 * Longest detail accepted, in UTF-16 units: the backend's 300 characters plus its ellipsis, each
 * at most two units.
 */
const MAX_DETAIL_UNITS = 2 * 301;

function isKind(value: unknown): value is FailureKind {
  return FAILURE_KINDS.some((kind) => kind === value);
}

/** The backend's answer to `turn_failures`, by session id; malformed entries are left out. */
export function parseTurnFailures(value: unknown): ReadonlyMap<number, TurnFailure> {
  const failures = new Map<number, TurnFailure>();
  if (!Array.isArray(value)) return failures;
  const entries: readonly unknown[] = value;
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const id: unknown = Reflect.get(entry, "id");
    const kind: unknown = Reflect.get(entry, "kind");
    const detail: unknown = Reflect.get(entry, "detail");
    const template: unknown = Reflect.get(entry, "template");
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) continue;
    if (!isKind(kind) || typeof template !== "boolean") continue;
    const text =
      typeof detail === "string" && detail.trim() !== "" && detail.length <= MAX_DETAIL_UNITS
        ? detail
        : null;
    failures.set(id, { kind, detail: text, template });
  }
  return failures;
}

/**
 * The notice's sentence: for a refusing chat template what to do instead of trying again,
 * otherwise that the provider or server failed and in what way.
 */
export function failureText(failure: TurnFailure, t: Translate): string {
  if (failure.template) return t("turnFailure.template");
  const key: MessageKey = `turnFailure.kind.${failure.kind}` as const;
  const kind = t(key);
  return t("turnFailure.general", { kind });
}
