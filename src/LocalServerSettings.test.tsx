// @vitest-environment happy-dom

// Settings, "Providers": the addresses of Ollama and LM Studio. The field shows the default as its
// placeholder, sends what was typed (blank: the default), takes the backend's normalized form and
// probe, names a refusal in words, offers "Reset" only while another address is set, and warns
// about plain http to another computer.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { Profile } from "./api";
import { createTranslator, I18nContext } from "./i18n";
import type { LocalLlmState } from "./localLlm";
import { LocalServerSettings } from "./LocalServerSettings";

interface View {
  address: string | null;
  defaultAddress: string;
  plainRemote: boolean;
}

interface Mocks {
  view: (address: string | null, defaultAddress: string, plainRemote?: boolean) => View;
  addresses: Record<"ollama" | "lmstudio" | "llamaapp" | "strata", View>;
  local: LocalLlmState | null;
  localServers: Mock<() => Promise<unknown>>;
  setAddress: Mock<(server: string, address: string | null) => Promise<unknown>>;
  accept: Mock<(value: unknown) => void>;
}

const mocks = vi.hoisted((): Mocks => {
  const view = (address: string | null, defaultAddress: string, plainRemote = false): View => ({
    address,
    defaultAddress,
    plainRemote,
  });
  return {
    view,
    addresses: {
      ollama: view(null, "http://127.0.0.1:11434"),
      lmstudio: view(null, "http://127.0.0.1:1234"),
      llamaapp: view(null, "http://127.0.0.1:9931"),
      strata: view(null, "http://127.0.0.1:8080"),
    },
    local: null,
    localServers: vi.fn(),
    setAddress: vi.fn(),
    accept: vi.fn(),
  };
});

