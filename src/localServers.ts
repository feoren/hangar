// Settings, "Providers": where Hangar finds the local servers (Rust `local_address.rs`, ADR
// 0022). The backend checks, normalizes and keeps the address; the window shows it, sends what the
// person typed and turns the backend's short refusal codes into its own words. Pure.

import type { LocalServerId, Profile } from "./api";
import type { MessageKey, Translate } from "./i18n";

/** One server as Settings show it. */
export interface LocalAddress {
  /** The address set; `null` while the default applies. */
  address: string | null;
  /** The default, shown as the field's placeholder. */
  defaultAddress: string;
  /** Plain http to another computer: prompts cross the network unencrypted. */
  plainRemote: boolean;
}

export type LocalAddresses = Readonly<Record<LocalServerId, LocalAddress>>;

/** As the backend bounds an address (`local_address::MAX_CHARS`). */
const MAX_ADDRESS_CHARS = 200;

function field(value: object, name: string): unknown {
  return Reflect.get(value, name);
}

function addressText(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value.length <= MAX_ADDRESS_CHARS;
}

function parseAddress(value: unknown): LocalAddress | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const address = field(value, "address");
  const defaultAddress = field(value, "defaultAddress");
  const plainRemote = field(value, "plainRemote");
  if (!addressText(defaultAddress) || typeof plainRemote !== "boolean") return null;
  if (address !== null && !addressText(address)) return null;
  return { address, defaultAddress, plainRemote };
}

/** The answer of `local_servers`; `null` when it is not that shape. */
export function parseLocalAddresses(value: unknown): LocalAddresses | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const ollama = parseAddress(field(value, "ollama"));
  const lmstudio = parseAddress(field(value, "lmstudio"));
  const llamaapp = parseAddress(field(value, "llamaapp"));
  const strata = parseAddress(field(value, "strata"));
  const unsloth = parseAddress(field(value, "unsloth"));
  if (
    ollama === null ||
    lmstudio === null ||
    llamaapp === null ||
    strata === null ||
    unsloth === null
  ) {
    return null;
  }
  return { ollama, lmstudio, llamaapp, strata, unsloth };
}

/**
 * The answer of `set_local_server_address`: the addresses now in effect and the probe made with
 * them (for `acceptLocalLlm`, which checks it itself).
 */
export function parseLocalServersSaved(
  value: unknown,
): { addresses: LocalAddresses; state: unknown } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const addresses = parseLocalAddresses(field(value, "addresses"));
  return addresses === null ? null : { addresses, state: field(value, "state") };
}

const ERROR_TEXTS: ReadonlyMap<string, MessageKey> = new Map([
  ["invalid", "providers.address.invalid"],
  ["scheme", "providers.address.scheme"],
  ["credentials", "providers.address.credentials"],
  ["path", "providers.address.path"],
  ["tooLong", "providers.address.tooLong"],
  ["anyHost", "providers.address.anyHost"],
]);

/** The words for a refused address; anything else (a failed write, no backend) is "not saved". */
export function addressErrorText(error: unknown): MessageKey {
  return (
    (typeof error === "string" ? ERROR_TEXTS.get(error) : undefined) ??
    "providers.address.saveFailed"
  );
}

/**
 * The installed programs that reach `server` only at its default address (`localDefaultOnly`,
 * from the catalog): while another address is set, the start menu does not offer them that
 * server. Names in alphabetical order, each once.
 */
export function defaultOnlyPrograms(
  profiles: readonly Pick<Profile, "name" | "installed" | "localDefaultOnly">[],
  server: LocalServerId,
): string[] {
  const names = profiles
    .filter((profile) => profile.installed && profile.localDefaultOnly?.includes(server) === true)
    .map((profile) => profile.name);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

// The backend's texts in full (start_model.rs `ModelError`, held by its test
// `the_local_refusals_keep_the_text_the_window_reads`), with the server names as
// `LocalServer::name` writes them (localLlm.ts SERVER_NAMES; not imported, as localLlm.ts reaches
// this module through cloudModels.ts). Anchored at both ends: a cloud provider's refusal starts
// the same way ("... cannot run against OpenRouter").
const DEFAULT_ONLY =
  /^(.{1,200}) reaches (Ollama|LM Studio|Llama \(llama\.app\)|Strata|Unsloth) only at its default address, not at the one in Settings$/;
const KEY_NEEDED =
  /^(.{1,200}) cannot pass a key to (Ollama|LM Studio|Llama \(llama\.app\)|Strata|Unsloth), which only answers with one$/;
const KEY_REFUSED =
  /^The (Ollama|LM Studio|Llama \(llama\.app\)|Strata|Unsloth) server refused the stored key$/;
const NO_LOCAL =
  /^(.{1,200}) cannot run against (Ollama|LM Studio|Llama \(llama\.app\)|Strata|Unsloth)$/;

function programAndServer(
  pattern: RegExp,
  error: string,
): { program: string; server: string } | null {
  const match = pattern.exec(error);
  const program = match?.[1];
  const server = match?.[2];
  return program === undefined || server === undefined ? null : { program, server };
}

/**
 * The notice for a start refused because the program cannot follow the server's address
 * (start_model.rs `ModelError::DefaultAddressOnly`): what to do, in the language; `null` for
 * any other error.
 */
export function defaultAddressProblem(error: string, t: Translate): string | null {
  const found = programAndServer(DEFAULT_ONLY, error);
  return found === null ? null : t("terminal.localDefaultOnly", found);
}

/**
 * The notice for a start refused because the program no longer runs against that server at all
 * (start_model.rs `ModelError::NoLocal`, for instance a restored session after the catalog entry
 * lost the server): what to do, in the language; `null` for any other error.
 */
export function localGoneProblem(error: string, t: Translate): string | null {
  const found = programAndServer(NO_LOCAL, error);
  return found === null ? null : t("terminal.localGone", found);
}

/**
 * The notice for a start refused because the server answers only with its key and the program
 * passes none (start_model.rs `ModelError::KeyNeeded`): what to do, in the language; `null` for
 * any other error.
 */
export function keyNeededProblem(error: string, t: Translate): string | null {
  const found = programAndServer(KEY_NEEDED, error);
  return found === null ? null : t("terminal.localKeyNeeded", found);
}

/**
 * The notice for a start stopped because the server refused the stored key (start_model.rs
 * `ModelError::KeyRefused`): what to do, in the language; `null` for any other error.
 */
export function keyRefusedProblem(error: string, t: Translate): string | null {
  const server = KEY_REFUSED.exec(error)?.[1];
  return server === undefined ? null : t("terminal.localKeyRefused", { server });
}

/** What the field sends: `null` (the default) for a blank field, else the trimmed text. */
export function addressToSend(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}
