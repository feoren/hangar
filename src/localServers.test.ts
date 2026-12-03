import { describe, expect, it } from "vitest";

import type { Profile } from "./api";
import { startProblem } from "./cloudModels";
import { createTranslator } from "./i18n";
import {
  addressErrorText,
  addressToSend,
  defaultAddressProblem,
  defaultOnlyPrograms,
  localGoneProblem,
  parseLocalAddresses,
  parseLocalServersSaved,
} from "./localServers";

const en = createTranslator("en");

const DEFAULTS = {
  ollama: { address: null, defaultAddress: "http://127.0.0.1:11434", plainRemote: false },
  lmstudio: {
    address: "http://192.0.2.5:1234",
    defaultAddress: "http://127.0.0.1:1234",
    plainRemote: true,
  },
};

describe("parseLocalAddresses", () => {
  it("reads both servers as the backend sends them", () => {
    expect(parseLocalAddresses(DEFAULTS)).toEqual(DEFAULTS);
  });

  it("is null for anything else", () => {
    expect(parseLocalAddresses(null)).toBeNull();
    expect(parseLocalAddresses([])).toBeNull();
    expect(parseLocalAddresses({ ollama: DEFAULTS.ollama })).toBeNull();
    expect(
      parseLocalAddresses({ ...DEFAULTS, ollama: { ...DEFAULTS.ollama, address: 7 } }),
    ).toBeNull();
    expect(
      parseLocalAddresses({ ...DEFAULTS, ollama: { ...DEFAULTS.ollama, address: "" } }),
    ).toBeNull();
    expect(
      parseLocalAddresses({
        ...DEFAULTS,
        ollama: { ...DEFAULTS.ollama, address: `http://${"a".repeat(200)}` },
      }),
    ).toBeNull();
    expect(
      parseLocalAddresses({ ...DEFAULTS, lmstudio: { ...DEFAULTS.lmstudio, plainRemote: 1 } }),
    ).toBeNull();
  });

  it("reads the answer to a new address with its probe", () => {
    const state = { ollama: { running: true, models: [] } };
    expect(parseLocalServersSaved({ addresses: DEFAULTS, state })).toEqual({
      addresses: DEFAULTS,
      state,
    });
    expect(parseLocalServersSaved({ state })).toBeNull();
  });
});

describe("addressErrorText", () => {
  it("names each refusal and calls anything else not saved", () => {
    expect(addressErrorText("credentials")).toBe("providers.address.credentials");
    expect(addressErrorText("anyHost")).toBe("providers.address.anyHost");
    expect(addressErrorText("path")).toBe("providers.address.path");
    expect(addressErrorText("storage")).toBe("providers.address.saveFailed");
    expect(addressErrorText(new Error("x"))).toBe("providers.address.saveFailed");
  });
});

describe("defaultOnlyPrograms", () => {
  it("names the installed programs that cannot follow the server, each once and sorted", () => {
    const programs: Pick<Profile, "name" | "installed" | "localDefaultOnly">[] = [
      { name: "Hermes Agent", installed: true, localDefaultOnly: ["lmstudio"] },
      { name: "Codex CLI", installed: true, localDefaultOnly: ["ollama", "lmstudio"] },
      { name: "Codex CLI", installed: true, localDefaultOnly: ["lmstudio"] },
      { name: "Goose", installed: false, localDefaultOnly: ["lmstudio"] },
      { name: "Aider", installed: true },
    ];
    expect(defaultOnlyPrograms(programs, "lmstudio")).toEqual(["Codex CLI", "Hermes Agent"]);
    expect(defaultOnlyPrograms(programs, "ollama")).toEqual(["Codex CLI"]);
    expect(defaultOnlyPrograms([], "ollama")).toEqual([]);
  });
});

// The backend's texts verbatim, as start_model.rs
// `the_local_refusals_keep_the_text_the_window_reads` holds them: change both together.
const DEFAULT_ONLY_ERROR =
  "Codex CLI reaches LM Studio only at its default address, not at the one in Settings";
const NO_LOCAL_ERROR = "Claude Code cannot run against Ollama";

describe("defaultAddressProblem", () => {
  it("turns the backend's refusal into what to do, in the language", () => {
    expect(defaultAddressProblem(DEFAULT_ONLY_ERROR, en)).toBe(
      "[Codex CLI reaches LM Studio only at its default address. Reset the address in Settings under Providers, then restart the session.]",
    );
    expect(
      defaultAddressProblem(
        "Codex CLI reaches Elsewhere only at its default address, not at the one in Settings",
        en,
      ),
    ).toBeNull();
    expect(defaultAddressProblem(NO_LOCAL_ERROR, en)).toBeNull();
    expect(defaultAddressProblem("boom", en)).toBeNull();
    // The session's notice goes the same way.
    expect(startProblem(DEFAULT_ONLY_ERROR, en)).toBe(
      defaultAddressProblem(DEFAULT_ONLY_ERROR, en),
    );
  });
});

describe("localGoneProblem", () => {
  it("turns the backend's refusal into what to do, in the language", () => {
    expect(localGoneProblem(NO_LOCAL_ERROR, en)).toBe(
      "[Claude Code can no longer use Ollama. Close this session and start Claude Code again with another model.]",
    );
    expect(localGoneProblem(NO_LOCAL_ERROR, createTranslator("de"))).toBe(
      "[Claude Code kann Ollama nicht mehr nutzen. Schließ diese Session und starte Claude Code mit einem anderen Modell neu.]",
    );
    // A cloud provider's refusal reads the same up to the name; it is not a local server.
    expect(localGoneProblem("Aider cannot run against OpenRouter", en)).toBeNull();
    expect(localGoneProblem(`${NO_LOCAL_ERROR}, not at all`, en)).toBeNull();
    expect(localGoneProblem(DEFAULT_ONLY_ERROR, en)).toBeNull();
    // The session's notice goes the same way.
    expect(startProblem(NO_LOCAL_ERROR, en)).toBe(localGoneProblem(NO_LOCAL_ERROR, en));
  });

  it("leaves other refusals of a local start with the backend's reason", () => {
    const invalid =
      "The model id must be 1 to 160 characters from A-Z a-z 0-9 . _ : / @ + - [ ] and must not start with '-'";
    const unsafe = "The model's arguments for Claude Code would not pass its cmd.exe launcher";
    expect(startProblem(invalid, en)).toBe(en("terminal.startFailed", { error: invalid }));
    expect(startProblem(unsafe, en)).toBe(en("terminal.startFailed", { error: unsafe }));
  });
});

describe("addressToSend", () => {
  it("sends the trimmed text, and the default for a blank field", () => {
    expect(addressToSend("  http://gpu-box.example:11434 ")).toBe("http://gpu-box.example:11434");
    expect(addressToSend("   ")).toBeNull();
  });
});
