// What a new agent session asks the backend for besides its program's arguments: HANGAR.md as an
// extra instruction and, in a worktree Hangar has just created, a first prompt that checks the
// base branch upstream. The backend applies each only where the program takes it.

import type { Profile, SessionModel, SkillRef, StartOptions, StartPrompt } from "./api";
import type { Settings } from "./settings";

/**
 * `freshWorktree`: the session starts in a worktree made for it right now. Restored and restarted
 * sessions pass `false`: they continue a conversation and must not be asked again. `model`: the
 * model chosen at the start (ADR 0022), passed again on restore and restart.
 */
export function startOptions(
  settings: Pick<Settings, "hangarMd" | "worktreeUpstreamCheck">,
  freshWorktree: boolean,
  subAgent: string | null = null,
  model: SessionModel | null = null,
  /** A skills-area task (ADR 0039): its prompt replaces the worktree check. */
  skillTask: { prompt: StartPrompt; skill: SkillRef } | null = null,
): StartOptions {
  return {
    instructions: settings.hangarMd,
    startPrompt:
      skillTask?.prompt ?? (freshWorktree && settings.worktreeUpstreamCheck ? "worktree" : null),
    ...(subAgent === null ? {} : { subAgent }),
    ...(model === null ? {} : { model }),
    ...(skillTask === null ? {} : { skill: skillTask.skill }),
  };
}

/** Names of the installed programs that receive HANGAR.md as found on this machine. */
export function instructionsReached(
  profiles: readonly Pick<Profile, "name" | "installed" | "instructions">[],
): string[] {
  return profiles
    .filter((profile) => profile.installed && profile.instructions === "yes")
    .map((profile) => profile.name);
}

/**
 * Names of the installed programs that take HANGAR.md but cannot get it as found on this machine
 * (an npm cmd.exe launcher such as `codex.cmd`), for the quiet line in Settings; empty when it
 * reaches every program that takes it.
 */
export function instructionsUnavailable(
  profiles: readonly Pick<Profile, "name" | "installed" | "instructions">[],
): string[] {
  return profiles
    .filter((profile) => profile.installed && profile.instructions === "launcher")
    .map((profile) => profile.name);
}
