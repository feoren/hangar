// @vitest-environment happy-dom

// Component test for the crew beside a terminal. Which sub-agents stand in it, their order and
// texts are covered by crew.test.ts and crewText.test.ts; this file covers the wiring: clicks, the
// "more" and "View" buttons, the accessible name, the three sizes, the calm look, the team head,
// file chips, the two forms and the empty crew.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setCalm } from "./calm";
import { CrewColumn } from "./CrewColumn";
import { createTranslator, getCurrentLanguage, I18nContext, setCurrentLanguage } from "./i18n";
import { CREW_LIMITS, MAX_CREW, type CrewForm, type CrewSize, type MainAgentState } from "./crew";
import { EMPTY_VIEW, type SubAgent, type SubAgentView } from "./subAgents";

const view = vi.hoisted((): { current: SubAgentView } => ({
  current: { located: null, agents: [] },
}));

vi.mock("./useSubAgents", () => ({
  useSubAgentView: () => ({ view: view.current, error: null }),
}));

vi.mock("./AgentFigure", async (importOriginal) => {
  const original = await importOriginal<typeof import("./AgentFigure")>();
  return {
    ...original,
    useCrewFigure: () => ({ kind: "initial", letter: "E", color: "#336699" }),
  };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

function subAgent(id: string, patch: Partial<SubAgent> = {}): SubAgent {
  return {
    id,
    description: `Task ${id}`,
    agentType: "Explore",
    spawnDepth: 1,
    status: "running",
    startedAt: Date.now() - 5000,
    lastActivity: Date.now(),
    tool: "Grep",
    target: null,
    note: null,
    tokens: null,
    excerpt: null,
    cost: null,
    ...patch,
  };
}

type ShowFn = (sessionId: number, agentId: string | null, byKeyboard: boolean) => void;
type HideFn = () => void;
type LookFn = (sessionId: number, agentId: string) => void;
type FileFn = (sessionId: number, path: string) => void;
type FoldFn = (folded: boolean) => void;

interface Extra {
  size?: CrewSize;
  side?: "left" | "right";
  calmLook?: boolean;
  main?: MainAgentState | null;
  onLook?: LookFn;
  onFile?: FileFn;
  folded?: boolean;
  onFold?: FoldFn;
}

let host: HTMLElement;
let root: Root | null;

function mount(
  form: CrewForm,
  handlers: { onShow?: ShowFn; onHide?: HideFn } = {},
  picked: string | null = null,
  waiting: ReadonlySet<string> | null = null,
  extra: Extra = {},
) {
  const onShow = handlers.onShow ?? vi.fn<ShowFn>();
  const onHide = handlers.onHide ?? vi.fn<HideFn>();
  root = createRoot(host);
  const draw = (waiting: ReadonlySet<string> | null) => {
    root?.render(
      <I18nContext.Provider value={createTranslator("de")}>
        <CrewColumn
          form={form}
          // The figures size keeps the older tests' figure, bubble and stage.
          size={extra.size ?? "figures"}
          side={extra.side ?? "right"}
          calmLook={extra.calmLook ?? false}
          main={extra.main ?? null}
          onLook={extra.onLook}
          onFile={extra.onFile}
          folded={extra.folded ?? false}
          onFold={extra.onFold}
          sessionId={7}
          sessionTitle="Main session"
          cwd={null}
          watchKey="7:cli"
          hidden={new Set()}
          sessionWaits={waiting !== null}
          waiting={waiting ?? new Set()}
          picked={picked}
          onShow={onShow}
          onHide={onHide}
        />
      </I18nContext.Provider>,
    );
  };
  act(() => {
    draw(waiting);
  });
  /** Renders the same crew again with other waiting sub-agents. */
  const redraw = (next: ReadonlySet<string> | null) => {
    act(() => {
      draw(next);
    });
  };
  return { onShow, onHide, redraw };
}

/** A real mouse click has detail 1; a programmatic click() has 0, which counts as the keyboard. */
function mouseClick(element: HTMLElement | null | undefined) {
  element?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
}

function buttons(): HTMLButtonElement[] {
  return [...host.querySelectorAll<HTMLButtonElement>("button.crew-button")];
}

// The window's language, which the app sets from the settings and numbers follow.
const language = getCurrentLanguage();

beforeEach(() => {
  setCurrentLanguage("de");
  host = document.createElement("div");
  document.body.appendChild(host);
  view.current = { located: null, agents: [subAgent("a1")] };
});

afterEach(() => {
  setCalm(false);
  setCurrentLanguage(language);
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
  view.current = EMPTY_VIEW;
});

describe("CrewColumn", () => {
  it("renders nothing without entries", () => {
    view.current = EMPTY_VIEW;
    mount("column");
    expect(host.innerHTML).toBe("");
  });

  it("renders nothing when every sub-agent is history", () => {
    view.current = {
      located: null,
      agents: [subAgent("old", { status: "finished", lastActivity: Date.now() - 61_000 })],
    };
    mount("strip");
    expect(host.innerHTML).toBe("");
  });

  it("shows a click on a figure as onShow(session, agent, false)", () => {
    const { onShow } = mount("column");
    act(() => {
      mouseClick(buttons()[0]);
    });
    expect(onShow).toHaveBeenCalledTimes(1);
    expect(onShow).toHaveBeenCalledWith(7, "a1", false);
  });

  it("reports a keyboard activation (detail 0) as byKeyboard", () => {
    const { onShow } = mount("column");
    act(() => {
      buttons()[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    });
    expect(onShow).toHaveBeenCalledWith(7, "a1", true);
  });

  it("hides the crew with the hide button", () => {
    const { onHide, onShow } = mount("column");
    const hide = host.querySelector<HTMLButtonElement>("button.crew-hide");
    expect(hide?.textContent).toBe("Crew ausblenden");
    act(() => {
      hide?.click();
    });
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(onShow).not.toHaveBeenCalled();
  });

  it("offers no 'more' button up to the limit", () => {
    view.current = {
      located: null,
      agents: Array.from({ length: MAX_CREW }, (_, i) => subAgent(`a${String(i)}`)),
    };
    mount("column");
    expect(buttons()).toHaveLength(MAX_CREW);
    expect(host.querySelector(".crew-more")).toBeNull();
  });

  it("holds more sub-agents the smaller each one stands", () => {
    view.current = {
      located: null,
      agents: Array.from({ length: 12 }, (_, i) => subAgent(`a${String(i)}`)),
    };
    mount("column", {}, null, null, { size: "rows" });
    expect(buttons()).toHaveLength(CREW_LIMITS.rows);
    expect(host.querySelector("button.crew-more")?.textContent).toBe("+2 weitere");
    act(() => {
      root?.unmount();
    });
    mount("column", {}, null, null, { size: "cards" });
    expect(buttons()).toHaveLength(CREW_LIMITS.cards);
    act(() => {
      root?.unmount();
    });
    mount("strip", {}, null, null, { size: "rows" });
    expect(buttons()).toHaveLength(MAX_CREW);
  });

  it("offers the 'more' button from seven sub-agents on and opens the whole list", () => {
    view.current = {
      located: null,
      agents: Array.from({ length: MAX_CREW + 2 }, (_, i) => subAgent(`a${String(i)}`)),
    };
    const { onShow } = mount("column");
    expect(buttons()).toHaveLength(MAX_CREW);
    const more = host.querySelector<HTMLButtonElement>("button.crew-more");
    expect(more?.textContent).toBe("+2 weitere");
    act(() => {
      mouseClick(more);
    });
    expect(onShow).toHaveBeenCalledWith(7, null, false);
  });

  it("names a figure by name, state word, task, text and run time", () => {
    mount("column");
    const label = buttons()[0]?.getAttribute("aria-label") ?? "";
    const text = host.querySelector(".crew-bubble-text")?.textContent ?? "";
    expect(text).not.toBe("");
    expect(label).toMatch(new RegExp(`^Explore, Arbeitet, Task a1, ${text}, Laufzeit 0:0[0-9]$`));
  });

  it("shows the whole name, state word, task and numbers in the tooltip", () => {
    const long = "hangar-social-media-campaign-planner";
    view.current = {
      located: null,
      agents: [subAgent("a1", { agentType: long, tokens: 96_300, cost: 0.42 })],
    };
    mount("column");
    expect(buttons()[0]?.getAttribute("title")).toMatch(
      new RegExp(`^${long}, Arbeitet\\nTask a1\\n0:0[0-9] · ↓ 96\\.3k · ~0,42\\s\\$$`),
    );
    expect(host.querySelector(".crew-name")?.textContent).toBe(long);
  });

  it("uses the same tooltip in the strip", () => {
    mount("strip");
    expect(buttons()[0]?.getAttribute("title")).toMatch(/^Explore, Arbeitet\nTask a1\n0:0[0-9]$/);
  });

  it("uses the same accessible name in the strip", () => {
    mount("strip");
    const text = host.querySelector(".crew-chip-say")?.textContent ?? "";
    expect(text).not.toBe("");
    expect(buttons()[0]?.getAttribute("aria-label")).toContain(
      `Explore, Arbeitet, Task a1, ${text}`,
    );
  });

  it("labels the region with the session title", () => {
    mount("column");
    expect(host.querySelector("aside.crew")?.getAttribute("aria-label")).toContain("Main session");
  });

  it("draws the whole figure on a stage in the column form", () => {
    mount("column");
    expect(host.querySelector("aside")?.className).toBe(
      "crew crew-column crew-size-figures crew-side-right",
    );
    expect(host.querySelector(".agent-figure.full")).not.toBeNull();
    expect(host.querySelector(".agent-figure.head")).toBeNull();
    expect(host.querySelector(".crew-item")?.classList.contains("state-working")).toBe(true);
    expect(host.querySelector(".crew-stage")).not.toBeNull();
    expect(host.querySelector(".crew-name")?.textContent).toBe("Explore");
    expect(host.querySelector(".crew-chip-text")).toBeNull();
  });

  it("puts the sub-agent's name before its text in the strip", () => {
    mount("strip");
    expect(host.querySelector(".crew-chip-name")?.textContent).toBe("Explore");
  });

  function waitingStates(): boolean[] {
    return [...host.querySelectorAll(".crew-item")].map((item) =>
      item.classList.contains("state-waiting"),
    );
  }

  /** "a1" wrote before the decision and is quiet since, "a2" writes now. */
  function quietAndBusy() {
    const now = Date.now();
    view.current = {
      located: null,
      agents: [
        subAgent("a1", { lastActivity: now - 60_000 }),
        subAgent("a2", { lastActivity: now }),
      ],
    };
  }

  it("marks exactly the sub-agent the gate decision names as waiting", () => {
    quietAndBusy();
    mount("column", {}, null, new Set(["a2"]));
    // The one who waits stands first.
    expect(waitingStates()).toEqual([true, false]);
    expect(host.querySelector(".crew-item")?.getAttribute("data-agent")).toBe("a2");
  });

  it("marks nobody while the session waits on a decision that names nobody", () => {
    quietAndBusy();
    mount("column", {}, null, new Set());
    expect(waitingStates()).toEqual([false, false]);
  });

  it("keeps the name tag of a finished sub-agent", () => {
    view.current = {
      located: null,
      agents: [subAgent("a1", { status: "finished", lastActivity: Date.now() })],
    };
    mount("column");
    expect(host.querySelector(".crew-item")?.classList.contains("state-done")).toBe(true);
    // The ring's color and a small check show the state on screen; the word stays in the
    // accessible name.
    expect(host.querySelector(".crew-name")?.textContent).toBe("Explore");
    expect(host.querySelector(".crew-bubble-text svg")).not.toBeNull();
    expect(buttons()[0]?.getAttribute("aria-label")).toContain("Fertig");
  });

  it("shows no check while a sub-agent works", () => {
    mount("column");
    expect(host.querySelector(".crew-bubble-text svg")).toBeNull();
  });

  it("types three dots instead of words until the first tool call", () => {
    view.current = { located: null, agents: [subAgent("a1", { tool: null })] };
    mount("column");
    const dots = host.querySelector(".crew-bubble .crew-typing");
    expect(dots?.children).toHaveLength(3);
    expect(dots?.textContent).toBe("");
    // The screen reader still hears the words.
    expect(buttons()[0]?.getAttribute("aria-label")).toContain(
      "Explore, Arbeitet, Task a1, Starte …",
    );
  });

  it("stays still in the strip: words instead of typing dots", () => {
    view.current = { located: null, agents: [subAgent("a1", { tool: null })] };
    mount("strip");
    expect(host.querySelector(".crew-typing")).toBeNull();
    expect(host.querySelector(".crew-chip-say")?.textContent).toBe("Starte …");
  });

  it("speaks in words once a tool is used", () => {
    mount("column");
    expect(host.querySelector(".crew-typing")).toBeNull();
    expect(host.querySelector(".crew-bubble-text")?.textContent).not.toBe("");
  });

  it("does not type for a waiting sub-agent that has not used a tool", () => {
    view.current = { located: null, agents: [subAgent("a1", { tool: null })] };
    mount("column", {}, null, new Set(["a1"]));
    expect(host.querySelector(".crew-typing")).toBeNull();
    expect(host.querySelector(".crew-bubble-text")?.textContent).toBe("Brauche dein Okay");
  });

  it("draws only the head and one line of text in the strip form", () => {
    mount("strip");
    expect(host.querySelector("aside")?.className).toBe("crew crew-strip");
    expect(host.querySelector(".agent-figure.head")).not.toBeNull();
    expect(host.querySelector(".agent-figure.full")).toBeNull();
    expect(host.querySelector(".crew-stage")).toBeNull();
    expect(host.querySelector(".crew-bubble")).toBeNull();
    expect(host.querySelector(".crew-chip-text")).not.toBeNull();
  });

  it("marks the picked sub-agent", () => {
    mount("column", {}, "a1");
    expect(host.querySelector(".crew-item")?.classList.contains("picked")).toBe(true);
    expect(buttons()[0]?.getAttribute("aria-current")).toBe("true");
  });

  describe("cards", () => {
    it("puts a portrait left of name, run time, task and what it does", () => {
      view.current = {
        located: null,
        agents: [subAgent("a1", { tokens: 96_300, tool: "Read", target: "C:\\src\\crew.ts" })],
      };
      mount("column", {}, null, null, { size: "cards" });
      expect(host.querySelector("aside")?.className).toBe(
        "crew crew-column crew-size-cards crew-side-right",
      );
      expect(host.querySelector(".crew-portrait .agent-figure.bust")).not.toBeNull();
      // Working is the usual case: no mark on the portrait.
      expect(host.querySelector(".crew-mark")).toBeNull();
      expect(host.querySelector(".crew-card-name")?.textContent).toBe("Explore");
      // Only the run time stands on the card; tokens wait in the tooltip and the label.
      expect(host.querySelector(".crew-card-time")?.textContent).toMatch(/^0:0[0-9]$/);
      expect(host.querySelector(".crew-card-main")?.textContent).not.toContain("96.3k");
      expect(host.querySelector(".crew-card-task")?.textContent).toBe("Task a1");
      expect(host.querySelector(".crew-card-say")?.textContent).toBe("Lese crew.ts");
      expect(host.querySelector(".crew-bubble")).toBeNull();
      expect(host.querySelector(".crew-stage")).toBeNull();
      expect(buttons()[0]?.getAttribute("aria-label")).toContain("Tokens: 96.3k");
    });

    it("shows the files it touched lately as chips, with the whole path in the tooltip", () => {
      view.current = {
        located: null,
        agents: [subAgent("a1", { tool: "Edit", target: "C:\\src\\crew.ts" })],
      };
      mount("column", {}, null, null, { size: "cards" });
      const chips = [...host.querySelectorAll(".crew-files .crew-file")];
      expect(chips.map((chip) => chip.textContent)).toEqual(["crew.ts"]);
      expect(chips[0]?.getAttribute("title")).toBe("C:\\src\\crew.ts");
      expect(host.querySelector(".crew-files")?.getAttribute("aria-label")).toBe(
        "Zuletzt angefasste Dateien",
      );
      // Without the second brain the chips are only shown.
      expect(host.querySelector(".crew-files button")).toBeNull();
    });

    it("opens a chip's file in the second brain where it is offered", () => {
      view.current = {
        located: null,
        agents: [subAgent("a1", { tool: "Edit", target: "C:\\src\\crew.ts" })],
      };
      const onFile = vi.fn<FileFn>();
      const { onShow } = mount("column", {}, null, null, { size: "cards", onFile });
      const chip = host.querySelector<HTMLButtonElement>(".crew-files button.crew-file");
      expect(chip?.textContent).toBe("crew.ts");
      expect(chip?.getAttribute("aria-label")).toBe("crew.ts im Second Brain zeigen");
      act(() => {
        mouseClick(chip);
      });
      expect(onFile).toHaveBeenCalledWith(7, "C:\\src\\crew.ts");
      // The chip is no click on the card.
      expect(onShow).not.toHaveBeenCalled();
    });

    it("keeps the estimated cost in the tooltip and the label, off the card", () => {
      view.current = {
        located: null,
        agents: [subAgent("a1", { tokens: 96_300, cost: 0.42 })],
      };
      mount("column", {}, null, null, { size: "cards" });
      expect(host.querySelector(".crew-card-main")?.textContent).not.toContain("$");
      expect(buttons()[0]?.getAttribute("title")).toMatch(/~0,42\s\$$/);
      expect(buttons()[0]?.getAttribute("aria-label")).toMatch(/Geschätzte Kosten: ~0,42\s\$/);
    });

    it("leaves the cost out while it is unknown and in calm mode", () => {
      view.current = { located: null, agents: [subAgent("a1", { tokens: 96_300 })] };
      mount("column", {}, null, null, { size: "cards" });
      expect(buttons()[0]?.getAttribute("title")).not.toContain("$");
      act(() => {
        root?.unmount();
      });
      setCalm(true);
      view.current = { located: null, agents: [subAgent("a1", { cost: 0.42 })] };
      mount("column", {}, null, null, { size: "cards" });
      expect(host.textContent).not.toContain("$");
    });

    it("has no chips without file targets", () => {
      view.current = { located: null, agents: [subAgent("a1", { tool: "Grep", target: "x" })] };
      mount("column", {}, null, null, { size: "cards" });
      expect(host.querySelector(".crew-files")).toBeNull();
    });

    it("highlights only the waiting card and offers View, which goes to its decision", () => {
      view.current = { located: null, agents: [subAgent("a1"), subAgent("a2")] };
      const onLook = vi.fn<LookFn>();
      const { onShow } = mount("column", {}, null, new Set(["a2"]), { size: "cards", onLook });
      const looks = [...host.querySelectorAll<HTMLButtonElement>("button.crew-look")];
      expect(looks).toHaveLength(1);
      expect(looks[0]?.closest(".crew-item")?.getAttribute("data-agent")).toBe("a2");
      expect(looks[0]?.textContent).toBe("Ansehen");
      expect(looks[0]?.getAttribute("aria-label")).toBe("Ansehen, worauf Explore wartet");
      // The words say it too, not only the color.
      expect(host.querySelector(".state-waiting .crew-card-say")?.textContent).toBe(
        "Brauche dein Okay",
      );
      act(() => {
        mouseClick(looks[0]);
      });
      expect(onLook).toHaveBeenCalledWith(7, "a2");
      expect(onShow).not.toHaveBeenCalled();
    });

    it("says a finished one's result with a check and keeps no chips", () => {
      view.current = {
        located: null,
        agents: [
          subAgent("a1", {
            status: "finished",
            lastActivity: Date.now(),
            tool: "Edit",
            target: "a.ts",
            excerpt: "Alle Tests laufen. Mehr steht im Verlauf.",
          }),
        ],
      };
      mount("column", {}, null, null, { size: "cards" });
      expect(host.querySelector(".crew-card-say")?.textContent).toBe("Alle Tests laufen.");
      // The check sits on the portrait's corner, not twice in the text.
      expect(host.querySelector(".crew-mark svg")).not.toBeNull();
      expect(host.querySelector(".crew-card-say svg")).toBeNull();
      expect(host.querySelector(".crew-files")).toBeNull();
    });

    it("heads the team with the main agent and its state", () => {
      mount("column", {}, null, null, { size: "cards", main: "working" });
      const head = host.querySelector(".crew-main");
      expect(head?.textContent).toBe("HauptagentArbeitet");
      expect(head?.classList.contains("main-working")).toBe(true);
    });

    it("has no team head without a main agent or in the figures size", () => {
      mount("column", {}, null, null, { size: "cards" });
      expect(host.querySelector(".crew-main")).toBeNull();
      act(() => {
        root?.unmount();
      });
      mount("column", {}, null, null, { size: "figures", main: "working" });
      expect(host.querySelector(".crew-main")).toBeNull();
    });
  });

  describe("rows and the calm look", () => {
    it("draws one line per sub-agent: face, name, step, run time", () => {
      mount("column", {}, null, null, { size: "rows" });
      const line = host.querySelector(".crew-row-line");
      expect(line?.querySelector(".agent-figure.head")).not.toBeNull();
      expect(line?.querySelector(".crew-row-name")?.textContent).toBe("Explore");
      expect(line?.querySelector(".crew-row-say")?.textContent).toBe("Suche im Projekt");
      expect(line?.querySelector(".crew-row-time")?.textContent).toMatch(/^0:0[0-9]$/);
      expect(host.querySelector(".crew-card-main")).toBeNull();
    });

    it("leaves out stage and plinth in the calm look and shows a state dot", () => {
      mount("column", {}, null, null, { size: "figures", calmLook: true });
      expect(host.querySelector("aside")?.classList.contains("crew-calm")).toBe(true);
      expect(host.querySelector(".crew-stage")).toBeNull();
      expect(host.querySelector(".crew-name .crew-dot")).not.toBeNull();
      // Still, also for a figure that has not used a tool yet.
      expect(host.querySelector(".crew-typing")).toBeNull();
      act(() => {
        root?.unmount();
      });
      // The figure stays, the marks go: a dot by the name tells the state.
      view.current = {
        located: null,
        agents: [subAgent("a1", { status: "finished", lastActivity: Date.now() })],
      };
      mount("column", {}, null, null, { size: "cards", calmLook: true });
      expect(host.querySelector(".crew-portrait .agent-figure")).not.toBeNull();
      expect(host.querySelector(".crew-mark")).toBeNull();
      expect(host.querySelector(".crew-card-head .crew-dot")).not.toBeNull();
      expect(host.querySelector(".crew-card-say svg")).not.toBeNull();
      act(() => {
        root?.unmount();
      });
      mount("column", {}, null, null, { size: "rows", calmLook: true });
      expect(host.querySelector(".crew-row-line .crew-face .agent-figure")).not.toBeNull();
      expect(host.querySelector(".crew-row-name .crew-dot")).not.toBeNull();
    });

    it("keeps the cost off a row, in its tooltip", () => {
      view.current = { located: null, agents: [subAgent("a1", { cost: 1.5 })] };
      mount("column", {}, null, null, { size: "rows" });
      expect(host.querySelector(".crew-row-time")?.textContent).toMatch(/^0:0[0-9]$/);
      expect(buttons()[0]?.getAttribute("title")).toMatch(/~1,50\s\$$/);
    });

    it("drops the figures in calm mode and shows a dot instead", () => {
      setCalm(true);
      mount("column", {}, null, null, { size: "cards" });
      expect(host.querySelector(".agent-figure")).toBeNull();
      expect(host.querySelector(".crew-card-head .crew-dot")).not.toBeNull();
    });

    it("marks the left side for the column", () => {
      mount("column", {}, null, null, { size: "rows", side: "left" });
      expect(host.querySelector("aside")?.classList.contains("crew-side-left")).toBe(true);
    });
  });

  describe("folding", () => {
    it("folds the open column with a button in its head", () => {
      const onFold = vi.fn<FoldFn>();
      mount("column", {}, null, null, { size: "cards", onFold });
      const fold = host.querySelector<HTMLButtonElement>(".crew-head button.crew-fold");
      expect(fold?.getAttribute("aria-expanded")).toBe("true");
      expect(fold?.getAttribute("aria-label")).toBe("Crew einklappen");
      act(() => {
        fold?.click();
      });
      expect(onFold).toHaveBeenCalledWith(true);
    });

    it("shows a folded column as a narrow bar with the count that unfolds", () => {
      view.current = { located: null, agents: [subAgent("a1"), subAgent("a2")] };
      const onFold = vi.fn<FoldFn>();
      mount("column", {}, null, null, { size: "cards", folded: true, onFold });
      expect(host.querySelector("aside")?.classList.contains("crew-folded")).toBe(true);
      expect(host.querySelector(".crew-item")).toBeNull();
      const unfold = host.querySelector<HTMLButtonElement>("button.crew-fold");
      expect(unfold?.getAttribute("aria-expanded")).toBe("false");
      expect(unfold?.getAttribute("aria-label")).toBe("Crew aufklappen, Sub-Agents: 2");
      expect(host.querySelector(".crew-folded-count")?.textContent).toBe("2");
      expect(host.querySelector(".crew-folded-wait")).toBeNull();
      act(() => {
        unfold?.click();
      });
      expect(onFold).toHaveBeenCalledWith(false);
    });

    it("keeps the waiting dot in the folded bar and says it", () => {
      view.current = { located: null, agents: [subAgent("a1"), subAgent("a2")] };
      mount("column", {}, null, new Set(["a2"]), { size: "cards", folded: true, onFold: vi.fn() });
      expect(host.querySelector(".crew-folded-wait")).not.toBeNull();
      expect(host.querySelector("button.crew-fold")?.getAttribute("aria-label")).toBe(
        "Crew aufklappen, Sub-Agents: 2, Warten auf dich: 1",
      );
    });

    it("cannot fold the strip or without a handler", () => {
      mount("strip", {}, null, null, { folded: true, onFold: vi.fn() });
      expect(host.querySelector(".crew-folded")).toBeNull();
      expect(host.querySelector("button.crew-fold")).toBeNull();
      act(() => {
        root?.unmount();
      });
      mount("column", {}, null, null, { size: "cards", folded: true });
      expect(host.querySelector(".crew-folded")).toBeNull();
      expect(host.querySelector("button.crew-fold")).toBeNull();
    });
  });

  describe("calm texts", () => {
    it("fades a text in only when it replaces another", () => {
      view.current = { located: null, agents: [subAgent("a1", { tool: "Grep" })] };
      const { redraw } = mount("column", {}, null, null, { size: "cards" });
      const first = host.querySelector(".crew-card-say");
      expect(first?.textContent).toBe("Suche im Projekt");
      expect(first?.classList.contains("crew-say-new")).toBe(false);
      // The same text again stays as it is.
      redraw(null);
      expect(host.querySelector(".crew-card-say")).toBe(first);
      // A change of state shows at once, and only the new text fades in.
      redraw(new Set(["a1"]));
      const next = host.querySelector(".crew-card-say");
      expect(next?.textContent).toBe("Brauche dein Okay");
      expect(next?.classList.contains("crew-say-new")).toBe(true);
    });
  });
});
