// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ openWebUrl: vi.fn(() => Promise.resolve()) }));

vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
vi.mock("./api", () => ({ api: { openWebUrl: mocks.openWebUrl }, errorText: String }));

import { Update } from "@tauri-apps/plugin-updater";

import { t } from "./i18n";
import { UpdateNotice } from "./UpdateNotice";
import { DOWNLOAD_PAGE, type UpdateState } from "./useUpdater";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const update = new Update({ rid: 1, currentVersion: "1.0.0", version: "2.0.0", rawJson: {} });
const dismiss = vi.fn();
let host: HTMLDivElement;
let root: Root;

function show(state: UpdateState) {
  act(() => {
    root.render(<UpdateNotice state={state} onDismiss={dismiss} />);
  });
}

beforeEach(() => {
  dismiss.mockClear();
  mocks.openWebUrl.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
});

describe("UpdateNotice", () => {
  it("says that the password was not confirmed and links to the package", () => {
    show({ kind: "available", update });
    expect(host.textContent).toBe("");
    show({ kind: "available", update, denied: true });
    expect(host.textContent).toContain(t("update.denied"));
    act(() => {
      host.querySelector("button")?.click();
    });
    expect(mocks.openWebUrl).toHaveBeenCalledWith(DOWNLOAD_PAGE);
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("shows a failure in full, with its lines", () => {
    show({ kind: "error", message: "Transaction failed\n- needs 51MB more space" });
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.classList.contains("wrap-notice")).toBe(true);
    expect(alert?.textContent).toContain("needs 51MB more space");
  });
});
