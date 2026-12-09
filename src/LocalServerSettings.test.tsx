// @vitest-environment happy-dom

// Settings, "Providers": one card per local server with its state, an address field and a key
// field. The address shows the default as its placeholder, sends what was typed (blank: the
// default), takes the backend's normalized form and probe, names a refusal in words, offers
// "Reset" only while another address is set, and warns about plain http to another computer. The
// key is optional except for Unsloth, can be shown with the eye, and shows as stored once saved.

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

type ServerId = "ollama" | "lmstudio" | "llamaapp" | "strata" | "unsloth";
const SERVERS: readonly ServerId[] = ["ollama", "lmstudio", "llamaapp", "strata", "unsloth"];

function card(id: ServerId): HTMLElement {
  const element = host.querySelector<HTMLElement>(`.server-card[data-server="${id}"]`);
  if (element === null) throw new Error(`no card for ${id}`);
  return element;
}

/** The address field of a server's card. */
function address(id: ServerId): HTMLInputElement {
  const input = card(id).querySelector<HTMLInputElement>(".server-address-input");
  if (input === null) throw new Error(`no address field for ${id}`);
  return input;
}

/** The key field of a server's card, while it shows (not for a stored key). */
function keyField(id: ServerId): HTMLInputElement {
  const input = card(id).querySelector<HTMLInputElement>(".server-key-input");
  if (input === null) throw new Error(`no key field for ${id}`);
  return input;
}

