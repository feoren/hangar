// @vitest-environment happy-dom

// Component test for "Create pull request" (ADR 0032): the suggestion from the issue or the
// commits, nothing created before the click, the link afterwards, gh's message on failure, and a
// link instead of a second proposal when the branch has an open pull request.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PrDraft } from "./github";
import { createTranslator, I18nContext } from "./i18n";
import { PullRequestDialog } from "./PullRequestDialog";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");

const DRAFT: PrDraft = {
  branch: "hangar/issue-7-crash-on-start-1a2b3c",
  base: "main",
  ahead: 2,
  repo: "octo/hello",
  commits: ["Fix the crash", "Add a test"],
  issue: { number: 7, title: "Crash on start", url: "https://github.com/octo/hello/issues/7" },
  existing: null,
};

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

async function mount(
  draft: unknown,
  create: (title: string, body: string) => Promise<unknown>,
  onOpenLink = vi.fn(),
) {
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <I18nContext.Provider value={t}>
        <PullRequestDialog
          sessionTitle="#7 Crash on start"
          loadDraft={() => Promise.resolve(draft)}
          create={create}
          onOpenLink={onOpenLink}
          onCopyLink={vi.fn()}
          onClose={vi.fn()}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
  return onOpenLink;
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  );
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

function titleField(): HTMLInputElement {
  const field = host.querySelector<HTMLInputElement>("input.text-input");
  if (field === null) throw new Error("no title field");
  return field;
}

describe("PullRequestDialog", () => {
  it("suggests from the issue and creates only on the click", async () => {
    const create = vi.fn(() =>
      Promise.resolve({ number: 12, url: "https://github.com/octo/hello/pull/12" }),
    );
    const onOpenLink = await mount(DRAFT, create);
    expect(titleField().value).toBe("Crash on start");
    expect(host.querySelector("textarea")?.value).toBe(
      "Closes #7\n\n- Fix the crash\n- Add a test",
    );
    expect(host.textContent).toContain(t("github.prPushNote"));
    expect(create).not.toHaveBeenCalled();
    await act(async () => {
      button(t("github.prCreate")).click();
      await Promise.resolve();
    });
    expect(create).toHaveBeenCalledWith(
      "Crash on start",
      "Closes #7\n\n- Fix the crash\n- Add a test",
    );
    expect(host.textContent).toContain(t("github.prCreated", { number: 12 }));
    expect(host.textContent).toContain("https://github.com/octo/hello/pull/12");
    act(() => {
      button(t("github.openOnGithub")).click();
    });
    expect(onOpenLink).toHaveBeenCalledWith("https://github.com/octo/hello/pull/12");
  });

  it("keeps the form and shows gh's message when creating fails", async () => {
    const create = vi.fn(() => Promise.reject(new Error("git push: rejected (non-fast-forward)")));
    await mount({ ...DRAFT, issue: null }, create);
    expect(titleField().value).toBe("Fix the crash");
    await act(async () => {
      button(t("github.prCreate")).click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("git push: rejected (non-fast-forward)");
    expect(button(t("github.prCreate")).disabled).toBe(false);
  });

  it("links to the open pull request instead of proposing a second one", async () => {
    const create = vi.fn();
    await mount(
      { ...DRAFT, existing: { number: 3, url: "https://github.com/octo/hello/pull/3" } },
      create,
    );
    expect(host.textContent).toContain(t("github.prExists", { number: 3 }));
    expect(host.querySelector("textarea")).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("says why nothing can be proposed", async () => {
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <I18nContext.Provider value={t}>
          <PullRequestDialog
            sessionTitle="x"
            loadDraft={() => Promise.reject(new Error("The branch has no commits ahead of main"))}
            create={vi.fn()}
            onOpenLink={vi.fn()}
            onCopyLink={vi.fn()}
            onClose={vi.fn()}
          />
        </I18nContext.Provider>,
      );
      await Promise.resolve();
    });
    expect(host.textContent).toContain(
      t("github.prFailed", { error: "The branch has no commits ahead of main" }),
    );
  });
});
