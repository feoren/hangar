// @vitest-environment happy-dom

// "Set up project": the dialog lists every file with its preview before anything is written; new
// files start chosen, additions only when ticked, unchanged and blocked files cannot be chosen,
// and only the chosen files go to the backend with the fingerprint of the preview shown.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { ProjectSetupDialog } from "./ProjectSetupDialog";

const backend = vi.hoisted(() => ({
  plan: vi.fn<(folder: string) => Promise<unknown>>(),
  apply: vi.fn<(folder: string, choices: unknown) => Promise<unknown>>(),
}));

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    api: { ...actual.api, projectSetupPlan: backend.plan, projectSetupApply: backend.apply },
  };
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

const plan = {
  root: "C:\\src\\shop",
  setUp: true,
  found: ["CLAUDE.md"],
  project: "shop",
  kinds: ["node"],
  checks: [{ kind: "node", command: "pnpm run lint", source: "package.json" }],
  roles: ["hangar-developer"],
  files: [
    { path: "HANGAR.md", action: "create", preview: "# Working on shop\n", fingerprint: "f1" },
    { path: "docs/rules.md", action: "append", preview: "## Checks\n", fingerprint: "f2" },
    { path: "AGENTS.md", action: "unchanged", preview: "", fingerprint: "f3" },
    { path: "x.md", action: "blocked", reason: "link", preview: "", fingerprint: "f4" },
  ],
  template: { custom: false, problem: null },
};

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
  vi.clearAllMocks();
});

async function render(onWritten = vi.fn()) {
  backend.plan.mockResolvedValue(plan);
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <ProjectSetupDialog
          folder="C:\src\shop"
          onClose={() => undefined}
          onWritten={onWritten}
          onReview={() => undefined}
        />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
  return onWritten;
}

function box(path: string): HTMLInputElement {
  const row = [...host.querySelectorAll<HTMLLIElement>(".setup-file")].find((item) =>
    item.textContent.includes(path),
  );
  const input = row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (input === null || input === undefined) throw new Error(`no row for ${path}`);
  return input;
}

function button(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === label,
  );
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

describe("ProjectSetupDialog", () => {
  it("shows every file with its state and the first preview, nothing written yet", async () => {
    await render();
    expect(backend.plan).toHaveBeenCalledWith("C:\\src\\shop");
    expect(host.textContent).toContain(t("setup.intro", { project: "shop" }));
    expect(host.textContent).toContain(t("setup.checks", { commands: "pnpm run lint" }));
    expect(host.textContent).toContain(t("setup.found", { files: "CLAUDE.md" }));
    expect(box("HANGAR.md").checked).toBe(true);
    expect(box("docs/rules.md").checked).toBe(false);
    expect(box("docs/rules.md").disabled).toBe(false);
    expect(box("AGENTS.md").disabled).toBe(true);
    expect(box("x.md").disabled).toBe(true);
    expect(host.textContent).toContain(t("setup.blocked.link"));
    expect(host.textContent).toContain(t("setup.appendHint"));
    expect(host.querySelector(".setup-preview")?.textContent).toBe("# Working on shop\n");
    expect(backend.apply).not.toHaveBeenCalled();
  });

  it("writes only the chosen files with the fingerprints of their previews", async () => {
    backend.apply.mockResolvedValue([
      { path: "HANGAR.md", result: "created" },
      { path: "docs/rules.md", result: "failed", reason: "changed" },
    ]);
    const onWritten = await render();
    await act(async () => {
      box("docs/rules.md").click();
      await Promise.resolve();
    });
    await act(async () => {
      button(t("setup.write")).click();
      await Promise.resolve();
    });
    expect(backend.apply).toHaveBeenCalledWith("C:\\src\\shop", [
      { path: "HANGAR.md", fingerprint: "f1" },
      { path: "docs/rules.md", fingerprint: "f2" },
    ]);
    expect(onWritten).toHaveBeenCalledOnce();
    expect(host.textContent).toContain(t("setup.done", { count: 1 }));
    expect(host.textContent).toContain(
      t("setup.failed", { file: "docs/rules.md", reason: "changed" }),
    );
  });

  it("points to the review of a HANGAR.md the agents do not get yet", async () => {
    const onReview = vi.fn();
    backend.plan.mockResolvedValue({
      ...plan,
      instructions: { path: "C:\\src\\shop\\HANGAR.md", fingerprint: "h", allowed: false },
    });
    await act(async () => {
      root.render(
        <I18nContext.Provider value={t}>
          <ProjectSetupDialog
            folder="C:\src\shop"
            onClose={() => undefined}
            onWritten={() => undefined}
            onReview={onReview}
          />
        </I18nContext.Provider>,
      );
      await Promise.resolve();
    });
    expect(host.textContent).toContain(t("setup.review.pending"));
    act(() => {
      button(t("setup.review.offerAction")).click();
    });
    expect(onReview).toHaveBeenCalledOnce();
  });

  it("cannot write with nothing chosen", async () => {
    await render();
    await act(async () => {
      box("HANGAR.md").click();
      await Promise.resolve();
    });
    expect(button(t("setup.write")).disabled).toBe(true);
  });
});
