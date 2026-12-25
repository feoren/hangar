import { describe, expect, it } from "vitest";

import type { SessionInfo } from "./api";
import {
  backgroundSessions,
  initialSessions,
  moveItem,
  numberedTitle,
  runningUpdateId,
  sessionsReducer,
  startedFresh,
  type SessionsState,
} from "./sessions";

function session(id: number): SessionInfo {
  return {
    id,
    profileId: "pwsh",
    title: `S${String(id)}`,
    cwd: "C:\\",
    status: "running",
    exitCode: null,
    createdAt: 0,
  };
}

function withSessions(ids: number[], activeId: number | null): SessionsState {
  return { sessions: ids.map(session), activeId };
}

describe("sessionsReducer", () => {
  it("pulls a link group's members together at the topmost member's place", () => {
    const state = withSessions([1, 2, 3, 4], 3);
    const gathered = sessionsReducer(state, { type: "gathered", ids: [4, 2] });
    expect(gathered.sessions.map((s) => s.id)).toEqual([1, 2, 4, 3]);
    expect(gathered.activeId).toBe(3);
    // Members that stand together already: nothing changes.
    expect(sessionsReducer(gathered, { type: "gathered", ids: [2, 4] })).toBe(gathered);
    expect(sessionsReducer(state, { type: "gathered", ids: [9] })).toBe(state);
  });

  it("adds a session to its program's agent group, so the list follows the sidebar", () => {
    const claude = (id: number) => ({ ...session(id), profileId: "claude" });
    let state: SessionsState = initialSessions;
    for (const next of [claude(1), session(2), claude(3)]) {
      state = sessionsReducer(state, { type: "added", session: next });
    }
    expect(state.sessions.map((s) => s.id)).toEqual([1, 3, 2]);
    // Cycling walks the sidebar's order: from 3 on to the shell below it.
    expect(sessionsReducer(state, { type: "cycled", step: 1 }).activeId).toBe(2);
    // A move across the agent group's border lands back inside the group.
    expect(
      sessionsReducer(state, { type: "moved", id: 2, index: 0 }).sessions.map((s) => s.id),
    ).toEqual([1, 3, 2]);
  });

  it("follows the project grouping once regrouped, and back", () => {
    const at = (id: number, profileId: string, cwd: string) => ({
      ...session(id),
      profileId,
      cwd,
    });
    let state: SessionsState = initialSessions;
    for (const next of [
      at(1, "claude", "C:\\a"),
      at(2, "pwsh", "C:\\b"),
      at(3, "codex", "C:\\a"),
    ]) {
      state = sessionsReducer(state, { type: "added", session: next });
    }
    expect(state.sessions.map((s) => s.id)).toEqual([1, 2, 3]);
    const byProject = sessionsReducer(state, { type: "regrouped", by: "project" });
    expect(byProject.grouping).toBe("project");
    expect(byProject.sessions.map((s) => s.id)).toEqual([1, 3, 2]);
    expect(sessionsReducer(byProject, { type: "regrouped", by: "project" })).toBe(byProject);
    // New sessions join their folder's group; moves stay within it.
    const added = sessionsReducer(byProject, {
      type: "added",
      session: at(4, "claude", "c:\\b\\"),
    });
    expect(added.sessions.map((s) => s.id)).toEqual([1, 3, 2, 4]);
    expect(added.grouping).toBe("project");
    // To the very top would pull its folder's group up: refused.
    expect(sessionsReducer(added, { type: "moved", id: 4, index: 0 })).toBe(added);
    const moved = sessionsReducer(added, { type: "moved", id: 4, index: 2 });
    expect(moved.sessions.map((s) => s.id)).toEqual([1, 3, 4, 2]);
    // The grouping survives removing the active session.
    expect(sessionsReducer(moved, { type: "removed", id: 4 }).grouping).toBe("project");
    const back = sessionsReducer(moved, { type: "regrouped", by: "program" });
    expect(back.sessions.map((s) => s.id)).toEqual([1, 4, 3, 2]);
  });

  it("replaces a session in the same place and keeps the selection", () => {
    const state = withSessions([1, -1, 2], -1);
    const next = sessionsReducer(state, { type: "replaced", oldId: -1, session: session(7) });
    expect(next.sessions.map((s) => s.id)).toEqual([1, 7, 2]);
    expect(next.activeId).toBe(7);
    const other = sessionsReducer(withSessions([1, -1], 1), {
      type: "replaced",
      oldId: -1,
      session: session(7),
    });
    expect(other.activeId).toBe(1);
    // Unknown old ID or new ID already taken: change nothing.
    expect(sessionsReducer(state, { type: "replaced", oldId: 9, session: session(7) })).toBe(state);
    expect(sessionsReducer(state, { type: "replaced", oldId: -1, session: session(2) })).toBe(
      state,
    );
  });

  it("a new session is appended and becomes active", () => {
    const state = sessionsReducer(initialSessions, { type: "added", session: session(1) });
    expect(state.sessions.map((s) => s.id)).toEqual([1]);
    expect(state.activeId).toBe(1);
  });

  it("adding twice changes nothing", () => {
    const state = withSessions([1], 1);
    expect(sessionsReducer(state, { type: "added", session: session(1) })).toBe(state);
  });

  it("exit sets status and code", () => {
    const state = sessionsReducer(withSessions([1, 2], 1), { type: "exited", id: 2, code: 3 });
    expect(state.sessions[1]).toMatchObject({ status: "exited", exitCode: 3 });
    expect(state.sessions[0]?.status).toBe("running");
  });

  it("an update replaces the session", () => {
    const renamed = { ...session(1), title: "Renamed" };
    const state = sessionsReducer(withSessions([1], 1), { type: "updated", session: renamed });
    expect(state.sessions[0]?.title).toBe("Renamed");
  });

  it("closing the active session activates the next one", () => {
    const state = sessionsReducer(withSessions([1, 2, 3], 2), { type: "removed", id: 2 });
    expect(state.sessions.map((s) => s.id)).toEqual([1, 3]);
    expect(state.activeId).toBe(3);
  });

  it("closing the active session at the end activates the previous one", () => {
    const state = sessionsReducer(withSessions([1, 2, 3], 3), { type: "removed", id: 3 });
    expect(state.activeId).toBe(2);
  });

  it("closing the only session leaves nothing active", () => {
    const state = sessionsReducer(withSessions([1], 1), { type: "removed", id: 1 });
    expect(state).toEqual({ sessions: [], activeId: null });
  });

  it("closing an inactive session keeps the active one", () => {
    const state = sessionsReducer(withSessions([1, 2], 1), { type: "removed", id: 2 });
    expect(state.activeId).toBe(1);
  });

  it("activating unknown IDs is ignored", () => {
    const state = withSessions([1], 1);
    expect(sessionsReducer(state, { type: "activated", id: 9 })).toBe(state);
  });

  it("cycling wraps around", () => {
    let state = withSessions([1, 2, 3], 3);
    state = sessionsReducer(state, { type: "cycled", step: 1 });
    expect(state.activeId).toBe(1);
    state = sessionsReducer(state, { type: "cycled", step: -1 });
    expect(state.activeId).toBe(3);
    expect(sessionsReducer(initialSessions, { type: "cycled", step: 1 })).toBe(initialSessions);
  });

  it("restores sessions to their remembered slot, whatever order they arrive in", () => {
    let state = initialSessions;
    state = sessionsReducer(state, { type: "restored", session: session(12), order: 2 });
    state = sessionsReducer(state, { type: "added", session: session(50) });
    state = sessionsReducer(state, { type: "restored", session: session(10), order: 0 });
    state = sessionsReducer(state, { type: "restored", session: session(11), order: 1 });
    expect(state.sessions.map((s) => s.id)).toEqual([10, 11, 12, 50]);
    // The newly launched session became active; restored ones do not take that away from it.
    expect(state.activeId).toBe(50);
    const first = sessionsReducer(initialSessions, {
      type: "restored",
      session: session(3),
      order: 4,
    });
    expect(first.activeId).toBe(3);
    expect(sessionsReducer(first, { type: "restored", session: session(3), order: 0 })).toBe(first);
  });

  it("restores a workspace saved before agent groups in slot order within each group", () => {
    const claude = (id: number) => ({ ...session(id), profileId: "claude" });
    // Saved ungrouped: claude 1, shell 2, shell 3, claude 4; claude 4 was active, so it comes first.
    let state = initialSessions;
    state = sessionsReducer(state, { type: "restored", session: claude(4), order: 3 });
    state = sessionsReducer(state, { type: "restored", session: claude(1), order: 0 });
    state = sessionsReducer(state, { type: "restored", session: session(2), order: 1 });
    state = sessionsReducer(state, { type: "restored", session: session(3), order: 2 });
    expect(state.sessions.map((s) => s.id)).toEqual([1, 4, 2, 3]);
    // The same result whatever order the others arrive in.
    let other = sessionsReducer(initialSessions, {
      type: "restored",
      session: claude(4),
      order: 3,
    });
    other = sessionsReducer(other, { type: "restored", session: session(3), order: 2 });
    other = sessionsReducer(other, { type: "restored", session: session(2), order: 1 });
    other = sessionsReducer(other, { type: "restored", session: claude(1), order: 0 });
    expect(other.sessions.map((s) => s.id)).toEqual([1, 4, 2, 3]);
  });

  it("keeps the remembered slot on restart for sessions restored later", () => {
    let state = sessionsReducer(initialSessions, {
      type: "restored",
      session: session(10),
      order: 0,
    });
    state = sessionsReducer(state, { type: "replaced", oldId: 10, session: session(20) });
    expect(state.sessions[0]?.restoreOrder).toBe(0);
    state = sessionsReducer(state, { type: "restored", session: session(11), order: 1 });
    expect(state.sessions.map((s) => s.id)).toEqual([20, 11]);
  });

  it('remembers "ended by you" until a restart, even across renaming', () => {
    let state = withSessions([1, 2], 1);
    state = sessionsReducer(state, { type: "stopRequested", id: 1 });
    state = sessionsReducer(state, { type: "exited", id: 1, code: 1 });
    expect(state.sessions[0]?.stoppedByUser).toBe(true);
    const renamed = { ...session(1), title: "renamed", status: "exited", exitCode: 1 } as const;
    state = sessionsReducer(state, { type: "updated", session: renamed });
    expect(state.sessions[0]?.stoppedByUser).toBe(true);
    state = sessionsReducer(state, { type: "updated", session: session(1) });
    expect(state.sessions[0]?.stoppedByUser).toBeUndefined();
    expect(state.sessions[1]?.stoppedByUser).toBeUndefined();
  });

  it("clears the flag when stopping fails", () => {
    let state = withSessions([1], 1);
    state = sessionsReducer(state, { type: "stopRequested", id: 1 });
    state = sessionsReducer(state, { type: "stopFailed", id: 1 });
    expect(state.sessions[0]?.stoppedByUser).toBe(false);
    expect(sessionsReducer(state, { type: "stopFailed", id: 1 })).toBe(state);
    expect(sessionsReducer(state, { type: "stopRequested", id: 9 })).toBe(state);
  });
});

