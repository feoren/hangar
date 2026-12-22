// @vitest-environment happy-dom

// Removing a model that came from Hugging Face out of Ollama: one question, then the backend
// deletes it; a failure is named and the dialog stays.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator, I18nContext } from "./i18n";
import { RemoveModelDialog } from "./RemoveModelDialog";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
const MODEL = "hf.co/unsloth/Qwen3-GGUF:Q4_K_M";
/** What a rejected command carries: the backend's plain `{ code }` object, not an Error. */
function rejectWith(error: object): Promise<never> {
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
  return Promise.reject(error);
}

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

function open(
  remove: (model: string) => Promise<unknown>,
  server: "ollama" | "magnitude" = "ollama",
) {
  const onRemoved = vi.fn();
  const onClose = vi.fn();
  act(() => {
    root.render(
      <I18nContext.Provider value={t}>
        <RemoveModelDialog
          server={server}
          model={MODEL}
          remove={remove}
          onRemoved={onRemoved}
          onClose={onClose}
        />
      </I18nContext.Provider>,
    );
  });
  return { onRemoved, onClose };
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent.trim() === label,
  );
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

describe("RemoveModelDialog", () => {
  it("asks first, names the model and puts the focus on Cancel", () => {
    open(vi.fn());
    expect(document.body.textContent).toContain("Remove model?");
    expect(document.body.textContent).toContain(`${MODEL} will be deleted from Ollama`);
    expect(document.activeElement).toBe(button("Cancel"));
  });

  it("removes only after the confirmation", async () => {
    const remove = vi.fn(() => Promise.resolve(null));
    const { onRemoved, onClose } = open(remove);
    expect(remove).not.toHaveBeenCalled();
    await act(async () => {
      button("Remove").click();
      await Promise.resolve();
    });
    expect(remove).toHaveBeenCalledWith(MODEL);
    expect(onRemoved).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says for Magnitude that other programs' files stay", () => {
    open(vi.fn(), "magnitude");
    expect(document.body.textContent).toContain("deletes its own download");
    expect(document.body.textContent).toContain("Files of other programs stay");
  });

  it("closes without removing on Cancel", () => {
    const remove = vi.fn();
    const { onClose } = open(remove);
    act(() => {
      button("Cancel").click();
    });
    expect(onClose).toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("names a failure and lets the person try again", async () => {
    const remove = vi.fn(() => rejectWith({ code: "serverGone" }));
    const { onRemoved } = open(remove);
    await act(async () => {
      button("Remove").click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain("Ollama is not answering any more");
    expect(onRemoved).not.toHaveBeenCalled();
    expect(button("Remove").disabled).toBe(false);
  });
});
