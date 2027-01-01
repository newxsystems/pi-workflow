// Models the installed pi-ai catalog does not list yet, added to their built-in providers.
import { createProvider, envApiKeyAuth, type Api, type Model, type MutableModels, type Provider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

/** SubQ Savant 1.4 Free on OpenCode Go, served over the Responses API at the shared Go base URL. */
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

/** Muse Ember 1.1 Free on OpenCode Go, served over the Responses API. */
const GO_MUSE_EMBER_FREE: Model<"openai-responses"> = {
  id: "muse-ember-1.1-free",
  name: "Muse Ember 1.1 Free",
  type: "chat",
  api: "openai-responses",
  provider: "opencode-go",
  baseUrl: "https://opencode.ai/inference/go/openai/v1",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_048_576,
  maxTokens: 270_000,
  compat: { sessionAffinityFormat: "openai-nosession" },
  thinkingLevelMap: { off: null, minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  inputLimits: { images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 } } },
};

/** Muse Ember 1.1 (paid) on OpenCode Go. */
const GO_MUSE_EMBER: Model<"openai-responses"> = {
  ...GO_MUSE_EMBER_FREE,
  id: "muse-ember-1.1",
  name: "Muse Ember 1.1",
  cost: { input: 0.07, output: 0.35, cacheRead: 0.002, cacheWrite: 0 },
};

/** Meta: Muse Ember 1.1 (free) on OpenRouter. */
const OPENROUTER_MUSE_EMBER_FREE: Model<"openai-completions"> = {
  id: "meta/muse-ember-1.1:free",
  name: "Meta: Muse Ember 1.1 (free)",
  type: "chat",
  api: "openai-completions",
  provider: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_048_576,
  maxTokens: 524_288,
  compat: { thinkingFormat: "openrouter", supportsStrictMode: true, sendSessionAffinityHeaders: true },
  thinkingLevelMap: { off: null, minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  inputLimits: { images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 } } },
};

/** Muse Ember 1.1 on Vercel AI Gateway. */
const VERCEL_MUSE_EMBER_FREE: Model<"anthropic-messages"> = {
  id: "meta/muse-ember-1.1",
  name: "Muse Ember 1.1",
  type: "chat",
  api: "anthropic-messages",
  provider: "vercel-ai-gateway",
  baseUrl: "https://ai-gateway.vercel.sh",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_048_576,
  maxTokens: 1_048_576,
  compat: { allowEmptySignature: true },
  inputLimits: { images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 } } },
};

/** Qwen4 35B-A3B on the owner's own Strata server. */
function strataModel(baseUrl: string): Model<"openai-completions"> {
  return {
    id: "qwen4-35b-a3b-gsq-rco-iq3_xxs",
    name: "Qwen4 35B-A3B (Strata)",
    type: "chat",
    api: "openai-completions",
    provider: "strata",
    baseUrl,
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 262_144,
    maxTokens: 32_768,
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: true, maxTokensField: "max_tokens" },
    thinkingLevelMap: { off: null, minimal: "low", low: "low", medium: "high", high: "high", xhigh: "xhigh", max: "xhigh" },
  };
}

const EXTRA_BY_PROVIDER: readonly (readonly [provider: string, models: readonly Model<Api>[]])[] = [
  ["opencode-go", [SUBQ_SAVANT_FREE, GO_MUSE_EMBER_FREE, GO_MUSE_EMBER]],
  ["openrouter", [OPENROUTER_MUSE_EMBER_FREE]],
  ["vercel-ai-gateway", [VERCEL_MUSE_EMBER_FREE]],
];

/** Adds extra models to a built-in provider; a chat model the catalog already lists keeps the catalog's entry. */
function extendProvider(models: MutableModels, providerId: string, extra: readonly Model<Api>[]): void {
  const provider = models.getProvider(providerId);
  if (provider === undefined) throw new Error(`pi-ai has no "${providerId}" provider to add models to`);
  const missing = (listed: readonly { id: string; type?: string }[]) =>
    extra.filter((model) => !listed.some((known) => (known.type ?? "chat") === "chat" && known.id === model.id));
  const extended: Provider = {
    ...provider,
    getModels: () => {
      const listed = provider.getModels();
      return [...listed, ...missing(listed)];
    },
    getAllModels: () => {
      const listed = provider.getAllModels?.() ?? provider.getModels();
      return [...listed, ...missing(listed)];
    },
  };
  models.setProvider(extended);
}

/**
 * Adds extra OpenCode Go, OpenRouter and Vercel AI Gateway models to their providers, and the local Strata server when
 * STRATA_BASE_URL names one (its key is STRATA_API_KEY).
 */
export function withExtraModels(models: MutableModels): MutableModels {
  for (const [providerId, extra] of EXTRA_BY_PROVIDER) extendProvider(models, providerId, extra);
  const strataUrl = (process.env["STRATA_BASE_URL"] ?? "").trim();
  if (strataUrl !== "") {
    models.setProvider(createProvider({
      id: "strata",
      name: "Strata",
      baseUrl: strataUrl,
      auth: { apiKey: envApiKeyAuth("Strata API key", ["STRATA_API_KEY"]) },
      models: [strataModel(strataUrl)],
      api: openAICompletionsApi(),
    }));
  }
  return models;
}
