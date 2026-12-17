// @vitest-environment happy-dom

// A comment on a diff line while an agent goes on changing the file: the diff is read again, and
// the open field stays with its line, never with whatever moved to its place.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ChangeList, type LineCommentHandler } from "./ChangeList";
import type { GitDiff } from "./gitDiff";
import { createTranslator, I18nContext } from "./i18n";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;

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

const diffOf = (lines: string[]): GitDiff => ({
  isRepo: true,
  files: [{ path: "a.ts", status: " M", additions: 1, deletions: 0 }],
  diff: ["diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts", ...lines, ""].join("\n"),
  truncated: false,
});

function show(lines: string[], onComment: LineCommentHandler) {
  act(() => {
    root.render(
      <I18nContext.Provider value={createTranslator("en")}>
        <ChangeList result={diffOf(lines)} onComment={onComment} />
      </I18nContext.Provider>,
    );
  });
}

const field = () => host.querySelector<HTMLInputElement>(".diff-comment-input");

function openOn(text: string) {
  act(() => {
    [...host.querySelectorAll<HTMLElement>(".diff-line.commentable")]
      .find((line) => line.textContent === text)
      ?.click();
  });
}

function type(text: string) {
  act(() => {
    const input = field();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps an open comment with its line when the diff is read again", () => {
  const onComment = vi.fn<LineCommentHandler>();
  show(["@@ -1,2 +1,3 @@", " a", "+b", " c"], onComment);
  act(() => {
    host.querySelector<HTMLButtonElement>(".change-head")?.click();
  });
  openOn("+b");
  type("why?");

  show(["@@ -1,2 +1,4 @@", "+new", " a", "+b", " c"], onComment);
  expect(field()?.value).toBe("why?");
  act(() => {
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(onComment).toHaveBeenCalledExactlyOnceWith("a.ts", 3, "why?");
});

it("closes the field when its line is gone, and keeps the text for the next line", () => {
  show(["@@ -1,2 +1,3 @@", " a", "+b", " c"], () => undefined);
  act(() => {
    host.querySelector<HTMLButtonElement>(".change-head")?.click();
  });
  openOn("+b");
  type("why?");
  show(["@@ -1,2 +1,2 @@", " a", " c"], () => undefined);
  expect(field()).toBeNull();
  openOn(" c");
  expect(field()?.value).toBe("why?");
});