vi.mock("./api", () => ({
  api: {
    localServers: mocks.localServers,
    setLocalServerAddress: mocks.setAddress,
  },
}));
vi.mock("./useLocalLlm", () => ({
  useLocalLlm: () => mocks.local,
  acceptLocalLlm: mocks.accept,
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const t = createTranslator("en");
let root: Root;
let host: HTMLDivElement;

const off = { running: false, models: [] };
const STATE: LocalLlmState = {
  ollama: {
    running: true,
    models: [
      { id: "qwen3:8b", label: "qwen3:8b", loaded: true },
      { id: "llama3.2", label: "llama3.2", loaded: false },
    ],
  },
  lmstudio: off,
  llamaapp: off,
  strata: off,
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.addresses = {
    ollama: mocks.view(null, "http://127.0.0.1:11434"),
    lmstudio: mocks.view(null, "http://127.0.0.1:1234"),
    llamaapp: mocks.view(null, "http://127.0.0.1:9931"),
    strata: mocks.view(null, "http://127.0.0.1:8080"),
  };
  mocks.local = STATE;
  mocks.localServers.mockReset();
  mocks.localServers.mockImplementation(() => Promise.resolve(mocks.addresses));
  mocks.setAddress.mockReset();
  mocks.accept.mockReset();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

// Codex CLI and Hermes Agent reach a server only at its default address; Goose is not installed.
const PROGRAMS: Pick<Profile, "name" | "installed" | "localDefaultOnly">[] = [
  { name: "Codex CLI", installed: true, localDefaultOnly: ["ollama", "lmstudio"] },
  { name: "Hermes Agent", installed: true, localDefaultOnly: ["lmstudio"] },
  { name: "Claude Code", installed: true },
  { name: "Goose", installed: false, localDefaultOnly: ["ollama"] },
];

async function render() {
  await act(async () => {
    root.render(
      <I18nContext.Provider value={t}>
        <LocalServerSettings profiles={PROGRAMS} />
      </I18nContext.Provider>,
    );
    await Promise.resolve();
  });
}

function field(index: number): HTMLInputElement {
  const input = host.querySelectorAll<HTMLInputElement>('input[type="text"]')[index];
  if (input === undefined) throw new Error("no address field");
  return input;
}

function buttons(text: string): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll("button")).filter((b) => b.textContent === text);
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(input: HTMLInputElement) {
  await act(async () => {
    input.form?.requestSubmit();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("LocalServerSettings", () => {
  it("shows one empty field per server with its default and the live state", async () => {
    await render();
    expect(host.textContent).toContain("Local models");
    expect(host.textContent).toContain("An empty field means the default.");
    expect(field(0).value).toBe("");
    expect(field(0).placeholder).toBe("http://127.0.0.1:11434");
    expect(field(1).placeholder).toBe("http://127.0.0.1:1234");
    expect(field(2).placeholder).toBe("http://127.0.0.1:9931");
    expect(field(3).placeholder).toBe("http://127.0.0.1:8080");
    for (const name of ["Ollama", "LM Studio", "Llama (llama.app)", "Strata"]) {
      expect(host.textContent).toContain(name);
    }
    expect(host.textContent).toContain("Reachable · 2 models");
    expect(host.textContent).toContain("Not reachable at this address.");
    // Nothing to reset while the defaults apply.
    expect(buttons("Reset")).toHaveLength(0);
    expect(host.textContent).not.toContain("unencrypted");
  });

  it("shows nothing outside Tauri, where no address could be saved", async () => {
    mocks.localServers.mockImplementation(() => Promise.reject(new Error("no backend")));
    await render();
    expect(host.querySelector("input")).toBeNull();
  });

  it("sends the typed address and takes the backend's form and probe", async () => {
    const probed = {
      ollama: { running: true, custom: true, models: [] },
      lmstudio: off,
      llamaapp: off,
      strata: off,
    };
    mocks.setAddress.mockImplementation(() =>
      Promise.resolve({
        addresses: {
          ...mocks.addresses,
          ollama: mocks.view("http://192.0.2.20:11434", "http://127.0.0.1:11434", true),
        },
        state: probed,
      }),
    );
    await render();
    type(field(0), "  HTTP://192.0.2.20:11434/ ");
    await submit(field(0));
    expect(mocks.setAddress).toHaveBeenCalledWith("ollama", "HTTP://192.0.2.20:11434/");
    expect(mocks.accept).toHaveBeenCalledWith(probed);
    expect(field(0).value).toBe("http://192.0.2.20:11434");
    // Another address: reset is offered, and plain http to another computer gets its word.
    expect(buttons("Reset")).toHaveLength(1);
    expect(host.textContent).toContain("Prompts cross the network unencrypted.");
    // The installed programs that cannot follow it are named; LM Studio keeps its default.
    expect(host.textContent).toContain(
      "Its models are not offered for programs that only reach the default address: Codex CLI.",
    );
    expect(host.textContent).not.toContain("Goose");
    expect(host.textContent).not.toContain("Hermes Agent");
  });

  it("names a refused address in words and sends nothing unchanged", async () => {
    // Tauri rejects with the backend's error as it serializes: here a bare code.
    mocks.setAddress.mockRejectedValue("credentials");
    await render();
    // Unchanged (still empty): nothing to send.
    await submit(field(1));
    expect(mocks.setAddress).not.toHaveBeenCalled();
    type(field(1), "http://user:pass@192.0.2.5:1234");
    await submit(field(1));
    expect(mocks.setAddress).toHaveBeenCalledWith("lmstudio", "http://user:pass@192.0.2.5:1234");
    expect(host.textContent).toContain("Leave out the user name and password.");
    expect(field(1).getAttribute("aria-invalid")).toBe("true");
    // Typing again clears the message.
    type(field(1), "http://192.0.2.5:1234");
    expect(host.textContent).not.toContain("Leave out the user name and password.");
    // Any other failure says it was not saved.
    mocks.setAddress.mockRejectedValue("storage");
    await submit(field(1));
    expect(host.textContent).toContain("The address could not be saved.");
  });

  it("resets a set address to the default", async () => {
    mocks.addresses = {
      ...mocks.addresses,
      lmstudio: mocks.view("https://gpu-box.example:1234", "http://127.0.0.1:1234"),
    };
    mocks.setAddress.mockImplementation(() =>
      Promise.resolve({
        addresses: {
          ...mocks.addresses,
          lmstudio: mocks.view(null, "http://127.0.0.1:1234"),
        },
        state: STATE,
      }),
    );
    await render();
    expect(field(1).value).toBe("https://gpu-box.example:1234");
    // https: no word about unencrypted prompts. Both programs that cannot follow are named.
    expect(host.textContent).not.toContain("unencrypted");
    expect(host.textContent).toContain(
      "Its models are not offered for programs that only reach the default address: Codex CLI, Hermes Agent.",
    );
    await act(async () => {
      buttons("Reset")[0]?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.setAddress).toHaveBeenCalledWith("lmstudio", null);
    expect(field(1).value).toBe("");
    expect(buttons("Reset")).toHaveLength(0);
    expect(host.textContent).not.toContain("Its models are not offered");
  });

  it("shows the status and each note as lines of their own", async () => {
    mocks.addresses = {
      ...mocks.addresses,
      ollama: mocks.view("http://192.0.2.20:11434", "http://127.0.0.1:11434", true),
    };
    await render();
    const help = field(0).getAttribute("aria-describedby");
    const lines = Array.from(
      host.querySelectorAll(`[id="${help ?? ""}"] > .setting-help-line`),
      (line) => line.textContent,
    );
    // The status ends without a full stop: run on, it would read "2 models Its models ...".
    expect(lines).toEqual([
      "Reachable · 2 models",
      "Its models are not offered for programs that only reach the default address: Codex CLI.",
      t("providers.plainHttp"),
    ]);
    for (const element of host.querySelectorAll("*")) {
      expect(element.textContent).not.toMatch(/models (Its|Prompts)/);
    }
  });
});
