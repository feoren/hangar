// The list of the model search (ModelResults.tsx), pure: which models of a page are shown, which
// are held back because they do not run well here, whose variants to ask for next, and how a
// repo's name reads to someone who does not know repos.
//
// Whether a model runs well is known only once its variants are loaded, two requests to Hugging
// Face each. So the list grows from the top: a model appears once it and all before it are
// known, one that is held back only raises the count, and nothing already shown ever moves. Only
// a few are asked for at a time, and only as many as the person scrolls to.

import type { MessageKey } from "./i18n";
import type { InstallServer, LocalModel } from "./localLlm";
import { OLLAMA_HF_PREFIX } from "./localLlm";
import type { HfRepo, HfVariant, HfVariants, HubError } from "./modelHub";

export type VariantLoad = (
  { kind: "loading" } | { kind: "error"; error: HubError } | { kind: "done"; data: HfVariants }
) & {
  /** Asked again from its card: the card stays in the list, whatever comes of it. */
  kept?: true;
};

/** How many models appear before the person scrolls, and with each step of scrolling. */
export const CARD_STEP = 6;

/** How many models are asked for at the same time. */
export const LOOK_AHEAD = 3;

/**
 * Whether one of the variants runs well here: it fits the graphics card, or there is no graphics
 * card and it fits main memory (nothing runs better there). Without any statement the model is
 * not held back: Hangar does not know better.
 */
export function runsWell(variants: readonly HfVariant[]): boolean {
  return (
    variants.length > 0 &&
    (variants.some(
      ({ fit }) => fit.level === "green" || (fit.level === "yellow" && fit.vram === 0),
    ) ||
      variants.every(({ fit }) => fit.level === "unknown"))
  );
}

/** An error every further request would run into as well: asking stops until a retry. */
export function stopsAll(error: HubError): boolean {
  return error.code === "offline" || error.code === "rateLimited" || error.code === "serverGone";
}

export interface ShownModels {
  cards: HfRepo[];
  /** Models left out so far because they do not run well here. */
  hidden: number;
  /** Models to ask for now. */
  wanted: string[];
  /** Every model of the pages loaded so far is known. */
  complete: boolean;
  /** Asking stopped: Hugging Face or the server does not answer. */
  stopped?: HubError;
}

/** What the list shows of `items` until it holds `target` models. */
export function shownModels(
  items: readonly HfRepo[],
  loads: Readonly<Record<string, VariantLoad | undefined>>,
  onlyGood: boolean,
  target: number,
): ShownModels {
  const cards: HfRepo[] = [];
  let hidden = 0;
  for (const [index, repo] of items.entries()) {
    if (cards.length >= target) return { cards, hidden, wanted: [], complete: false };
    const load = loads[repo.id];
    if (repo.gated) {
      if (onlyGood) hidden += 1;
      else cards.push(repo);
      continue;
    }
    if (load?.kept === true) {
      cards.push(repo);
      continue;
    }
    if (load === undefined || load.kind === "loading") {
      const next = items
        .slice(index)
        .filter((item) => !item.gated && loads[item.id]?.kind !== "done")
        .slice(0, LOOK_AHEAD);
      return {
        cards,
        hidden,
        wanted: next.filter((item) => loads[item.id] === undefined).map((item) => item.id),
        complete: false,
      };
    }
    if (load.kind === "error") {
      if (stopsAll(load.error)) {
        return { cards, hidden, wanted: [], complete: false, stopped: load.error };
      }
      cards.push(repo);
      continue;
    }
    if (onlyGood && (load.data.gated || !runsWell(load.data.variants))) hidden += 1;
    else cards.push(repo);
  }
  return { cards, hidden, wanted: [], complete: true };
}

/** "Qwen3-Coder-30B-A3B-Instruct-GGUF" as "Qwen3 Coder 30B A3B Instruct". */
export function modelTitle(name: string): string {
  const title = name
    .replace(/(^|[-_.\s])gguf(?=$|[-_.\s])/gi, " ")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return title === "" ? name : title;
}

/** A quick way in: a word the search on Hugging Face takes, `""` for the most popular ones. */
export interface SearchChip {
  label: MessageKey;
  query: string;
}

/** The word for small models; its search never suggests itself. */
export const SMALL_QUERY = "4B";

/** The search knows only names, so each stands for a word that models of this kind carry. */
export const SEARCH_CHIPS: readonly SearchChip[] = [
  { label: "hf.chip.popular", query: "" },
  { label: "hf.chip.coding", query: "coder" },
  { label: "hf.chip.small", query: SMALL_QUERY },
  { label: "hf.chip.thinking", query: "thinking" },
];

/** What the name itself says the model was made for; nothing is guessed beyond it. */
export function modelTags(name: string): MessageKey[] {
  const words = name.toLowerCase().split(/[^a-z]+/);
  const has = (...wanted: string[]) => wanted.some((word) => words.includes(word));
  return [
    ...(has("coder", "code", "coding", "codestral", "devstral")
      ? (["hf.chip.coding"] as const)
      : []),
    ...(has("thinking", "reasoning", "reasoner") ? (["hf.chip.thinking"] as const) : []),
  ];
}

/** Whether `word` stands alone in a file name: "q4_k" is not in "x-q4_k_m.gguf". */
function hasWord(file: string, word: string): boolean {
  const at = file.lastIndexOf(word);
  return (
    at >= 0 &&
    !/[a-z0-9]/.test(file.charAt(at - 1)) &&
    !/[a-z0-9_]/.test(file.charAt(at + word.length))
  );
}

/**
 * The model on the server that a variant became: Ollama names it `hf.co/<repo>:<variant>`,
 * Magnitude `hf:<repo>/<file>` with the variant in the file's name. LM Studio's names do not tell
 * the variant, so nothing is claimed there.
 */
export function installedModel(
  server: InstallServer,
  models: readonly LocalModel[],
  repo: string,
  quant: string,
): LocalModel | undefined {
  if (server === "lmstudio") return undefined;
  if (server === "ollama") {
    const id = `${OLLAMA_HF_PREFIX}${repo}:${quant}`.toLowerCase();
    return models.find((model) => model.id.toLowerCase() === id);
  }
  const folder = `hf:${repo}/`.toLowerCase();
  const words = quant.toLowerCase().split(" · ");
  return models.find((model) => {
    const id = model.id.toLowerCase();
    if (!id.startsWith(folder)) return false;
    const file = id.slice(folder.length);
    // "Q4_0 · QAD" is the file "...-QAD-Q4_0.gguf", which is not the plain "Q4_0".
    return (
      words.every((word) => hasWord(file, word)) && words.includes("qad") === hasWord(file, "qad")
    );
  });
}
