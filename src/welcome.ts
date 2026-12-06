// The guided first start (three steps: folder, agent, first session). Shown once on a new
// installation; whoever has stored settings already knows Hangar and is never asked. The mark
// "done" is written when the dialog first appears, so a crash or a reload does not bring it back.
// Display only, so it lives in localStorage like the version last seen.

import type { Profile } from "./api";
import { shellKind } from "./pathQuote";

export const WELCOME_STORAGE_KEY = "hangar.welcomeDone";

/** At most this many programs are offered for a one-click install; the first start stays calm. */
export const MAX_INSTALLABLE = 4;

export function loadWelcomeDone(): boolean {
  try {
    return localStorage.getItem(WELCOME_STORAGE_KEY) !== null;
  } catch {
    // Without storage the dialog could come back on every start: better never.
    return true;
  }
}

export function saveWelcomeDone(): void {
  try {
    localStorage.setItem(WELCOME_STORAGE_KEY, "1");
  } catch {
    // Nothing to keep it in; loadWelcomeDone then answers "done" anyway.
  }
}

/** A new installation: no settings were stored before this start, and it was not shown yet. */
export function needsWelcome(knownUser: boolean, done: boolean): boolean {
  return !knownUser && !done;
}

export interface WelcomeAgents {
  /** Installed agent programs, in the list's order. */
  ready: Profile[];
  /** Catalog agents that are missing and that Hangar can install itself, first few only. */
  installable: Profile[];
}

/** Agents only: a shell is not what the guided start is about. */
export function welcomeAgents(profiles: readonly Profile[]): WelcomeAgents {
  const agents = profiles.filter((profile) => shellKind(profile.command) === "agent");
  return {
    ready: agents.filter((profile) => profile.installed),
    installable: agents
      .filter(
        (profile) =>
          !profile.installed && profile.source === "catalog" && profile.installable === true,
      )
      .slice(0, MAX_INSTALLABLE),
  };
}

/** The agent the second step marks: the chosen one while it is still installed, else the first. */
export function chosenAgent(ready: readonly Profile[], chosenId: string | null): Profile | null {
  return ready.find((profile) => profile.id === chosenId) ?? ready[0] ?? null;
}
