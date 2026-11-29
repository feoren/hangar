// @vitest-environment happy-dom

// Hangar Note's logo in the sidebar (ADR 0026): a click or key starts one new note and never
// activates, drags or renames the session row it sits in; the setting that picks its place shows
// only while Hangar Note is installed.

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { NoteMarkView } from "./NoteMark";
import { NotePlaceField } from "./SettingsDialog";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let host: HTMLElement;
let root: Root | null = null;
let started = 0;
let rowEvents: string[] = [];

function show(content: ReactNode) {
  act(() => {
    root?.render(<I18nContext.Provider value={t}>{content}</I18nContext.Provider>);
  });
}

const newNote = () => {
  started += 1;
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  started = 0;
  rowEvents = [];
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
});

describe("NoteMarkView", () => {
  it("is a named button beside the row and starts one note per click", () => {
    show(<NoteMarkView onNewNote={newNote} className="beside-card" />);
    const button = host.querySelector<HTMLButtonElement>(
      "button.note-mark.icon-button.beside-card",
    );
    expect(button?.getAttribute("aria-label")).toBe(t("hangarNote.newNote"));
    expect(button?.getAttribute("title")).toBe(t("hangarNote.newNote"));
    expect(host.querySelector("svg.hangar-note-logo")).not.toBeNull();
    expect(started).toBe(0);
    act(() => {
      button?.click();
    });
    expect(started).toBe(1);
  });

  it("inside the row keeps every click and key from the row's own button", () => {
    show(
      <button
        type="button"
        className="session-main"
        onClick={() => rowEvents.push("click")}
        onPointerDown={() => rowEvents.push("pointerdown")}
        onDoubleClick={() => rowEvents.push("dblclick")}
        onKeyDown={() => rowEvents.push("keydown")}
      >
        <NoteMarkView onNewNote={newNote} inRow className="in-card" />
      </button>,
    );
    const mark = host.querySelector<HTMLElement>('[role="button"].note-mark.in-card');
    expect(mark).not.toBeNull();
    act(() => {
      mark?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      mark?.click();
      mark?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      mark?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      mark?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, repeat: true }),
      );
    });
    expect(started).toBe(2);
    expect(rowEvents).toEqual([]);
  });
});

describe("NotePlaceField", () => {
  it("shows the places only while Hangar Note is installed", () => {
    show(<NotePlaceField installed={false} value="sessionCard" onChange={() => undefined} />);
    expect(host.querySelector("select")).toBeNull();
    let chosen: string | null = null;
    show(
      <NotePlaceField
        installed
        value="sessionCard"
        onChange={(place) => {
          chosen = place;
        }}
      />,
    );
    const select = host.querySelector("select");
    expect(host.textContent).toContain(t("settings.notePlace"));
    expect([...(select?.options ?? [])].map((option) => option.value)).toEqual([
      "sessionCard",
      "besideCard",
      "leftGutter",
      "projectHeader",
      "off",
    ]);
    act(() => {
      if (select === null) return;
      select.value = "off";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(chosen).toBe("off");
  });
});