describe("session marker", () => {
  const marker = { color: "#e5534b", emoji: "\u{1F680}" };

  it("is set, kept across rename and restart, and removed when empty", () => {
    let state = sessionsReducer(withSessions([1, 2], 1), { type: "marked", id: 2, marker });
    expect(state.sessions[1]?.marker).toEqual(marker);
    state = sessionsReducer(state, {
      type: "updated",
      session: { ...session(2), title: "Renamed" },
    });
    expect(state.sessions[1]?.marker).toEqual(marker);
    state = sessionsReducer(state, {
      type: "marked",
      id: 2,
      marker: { color: null, emoji: null },
    });
    expect(state.sessions[1]).not.toHaveProperty("marker");
  });

  it("ignores unknown sessions", () => {
    const state = withSessions([1], 1);
    expect(sessionsReducer(state, { type: "marked", id: 9, marker })).toBe(state);
  });

  it("comes back with a restored session and survives a placeholder replacement", () => {
    let state = sessionsReducer(initialSessions, {
      type: "restored",
      session: session(-1),
      order: 0,
      marker,
    });
    expect(state.sessions[0]?.marker).toEqual(marker);
    state = sessionsReducer(state, { type: "replaced", oldId: -1, session: session(5) });
    expect(state.sessions[0]?.marker).toEqual(marker);
  });
});

