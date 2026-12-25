// @vitest-environment happy-dom

// Gaps of a snippet: nothing goes out half filled, Enter does what the snippet was picked for.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BroadcastDialog } from "./BroadcastDialog";
import { createTranslator, I18nContext } from "./i18n";
import type { SessionView } from "./sessions";
import { SnippetGapsDialog } from "./SnippetGapsDialog";
import type { GapValues } from "./snippetVariables";
import type { Snippet } from "./snippets";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
const snippet: Snippet = { id: "s-1", text: "Explain {{?Topic}} to {{?Reader}}" };
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

function render(node: React.ReactNode) {
  act(() => {
    root.render(<I18nContext.Provider value={t}>{node}</I18nContext.Provider>);
  });
}

function type(field: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string) {
  if (!field) throw new Error("field missing");
  act(() => {
    const { prototype } =
      field instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
    Reflect.set(prototype, "value", value, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const gapFields = () => document.querySelectorAll<HTMLInputElement>(".template-name input");
const primary = () => document.querySelector<HTMLButtonElement>(".primary-button");
const click = (element: HTMLElement | null | undefined) => {
  act(() => {
    element?.click();
  });
};

describe("SnippetGapsDialog", () => {
  const onConfirm = vi.fn<(values: GapValues, send: boolean) => void>();
  beforeEach(() => {
    onConfirm.mockReset();
  });
  const open = (send: boolean) => {
    render(
      <SnippetGapsDialog
        snippet={snippet}
        send={send}
        onConfirm={onConfirm}
        onClose={() => undefined}
      />,
    );
  };
  const ctrlEnter = () => {
    act(() => {
      gapFields()[1]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
    });
  };

  it("asks for each gap and waits until all are filled", () => {
    open(false);
    expect(gapFields()).toHaveLength(2);
    expect(document.activeElement).toBe(gapFields()[0]);
    type(gapFields()[0], "tides");
    expect(primary()?.disabled).toBe(true);
    ctrlEnter();
    expect(onConfirm).not.toHaveBeenCalled();
    type(gapFields()[1], "a child");
    click(primary());
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(
      new Map([
        ["Topic", "tides"],
        ["Reader", "a child"],
      ]),
      false,
    );
  });

  it("sends on Ctrl+Enter, and with the button when it was picked for sending", () => {
    open(false);
    type(gapFields()[0], "a");
    type(gapFields()[1], "b");
    ctrlEnter();
    expect(onConfirm.mock.lastCall?.[1]).toBe(true);
    open(true);
    expect(primary()?.textContent).toBe(t("broadcast.send"));
    click(primary());
    expect(onConfirm.mock.lastCall?.[1]).toBe(true);
  });
});

describe("BroadcastDialog with snippets", () => {
  const press = (target: Element | null | undefined, repeat = false) => {
    act(() => {
      target?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, repeat }),
      );
    });
  };

  const session: SessionView = {
    id: 7,
    profileId: "claude",
    title: "App",
    cwd: "C:\\work\\app",
    status: "running",
    exitCode: null,
    createdAt: 0,
  };

  const open = (
    snippets: Snippet[],
    onSend: () => Promise<null>,
    onPicked: (picked: Snippet) => void = () => undefined,
  ) => {
    render(
      <BroadcastDialog
        candidates={[session]}
        initial={[7]}
        badgeFor={() => ({ kind: "letters", text: "C", color: "#888888" })}
        snippets={snippets}
        uses={{}}
        onPin={() => undefined}
        onPicked={onPicked}
        onSend={onSend}
        onClose={() => undefined}
      />,
    );
  };

  it("does not send while the Ctrl+Enter that picked a snippet is still held", () => {
    const onSend = vi.fn(() => Promise.resolve(null));
    open([{ id: "s-2", text: "Do it" }], onSend);
    click(document.querySelector<HTMLElement>(".broadcast-snippet"));
    press(document.querySelector(".launcher-input"));
    press(document.querySelector(".broadcast-text"), true);
    expect(onSend).not.toHaveBeenCalled();
    press(document.querySelector(".broadcast-text"));
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("sends with Ctrl+Enter from a gap once all are filled", () => {
    const onSend = vi.fn(() => Promise.resolve(null));
    open([], onSend);
    type(document.querySelector<HTMLTextAreaElement>(".broadcast-text"), "Look at {{?Topic}}");
    press(gapFields()[0]);
    expect(onSend).not.toHaveBeenCalled();
    type(gapFields()[0], "tides");
    press(gapFields()[0]);
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("puts a picked snippet at the cursor, keeps the text and asks for its gaps", () => {
    const onSend = vi.fn(() => Promise.resolve(null));
    const onPicked = vi.fn();
    open([snippet], onSend, onPicked);
    const text = () => document.querySelector<HTMLTextAreaElement>(".broadcast-text");
    type(text(), "Please: ");
    click(document.querySelector<HTMLElement>(".broadcast-snippet"));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector(".snippet-picker-foot button")).toBeNull();
    click(document.querySelector<HTMLElement>('[role="option"]'));
    expect(onPicked).toHaveBeenCalledExactlyOnceWith(snippet);
    expect(text()?.value).toBe(`Please: ${snippet.text}`);
    expect(primary()?.disabled).toBe(true);
    type(gapFields()[0], "tides");
    type(gapFields()[1], "a child");
    click(primary());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(
      `Please: ${snippet.text}`,
      [7],
      new Map([
        ["Topic", "tides"],
        ["Reader", "a child"],
      ]),
    );
  });
});
