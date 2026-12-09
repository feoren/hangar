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
import { parseLocalLlmState, type LocalLlmState } from "./localLlm";
import { LocalServerSettings } from "./LocalServerSettings";

interface View {
  address: string | null;
  defaultAddress: string;
  plainRemote: boolean;
}

interface Mocks {
  view: (address: string | null, defaultAddress: string, plainRemote?: boolean) => View;
  addresses: Record<"ollama" | "lmstudio" | "llamaapp" | "strata" | "unsloth", View>;
  local: LocalLlmState | null;
  localServers: Mock<() => Promise<unknown>>;
  setAddress: Mock<(server: string, address: string | null) => Promise<unknown>>;
  accept: Mock<(value: unknown) => void>;
  setKey: Mock<(server: string, value: string) => Promise<unknown>>;
  deleteKey: Mock<(server: string) => Promise<unknown>>;
  start: Mock<(server: string) => Promise<void>>;
  /** What the shared store says about starts (useLocalLlm.ts `useStartStatus`). */
  starts: Partial<Record<string, "starting" | "failed">>;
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
      unsloth: view(null, "http://127.0.0.1:8888"),
    },
    local: null,
    localServers: vi.fn(),
    setAddress: vi.fn(),
    accept: vi.fn(),
    setKey: vi.fn(),
    deleteKey: vi.fn(),
    start: vi.fn(),
    starts: {},
  };
});