describe("worktree", () => {
  const worktree = {
    path: "/data/worktrees/app-1a2b3c4d/claude-a1b2c3",
    branch: "hangar/claude-a1b2c3",
    repoRoot: "/src/app",
  };

  it("stays with the session across rename, restart and a placeholder replacement", () => {
    let state = sessionsReducer(initialSessions, { type: "added", session: session(1), worktree });
    expect(state.sessions[0]?.worktree).toEqual(worktree);
    state = sessionsReducer(state, { type: "updated", session: { ...session(1), title: "New" } });
    expect(state.sessions[0]?.worktree).toEqual(worktree);

    let restored = sessionsReducer(initialSessions, {
      type: "restored",
      session: session(-1),
      order: 0,
      worktree,
    });
    restored = sessionsReducer(restored, { type: "replaced", oldId: -1, session: session(5) });
    expect(restored.sessions[0]?.worktree).toEqual(worktree);
  });

  it("is absent for ordinary sessions", () => {
    const state = sessionsReducer(initialSessions, { type: "added", session: session(1) });
    expect("worktree" in (state.sessions[0] ?? {})).toBe(false);
  });

  it("worktree sessions sit in their program's group, in the order they came", () => {
    const claude = (id: number) => ({ ...session(id), profileId: "claude" });
    let state = sessionsReducer(initialSessions, { type: "added", session: session(1), worktree });
    state = sessionsReducer(state, { type: "added", session: claude(2) });
    state = sessionsReducer(state, { type: "added", session: session(3) });
    state = sessionsReducer(state, { type: "added", session: claude(4), worktree });
    expect(state.sessions.map((s) => s.id)).toEqual([1, 3, 2, 4]);
    expect(state.activeId).toBe(4);

    // Within a group, a worktree session moves past an ordinary one like any other row.
    const up = sessionsReducer(state, { type: "moved", id: 3, index: 0 });
    expect(up.sessions.map((s) => s.id)).toEqual([3, 1, 2, 4]);
    // Across the border, a session stays in its own group.
    expect(sessionsReducer(state, { type: "moved", id: 4, index: 0 })).toBe(state);

    let restored = sessionsReducer(initialSessions, {
      type: "restored",
      session: session(7),
      order: 0,
      worktree,
    });
    restored = sessionsReducer(restored, { type: "restored", session: session(8), order: 1 });
    expect(restored.sessions.map((s) => s.id)).toEqual([7, 8]);
  });

  it("restores worktree and ordinary sessions in slot order, however the starts finish", () => {
    // Saved slots 0..3: worktree, ordinary, worktree, ordinary; the starts finish as 3, 0, 1, 2.
    const slots: { id: number; order: number; own: boolean }[] = [
      { id: 13, order: 3, own: false },
      { id: 10, order: 0, own: true },
      { id: 11, order: 1, own: false },
      { id: 12, order: 2, own: true },
    ];
    let state = initialSessions;
    for (const slot of slots) {
      state = sessionsReducer(state, {
        type: "restored",
        session: session(slot.id),
        order: slot.order,
        ...(slot.own ? { worktree } : {}),
      });
    }
    expect(state.sessions.map((s) => s.id)).toEqual([10, 11, 12, 13]);
  });
});

