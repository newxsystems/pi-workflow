// OpenCode Go models the installed pi-ai catalog does not list yet, added to its "opencode-go" provider.
import type { Model, MutableModels, Provider } from "@earendil-works/pi-ai";

/**
 * SubQ Savant 1.4 Free, declared as pi's own `~/.pi/agent/models.json` declares it. OpenCode Go serves it over the
 * Responses API, not Chat Completions, at the base URL the other Go models use.
 */
const SUBQ_SAVANT_FREE: Model<"openai-responses"> = {
  id: "subq-savant-1.4-free",
  name: "SubQ Savant 1.4 Free",
  type: "chat",
  api: "openai-responses",
  provider: "opencode-go",
  baseUrl: "https://opencode.ai/inference/go/openai/v1",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 4_194_304,
  maxTokens: 4_194_304,
  thinkingLevelMap: { off: null, minimal: "low", low: "low", medium: "high", high: "high", xhigh: "max", max: "max" },
};

const EXTRA: readonly Model<"openai-responses">[] = [SUBQ_SAVANT_FREE];

/** Adds the extra models to the "opencode-go" provider; a model the catalog already lists keeps the catalog's entry. */
export function withExtraGoModels(models: MutableModels): MutableModels {
  const go = models.getProvider("opencode-go");
  if (go === undefined) throw new Error('pi-ai has no "opencode-go" provider to add models to');
  const missing = (listed: readonly { id: string }[]) => EXTRA.filter((model) => !listed.some((known) => known.id === model.id));
  const extended: Provider = {
    ...go,
    getModels: () => {
      const listed = go.getModels();
      return [...listed, ...missing(listed)];
    },
    getAllModels: () => {
      const listed = go.getAllModels?.() ?? go.getModels();
      return [...listed, ...missing(listed)];
    },
  };
  models.setProvider(extended);
  return models;
}
