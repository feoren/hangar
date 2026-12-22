import { describe, expect, it } from "vitest";

import type { Profile } from "./api";
import { startProblem } from "./cloudModels";
import { createTranslator } from "./i18n";
import {
  addressErrorText,
  addressToSend,
  defaultAddressProblem,
  keyNeededProblem,
  keyRefusedProblem,
  defaultOnlyPrograms,
  localGoneProblem,
  modelFileName,
  modelHoldProblem,
  modelGoneProblem,
  modelUncheckedProblem,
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
  llamaapp: { address: null, defaultAddress: "http://127.0.0.1:9931", plainRemote: false },
  strata: {
    address: "http://127.0.0.1:8081",
    defaultAddress: "http://127.0.0.1:8080",
    plainRemote: false,
  },
  unsloth: { address: null, defaultAddress: "http://127.0.0.1:8888", plainRemote: false },
  magnitude: { address: null, defaultAddress: "http://127.0.0.1:10100", plainRemote: false },
};

describe("parseLocalAddresses", () => {
  it("reads every server as the backend sends them", () => {
    expect(parseLocalAddresses(DEFAULTS)).toEqual(DEFAULTS);
  });

  it("is null for anything else", () => {
    expect(parseLocalAddresses(null)).toBeNull();
    expect(parseLocalAddresses([])).toBeNull();
    expect(parseLocalAddresses({ ollama: DEFAULTS.ollama })).toBeNull();
    // An answer without one of the newer servers is no answer of this backend.
    expect(
      parseLocalAddresses({ ollama: DEFAULTS.ollama, lmstudio: DEFAULTS.lmstudio }),
    ).toBeNull();
    expect(parseLocalAddresses({ ...DEFAULTS, strata: undefined })).toBeNull();
    expect(parseLocalAddresses({ ...DEFAULTS, unsloth: undefined })).toBeNull();
    expect(parseLocalAddresses({ ...DEFAULTS, magnitude: undefined })).toBeNull();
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

describe("keyNeededProblem", () => {
  // start_model.rs `ModelError::KeyNeeded`, verbatim (test `an_entry_without_a_key_placeholder_is_keyless`).
  const KEY_NEEDED_ERROR =
    "Codex CLI cannot pass a key to Llama (llama.app), which only answers with one";

  it("turns the refusal into what to do, in the language", () => {
    expect(keyNeededProblem(KEY_NEEDED_ERROR, en)).toBe(
      "[Codex CLI cannot pass a key to Llama (llama.app), and Llama (llama.app) only answers with one. Start another program or turn the key off on the server.]",
    );
    expect(keyNeededProblem(DEFAULT_ONLY_ERROR, en)).toBeNull();
    expect(
      keyNeededProblem("Codex CLI cannot pass a key to Elsewhere, which only answers with one", en),
    ).toBeNull();
    expect(startProblem(KEY_NEEDED_ERROR, en)).toBe(keyNeededProblem(KEY_NEEDED_ERROR, en));
  });
});

describe("keyRefusedProblem", () => {
  // start_model.rs `ModelError::KeyRefused`, verbatim.
  const KEY_REFUSED_ERROR = "The Llama (llama.app) server refused the stored key";

  it("tells to enter the key again, in the language", () => {
    expect(keyRefusedProblem(KEY_REFUSED_ERROR, en)).toBe(
      "[Llama (llama.app) refused the key. Enter it again in Settings under Providers.]",
    );
    expect(keyRefusedProblem("The Elsewhere server refused the stored key", en)).toBeNull();
    expect(keyRefusedProblem(DEFAULT_ONLY_ERROR, en)).toBeNull();
    expect(startProblem(KEY_REFUSED_ERROR, en)).toBe(keyRefusedProblem(KEY_REFUSED_ERROR, en));
  });
});

describe("the refusals name the newer servers", () => {
  it("reads Llama (llama.app) and Strata as the backend writes them", () => {
    expect(
      defaultAddressProblem(
        "Codex CLI reaches Llama (llama.app) only at its default address, not at the one in Settings",
        en,
      ),
    ).toContain("Llama (llama.app)");
    expect(localGoneProblem("Aider cannot run against Strata", en)).toContain("Strata");
    expect(localGoneProblem("Aider cannot run against Llama (llama.app)", en)).toContain(
      "Llama (llama.app)",
    );
    expect(localGoneProblem("Aider cannot run against Llama", en)).toBeNull();
  });

  it("says what to do when a start could not keep the chosen model", () => {
    const file = "C:\\work\\a b\\.qwen\\settings.json";
    const redirect = modelHoldProblem(
      `Qwen Code would leave the chosen model because of the settings in ${file}`,
      en,
    );
    expect(redirect).toContain(file);
    expect(redirect).toContain("Qwen Code");
    expect(modelHoldProblem("Goose keeps a chosen model only from version 1.64.0", en)).toContain(
      "1.64.0",
    );
    expect(
      modelHoldProblem("OpenCode cannot be limited to the chosen local model: x", en),
    ).toContain("OpenCode");
    expect(modelHoldProblem("boom", en)).toBeNull();
    expect(localGoneProblem("Hermes Agent cannot run against OpenRouter", en)).toContain(
      "OpenRouter",
    );
  });

  it("reads Magnitude in every refusal a local server can have", () => {
    expect(
      defaultAddressProblem(
        "Codex CLI reaches Magnitude only at its default address, not at the one in Settings",
        en,
      ),
    ).toContain("Magnitude");
    expect(
      keyNeededProblem("Aider cannot pass a key to Magnitude, which only answers with one", en),
    ).toContain("Magnitude");
    expect(keyRefusedProblem("The Magnitude server refused the stored key", en)).toContain(
      "Magnitude",
    );
    expect(localGoneProblem("Aider cannot run against Magnitude", en)).toContain("Magnitude");
  });
});

describe("a model Magnitude would silently replace", () => {
  const GONE =
    "Magnitude no longer lists the model 'hf:unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf'; pick another model";
  const UNCHECKED = "Magnitude did not answer, so the chosen model could not be checked";

  it("says that the model is gone, by its short name, and what to do", () => {
    expect(modelGoneProblem(GONE, en)).toBe(
      "[Magnitude no longer has the model Qwen3.5-0.8B-Q4_K_M and would silently answer with another one, so nothing was started. Close this session and start a new one with another model.]",
    );
    expect(startProblem(GONE, createTranslator("de"))).toBe(
      "[Magnitude hat das Modell Qwen3.5-0.8B-Q4_K_M nicht mehr und würde still mit einem anderen antworten. Deshalb wurde nichts gestartet. Schließ diese Session und starte eine neue mit einem anderen Modell.]",
    );
    expect(modelGoneProblem(UNCHECKED, en)).toBeNull();
    expect(modelGoneProblem(`${GONE}, really`, en)).toBeNull();
  });

  it("says that the server does not answer and to start it", () => {
    expect(modelUncheckedProblem(UNCHECKED, en)).toBe(
      "[Magnitude does not answer, so Hangar could not check that your model is still there; another one might silently answer instead. Start Magnitude, then restart the session.]",
    );
    expect(startProblem(UNCHECKED, createTranslator("de"))).toBe(
      "[Magnitude antwortet nicht. Hangar konnte deshalb nicht prüfen, ob dein Modell noch da ist; sonst könnte still ein anderes antworten. Starte Magnitude und dann die Session neu.]",
    );
    expect(modelUncheckedProblem(GONE, en)).toBeNull();
    expect(modelUncheckedProblem(`${UNCHECKED} yet`, en)).toBeNull();
  });
});

describe("modelFileName", () => {
  it("drops the folders and the file ending, nothing else", () => {
    expect(modelFileName("hf:org/Qwen3-GGUF/Qwen3-Q4_K_M.gguf")).toBe("Qwen3-Q4_K_M");
    expect(modelFileName("hf.co/org/Qwen3:Q4")).toBe("Qwen3:Q4");
    expect(modelFileName("qwen3:8b")).toBe("qwen3:8b");
    // Never an empty name.
    expect(modelFileName("org/.gguf")).toBe("org/.gguf");
    expect(modelFileName("org/")).toBe("org/");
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
    // A cloud provider the program no longer runs against reads the same and needs the same step.
    expect(localGoneProblem("Aider cannot run against OpenRouter", en)).toContain("OpenRouter");
    expect(localGoneProblem("Aider cannot run against Another", en)).toBeNull();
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