describe("numberedTitle", () => {
  it("keeps free names unchanged", () => {
    expect(numberedTitle("PowerShell 7", [])).toBe("PowerShell 7");
    expect(numberedTitle("PowerShell 7", ["Claude Code"])).toBe("PowerShell 7");
  });

  it("numbers identical programs from 2 and fills gaps", () => {
    expect(numberedTitle("PowerShell 7", ["PowerShell 7"])).toBe("PowerShell 7 (2)");
    expect(numberedTitle("PowerShell 7", ["powershell 7 ", "PowerShell 7 (2)"])).toBe(
      "PowerShell 7 (3)",
    );
    expect(numberedTitle("Codex", ["Codex", "Codex (3)"])).toBe("Codex (2)");
  });

  it("reuses a base name that became free", () => {
    expect(numberedTitle("Codex", ["Codex (2)"])).toBe("Codex");
  });
});

describe("backgroundSessions", () => {
  it("counts only running sessions the UI does not know", () => {
    const running = [
      session(1),
      session(2),
      { ...session(3), status: "exited", exitCode: 0 } as const,
      { ...session(4), status: "starting" } as const,
    ];
    expect(backgroundSessions(running, new Set([2])).map((s) => s.id)).toEqual([1, 4]);
    expect(backgroundSessions(running, new Set([1, 2, 4]))).toEqual([]);
    expect(backgroundSessions([], new Set())).toEqual([]);
  });
});

describe("runningUpdateId", () => {
  it("finds only a running update session of the same program", () => {
    const agent = { ...session(1), profileId: "codex" };
    const done = {
      ...session(2),
      profileId: "codex",
      kind: "update" as const,
      status: "exited" as const,
    };
    const other = { ...session(3), profileId: "claude", kind: "update" as const };
    expect(runningUpdateId([agent, done, other], "codex")).toBeNull();
    expect(runningUpdateId([], "codex")).toBeNull();
    const running = {
      ...session(4),
      profileId: "codex",
      kind: "update" as const,
      status: "starting" as const,
    };
    expect(runningUpdateId([agent, done, other, running], "codex")).toBe(4);
    expect(runningUpdateId([agent, done, other, running], "claude")).toBe(3);
  });
});

