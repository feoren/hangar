// @vitest-environment happy-dom

// Settings, "Providers": one card per local server with its state, an address field and a key
// field, both saved when left or with Enter, Escape taking back what was typed. The address shows
// the default as its placeholder, sends what changed (blank: the default), takes the backend's
// normalized form and probe, names a refusal in words, offers its reset icon only while another
// address is set, and warns about plain http to another computer. The key is optional except for
// Unsloth, can be shown with the eye, and shows as stored with Replace and a remove icon once
// saved.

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
  addresses: Record<"ollama" | "lmstudio" | "llamaapp" | "strata" | "unsloth" | "magnitude", View>;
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
      magnitude: view(null, "http://127.0.0.1:10100"),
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
  magnitude: off,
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
    magnitude: mocks.view(null, "http://127.0.0.1:10100"),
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

type ServerId = "ollama" | "lmstudio" | "llamaapp" | "strata" | "unsloth" | "magnitude";
const SERVERS: readonly ServerId[] = [
  "ollama",
  "lmstudio",
  "llamaapp",
  "strata",
  "unsloth",
  "magnitude",
];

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

/** The icon button named `label` in a server's card (reset, show, remove). */
function icon(id: ServerId, label: string): HTMLButtonElement | null {
  return card(id).querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

/** What a field's help says, from its `aria-describedby` (its live region comes last). */
function helpOf(input: HTMLInputElement): string {
  const ids = (input.getAttribute("aria-describedby") ?? "").split(" ");
  return document.getElementById(ids[ids.length - 1] ?? "")?.textContent ?? "";
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

/** A key pressed in the field, as React hears it; true when it stopped before the page (the dialog). */
async function press(input: HTMLInputElement, key: string): Promise<boolean> {
  let reached = false;
  const outside = (event: Event) => {
    if (event instanceof KeyboardEvent && event.key === key) reached = true;
  };
  document.body.addEventListener("keydown", outside);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await settle();
  });
  document.body.removeEventListener("keydown", outside);
  return !reached;
}

/** Focus leaves the field, for `to` or for nothing. */
async function leave(input: HTMLInputElement, to: Element | null = null) {
  await act(async () => {
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to }));
    await settle();
  });
}

