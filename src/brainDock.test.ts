import { describe, expect, it } from "vitest";

import {
  bodyView,
  brainPlaces,
  brainQueryFor,
  chooseBrainFolder,
  chosenPlace,
  DEFAULT_BRAIN_DOCK,
  dockBrain,
  focusQuery,
  MAX_BRAIN_PLACES,
  minimapState,
  parseBrainDock,
  undockBrain,
} from "./brainDock";
import { DEFAULT_LAYOUT, parseLayout } from "./layout";
import { resetWebgl2Probe, webgl2Available } from "./brainSupport";

const sessions = [
  { id: 1, cwd: "C:\\work\\shop" },
  { id: 2, cwd: "C:\\work\\docs" },
  { id: 3, cwd: "c:/work/shop/" },
  { id: 4, cwd: "C:\\Users\\me", kind: "update" },
  { id: 5, cwd: " " },
];

describe("brainPlaces", () => {
  it("lists the active session's folder first, each folder once, then recent and favorites", () => {
    const places = brainPlaces(sessions, 2, ["C:\\work\\old", "C:\\work\\shop"], ["D:\\fav"]);
    expect(places).toEqual([
      { cwd: "C:\\work\\docs", name: "docs", sessionId: 2 },
      { cwd: "C:\\work\\shop", name: "shop", sessionId: 1 },
      { cwd: "C:\\work\\old", name: "old", sessionId: null },
      { cwd: "D:\\fav", name: "fav", sessionId: null },
    ]);
  });

  it("stops at the limit", () => {
    const recent = Array.from({ length: 40 }, (_, index) => `/home/a/p${String(index)}`);
    expect(brainPlaces([], null, recent, [])).toHaveLength(MAX_BRAIN_PLACES);
  });
});

describe("the chosen project", () => {
  const places = brainPlaces(sessions, 1, ["C:\\work\\old"], []);

  it("keeps the person's choice, else takes the first place", () => {
    expect(chosenPlace(places, "c:/work/old")?.cwd).toBe("C:\\work\\old");
    expect(chosenPlace(places, null)?.cwd).toBe("C:\\work\\shop");
    expect(chosenPlace([], null)).toBeNull();
  });

  it("takes the first place when the chosen folder left the list (the backend refuses it)", () => {
    expect(chosenPlace(places, "C:\\work\\gone")).toEqual(places[0]);
    expect(chosenPlace([], "C:\\work\\gone")).toBeNull();
  });
});

describe("docking", () => {
  it("docks, follows a new choice and undocks without forgetting the project", () => {
    const docked = dockBrain(DEFAULT_BRAIN_DOCK, "C:\\work\\shop");
    expect(docked).toEqual({ docked: true, folder: "C:\\work\\shop" });
    const moved = chooseBrainFolder(docked, "C:\\work\\docs");
    expect(moved).toEqual({ docked: true, folder: "C:\\work\\docs" });
    expect(chooseBrainFolder(moved, "c:/work/docs/")).toBe(moved);
    expect(undockBrain(moved)).toEqual({ docked: false, folder: "C:\\work\\docs" });
    expect(undockBrain(DEFAULT_BRAIN_DOCK)).toBe(DEFAULT_BRAIN_DOCK);
  });

  it("survives a restart through the layout, and broken values fall back", () => {
    const stored = { ...DEFAULT_LAYOUT, brain: { docked: true, folder: "/home/a/p" } };
    expect(parseLayout(JSON.stringify(stored)).brain).toEqual({
      docked: true,
      folder: "/home/a/p",
    });
    expect(parseLayout(JSON.stringify({ sidebarWidth: 330 })).brain).toEqual(DEFAULT_BRAIN_DOCK);
    expect(parseBrainDock({ docked: "yes", folder: 3 })).toEqual(DEFAULT_BRAIN_DOCK);
    expect(parseBrainDock({ docked: true, folder: "   " })).toEqual({
      docked: true,
      folder: null,
    });
    expect(parseBrainDock([])).toEqual(DEFAULT_BRAIN_DOCK);
  });

  it("shows the minimap only where it can, and rests it while the big view is open", () => {
    const base = {
      dock: { docked: true, folder: "/p" },
      offered: true,
      collapsed: false,
      brainOpen: false,
      hasPlace: true,
    };
    expect(minimapState(base)).toBe("live");
    expect(minimapState({ ...base, brainOpen: true })).toBe("aside");
    expect(minimapState({ ...base, collapsed: true })).toBe("none");
    expect(minimapState({ ...base, offered: false })).toBe("none");
    expect(minimapState({ ...base, hasPlace: false })).toBe("none");
    expect(minimapState({ ...base, dock: DEFAULT_BRAIN_DOCK })).toBe("none");
  });
});

describe("the body", () => {
  it("shows the brain over the home view and the sessions", () => {
    expect(bodyView(true, true)).toBe("brain");
    expect(bodyView(true, false)).toBe("brain");
    expect(bodyView(false, true)).toBe("home");
    expect(bodyView(false, false)).toBe("sessions");
  });
});

describe("webgl2Available", () => {
  it("asks once and gives the probe's context back", () => {
    resetWebgl2Probe();
    let lost = 0;
    let asked = 0;
    const context = {
      getExtension: () => ({
        loseContext: () => {
          lost += 1;
        },
      }),
    };
    const probe = () => {
      asked += 1;
      return context;
    };
    expect(webgl2Available(probe)).toBe(true);
    expect(webgl2Available(probe)).toBe(true);
    expect(asked).toBe(1);
    expect(lost).toBe(1);
    resetWebgl2Probe();
    expect(webgl2Available(() => null)).toBe(false);
    resetWebgl2Probe();
  });
});

describe("a file shown from the crew", () => {
  it("searches the path below the project, as the neurons name it", () => {
    expect(brainQueryFor("E:\\Work\\app\\src\\main.ts", "e:\\work\\app\\")).toBe("src/main.ts");
    expect(brainQueryFor("/home/me/app/src/main.ts", "/home/me/app")).toBe("src/main.ts");
    // Case counts outside Windows.
    expect(brainQueryFor("/home/me/App/src/main.ts", "/home/me/app")).toBe("main.ts");
  });

  it("falls back to the file name outside the project", () => {
    expect(brainQueryFor("C:\\other\\notes.md", "E:\\Work\\app")).toBe("notes.md");
    expect(brainQueryFor("notes.md", "")).toBe("notes.md");
  });

  it("sets the search once per request, also for the same file again", () => {
    const first = { query: "src/main.ts", token: 1 };
    expect(focusQuery(null, null)).toBeNull();
    expect(focusQuery(first, null)).toBe("src/main.ts");
    expect(focusQuery(first, 1)).toBeNull();
    expect(focusQuery({ query: "src/main.ts", token: 2 }, 1)).toBe("src/main.ts");
  });
});
