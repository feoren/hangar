// One small pill per local model server in the top bar (ADR 0022): a dot, green while the server
// runs and grey while it does not (amber while its program runs without it or it wants a key), the
// server's mark and, while it runs, how many models it offers. The tooltip and the accessible name
// say it in words, so the color is never the only sign. Nothing shows until the backend first answered.

import llamaappSvg from "./assets/local-llm/llamaapp.svg?raw";
import lmstudioSvg from "./assets/local-llm/lmstudio.svg?raw";
import magnitudeSvg from "./assets/local-llm/magnitude.svg?raw";
import ollamaSvg from "./assets/local-llm/ollama.svg?raw";
import strataSvg from "./assets/local-llm/strata.svg?raw";
import unslothSvg from "./assets/local-llm/unsloth.svg?raw";
import type { LocalServerId } from "./api";
import { useT } from "./i18n";
import { LOCAL_SERVERS, SERVER_NAMES, serverText, type LocalLlmState } from "./localLlm";
import { useStartStatus } from "./useLocalLlm";

interface Mark {
  viewBox: string;
  paths: readonly string[];
}

/** The marks' viewBox and path data, taken unchanged from the bundled files (NOTICE.md there). */
function markOf(svg: string): Mark {
  return {
    viewBox: /\sviewBox="([^"]+)"/.exec(svg)?.[1] ?? "0 0 24 24",
    paths: Array.from(svg.matchAll(/\sd="([^"]+)"/g), (match) => match[1] ?? ""),
  };
}

const MARKS: Readonly<Record<LocalServerId, Mark>> = {
  ollama: markOf(ollamaSvg),
  lmstudio: markOf(lmstudioSvg),
  llamaapp: markOf(llamaappSvg),
  strata: markOf(strataSvg),
  unsloth: markOf(unslothSvg),
  magnitude: markOf(magnitudeSvg),
};

/** A server's mark alone, in the text color: beside its name in the model menu and dialogs. */
export function ServerMark({ id, size = 13 }: { id: LocalServerId; size?: number }) {
  return (
    <svg
      className="server-mark"
      viewBox={MARKS[id].viewBox}
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
    >
      {MARKS[id].paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export function LocalLlmBadges({ state }: { state: LocalLlmState | null }) {
  const t = useT();
  const starts = useStartStatus();
  if (state === null) return null;
  return (
    <span className="local-llm">
      {LOCAL_SERVERS.map((id) => {
        const server = state[id];
        // A start the person asked for says so here, where the closed menu leaves no answer.
        const start = server.running ? undefined : starts[id];
        const text =
          start === "starting"
            ? `${SERVER_NAMES[id]}: ${t("localLlm.starting")}`
            : start === "failed"
              ? t("localLlm.startFailed", { name: SERVER_NAMES[id] })
              : serverText(id, server, t);
        return (
          <span
            key={id}
            className={
              server.running
                ? "local-llm-badge running"
                : start === "starting"
                  ? "local-llm-badge hinted starting"
                  : server.hint === undefined
                    ? "local-llm-badge"
                    : "local-llm-badge hinted"
            }
            role="img"
            aria-label={text}
            title={text}
            data-server={id}
          >
            <span className="local-llm-dot" aria-hidden="true" />
            <ServerMark id={id} />
            {server.running && (
              <span className="local-llm-count" aria-hidden="true">
                {server.models.length}
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}