vi.mock("./api", () => ({
  api: {
    localServers: mocks.localServers,
    setLocalServerAddress: mocks.setAddress,
    setLocalServerKey: mocks.setKey,
    deleteLocalServerKey: mocks.deleteKey,
  },
}));
vi.mock("./useLocalLlm", () => ({
  useLocalLlm: () => mocks.local,
  acceptLocalLlm: mocks.accept,
  startLocalServer: mocks.start,
  useStartStatus: () => mocks.starts,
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
  unsloth: off,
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
    unsloth: mocks.view(null, "http://127.0.0.1:8888"),
  };
  mocks.local = STATE;
  mocks.localServers.mockReset();
  mocks.localServers.mockImplementation(() => Promise.resolve(mocks.addresses));
  mocks.setAddress.mockReset();
  mocks.accept.mockReset();
  mocks.setKey.mockReset();
  mocks.deleteKey.mockReset();
  mocks.start.mockReset();
  mocks.starts = {};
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

/** The key field of a server: the password fields follow the servers' order. */
function keyField(index: number): HTMLInputElement {
  const input = host.querySelectorAll<HTMLInputElement>('input[type="password"]')[index];
  if (input === undefined) throw new Error("no key field");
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
      unsloth: off,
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

  it("says that a program runs without its server and starts it where that is safe", async () => {
    mocks.local = {
      ...STATE,
      lmstudio: { running: false, models: [], hint: "appOnly", startable: true },
      strata: { running: false, models: [], hint: "appOnly" },
    };
    mocks.start.mockImplementation(() => Promise.resolve());
    await render();
    expect(host.textContent).toContain(
      "LM Studio is running, but its server is off. Turn it on in LM Studio under Developer or start it here.",
    );
    expect(host.textContent).toContain("Strata is running, but no model has been started yet.");
    // Only LM Studio has the button.
    const start = buttons("Start server");
    expect(start).toHaveLength(1);
    await act(async () => {
      start[0]?.click();
      await Promise.resolve();
    });
    expect(mocks.start).toHaveBeenCalledWith("lmstudio");
  });

  it("names a failed start", async () => {
    mocks.local = {
      ...STATE,
      lmstudio: { running: false, models: [], hint: "appOnly", startable: true },
    };
    mocks.starts = { lmstudio: "failed" };
    await render();
    expect(host.textContent).toContain(
      "LM Studio could not be started. Turn the server on in the app.",
    );
  });

  it("shows a start under way on the button and does not offer a second one", async () => {
    mocks.local = {
      ...STATE,
      lmstudio: { running: false, models: [], hint: "appOnly", startable: true },
    };
    mocks.starts = { lmstudio: "starting" };
    await render();
    expect(buttons("Start server")).toHaveLength(0);
    const waiting = buttons("Starting the server …");
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      waiting[0]?.click();
      await Promise.resolve();
    });
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("says the key was entered for another address and names the key in the http warning", async () => {
    mocks.local = {
      ...STATE,
      unsloth: { running: false, models: [], hint: "keyAddress", keyStored: true },
    };
    mocks.addresses.unsloth = mocks.view("http://192.0.2.9:8888", "http://127.0.0.1:8888", true);
    await render();
    expect(host.textContent).toContain(
      "Unsloth found, but its address was changed. Enter your Unsloth key again.",
    );
    expect(host.textContent).not.toContain("Key stored.");
    expect(host.textContent).toContain(
      "Prompts and your Unsloth key cross the network unencrypted.",
    );
  });

  it("keeps Unsloth's key in the keychain: a password field, stored text, never the value", async () => {
    mocks.local = { ...STATE, unsloth: { running: false, models: [], hint: "keyMissing" } };
    mocks.setKey.mockImplementation(() =>
      Promise.resolve({ ...STATE, unsloth: { running: true, models: [], keyStored: true } }),
    );
    // As the app does: the new state replaces the old one.
    mocks.accept.mockImplementation((value) => {
      mocks.local = parseLocalLlmState(value);
    });
    await render();
    expect(host.textContent).toContain("Unsloth found, but the key is missing.");
    expect(host.textContent).toContain("No key stored yet.");
    expect(host.textContent).toContain("sends it only to the address above");
    const input = keyField(4);
    expect(input.placeholder).toBe("sk-unsloth-…");
    // A key with a space is refused before it leaves the window.
    type(input, "sk unsloth");
    await submit(input);
    expect(mocks.setKey).not.toHaveBeenCalled();
    type(input, "  sk-unsloth-MARKER ");
    await submit(input);
    expect(mocks.setKey).toHaveBeenCalledWith("unsloth", "sk-unsloth-MARKER");
    expect(mocks.accept).toHaveBeenCalled();
    // The field is empty again and the text says it is stored.
    expect(input.value).toBe("");
    expect(host.textContent).toContain("Key stored.");
    expect(host.textContent).not.toContain("MARKER");
  });

  it("puts a key area under every address: a password field, optional except for Unsloth", async () => {
    await render();
    const fields = Array.from(host.querySelectorAll<HTMLInputElement>("input"));
    expect(fields.map((input) => input.type)).toEqual([
      "text",
      "password",
      "text",
      "password",
      "text",
      "password",
      "text",
      "password",
      "text",
      "password",
    ]);
    for (const name of ["Ollama", "LM Studio", "Llama (llama.app)", "Strata", "Unsloth"]) {
      expect(host.textContent).toContain(`${name} · Key`);
    }
    // Four say the key is only for a server that asks for one; Unsloth says it is required.
    expect(host.textContent.split("Only needed if your server asks for a key.").length).toBe(5);
    expect(host.textContent).toContain("Unsloth needs a key");
    expect(keyField(0).placeholder).toBe("Key");
    expect(keyField(4).placeholder).toBe("sk-unsloth-…");
  });

  it("says nothing about a missing key for the four optional servers, only for Unsloth", async () => {
    await render();
    // Five key areas, one line about a missing key: Unsloth's, which is required.
    expect(host.textContent.split("No key stored yet.")).toHaveLength(2);
    expect(host.querySelectorAll('input[type="password"]')).toHaveLength(5);
  });

  it("warns about plain http as soon as a key is typed for a remote server, before saving", async () => {
    mocks.addresses.strata = mocks.view("http://192.0.2.9:8080", "http://127.0.0.1:8080", true);
    await render();
    expect(host.textContent).not.toContain("Strata key cross");
    // Typing in another server's field changes nothing here.
    type(keyField(0), "x");
    expect(host.textContent).not.toContain("Strata key cross");
    const input = keyField(3);
    type(input, "  ");
    expect(host.textContent).not.toContain("Strata key cross");
    type(input, "strata-MARKER");
    expect(host.textContent).toContain(
      "Prompts and your Strata key cross the network unencrypted.",
    );
    expect(mocks.setKey).not.toHaveBeenCalled();
    // Emptied again: gone. A local server never shows it.
    type(input, "");
    expect(host.textContent).not.toContain("Strata key cross");
    type(keyField(1), "lm-MARKER");
    expect(host.textContent).not.toContain("LM Studio key cross");
  });

  it("stores and removes the key of an optional server under its own server id", async () => {
    mocks.setKey.mockImplementation(() =>
      Promise.resolve({ ...STATE, lmstudio: { running: true, models: [], keyStored: true } }),
    );
    mocks.accept.mockImplementation((value) => {
      mocks.local = parseLocalLlmState(value);
    });
    mocks.deleteKey.mockImplementation(() => Promise.resolve(STATE));
    await render();
    // Nothing stored: no Remove, and Ollama (running) is not flagged for a missing key.
    expect(buttons("Remove")).toHaveLength(0);
    expect(host.textContent).not.toContain("the key is missing");
    const input = keyField(1);
    type(input, " lm-MARKER ");
    await submit(input);
    expect(mocks.setKey).toHaveBeenCalledWith("lmstudio", "lm-MARKER");
    expect(input.value).toBe("");
    expect(host.textContent).not.toContain("MARKER");
    expect(host.textContent).toContain("Key stored.");
    await act(async () => {
      buttons("Remove")[0]?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.deleteKey).toHaveBeenCalledWith("lmstudio");
  });

  it("says in the status line and the key area what a refusing server wants", async () => {
    mocks.local = {
      ...STATE,
      llamaapp: { running: false, models: [], hint: "keyMissing" },
      strata: { running: false, models: [], hint: "keyRejected", keyStored: true },
      lmstudio: { running: false, models: [], hint: "keyAddress", keyStored: true },
    };
    await render();
    expect(host.textContent).toContain("Llama (llama.app) found, but the key is missing.");
    expect(host.textContent).toContain("Strata refuses the stored key.");
    expect(host.textContent).toContain("LM Studio found, but its address was changed.");
  });

  it("names the key in the http warning of an optional server only while one is stored", async () => {
    mocks.addresses.ollama = mocks.view("http://192.0.2.9:11434", "http://127.0.0.1:11434", true);
    await render();
    expect(host.textContent).toContain("Prompts cross the network unencrypted.");
    expect(host.textContent).not.toContain("Prompts and your Ollama key");
    act(() => {
      root.unmount();
    });
    root = createRoot(host);
    mocks.local = { ...STATE, ollama: { ...STATE.ollama, keyStored: true } };
    await render();
    expect(host.textContent).toContain(
      "Prompts and your Ollama key cross the network unencrypted.",
    );
  });

  it("offers to remove a stored Unsloth key", async () => {
    mocks.local = { ...STATE, unsloth: { running: true, models: [], keyStored: true } };
    mocks.deleteKey.mockImplementation(() => Promise.resolve({ ...STATE, unsloth: off }));
    await render();
    expect(host.textContent).toContain("Stored in your system's keychain.");
    await act(async () => {
      buttons("Remove")[0]?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.deleteKey).toHaveBeenCalledWith("unsloth");
    expect(host.textContent).toContain("Key removed.");
  });
});
