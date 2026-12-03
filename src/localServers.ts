// Settings, "Providers": where Hangar finds Ollama and LM Studio (Rust `local_address.rs`, ADR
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
  if (ollama === null || lmstudio === null) return null;
  return { ollama, lmstudio };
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

// The server names as start_model.rs `LocalServer::name` writes them (localLlm.ts SERVER_NAMES;
// not imported, as localLlm.ts reaches this module through cloudModels.ts).
const DEFAULT_ONLY = /^(.{1,200}) reaches (Ollama|LM Studio) only at its default address/;

/**
 * The notice for a start refused because the program cannot follow the server's address
 * (start_model.rs `ModelError::DefaultAddressOnly`): what to do, in the language; `null` for
 * any other error.
 */
export function defaultAddressProblem(error: string, t: Translate): string | null {
  const match = DEFAULT_ONLY.exec(error);
  const program = match?.[1];
  const server = match?.[2];
  if (program === undefined || server === undefined) return null;
  return t("terminal.localDefaultOnly", { program, server });
}

/** What the field sends: `null` (the default) for a blank field, else the trimmed text. */
export function addressToSend(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}