describe("LocalServerSettings", () => {
  it("shows one card per server, each with an address and a key field", async () => {
    await render();
    expect(host.textContent).toContain("Local models");
    expect(host.textContent).toContain("empty means the default");
    const cards = host.querySelectorAll(".server-card");
    expect(cards).toHaveLength(6);
    const names = ["Ollama", "LM Studio", "Llama (llama.app)", "Strata", "Unsloth", "Magnitude"];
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
    expect(address("magnitude").placeholder).toBe("http://127.0.0.1:10100");
    // The live state as a word beside the name.
    expect(card("ollama").querySelector(".server-status")?.textContent).toBe("Running · 2 models");
    expect(card("lmstudio").querySelector(".server-status")?.textContent).toBe("Off");
    expect(card("ollama").querySelector(".server-dot.tone-ok")).not.toBeNull();
    expect(card("lmstudio").querySelector(".server-dot.tone-off")).not.toBeNull();
    // No Save buttons: the fields save themselves. Nothing to reset while the defaults apply.
    expect(buttons("Save")).toHaveLength(0);
    expect(host.querySelectorAll('button[aria-label="Reset to default"]')).toHaveLength(0);
    expect(host.textContent).not.toContain("unencrypted");
  });

  it("marks the key optional for five servers and required for Unsloth, the why only read", async () => {
    await render();
    for (const id of SERVERS) {
      const tag = card(id).querySelector(".server-tag");
      expect(tag?.textContent).toBe(id === "unsloth" ? "required" : "optional");
      expect(tag?.classList.contains("required")).toBe(id === "unsloth");
    }
    // "Optional" explains itself: its sentence is the tag's tooltip and describes the field, but
    // takes no line of its own.
    const optional = card("ollama").querySelector(".server-tag");
    expect(optional?.getAttribute("title")).toBe("Only needed if your server asks for a key.");
    const about = keyField("ollama").getAttribute("aria-describedby")?.split(" ")[0] ?? "";
    expect(document.getElementById(about)?.textContent).toBe(
      "Only needed if your server asks for a key.",
    );
    expect(document.getElementById(about)?.classList.contains("sr-only")).toBe(true);
    expect(helpOf(keyField("ollama"))).toBe("");
    // Where Unsloth's key comes from is news: that one shows.
    expect(helpOf(keyField("unsloth"))).toBe(
      "Unsloth needs a key. Create it in Unsloth under Settings > API.",
    );
    expect(keyField("ollama").placeholder).toBe("Paste key");
    expect(keyField("unsloth").placeholder).toBe("sk-unsloth-…");
  });

  it("lists Magnitude's models and never a start button for it", async () => {
    mocks.local = {
      ...STATE,
      magnitude: {
        running: true,
        models: [{ id: "hf:org/Qwen3-GGUF/Qwen3-Q4_K_M.gguf", label: "Qwen3", loaded: false }],
      },
    };
    await render();
    expect(card("magnitude").querySelector(".server-status")?.textContent).toBe(
      "Running · 1 model",
    );
    mocks.local = { ...STATE, magnitude: { running: false, models: [], hint: "appOnly" } };
    await render();
    expect(card("magnitude").querySelector(".server-card-detail")?.textContent).toBe(
      "Magnitude is running, but its server is off.",
    );
    expect(buttonsIn(card("magnitude"), "Start server")).toHaveLength(0);
  });

  it("marks the key required where a server answers only with one", async () => {
    mocks.local = { ...STATE, strata: { running: false, models: [], hint: "keyMissing" } };
    await render();
    expect(card("strata").querySelector(".server-tag")?.textContent).toBe("required");
    expect(card("strata").querySelector(".server-status")?.textContent).toBe("Key missing");
    expect(helpOf(keyField("strata"))).toBe("Strata asks for a key. Paste it here.");
    expect(card("ollama").querySelector(".server-tag")?.textContent).toBe("optional");
  });

  it("shows and hides the typed key with the eye, without saving on the way", async () => {
    await render();
    const input = keyField("lmstudio");
    const eye = icon("lmstudio", "Show key");
    expect(eye?.getAttribute("aria-pressed")).toBe("false");
    expect(eye?.getAttribute("aria-controls")).toBe(input.id);
    type(input, "lm-MARKER");
    // Moving to the eye inside the field is not leaving it.
    await leave(input, eye);
    expect(mocks.setKey).not.toHaveBeenCalled();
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

  it("saves the key when the focus leaves through the eye", async () => {
    await render();
    const input = keyField("lmstudio");
    const eye = icon("lmstudio", "Show key");
    type(input, "lm-MARKER");
    // Tab onto the eye: still inside the field's frame, nothing saved yet.
    await leave(input, eye);
    expect(mocks.setKey).not.toHaveBeenCalled();
    // Tab on, out of the frame: the typed key is saved, once.
    if (eye === null) throw new Error("no eye");
    await act(async () => {
      eye.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: address("strata") }),
      );
      await settle();
    });
    expect(mocks.setKey).toHaveBeenCalledTimes(1);
    expect(mocks.setKey).toHaveBeenCalledWith("lmstudio", "lm-MARKER");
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
      icon("ollama", "Show key")?.click();
    });
    type(keyField("ollama"), "ollama-MARKER");
    await press(keyField("ollama"), "Enter");
    // Stored: no field any more, so nothing typed can show.
    expect(card("ollama").querySelector(".server-key-input")).toBeNull();
    expect(host.textContent).not.toContain("MARKER");
  });

  it("shows nothing outside Tauri, where no address could be saved", async () => {
    mocks.localServers.mockImplementation(() => Promise.reject(new Error("no backend")));
    await render();
    expect(host.querySelector("input")).toBeNull();
  });

  it("saves a changed address when the field is left and says so briefly", async () => {
    vi.useFakeTimers();
    try {
      const probed = {
        ollama: { running: true, custom: true, models: [] },
        lmstudio: off,
        llamaapp: off,
        strata: off,
        unsloth: off,
        magnitude: off,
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
      await leave(address("ollama"));
      expect(mocks.setAddress).toHaveBeenCalledWith("ollama", "HTTP://192.0.2.20:11434/");
      expect(mocks.accept).toHaveBeenCalledWith(probed);
      expect(address("ollama").value).toBe("http://192.0.2.20:11434");
      // "Saved" at the field, read out, then gone again.
      expect(card("ollama").querySelector(".server-ok")?.textContent).toBe("Saved");
      expect(helpOf(address("ollama"))).toContain("Saved");
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(card("ollama").querySelector(".server-ok")).toBeNull();
      // Leaving again without a change sends nothing.
      await leave(address("ollama"));
      expect(mocks.setAddress).toHaveBeenCalledTimes(1);
      // Another address: reset is offered, and plain http to another computer gets its word.
      expect(icon("ollama", "Reset to default")).not.toBeNull();
      expect(card("ollama").querySelector(".server-warn")?.textContent).toBe(
        t("providers.plainHttp"),
      );
      // The installed programs that cannot follow it are named; LM Studio keeps its default.
      expect(host.textContent).toContain(
        "Its models are not offered for programs that only reach the default address: Codex CLI.",
      );
      expect(host.textContent).not.toContain("Goose");
      expect(host.textContent).not.toContain("Hermes Agent");
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves the address with Enter", async () => {
    mocks.setAddress.mockImplementation(() =>
      Promise.resolve({
        addresses: {
          ...mocks.addresses,
          strata: mocks.view("https://gpu-box.example:8080", "http://127.0.0.1:8080"),
        },
        state: STATE,
      }),
    );
    await render();
    type(address("strata"), "https://gpu-box.example:8080");
    await press(address("strata"), "Enter");
    expect(mocks.setAddress).toHaveBeenCalledWith("strata", "https://gpu-box.example:8080");
    expect(address("strata").value).toBe("https://gpu-box.example:8080");
  });

  it("takes back a typed address with Escape, and lets the next Escape close the dialog", async () => {
    mocks.addresses.lmstudio = mocks.view("https://gpu-box.example:1234", "http://127.0.0.1:1234");
    await render();
    type(address("lmstudio"), "http://192.0.2.5:1234");
    expect(await press(address("lmstudio"), "Escape")).toBe(true);
    expect(address("lmstudio").value).toBe("https://gpu-box.example:1234");
    // Nothing left to take back: Escape goes on to the dialog.
    expect(await press(address("lmstudio"), "Escape")).toBe(false);
    await leave(address("lmstudio"));
    expect(mocks.setAddress).not.toHaveBeenCalled();
  });

  it("sends nothing unchanged or without http(s), and names a refusal at the field once", async () => {
    // Tauri rejects with the backend's error as it serializes: here a bare code.
    mocks.setAddress.mockRejectedValue("credentials");
    await render();
    const field = address("lmstudio");
    // Unchanged (still empty): nothing to send, with Enter or on leaving.
    await press(field, "Enter");
    await leave(field);
    expect(mocks.setAddress).not.toHaveBeenCalled();
    // Without a scheme it is named at the field and never sent.
    type(field, "192.0.2.5:1234");
    await leave(field);
    expect(mocks.setAddress).not.toHaveBeenCalled();
    expect(helpOf(field)).toBe("The address starts with http:// or https://.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    type(field, "http://user:pass@192.0.2.5:1234");
    await press(field, "Enter");
    expect(mocks.setAddress).toHaveBeenCalledWith("lmstudio", "http://user:pass@192.0.2.5:1234");
    // The message sits at the field and describes it.
    expect(helpOf(field)).toBe("Leave out the user name and password.");
    const help = document.getElementById(field.getAttribute("aria-describedby") ?? "");
    expect(help?.classList.contains("error-text")).toBe(true);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    // Leaving the refused text again does not send it a second time.
    await leave(field);
    expect(mocks.setAddress).toHaveBeenCalledTimes(1);
    // Typing again clears the message.
    type(field, "http://192.0.2.5:1234");
    expect(host.textContent).not.toContain("Leave out the user name and password.");
    // Any other failure says it was not saved.
    mocks.setAddress.mockRejectedValue("storage");
    await leave(field);
    expect(host.textContent).toContain("The address could not be saved.");
  });

  it("resets a set address to the default with the icon in the field", async () => {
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
    const reset = icon("lmstudio", "Reset to default");
    expect(reset?.getAttribute("title")).toBe("Reset to default");
    // Moving to the icon after typing does not save what the field holds first.
    type(address("lmstudio"), "https://other.example:1234");
    await leave(address("lmstudio"), reset);
    await act(async () => {
      reset?.click();
      await settle();
    });
    expect(mocks.setAddress).toHaveBeenCalledTimes(1);
    expect(mocks.setAddress).toHaveBeenCalledWith("lmstudio", null);
    expect(address("lmstudio").value).toBe("");
    expect(icon("lmstudio", "Reset to default")).toBeNull();
    expect(host.textContent).not.toContain("Its models are not offered");
  });

  it("saves the typed address when the focus leaves through the reset icon", async () => {
    mocks.addresses.lmstudio = mocks.view("https://gpu-box.example:1234", "http://127.0.0.1:1234");
    mocks.setAddress.mockImplementation(() =>
      Promise.resolve({
        addresses: {
          ...mocks.addresses,
          lmstudio: mocks.view("https://other.example:1234", "http://127.0.0.1:1234"),
        },
        state: STATE,
      }),
    );
    await render();
    const reset = icon("lmstudio", "Reset to default");
    if (reset === null) throw new Error("no reset icon");
    type(address("lmstudio"), "https://other.example:1234");
    // Tab onto the reset icon: inside the frame, nothing sent.
    await leave(address("lmstudio"), reset);
    expect(mocks.setAddress).not.toHaveBeenCalled();
    // Tab on, out of the frame: what was typed is saved, not the default.
    await act(async () => {
      reset.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: keyField("lmstudio") }),
      );
      await settle();
    });
    expect(mocks.setAddress).toHaveBeenCalledTimes(1);
    expect(mocks.setAddress).toHaveBeenCalledWith("lmstudio", "https://other.example:1234");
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
    expect(helpOf(keyField("unsloth"))).toBe(
      "Unsloth found, but its address was changed. Enter your Unsloth key again.",
    );
    // The key is kept but not sent: the field is open for a new one, the remove icon stays.
    expect(keyField("unsloth").placeholder).toBe("Paste a new key");
    expect(icon("unsloth", "Remove key")).not.toBeNull();
    expect(card("unsloth").querySelector(".server-key-stored")).toBeNull();
    expect(host.textContent).toContain(
      "Prompts and your Unsloth key cross the network unencrypted.",
    );
  });

  it("keeps Unsloth's key in the keychain: saved on leaving, never shown, stored line after", async () => {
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
    expect(helpOf(keyField("unsloth"))).toBe("Unsloth asks for a key. Paste it here.");
    const input = keyField("unsloth");
    expect(input.placeholder).toBe("sk-unsloth-…");
    // Leaving an empty field does nothing.
    await leave(input);
    expect(mocks.setKey).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBeNull();
    // A key with a space is refused before it leaves the window, in words at the field.
    type(input, "sk unsloth");
    await leave(input);
    expect(mocks.setKey).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(helpOf(input)).toBe("A key holds no spaces or line breaks.");
    type(input, "  sk-unsloth-MARKER ");
    await leave(input);
    expect(mocks.setKey).toHaveBeenCalledWith("unsloth", "sk-unsloth-MARKER");
    expect(mocks.accept).toHaveBeenCalled();
    // Stored: the field gives way to "Saved" with Replace and the remove icon; a screen reader
    // hears that the key is stored. The value never shows.
    expect(card("unsloth").querySelector(".server-key-input")).toBeNull();
    expect(card("unsloth").querySelector(".server-key-ok")?.textContent).toBe("Saved");
    expect(card("unsloth").querySelector(".server-key-stored")?.getAttribute("title")).toBe(
      "Stored in your system's keychain.",
    );
    expect(card("unsloth").querySelector(".sr-only:not([id])")?.textContent).toBe("Key stored.");
    expect(buttonsIn(card("unsloth"), "Replace")).toHaveLength(1);
    expect(icon("unsloth", "Remove key")).not.toBeNull();
    expect(host.textContent).not.toContain("MARKER");
  });

  it("replaces a stored key in a field that opens on demand, and Escape closes it again", async () => {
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
    // Typed, the first Escape empties the field; the next closes it, back on Replace.
    type(input, "half");
    expect(await press(input, "Escape")).toBe(true);
    expect(input.value).toBe("");
    expect(await press(input, "Escape")).toBe(true);
    expect(card("lmstudio").querySelector(".server-key-input")).toBeNull();
    expect(document.activeElement).toBe(buttonsIn(card("lmstudio"), "Replace")[0]);
    // Opened and left empty: it closes, nothing sent.
    act(() => {
      buttonsIn(card("lmstudio"), "Replace")[0]?.click();
    });
    await leave(keyField("lmstudio"));
    expect(card("lmstudio").querySelector(".server-key-input")).toBeNull();
    act(() => {
      buttonsIn(card("lmstudio"), "Replace")[0]?.click();
    });
    type(keyField("lmstudio"), "lm-MARKER-2");
    await press(keyField("lmstudio"), "Enter");
    expect(mocks.setKey).toHaveBeenCalledTimes(1);
    expect(mocks.setKey).toHaveBeenCalledWith("lmstudio", "lm-MARKER-2");
    expect(card("lmstudio").querySelector(".server-key-input")).toBeNull();
    // Saved with Enter: the focus waits on Replace, not lost on the page.
    expect(document.activeElement).toBe(buttonsIn(card("lmstudio"), "Replace")[0]);
    expect(mocks.deleteKey).not.toHaveBeenCalled();
  });

  it("says nothing about a missing key for the five optional servers", async () => {
    await render();
    expect(host.textContent).not.toContain("No key stored yet.");
    expect(host.textContent).not.toContain("asks for a key. Paste it here.");
    expect(host.querySelectorAll('input[type="password"]')).toHaveLength(6);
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
    // Nothing stored: no remove icon.
    expect(host.querySelectorAll('button[aria-label="Remove key"]')).toHaveLength(0);
    const input = keyField("lmstudio");
    type(input, " lm-MARKER ");
    await press(input, "Enter");
    expect(mocks.setKey).toHaveBeenCalledWith("lmstudio", "lm-MARKER");
    expect(host.textContent).not.toContain("MARKER");
    expect(card("lmstudio").querySelector(".server-key-ok")?.textContent).toBe("Saved");
    const remove = icon("lmstudio", "Remove key");
    expect(remove?.getAttribute("title")).toBe("Remove key");
    await act(async () => {
      remove?.click();
      await settle();
    });
    expect(mocks.deleteKey).toHaveBeenCalledWith("lmstudio");
    // Removed: the empty field is back, with the focus in it.
    expect(keyField("lmstudio").value).toBe("");
    expect(document.activeElement).toBe(keyField("lmstudio"));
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

  it("removes a stored Unsloth key with the icon on its stored line", async () => {
    mocks.local = { ...STATE, unsloth: { running: true, models: [], keyStored: true } };
    mocks.deleteKey.mockImplementation(() => Promise.resolve({ ...STATE, unsloth: off }));
    await render();
    expect(card("unsloth").querySelector(".server-key-ok")?.textContent).toBe("Saved");
    await act(async () => {
      icon("unsloth", "Remove key")?.click();
      await settle();
    });
    expect(mocks.deleteKey).toHaveBeenCalledWith("unsloth");
    expect(host.textContent).toContain("Key removed.");
  });
});
