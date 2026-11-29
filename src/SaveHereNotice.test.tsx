// @vitest-environment happy-dom

// "Save in Hangar instead" after Hangar Note did not confirm a capture (ADR 0027): one click
// writes once, and the notice goes.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { once, routeCapture } from "./hangarNoteRouting";
import { createTranslator, I18nContext } from "./i18n";
import { SaveHereNotice, SaveHereNotices, type PendingSave } from "./SaveHereNotice";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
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

function Host({ saveHere, onError }: { saveHere: () => Promise<void>; onError: () => void }) {
  const [shown, setShown] = useState(true);
  return (
    <I18nContext.Provider value={t}>
      {shown && (
        <SaveHereNotice
          saveHere={saveHere}
          onDone={() => {
            setShown(false);
          }}
          onError={onError}
        />
      )}
    </I18nContext.Provider>
  );
}

function button(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find(
    (item) => item.textContent === label || item.getAttribute("aria-label") === label,
  );
}

describe("SaveHereNotice", () => {
  it("writes exactly once on a click and then goes", async () => {
    const write = vi.fn(() => Promise.resolve());
    const onError = vi.fn();
    act(() => {
      root.render(<Host saveHere={once(write)} onError={onError} />);
    });
    expect(host.textContent).toContain(t("hangarNote.unconfirmed"));
    const save = button(t("hangarNote.saveHereInstead"));
    await act(async () => {
      save?.click();
      save?.click();
      await Promise.resolve();
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(button(t("hangarNote.saveHereInstead"))).toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
  });

  it("dismissed, it writes nothing", () => {
    const write = vi.fn(() => Promise.resolve());
    act(() => {
      root.render(<Host saveHere={once(write)} onError={vi.fn()} />);
    });
    act(() => {
      button(t("error.dismiss"))?.click();
    });
    expect(write).not.toHaveBeenCalled();
    expect(host.textContent).toBe("");
  });
});

/** The notices as App.tsx keeps them: a list, one entry per unconfirmed capture. */
function ListHost({ start }: { start: (offer: (saveHere: () => Promise<void>) => void) => void }) {
  const [notices, setNotices] = useState<readonly PendingSave[]>([]);
  const [next, setNext] = useState(0);
  return (
    <I18nContext.Provider value={t}>
      <button
        type="button"
        onClick={() => {
          start((saveHere) => {
            setNotices((list) => [...list, { key: next, saveHere }]);
          });
          setNext((value) => value + 1);
        }}
      >
        capture
      </button>
      <SaveHereNotices
        notices={notices}
        onDone={(key) => {
          setNotices((list) => list.filter((notice) => notice.key !== key));
        }}
        onError={vi.fn()}
      />
    </I18nContext.Provider>
  );
}

describe("SaveHereNotices", () => {
  it("keeps one notice per unconfirmed capture, each writing its own text once", async () => {
    const written: string[] = [];
    let capture = 0;
    const start = (offer: (saveHere: () => Promise<void>) => void) => {
      capture += 1;
      const text = `capture ${String(capture)}`;
      void routeCapture({
        noteOpen: false,
        send: vi.fn<() => Promise<unknown>>().mockRejectedValue("[hangar_note_unconfirmed] x"),
        own: () => {
          written.push(text);
          return Promise.resolve();
        },
        hint: vi.fn(),
        progress: vi.fn(),
        offerSaveHere: offer,
        fail: vi.fn(),
      });
    };
    act(() => {
      root.render(<ListHost start={start} />);
    });
    await act(async () => {
      button("capture")?.click();
      await Promise.resolve();
    });
    await act(async () => {
      button("capture")?.click();
      await Promise.resolve();
    });
    const saves = () =>
      [...host.querySelectorAll("button")].filter(
        (item) => item.textContent === t("hangarNote.saveHereInstead"),
      );
    expect(saves()).toHaveLength(2);
    await act(async () => {
      saves()[1]?.click();
      await Promise.resolve();
    });
    expect(written).toEqual(["capture 2"]);
    expect(saves()).toHaveLength(1);
    await act(async () => {
      saves()[0]?.click();
      await Promise.resolve();
    });
    expect(written).toEqual(["capture 2", "capture 1"]);
    expect(saves()).toHaveLength(0);
  });
});