/** The text that names a field for a screen reader, from its `aria-labelledby`. */
function nameOf(element: Element): string {
  return (element.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

function buttonsIn(root: ParentNode, text: string): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll("button")).filter((b) => b.textContent === text);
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
  it("shows one card per server, each with an address and a key field", async () => {
    await render();
    expect(host.textContent).toContain("Local models");
    expect(host.textContent).toContain("empty means the default");
    const cards = host.querySelectorAll(".server-card");
    expect(cards).toHaveLength(5);
    const names = ["Ollama", "LM Studio", "Llama (llama.app)", "Strata", "Unsloth"];
    SERVERS.forEach((id, index) => {
      const name = names[index] ?? "";
      expect(card(id).querySelector(".server-card-name")?.textContent).toBe(name);
      // The card's mark, the server's logo, sits beside its name.
      expect(card(id).querySelector(".server-card-mark svg")).not.toBeNull();
      // Two labelled fields: the address as text, the key as a password field.
      expect(address(id).type).toBe("text");
      expect(keyField(id).type).toBe("password");
      expect(nameOf(address(id))).toBe(`${name} Address`);
      expect(nameOf(keyField(id))).toBe(
        `${name} API key ${id === "unsloth" ? "required" : "optional"}`,
      );
      // A visible label belongs to each field.
      const labels = Array.from(card(id).querySelectorAll("label"), (label) => label.htmlFor);
      expect(labels).toEqual([address(id).id, keyField(id).id]);
    });
    expect(address("ollama").value).toBe("");
    expect(address("ollama").placeholder).toBe("http://127.0.0.1:11434");
    expect(address("lmstudio").placeholder).toBe("http://127.0.0.1:1234");
    expect(address("llamaapp").placeholder).toBe("http://127.0.0.1:9931");
    expect(address("strata").placeholder).toBe("http://127.0.0.1:8080");
    expect(address("unsloth").placeholder).toBe("http://127.0.0.1:8888");
    // The live state as a word beside the name.
    expect(card("ollama").querySelector(".server-status")?.textContent).toBe("Running · 2 models");
    expect(card("lmstudio").querySelector(".server-status")?.textContent).toBe("Off");
    expect(card("ollama").querySelector(".server-dot.tone-ok")).not.toBeNull();
    expect(card("lmstudio").querySelector(".server-dot.tone-off")).not.toBeNull();
    // Nothing to reset while the defaults apply.
    expect(buttons("Reset")).toHaveLength(0);
    expect(host.textContent).not.toContain("unencrypted");
  });

  it("marks the key optional for four servers and required for Unsloth", async () => {
    await render();
    for (const id of SERVERS) {
      const tag = card(id).querySelector(".server-tag");
      expect(tag?.textContent).toBe(id === "unsloth" ? "required" : "optional");
      expect(tag?.classList.contains("required")).toBe(id === "unsloth");
    }
    expect(host.textContent.split("Only needed if your server asks for a key.")).toHaveLength(5);
    expect(card("unsloth").textContent).toContain("Create it in Unsloth under Settings > API.");
    expect(keyField("ollama").placeholder).toBe("Paste key");
    expect(keyField("unsloth").placeholder).toBe("sk-unsloth-…");
  });

  it("marks the key required where a server answers only with one", async () => {
    mocks.local = { ...STATE, strata: { running: false, models: [], hint: "keyMissing" } };
    await render();
    expect(card("strata").querySelector(".server-tag")?.textContent).toBe("required");
    expect(card("strata").querySelector(".server-status")?.textContent).toBe("Key missing");
    expect(card("strata").textContent).toContain("Strata asks for a key. Paste it here.");
    expect(card("ollama").querySelector(".server-tag")?.textContent).toBe("optional");
  });

  it("shows and hides the typed key with the eye", async () => {
    await render();
    const input = keyField("lmstudio");
    const eye = card("lmstudio").querySelector<HTMLButtonElement>(".server-secret-toggle");
    expect(eye?.getAttribute("aria-label")).toBe("Show key");
    expect(eye?.getAttribute("aria-pressed")).toBe("false");
    expect(eye?.getAttribute("aria-controls")).toBe(input.id);
    act(() => {
      eye?.click();
    });
    expect(input.type).toBe("text");
    expect(eye?.getAttribute("aria-pressed")).toBe("true");
    act(() => {
      eye?.click();
    });
    expect(input.type).toBe("password");
    // Only this card's field changed.
    expect(keyField("ollama").type).toBe("password");
  });

  it("hides the key again once it is saved", async () => {
    mocks.setKey.mockImplementation(() =>
      Promise.resolve({ ...STATE, ollama: { ...STATE.ollama, keyStored: true } }),
    );
    mocks.accept.mockImplementation((value) => {
      mocks.local = parseLocalLlmState(value);
    });
    await render();
    act(() => {
      card("ollama").querySelector<HTMLButtonElement>(".server-secret-toggle")?.click();
    });
    type(keyField("ollama"), "ollama-MARKER");
    await submit(keyField("ollama"));
    // Stored: no field any more, so nothing typed can show.
    expect(card("ollama").querySelector(".server-key-input")).toBeNull();
    expect(host.textContent).not.toContain("MARKER");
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
    type(address("ollama"), "  HTTP://192.0.2.20:11434/ ");
    await submit(address("ollama"));
    expect(mocks.setAddress).toHaveBeenCalledWith("ollama", "HTTP://192.0.2.20:11434/");
    expect(mocks.accept).toHaveBeenCalledWith(probed);
    expect(address("ollama").value).toBe("http://192.0.2.20:11434");
    // Another address: reset is offered, and plain http to another computer gets its word.
    expect(buttonsIn(card("ollama"), "Reset")).toHaveLength(1);
    expect(card("ollama").querySelector(".server-warning")?.textContent).toBe(
      t("providers.plainHttp"),
    );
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
    const field = address("lmstudio");
    // Unchanged (still empty): nothing to send, and Save says it waits.
    const save = buttonsIn(card("lmstudio"), "Save")[0];
    expect(save?.getAttribute("aria-disabled")).toBe("true");
    await submit(field);
    expect(mocks.setAddress).not.toHaveBeenCalled();
    type(field, "http://user:pass@192.0.2.5:1234");
    expect(save?.getAttribute("aria-disabled")).toBeNull();
    await submit(field);
    expect(mocks.setAddress).toHaveBeenCalledWith("lmstudio", "http://user:pass@192.0.2.5:1234");
    // The message sits at the field and describes it.
    const help = document.getElementById(field.getAttribute("aria-describedby") ?? "");
    expect(help?.textContent).toBe("Leave out the user name and password.");
    expect(help?.classList.contains("error-text")).toBe(true);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    // Typing again clears the message.
    type(field, "http://192.0.2.5:1234");
    expect(host.textContent).not.toContain("Leave out the user name and password.");
    // Any other failure says it was not saved.
    mocks.setAddress.mockRejectedValue("storage");
    await submit(field);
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
    expect(address("lmstudio").value).toBe("https://gpu-box.example:1234");
    // Not reachable at another address says so, where "off" fits the default.
    expect(card("lmstudio").querySelector(".server-status")?.textContent).toBe("Not reachable");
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
    expect(address("lmstudio").value).toBe("");
    expect(buttons("Reset")).toHaveLength(0);
    expect(host.textContent).not.toContain("Its models are not offered");
  });

  it("shows each note at the address as a line of its own", async () => {
    mocks.addresses = {
      ...mocks.addresses,
      ollama: mocks.view("http://192.0.2.20:11434", "http://127.0.0.1:11434", true),
    };
    await render();
    const help = address("ollama").getAttribute("aria-describedby");
    const lines = Array.from(
      host.querySelectorAll(`[id="${help ?? ""}"] > .server-field-line`),
      (line) => line.textContent,
    );
    expect(lines).toEqual([
      "Its models are not offered for programs that only reach the default address: Codex CLI.",
      t("providers.plainHttp"),
    ]);
  });

  it("says that a program runs without its server and starts it where that is safe", async () => {
    mocks.local = {
      ...STATE,
      lmstudio: { running: false, models: [], hint: "appOnly", startable: true },
      strata: { running: false, models: [], hint: "appOnly" },
    };
    mocks.start.mockImplementation(() => Promise.resolve());
    await render();
    expect(card("lmstudio").querySelector(".server-status")?.textContent).toBe(
      "App running, server off",
    );
    expect(card("lmstudio").textContent).toContain(
      "LM Studio is running, but its server is off. Turn it on in LM Studio under Developer or start it here.",
    );
    expect(card("strata").querySelector(".server-status")?.textContent).toBe("No model started");
    expect(card("strata").textContent).toContain(
      "Strata is running, but no model has been started yet.",
    );
    // Only LM Studio has the button.
    const start = buttons("Start server");
    expect(start).toHaveLength(1);
    expect(buttonsIn(card("lmstudio"), "Start server")).toHaveLength(1);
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
    expect(card("lmstudio").querySelector(".server-status")?.textContent).toBe("Start failed");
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
    expect(card("lmstudio").querySelector(".server-status")?.textContent).toBe("Starting …");
    expect(card("lmstudio").querySelector(".server-dot.pulse")).not.toBeNull();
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

  it("asks for the key again after the address changed and names it in the http warning", async () => {
    mocks.local = {
      ...STATE,
      unsloth: { running: false, models: [], hint: "keyAddress", keyStored: true },
    };
    mocks.addresses.unsloth = mocks.view("http://192.0.2.9:8888", "http://127.0.0.1:8888", true);
    await render();
    expect(card("unsloth").querySelector(".server-status")?.textContent).toBe("Enter key again");
    expect(host.textContent).toContain(
      "Unsloth found, but its address was changed. Enter your Unsloth key again.",
    );
    // The key is kept but not sent: the field is open for a new one, Remove stays.
    expect(keyField("unsloth").placeholder).toBe("Paste a new key");
    expect(buttonsIn(card("unsloth"), "Remove")).toHaveLength(1);
    expect(host.textContent).not.toContain("Stored in your system's keychain.");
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
    expect(card("unsloth").querySelector(".server-status")?.textContent).toBe("Key missing");
    expect(card("unsloth").textContent).toContain("Unsloth asks for a key. Paste it here.");
    const input = keyField("unsloth");
    expect(input.placeholder).toBe("sk-unsloth-…");
    // A key with a space is refused before it leaves the window, in words at the field.
    type(input, "sk unsloth");
    await submit(input);
    expect(mocks.setKey).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "A key holds no spaces or line breaks.",
    );
    type(input, "  sk-unsloth-MARKER ");
    await submit(input);
    expect(mocks.setKey).toHaveBeenCalledWith("unsloth", "sk-unsloth-MARKER");
    expect(mocks.accept).toHaveBeenCalled();
    // Stored: the field gives way to "stored" with Replace and Remove, the value never shows.
    expect(card("unsloth").querySelector(".server-key-input")).toBeNull();
    expect(card("unsloth").querySelector(".server-key-ok")?.textContent).toBe(
      "Stored in your system's keychain.",
    );
    expect(host.textContent).toContain("Stored in your system's keychain.");
    expect(host.textContent).not.toContain("Key stored.");
    expect(buttonsIn(card("unsloth"), "Replace")).toHaveLength(1);
    expect(buttonsIn(card("unsloth"), "Remove")).toHaveLength(1);
    expect(host.textContent).not.toContain("MARKER");
  });

  it("replaces a stored key in a field that opens on demand, and cancels it", async () => {
    mocks.local = { ...STATE, lmstudio: { ...off, keyStored: true } };
    mocks.setKey.mockImplementation(() =>
      Promise.resolve({ ...STATE, lmstudio: { ...off, keyStored: true } }),
    );
    mocks.accept.mockImplementation((value) => {
      mocks.local = parseLocalLlmState(value);
    });
    await render();
    expect(card("lmstudio").querySelector(".server-key-input")).toBeNull();
    act(() => {
      buttonsIn(card("lmstudio"), "Replace")[0]?.click();
    });
    const input = keyField("lmstudio");
    expect(document.activeElement).toBe(input);
    expect(input.placeholder).toBe("Paste a new key");
    // Cancel closes it again without a word to the backend.
    act(() => {
      buttonsIn(card("lmstudio"), "Cancel")[0]?.click();
    });
    expect(card("lmstudio").querySelector(".server-key-input")).toBeNull();
    act(() => {
      buttonsIn(card("lmstudio"), "Replace")[0]?.click();
    });
    type(keyField("lmstudio"), "lm-MARKER-2");
    await submit(keyField("lmstudio"));
    expect(mocks.setKey).toHaveBeenCalledWith("lmstudio", "lm-MARKER-2");
    expect(card("lmstudio").querySelector(".server-key-input")).toBeNull();
    expect(mocks.deleteKey).not.toHaveBeenCalled();
  });

  it("says nothing about a missing key for the four optional servers", async () => {
    await render();
    expect(host.textContent).not.toContain("No key stored yet.");
    expect(host.textContent).not.toContain("asks for a key. Paste it here.");
    expect(host.querySelectorAll('input[type="password"]')).toHaveLength(5);
  });

  it("warns about plain http as soon as a key is typed for a remote server, before saving", async () => {
    mocks.addresses.strata = mocks.view("http://192.0.2.9:8080", "http://127.0.0.1:8080", true);
    await render();
    expect(host.textContent).not.toContain("Strata key cross");
    // Typing in another server's field changes nothing here.
    type(keyField("ollama"), "x");
    expect(host.textContent).not.toContain("Strata key cross");
    const input = keyField("strata");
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
    type(keyField("lmstudio"), "lm-MARKER");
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
    // Nothing stored: no Remove.
    expect(buttons("Remove")).toHaveLength(0);
    const input = keyField("lmstudio");
    type(input, " lm-MARKER ");
    await submit(input);
    expect(mocks.setKey).toHaveBeenCalledWith("lmstudio", "lm-MARKER");
    expect(host.textContent).not.toContain("MARKER");
    expect(host.textContent).toContain("Stored in your system's keychain.");
    expect(host.textContent).not.toContain("Key stored.");
    await act(async () => {
      buttonsIn(card("lmstudio"), "Remove")[0]?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.deleteKey).toHaveBeenCalledWith("lmstudio");
    // Removed: the empty field is back.
    expect(keyField("lmstudio").value).toBe("");
    expect(host.textContent).toContain("Key removed.");
  });

  it("says in the head and at the key what a refusing server wants", async () => {
    mocks.local = {
      ...STATE,
      llamaapp: { running: false, models: [], hint: "keyMissing" },
      strata: { running: false, models: [], hint: "keyRejected", keyStored: true },
      lmstudio: { running: false, models: [], hint: "keyAddress", keyStored: true },
    };
    await render();
    expect(card("llamaapp").querySelector(".server-status")?.textContent).toBe("Key missing");
    expect(card("llamaapp").textContent).toContain("Llama (llama.app) asks for a key.");
    expect(card("strata").querySelector(".server-status")?.textContent).toBe("Key refused");
    expect(card("strata").querySelector(".server-dot.tone-error")).not.toBeNull();
    expect(card("strata").textContent).toContain("Strata refuses this key. Paste a new one.");
    // A refused key needs a new one: the field is open.
    expect(keyField("strata").placeholder).toBe("Paste a new key");
    expect(card("lmstudio").textContent).toContain("LM Studio found, but its address was changed.");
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
      buttonsIn(card("unsloth"), "Remove")[0]?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.deleteKey).toHaveBeenCalledWith("unsloth");
    expect(host.textContent).toContain("Key removed.");
  });
});
