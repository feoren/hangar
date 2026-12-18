// @vitest-environment happy-dom

// The Hangar family in the settings: one line per sibling app with exactly one button, "Open"
// while Hangar can start the app and "Learn more" otherwise; each button goes its own way, and
// the status is asked again when the window gets the focus. Hangar Backup has nothing to start
// and only ever offers its page.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BACKUP_PAGE, familyAction, HangarFamily } from "./HangarFamily";
import { createTranslator, I18nContext } from "./i18n";
import { GENERAL_FOLDER } from "./notes";

const mocks = vi.hoisted(() => ({
  noteInstalled: false,
  driveInstalled: false,
  noteStatus: vi.fn(),
  driveCanOpen: vi.fn(),
  noteOpen: vi.fn(() => Promise.resolve(null)),
  driveOpen: vi.fn(() => Promise.resolve(null)),
  openPage: vi.fn(() => Promise.resolve(null)),
  openWebUrl: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("./api", () => ({
  api: {
    hangarNoteStatus: mocks.noteStatus,
    hangarDriveCanOpen: mocks.driveCanOpen,
    hangarNoteOpen: mocks.noteOpen,
    hangarDriveOpen: mocks.driveOpen,
    familyOpenPage: mocks.openPage,
    openWebUrl: mocks.openWebUrl,
  },
  errorText: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.noteInstalled = false;
  mocks.driveInstalled = false;
  mocks.noteStatus.mockImplementation(() =>
    Promise.resolve({ installed: mocks.noteInstalled, newFolder: false, openShared: false }),
  );
  mocks.driveCanOpen.mockImplementation(() => Promise.resolve(mocks.driveInstalled));
  for (const mock of [mocks.noteOpen, mocks.driveOpen, mocks.openPage, mocks.openWebUrl]) {
    mock.mockClear();
  }
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

async function render() {
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <HangarFamily />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button")];
const names = () =>
  [...host.querySelectorAll(".family-row .setting-label")].map((label) => label.textContent);

async function click(button: HTMLButtonElement | undefined) {
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
}

describe("familyAction", () => {
  it("offers nothing until known, then open or learn more", () => {
    expect(familyAction(null)).toBeNull();
    expect(familyAction(true)).toBe("open");
    expect(familyAction(false)).toBe("learnMore");
  });
});

describe("HangarFamily", () => {
  it("lists Note, Drive and Backup, never Hangar Server, under its own title", async () => {
    await render();
    expect(host.querySelector(".setting-group-title")?.textContent).toBe(t("family.title"));
    expect(names()).toEqual(["Hangar Note", "Hangar Drive", "Hangar Backup"]);
    expect(host.textContent).not.toContain("Hangar Server");
    expect(host.textContent).toContain(t("family.backupAbout"));
    expect(host.querySelectorAll("svg.family-logo")).toHaveLength(3);
  });

  it("shows Learn more while an app is not installed and opens its page", async () => {
    await render();
    expect(buttons().map((button) => button.textContent)).toEqual([
      t("family.learnMore"),
      t("family.learnMore"),
      t("family.learnMore"),
    ]);
    expect(buttons().map((button) => button.getAttribute("aria-label"))).toEqual([
      t("family.learnMoreAbout", { app: "Hangar Note" }),
      t("family.learnMoreAbout", { app: "Hangar Drive" }),
      t("family.learnMoreAbout", { app: "Hangar Backup" }),
    ]);
    await click(buttons()[1]);
    expect(mocks.openPage).toHaveBeenCalledWith("drive");
    expect(mocks.driveOpen).not.toHaveBeenCalled();
  });

  it("shows Open while an app is installed and starts it the app's own way", async () => {
    mocks.noteInstalled = true;
    mocks.driveInstalled = true;
    await render();
    // Hangar Backup has no desktop app to start, so it never offers "Open".
    expect(buttons().map((button) => button.textContent)).toEqual([
      t("family.open"),
      t("family.open"),
      t("family.learnMore"),
    ]);
    expect(buttons()[0]?.getAttribute("aria-label")).toBe(
      t("family.openApp", { app: "Hangar Note" }),
    );
    await click(buttons()[0]);
    // Hangar Note opens on its General area, without a folder.
    expect(mocks.noteOpen).toHaveBeenCalledWith(GENERAL_FOLDER, null);
    await click(buttons()[1]);
    expect(mocks.driveOpen).toHaveBeenCalledTimes(1);
    expect(mocks.openPage).not.toHaveBeenCalled();
  });

  it("opens Hangar Backup's page as a plain web address, never through the app list", async () => {
    await render();
    await click(buttons()[2]);
    expect(mocks.openWebUrl).toHaveBeenCalledWith(BACKUP_PAGE);
    expect(BACKUP_PAGE.startsWith("https://")).toBe(true);
    expect(mocks.openPage).not.toHaveBeenCalled();
    expect(mocks.noteStatus).toHaveBeenCalledTimes(1);
    expect(mocks.driveCanOpen).toHaveBeenCalledTimes(1);
  });

  it("says in Hangar Backup's line when its page did not open", async () => {
    mocks.openWebUrl.mockImplementationOnce(() => Promise.reject(new Error("no browser")));
    await render();
    await click(buttons()[2]);
    const help = host.querySelectorAll(".family-row .setting-help")[2];
    expect(help?.textContent).toBe("no browser");
    expect(help?.classList.contains("error-text")).toBe(true);
  });

  it("asks again when the window gets the focus", async () => {
    await render();
    expect(buttons()[0]?.textContent).toBe(t("family.learnMore"));
    mocks.noteInstalled = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(buttons()[0]?.textContent).toBe(t("family.open"));
    expect(buttons()[1]?.textContent).toBe(t("family.learnMore"));
  });

  it("says in the line when an app did not start", async () => {
    mocks.driveInstalled = true;
    mocks.driveOpen.mockImplementationOnce(() => Promise.reject(new Error("did not start")));
    await render();
    await click(buttons()[1]);
    const help = host.querySelectorAll(".family-row .setting-help")[1];
    expect(help?.textContent).toBe("did not start");
    expect(help?.classList.contains("error-text")).toBe(true);
  });
});