describe("moving sessions", () => {
  const ids = (state: SessionsState) => state.sessions.map((s) => s.id);

  it("moves a session to the new place and keeps the active one", () => {
    const state = withSessions([1, 2, 3, 4], 2);
    const down = sessionsReducer(state, { type: "moved", id: 1, index: 2 });
    expect(ids(down)).toEqual([2, 3, 1, 4]);
    expect(down.activeId).toBe(2);
    const up = sessionsReducer(state, { type: "moved", id: 4, index: 0 });
    expect(ids(up)).toEqual([4, 1, 2, 3]);
  });

  it("clamps the place to the list", () => {
    expect(
      ids(sessionsReducer(withSessions([1, 2, 3], 1), { type: "moved", id: 1, index: 9 })),
    ).toEqual([2, 3, 1]);
    expect(
      ids(sessionsReducer(withSessions([1, 2, 3], 1), { type: "moved", id: 3, index: -2 })),
    ).toEqual([3, 1, 2]);
  });

  it("changes nothing for the same place or an unknown session", () => {
    const state = withSessions([1, 2, 3], 1);
    expect(sessionsReducer(state, { type: "moved", id: 2, index: 1 })).toBe(state);
    expect(sessionsReducer(state, { type: "moved", id: 7, index: 0 })).toBe(state);
  });

  it("switches with Ctrl+Tab in the new order", () => {
    let state = sessionsReducer(withSessions([1, 2, 3], 1), { type: "moved", id: 3, index: 1 });
    state = sessionsReducer(state, { type: "cycled", step: 1 });
    expect(state.activeId).toBe(3);
  });

  it("moves plain items too", () => {
    const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(moveItem(items, 2, 0)?.map((item) => item.id)).toEqual([2, 1, 3]);
    expect(moveItem(items, 2, 1)).toBeNull();
  });
});

describe("conversation id", () => {
  const X = "9b2c7e1a-0d4f-4c3b-8a6e-5f1d2c3b4a59";
  const Y = "e3a1c2b4-5d6f-4a7b-9c8d-0e1f2a3b4c5d";
  const claude = (id: number): SessionInfo => ({
    ...session(id),
    profileId: "claude",
    resumed: true,
    cliSessionId: X,
    subAgents: true,
  });

  it("follows a resume fallback, which also ends the resumed state", () => {
    const state: SessionsState = { sessions: [claude(1), session(2)], activeId: 1 };
    const next = sessionsReducer(state, {
      type: "fellBack",
      id: 1,
      cliSessionId: Y,
      subAgents: false,
    });
    expect(next.sessions[0]).toMatchObject({ cliSessionId: Y, subAgents: false, resumed: false });
    expect(next.sessions[1]).toBe(state.sessions[1]);
  });

  it("ignores a fallback for an unknown session and one that changes nothing", () => {
    const state: SessionsState = {
      sessions: [{ ...claude(1), resumed: false }],
      activeId: 1,
    };
    expect(
      sessionsReducer(state, { type: "fellBack", id: 9, cliSessionId: Y, subAgents: true }),
    ).toBe(state);
    expect(
      sessionsReducer(state, { type: "fellBack", id: 1, cliSessionId: X, subAgents: true }),
    ).toBe(state);
  });

  it("follows the program into another conversation and stays resumed", () => {
    const state: SessionsState = { sessions: [claude(1), session(2)], activeId: 1 };
    const next = sessionsReducer(state, {
      type: "conversationChanged",
      id: 1,
      cliSessionId: Y,
      subAgents: true,
    });
    expect(next.sessions[0]).toEqual({ ...claude(1), cliSessionId: Y });
    expect(next.sessions[1]).toBe(state.sessions[1]);
  });

  it("takes the new id of a restart and keeps the marker", () => {
    const state = sessionsReducer(
      { sessions: [claude(1)], activeId: 1 },
      { type: "marked", id: 1, marker: { color: "#e5534b", emoji: null } },
    );
    const next = sessionsReducer(state, {
      type: "updated",
      session: { ...claude(1), cliSessionId: Y, resumed: false },
    });
    expect(next.sessions[0]?.cliSessionId).toBe(Y);
    expect(next.sessions[0]?.marker).toEqual({ color: "#e5534b", emoji: null });
  });
});

