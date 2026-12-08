// @vitest-environment happy-dom

// Folding the sidebar's sub-agent tree: a head line with a chevron and the number of sub-agents
// folds and unfolds the rows. Folded, the number stays and the quiet ones keep a mark, so a
// sub-agent that needs a look never hides; the head line is a disclosure button.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import type { SubAgent, SubAgentStatus } from "./subAgents";
import { SubAgentTree, SubAgentTreeToggle } from "./SubAgentTree";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

function agent(id: string, status: SubAgentStatus): SubAgent {
  return {
    id,
    description: `Task ${id}`,
    agentType: "Explore",
    spawnDepth: 1,
    status,
    startedAt: 0,
    lastActivity: 60_000,
    tool: "Grep",
    target: "parseLayout",
    note: null,
    tokens: 12_300,
    excerpt: null,
    cost: null,
  };
}

// The finished one has just finished: older ones leave the tree by themselves.
const AGENTS = [
  agent("a1", "running"),
  agent("a2", "stale"),
  { ...agent("a3", "finished"), lastActivity: Date.now() },
];

/** What the watch holds; a test may add to it. */
const watched = vi.hoisted((): { extra: SubAgent[] } => ({ extra: [] }));

// The watch's store is fed by the backend; here it holds the three sub-agents above.
vi.mock("./useSubAgents", () => ({
  useSubAgentView: () => ({ view: { agents: [...AGENTS, ...watched.extra] }, error: null }),
}));

function toggle(agents: readonly SubAgent[], open: boolean): string {
  return renderToStaticMarkup(
    <I18nContext.Provider value={createTranslator("de")}>
      <SubAgentTreeToggle agents={agents} open={open} listId="tree" onToggle={() => undefined} />
    </I18nContext.Provider>,
  );
}

describe("SubAgentTreeToggle", () => {
  it("is a disclosure button for the list, with the number in words for screen readers", () => {
    const html = toggle(AGENTS, true);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="tree"');
    expect(html).toContain(">Sub-Agents: 3</span>");
    expect(html).toMatch(/class="agent-group-count subagent-tree-count" aria-hidden="true">3</);
    // Open, the rows show every state themselves.
    expect(html).not.toContain("subagent-tree-state");
  });

  it("keeps the number and marks the quiet ones while folded", () => {
    const html = toggle(AGENTS, false);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/class="agent-group-count subagent-tree-count" aria-hidden="true">3</);
    // The row's own count says how many run; only the quiet ones get a mark here.
    expect(html).not.toContain("subagent-dot running");
    expect(html).toContain(
      '<span class="subagent-tree-state stale" aria-hidden="true"><span class="subagent-dot stale"></span>1</span>',
    );
    // In words: the same summary as the list's, also as the tooltip.
    const summary = "läuft: 1 · fertig: 1 · keine Aktivität: 1";
    expect(html).toContain(`title="${summary}"`);
    expect(html).toContain(`<span class="sr-only">${summary}</span>`);
  });

  it("shows no state mark that has nothing to count", () => {
    const html = toggle([agent("a1", "running"), agent("a3", "finished")], false);
    expect(html).not.toContain("subagent-dot");
    expect(html).toContain(">Sub-Agents: 2</span>");
  });
});

let host: HTMLElement;
let root: Root | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

function renderTree(open: boolean) {
  const onToggle = vi.fn<(sessionId: number) => void>();
  const onShow = vi.fn();
  const onDismiss = vi.fn();
  const element = (isOpen: boolean) => (
    <I18nContext.Provider value={createTranslator("de")}>
      <SubAgentTree
        sessionId={7}
        sessionTitle="hangar"
        cwd={null}
        watchKey="7:conversation"
        picked={null}
        hidden={new Set()}
        open={isOpen}
        onToggle={onToggle}
        onShow={onShow}
        onDismiss={onDismiss}
      />
    </I18nContext.Provider>
  );
  act(() => {
    root = createRoot(host);
    root.render(element(open));
  });
  const button = host.querySelector<HTMLButtonElement>(".subagent-tree-toggle");
  if (button === null) throw new Error("no head line");
  /** Renders the tree again, folded or open, as the layout's change would. */
  const rerender = (isOpen: boolean) => {
    act(() => {
      root?.render(element(isOpen));
    });
  };
  return { button, onToggle, onShow, onDismiss, rerender };
}

describe("SubAgentTree folding", () => {
  it("shows the rows below the head line while open", () => {
    const { button } = renderTree(true);
    const list = host.querySelector<HTMLUListElement>("ul.subagent-tree");
    expect(button.getAttribute("aria-controls")).toBe(list?.id);
    expect(list?.hidden).toBe(false);
    expect(host.querySelectorAll(".subagent-tree-item[data-agent]")).toHaveLength(3);
  });

  it("renders no rows while folded, yet keeps the list it controls", () => {
    const { button } = renderTree(false);
    const list = host.querySelector<HTMLUListElement>("ul.subagent-tree");
    expect(list).not.toBeNull();
    expect(button.getAttribute("aria-controls")).toBe(list?.id);
    expect(list?.hidden).toBe(true);
    expect(host.querySelectorAll(".subagent-tree-item")).toHaveLength(0);
    expect(host.textContent).toContain("Sub-Agents: 3");
  });

  it("asks to fold this session's tree on a click, and shows no sub-agent", () => {
    const { button, onToggle, onShow, onDismiss } = renderTree(true);
    act(() => {
      button.click();
    });
    expect(onToggle).toHaveBeenCalledExactlyOnceWith(7);
    expect(onShow).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("keeps the keyboard focus on the head line while it folds and unfolds", () => {
    const { button, rerender } = renderTree(true);
    button.focus();
    rerender(false);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    rerender(true);
    expect(document.activeElement).toBe(button);
    expect(host.querySelectorAll(".subagent-tree-item[data-agent]")).toHaveLength(3);
  });

  it("leaves out a sub-agent that finished more than a minute ago, as after a restart", () => {
    watched.extra = [{ ...agent("old", "finished"), lastActivity: Date.now() - 3_600_000 }];
    try {
      renderTree(true);
      const rows = [...host.querySelectorAll(".subagent-tree-item[data-agent]")];
      expect(rows.map((row) => row.getAttribute("data-agent"))).toEqual(["a1", "a2", "a3"]);
    } finally {
      watched.extra = [];
    }
  });

  it("works by keyboard as a native button", () => {
    const { button } = renderTree(false);
    expect(button.tagName).toBe("BUTTON");
    expect(button.type).toBe("button");
    expect(button.tabIndex).toBe(0);
  });
});
