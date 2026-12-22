// Pi and Oh My Pi load this file with `-e` in a session that Hangar started with a local model:
// it registers that one model of the local server as the provider `hangar-local`. Everything
// comes from the session's variables, so the file is the same for every session and holds no key
// (`$HANGAR_LOCAL_KEY` is read by Pi itself). Without the variables it does nothing, and
// `--provider hangar-local` then stops Pi instead of starting another model
// (measured with 1.8.0, docs/wiki/pages/sources/local-adapter-measurement.md).
export default function hangarLocalModel(pi) {
  const baseUrl = process.env.HANGAR_LOCAL_BASE;
  const id = process.env.HANGAR_LOCAL_MODEL;
  if (!baseUrl || !id) return;
  pi.registerProvider("hangar-local", {
    name: "Hangar local",
    baseUrl,
    apiKey: "$HANGAR_LOCAL_KEY",
    api: "openai-completions",
    models: [
      {
        id,
        name: id,
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 16384,
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
      },
    ],
  });
}