describe("pinned sessions (ADR 0042)", () => {
  const ids = (state: SessionsState) => state.sessions.map((s) => s.id);

  it("moves a pinned session to the top of its group and back to its group's end", () => {
    const state = withSessions([1, 2, 3], 1);
    const pinned = sessionsReducer(state, { type: "pinned", id: 3, pinned: true });
    expect(ids(pinned)).toEqual([3, 1, 2]);
    expect(pinned.sessions[0]?.pinned).toBe(true);
    const released = sessionsReducer(pinned, { type: "pinned", id: 3, pinned: false });
    // Unpinned, it stays where it stands among the unpinned ones: first of them.
    expect(ids(released)).toEqual([3, 1, 2]);
    expect(released.sessions[0]?.pinned).toBeUndefined();
  });

  it("keeps the order among several pinned sessions", () => {
    let state = withSessions([1, 2, 3, 4], 1);
    state = sessionsReducer(state, { type: "pinned", id: 4, pinned: true });
    state = sessionsReducer(state, { type: "pinned", id: 2, pinned: true });
    expect(ids(state)).toEqual([4, 2, 1, 3]);
  });

  it("pins within the session's own group only", () => {
    const other = { ...session(2), profileId: "claude" };
    const state: SessionsState = { sessions: [session(1), other, session(3)], activeId: 1 };
    const pinned = sessionsReducer(state, { type: "pinned", id: 3, pinned: true });
    // The pwsh group (1, 3) puts 3 first, the claude group keeps its place after it.
    expect(ids(pinned)).toEqual([3, 1, 2]);
  });

  it("changes nothing when the pin is already as asked or the session is unknown", () => {
    const state = withSessions([1, 2], 1);
    expect(sessionsReducer(state, { type: "pinned", id: 1, pinned: false })).toBe(state);
    expect(sessionsReducer(state, { type: "pinned", id: 9, pinned: true })).toBe(state);
  });

  it("does not let a move carry a session across the pins", () => {
    let state = withSessions([1, 2, 3], 1);
    state = sessionsReducer(state, { type: "pinned", id: 1, pinned: true });
    // Dragging an unpinned session to the top lands it first among the unpinned, below the pin.
    expect(ids(sessionsReducer(state, { type: "moved", id: 3, index: 0 }))).toEqual([1, 3, 2]);
    // Dragging the pinned one to the bottom leaves it on top.
    expect(ids(sessionsReducer(state, { type: "moved", id: 1, index: 2 }))).toEqual([1, 2, 3]);
  });

  it("puts a new session below the pinned ones", () => {
    let state = withSessions([1, 2], 1);
    state = sessionsReducer(state, { type: "pinned", id: 2, pinned: true });
    state = sessionsReducer(state, { type: "added", session: session(3) });
    expect(ids(state)).toEqual([2, 1, 3]);
  });

  it("keeps the pin when the backend updates or replaces the session", () => {
    let state = withSessions([1, 2], 1);
    state = sessionsReducer(state, { type: "pinned", id: 2, pinned: true });
    state = sessionsReducer(state, { type: "updated", session: { ...session(2), title: "New" } });
    expect(state.sessions[0]).toMatchObject({ id: 2, title: "New", pinned: true });
    state = sessionsReducer(state, { type: "replaced", oldId: 2, session: session(7) });
    expect(state.sessions[0]).toMatchObject({ id: 7, pinned: true });
  });

  it("restores a pinned session at the top of its group", () => {
    let state = initialSessions;
    state = sessionsReducer(state, { type: "restored", session: session(1), order: 0 });
    state = sessionsReducer(state, {
      type: "restored",
      session: session(2),
      order: 1,
      pinned: true,
    });
    expect(ids(state)).toEqual([2, 1]);
  });
});

describe("startedFresh", () => {
  const model = { source: "ollama", id: "m" } as const;
  const resumes = { resumeArgs: ["--continue"] };

  it("tells of a program that did not resume because of its chosen model", () => {
    expect(startedFresh({ resumed: false }, model, resumes)).toBe(true);
    expect(startedFresh({}, model, resumes)).toBe(true);
  });

  it("is quiet when it resumed, has no chosen model or cannot resume at all", () => {
    expect(startedFresh({ resumed: true }, model, resumes)).toBe(false);
    expect(startedFresh({ resumed: false }, null, resumes)).toBe(false);
    expect(startedFresh({ resumed: false }, model, { resumeArgs: null })).toBe(false);
    expect(startedFresh({ resumed: false }, model, { resumeArgs: [] })).toBe(false);
    expect(startedFresh({ resumed: false }, model, undefined)).toBe(false);
  });
});
