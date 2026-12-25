import {
  type Api,
  getModels,
  type KnownProvider,
  type Model,
  type OAuthCredentials,
} from "@mariozechner/pi-ai";
import { getOAuthApiKey, getOAuthProvider } from "@mariozechner/pi-ai/oauth";
import {
  getPiKeyProviderEntry,
  PI_KEY_PROVIDER_IDS,
  PI_KEY_PROVIDER_REGISTRY,
  type PiKeyProviderId,
} from "@openbot/shared/provider-registry";

export type PiProviderId =
  | "anthropic"
  | "google"
  | "openai"
  | "openai-codex"
  | "github-copilot"
  | "xai"
  | "ollama"
  | PiKeyProviderId;

export type PiAuthMethod = "api_key" | "oauth" | "local";

export type ResolveOAuthApiKeyFn = typeof getOAuthApiKey;

export type WebOAuthRuntimeProviderId =
  | "google"
  | "openrouter"
  | "github-copilot"
  | "openai-codex"
  | "anthropic";

export type ResolvedWebOAuthProviderToken = {
  accessToken: string;
  quotaProject?: string;
  baseUrl?: string;
};

export type ResolveWebOAuthTokenFn = (
  provider: WebOAuthRuntimeProviderId,
) => Promise<ResolvedWebOAuthProviderToken | null>;

export interface PiProviderAuthInput {
  /** Explicit provider name or alias (e.g. "anthropic", "claude", "gemini", "openai", "openrouter", "ollama"). */
  provider?: string;
  /** Explicit model ID, optionally prefixed with `provider/` (e.g. "anthropic/claude-sonnet-4-5"). */
  model?: string;
  /** Explicit API key or OAuth token override. */
  apiKey?: string | null;
  /** Explicit base URL override (for Ollama, proxies, or OpenAI-compatible endpoints). */
  baseUrl?: string;
  /** Stored OAuth credentials keyed by pi-ai OAuth provider ID (e.g. "anthropic", "openai-codex"). */
  oauthCredentials?: Record<string, OAuthCredentials>;
  /** Environment variables map. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Optional custom OAuth resolver (for tests). Defaults to `pi-ai/oauth`'s `getOAuthApiKey`. */
  resolveOAuthApiKey?: ResolveOAuthApiKeyFn;
  /** Optional server-stored Web OAuth token resolver (auto-refreshes expiring tokens). */
  resolveWebOAuthToken?: ResolveWebOAuthTokenFn;
  /**
   * When true and `provider === "openai"` has a valid OpenAI API key, keep `provider: "openai"`
   * instead of hijacking the run to `openai-codex` Web OAuth.
   */
  preferApiKey?: boolean;
}

export interface ResolvedPiRuntimeConfig {
  provider: PiProviderId;
  modelId: string;
  model: Model<Api>;
  apiKey: string | undefined;
  authMethod: PiAuthMethod;
  authSource: string;
  baseUrl?: string;
  updatedOAuthCredentials?: OAuthCredentials;
  /** Set when credentials came from server-stored Web OAuth so callers can re-resolve per LLM request. */
  webOAuthProvider?: WebOAuthRuntimeProviderId;
}

function isGeminiNextGenModel(modelId: string): boolean {
  return /^gemini-(?:[4-9]\b|helium\b|(?:pro|flash(?:-lite)?)-latest\b)/i.test(
    modelId,
  );
}

/**
 * Newer Anthropic models (e.g. claude-sonnet-5-5) reject `thinking: { type: "disabled" }` with
 * HTTP 400, and newer Google Gemini models (Gemini 4 / Helium / `*-latest`) reject pi-ai's
 * fallback `thinkingConfig: { thinkingBudget: 0 }` when thinking is off. Omitting the disabled
 * thinking field lets each API use the model's native default. Shaped as a pi-ai `onPayload`
 * hook, shared by the agent loop and one-shot calls.
 */
export function omitDisabledThinking(
  payload: unknown,
  model: Model<Api>,
): unknown {
  if (!payload || typeof payload !== "object") {
    return undefined;
  }
  if (
    model.api === "anthropic-messages" &&
    "thinking" in payload &&
    (payload as { thinking?: { type?: string } }).thinking?.type === "disabled"
  ) {
    const next = { ...(payload as Record<string, unknown>) };
    delete next.thinking;
    return next;
  }
  if (
    model.api === "google-generative-ai" &&
    isGeminiNextGenModel(model.id) &&
    "config" in payload
  ) {
    const config = (payload as { config?: unknown }).config;
    if (config && typeof config === "object" && "thinkingConfig" in config) {
      const thinkingConfig = (
        config as {
          thinkingConfig?: {
            thinkingBudget?: unknown;
            includeThoughts?: unknown;
          };
        }
      ).thinkingConfig;
      if (
        thinkingConfig?.thinkingBudget === 0 &&
        thinkingConfig.includeThoughts !== true
      ) {
        const nextConfig = { ...(config as Record<string, unknown>) };
        delete nextConfig.thinkingConfig;
        return { ...(payload as Record<string, unknown>), config: nextConfig };
      }
    }
  }
  return undefined;
}

export class PiProviderAuthError extends Error {
  readonly code = "PI_PROVIDER_AUTH_MISSING";
  readonly provider: PiProviderId;

  constructor(provider: PiProviderId, message: string) {
    super(message);
    this.name = "PiProviderAuthError";
    this.provider = provider;
  }
}

const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";
const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_OPENCODE_BASE_URL = "https://opencode.ai/zen/v1";
const DEFAULT_OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";
const DEFAULT_GITHUB_COPILOT_BASE_URL =
  "https://api.individual.githubcopilot.com";
const DEFAULT_XAI_BASE_URL = "https://api.x.ai/v1";

const DEFAULT_MODELS: Record<PiProviderId, string> = {
  anthropic: "claude-sonnet-4-5",
  google: "gemini-2.5-flash",
  openai: "gpt-4.1",
  "openai-codex": "gpt-5.2-codex",
  "github-copilot": "claude-sonnet-4",
  openrouter: PI_KEY_PROVIDER_REGISTRY.openrouter.defaultModel,
  opencode: PI_KEY_PROVIDER_REGISTRY.opencode.defaultModel,
  "opencode-go": PI_KEY_PROVIDER_REGISTRY["opencode-go"].defaultModel,
  xai: "grok-4",
  groq: PI_KEY_PROVIDER_REGISTRY.groq.defaultModel,
  deepseek: PI_KEY_PROVIDER_REGISTRY.deepseek.defaultModel,
  mistral: PI_KEY_PROVIDER_REGISTRY.mistral.defaultModel,
  fireworks: PI_KEY_PROVIDER_REGISTRY.fireworks.defaultModel,
  cerebras: PI_KEY_PROVIDER_REGISTRY.cerebras.defaultModel,
  together: PI_KEY_PROVIDER_REGISTRY.together.defaultModel,
  minimax: PI_KEY_PROVIDER_REGISTRY.minimax.defaultModel,
  moonshotai: PI_KEY_PROVIDER_REGISTRY.moonshotai.defaultModel,
  "kimi-coding": PI_KEY_PROVIDER_REGISTRY["kimi-coding"].defaultModel,
  zai: PI_KEY_PROVIDER_REGISTRY.zai.defaultModel,
  huggingface: PI_KEY_PROVIDER_REGISTRY.huggingface.defaultModel,
  "vercel-ai-gateway":
    PI_KEY_PROVIDER_REGISTRY["vercel-ai-gateway"].defaultModel,
  "amazon-bedrock": PI_KEY_PROVIDER_REGISTRY["amazon-bedrock"].defaultModel,
  "azure-openai-responses":
    PI_KEY_PROVIDER_REGISTRY["azure-openai-responses"].defaultModel,
  xiaomi: PI_KEY_PROVIDER_REGISTRY.xiaomi.defaultModel,
  ollama: "llama3.2",
};

const PI_KEY_ALIAS_MAP: ReadonlyMap<string, PiKeyProviderId> = (() => {
  const map = new Map<string, PiKeyProviderId>();
  for (const id of PI_KEY_PROVIDER_IDS) {
    map.set(id, id);
    for (const alias of PI_KEY_PROVIDER_REGISTRY[id].aliases ?? []) {
      map.set(alias, id);
    }
  }
  return map;
})();

/** Providers whose upstream model IDs legitimately contain `/` vendor prefixes. */
const SLASH_MODEL_PROVIDERS: ReadonlySet<PiProviderId> = new Set(
  PI_KEY_PROVIDER_IDS.filter(
    (id) => PI_KEY_PROVIDER_REGISTRY[id].slashModelIds,
  ),
);

function readEnv(
  env: Record<string, string | undefined>,
  ...keys: string[]
): { key: string; value: string } | undefined {
  for (const key of keys) {
    const raw = env[key]?.trim();
    if (raw) {
      return { key, value: raw };
    }
  }
  return undefined;
}

export function normalizePiProvider(
  raw: string | undefined,
): PiProviderId | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  switch (value) {
    case "anthropic":
    case "claude":
    case "claude-code":
    case "anthropic-oauth":
      return "anthropic";
    case "google":
    case "gemini":
    case "google-gemini":
    case "google-generative-ai":
      return "google";
    case "openai":
    case "chatgpt":
      return "openai";
    case "openai-codex":
    case "codex":
    case "chatgpt-oauth":
      return "openai-codex";
    case "github-copilot":
    case "copilot":
      return "github-copilot";
    case "xai":
    case "x-ai":
    case "grok":
      return "xai";
    case "ollama":
    case "local":
    case "openai-compatible":
      return "ollama";
    default:
      return PI_KEY_ALIAS_MAP.get(value);
  }
}

export function defaultPiModelFor(provider: PiProviderId): string {
  return DEFAULT_MODELS[provider];
}

export function parseProviderAndModel(
  modelSpec: string | undefined,
  explicitProvider?: string,
): { provider?: PiProviderId; modelId?: string } {
  const trimmedModel = modelSpec?.trim();
  const normalizedExplicit = normalizePiProvider(explicitProvider);

  if (!trimmedModel) {
    return { provider: normalizedExplicit };
  }

  const slashIdx = trimmedModel.indexOf("/");
  if (slashIdx > 0) {
    const prefix = trimmedModel.slice(0, slashIdx);
    const rest = trimmedModel.slice(slashIdx + 1).trim();
    const prefixProvider = normalizePiProvider(prefix);
    if (prefixProvider && rest) {
      // OpenRouter model IDs often include an upstream vendor prefix (e.g. "anthropic/claude-sonnet-4.5")
      // or OpenRouter's own router aliases ("openrouter/auto", "openrouter/free").
      if (normalizedExplicit === "openrouter") {
        if (prefixProvider === "openrouter") {
          // Strip a single transport qualifier (`openrouter/anthropic/claude-sonnet-4.5` or
          // `openrouter/openrouter/auto`), but NEVER strip native aliases like `openrouter/auto`.
          return {
            provider: "openrouter",
            modelId: rest.includes("/") ? rest : trimmedModel,
          };
        }
        return { provider: "openrouter", modelId: trimmedModel };
      }
      if (prefixProvider === "openrouter" && !normalizedExplicit) {
        return {
          provider: "openrouter",
          modelId: rest.includes("/") ? rest : trimmedModel,
        };
      }
      if (normalizedExplicit && SLASH_MODEL_PROVIDERS.has(normalizedExplicit)) {
        if (prefixProvider === normalizedExplicit) {
          return { provider: normalizedExplicit, modelId: rest };
        }
        return { provider: normalizedExplicit, modelId: trimmedModel };
      }
      return {
        provider: normalizedExplicit ?? prefixProvider,
        modelId: rest,
      };
    }
  }

  return { provider: normalizedExplicit, modelId: trimmedModel };
}

function normalizeOpenAICompatibleBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/\/v\d+$/.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/v1`;
}

function normalizeAnthropicBaseUrl(raw: string): string {
  // `@anthropic-ai/sdk` appends `/v1/messages` itself, so strip any trailing slashes and `/v1`.
  return raw.trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
}

function inferProviderFromEnv(
  env: Record<string, string | undefined>,
  oauthCredentials?: Record<string, OAuthCredentials>,
): PiProviderId {
  if (
    oauthCredentials?.anthropic ||
    readEnv(
      env,
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ANTHROPIC_OAUTH_TOKEN",
      "ANTHROPIC_API_KEY",
    )
  ) {
    return "anthropic";
  }
  if (
    oauthCredentials?.google ||
    oauthCredentials?.["google-gemini"] ||
    readEnv(
      env,
      "GOOGLE_OAUTH_TOKEN",
      "GEMINI_OAUTH_TOKEN",
      "GOOGLE_API_KEY",
      "GEMINI_API_KEY",
    )
  ) {
    return "google";
  }
  if (
    oauthCredentials?.["openai-codex"] ||
    readEnv(env, "OPENAI_CODEX_OAUTH_TOKEN", "CHATGPT_OAUTH_TOKEN")
  ) {
    return "openai-codex";
  }
  if (
    oauthCredentials?.["github-copilot"] ||
    readEnv(env, "GITHUB_COPILOT_OAUTH_TOKEN", "COPILOT_GITHUB_TOKEN")
  ) {
    return "github-copilot";
  }
  if (readEnv(env, "OPENAI_API_KEY")) {
    return "openai";
  }
  if (readEnv(env, "OPENROUTER_API_KEY")) {
    return "openrouter";
  }
  if (readEnv(env, "OPENCODE_API_KEY")) {
    return "opencode";
  }
  if (readEnv(env, "OPENCODE_GO_API_KEY")) {
    return "opencode-go";
  }
  if (readEnv(env, "XAI_API_KEY")) {
    return "xai";
  }
  for (const id of PI_KEY_PROVIDER_IDS) {
    if (id === "openrouter" || id === "opencode" || id === "opencode-go") {
      continue;
    }
    if (readEnv(env, ...PI_KEY_PROVIDER_REGISTRY[id].envVars)) {
      return id;
    }
  }
  if (readEnv(env, "OLLAMA_BASE_URL", "OLLAMA_HOST")) {
    return "ollama";
  }
  if (readEnv(env, "OPENAI_BASE_URL")) {
    return "openai";
  }
  return "anthropic";
}

function findCatalogModel(
  provider: Exclude<PiProviderId, "ollama">,
  modelId: string,
): Model<Api> | undefined {
  let models: Model<Api>[];
  try {
    models = (getModels(provider as KnownProvider) as Model<Api>[]) ?? [];
  } catch {
    return undefined;
  }
  const exact = models.find((m) => m.id === modelId);
  if (exact) return exact;
  const lower = modelId.toLowerCase();
  return models.find((m) => m.id.toLowerCase() === lower);
}

function buildCustomModel(
  provider: PiProviderId,
  modelId: string,
  baseUrl?: string,
  useOpenAIResponses = false,
): Model<Api> {
  if (provider === "anthropic") {
    return {
      id: modelId,
      name: modelId,
      api: "anthropic-messages",
      provider: "anthropic",
      baseUrl: baseUrl
        ? normalizeAnthropicBaseUrl(baseUrl)
        : "https://api.anthropic.com",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 16_384,
    };
  }

  if (provider === "google") {
    const template = (() => {
      try {
        const models = getModels("google") as Model<Api>[];
        return (
          models.find((m) => m.api === "google-generative-ai" && m.reasoning) ??
          models[0]
        );
      } catch {
        return undefined;
      }
    })();
    const isLegacyNonReasoning =
      /^gemini-(?:1\.|2\.0)\b|^gemma-[123]\b/i.test(modelId) &&
      !/thinking/i.test(modelId);
    return {
      id: modelId,
      name: modelId,
      api: "google-generative-ai",
      provider: "google",
      baseUrl:
        baseUrl?.trim().replace(/\/+$/, "") ||
        template?.baseUrl ||
        "https://generativelanguage.googleapis.com/v1beta",
      ...(template?.headers ? { headers: { ...template.headers } } : {}),
      reasoning: !isLegacyNonReasoning,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: template?.contextWindow ?? 1_048_576,
      maxTokens: template?.maxTokens ?? 65_536,
    };
  }

  if (provider === "openai-codex") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-codex-responses",
      provider: "openai-codex",
      baseUrl: baseUrl ?? "https://chatgpt.com/backend-api",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 272_000,
      maxTokens: 128_000,
    };
  }

  if (provider === "github-copilot") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "github-copilot",
      baseUrl: baseUrl ?? DEFAULT_GITHUB_COPILOT_BASE_URL,
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 16_384,
    };
  }

  if (provider === "opencode") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "opencode",
      baseUrl: baseUrl ?? DEFAULT_OPENCODE_BASE_URL,
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 16_384,
    };
  }

  if (provider === "opencode-go") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "opencode-go",
      baseUrl: baseUrl ?? DEFAULT_OPENCODE_GO_BASE_URL,
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 16_384,
    };
  }

  if (provider === "openrouter") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "openrouter",
      baseUrl: baseUrl ?? DEFAULT_OPENROUTER_BASE_URL,
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 16_384,
    };
  }

  if (provider === "xai") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "xai",
      baseUrl: baseUrl
        ? normalizeOpenAICompatibleBaseUrl(baseUrl)
        : DEFAULT_XAI_BASE_URL,
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 131_072,
      maxTokens: 16_384,
    };
  }

  const piKeyEntry = getPiKeyProviderEntry(provider);
  if (piKeyEntry) {
    const resolvedBase = (() => {
      const raw = baseUrl ?? piKeyEntry.baseUrl;
      if (!raw) return "";
      if (piKeyEntry.api === "anthropic-messages") {
        return normalizeAnthropicBaseUrl(raw);
      }
      if (piKeyEntry.api === "openai-completions") {
        return normalizeOpenAICompatibleBaseUrl(raw);
      }
      return raw.trim().replace(/\/+$/, "");
    })();
    return {
      id: modelId,
      name: modelId,
      api: piKeyEntry.api,
      provider,
      baseUrl: resolvedBase,
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 16_384,
    };
  }

  if (provider === "ollama") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "ollama",
      baseUrl: normalizeOpenAICompatibleBaseUrl(
        baseUrl ?? DEFAULT_OLLAMA_BASE_URL,
      ),
      reasoning:
        modelId.includes("r1") ||
        modelId.includes("qwq") ||
        modelId.includes("deepseek"),
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 8_192,
    };
  }

  // OpenAI or OpenAI-compatible custom endpoint
  const resolvedBaseUrl = baseUrl
    ? normalizeOpenAICompatibleBaseUrl(baseUrl)
    : "https://api.openai.com/v1";
  return {
    id: modelId,
    name: modelId,
    api:
      baseUrl && !useOpenAIResponses
        ? "openai-completions"
        : "openai-responses",
    provider: "openai",
    baseUrl: resolvedBaseUrl,
    reasoning:
      modelId.startsWith("o1") ||
      modelId.startsWith("o3") ||
      modelId.startsWith("o4") ||
      modelId.startsWith("gpt-5"),
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
  };
}

export function resolvePiModel(
  provider: PiProviderId,
  modelId: string,
  options?: {
    baseUrl?: string;
    env?: Record<string, string | undefined>;
  },
): Model<Api> {
  const env = options?.env ?? process.env;
  const openAiApiPref = readEnv(
    env,
    "SUPABOTS_OPENAI_API",
    "COPILOTKIT_OPENAI_API",
  )?.value.toLowerCase();
  const useOpenAIResponses = openAiApiPref === "responses";

  if (provider === "ollama") {
    const rawBase =
      options?.baseUrl ??
      readEnv(env, "OLLAMA_BASE_URL", "OLLAMA_HOST", "OPENAI_BASE_URL")?.value;
    return buildCustomModel("ollama", modelId, rawBase, false);
  }

  const catalog = findCatalogModel(provider, modelId);
  if (!catalog) {
    const rawBase =
      options?.baseUrl ??
      (provider === "openai"
        ? readEnv(env, "OPENAI_BASE_URL")?.value
        : provider === "anthropic"
          ? readEnv(env, "ANTHROPIC_BASE_URL")?.value
          : undefined);
    return buildCustomModel(provider, modelId, rawBase, useOpenAIResponses);
  }

  if (provider === "openai") {
    const rawBase = options?.baseUrl ?? readEnv(env, "OPENAI_BASE_URL")?.value;
    if (rawBase) {
      return {
        ...catalog,
        baseUrl: normalizeOpenAICompatibleBaseUrl(rawBase),
        api: useOpenAIResponses ? "openai-responses" : "openai-completions",
      };
    }
  }

  if (provider === "anthropic") {
    const rawBase =
      options?.baseUrl ?? readEnv(env, "ANTHROPIC_BASE_URL")?.value;
    if (rawBase) {
      return {
        ...catalog,
        baseUrl: normalizeAnthropicBaseUrl(rawBase),
      };
    }
  }

  if (options?.baseUrl) {
    return {
      ...catalog,
      baseUrl: options.baseUrl.trim().replace(/\/+$/, ""),
    };
  }

  return catalog;
}

/**
 * Resolves the active Pi provider, `Model`, and authentication credential
 * (API key, OAuth subscription token, or local Ollama endpoint) from explicit
 * options and environment variables.
 */
export async function resolvePiProviderAuth(
  input: PiProviderAuthInput = {},
): Promise<ResolvedPiRuntimeConfig> {
  const env = input.env ?? process.env;
  const resolveOAuth = input.resolveOAuthApiKey ?? getOAuthApiKey;

  const envProvider = readEnv(env, "SUPABOTS_PROVIDER", "BOT_PROVIDER")?.value;
  const envModel = readEnv(env, "SUPABOTS_MODEL", "BOT_MODEL")?.value;

  const parsed = parseProviderAndModel(
    input.model ?? envModel,
    input.provider ?? envProvider,
  );

  let provider: PiProviderId =
    parsed.provider ?? inferProviderFromEnv(env, input.oauthCredentials);
  const explicitKey = input.apiKey?.trim() || undefined;

  let apiKey: string | undefined;
  let googleOAuthBearerToken: string | undefined;
  let googleQuotaProject: string | undefined;
  let authMethod: PiAuthMethod = "api_key";
  let authSource = "explicit";
  let updatedOAuthCredentials: OAuthCredentials | undefined;
  let webOAuthProvider: WebOAuthRuntimeProviderId | undefined;
  let baseUrl = input.baseUrl?.trim() || undefined;

  if (provider === "anthropic") {
    // M10: Web OAuth connected in Vault takes precedence over explicit/Vault/env API keys,
    // matching `resolveMediaProviderStatuses` (`source: "oauth"` > `"vault"` > `"env"`).
    if (input.resolveWebOAuthToken) {
      const webOAuth = await input.resolveWebOAuthToken("anthropic");
      if (webOAuth?.accessToken) {
        apiKey = webOAuth.accessToken;
        authMethod = "oauth";
        authSource = "web_oauth:anthropic";
        webOAuthProvider = "anthropic";
      }
    }
    if (!apiKey && explicitKey) {
      apiKey = explicitKey;
      authMethod = explicitKey.includes("sk-ant-oat") ? "oauth" : "api_key";
      authSource = "explicit";
    } else if (!apiKey && input.oauthCredentials?.anthropic) {
      const oauth = await resolveOAuth("anthropic", input.oauthCredentials);
      if (oauth) {
        apiKey = oauth.apiKey;
        authMethod = "oauth";
        authSource = "oauth:anthropic";
        updatedOAuthCredentials = oauth.newCredentials;
      }
    }
    if (!apiKey) {
      const oauthEnv = readEnv(
        env,
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_OAUTH_TOKEN",
      );
      if (oauthEnv) {
        apiKey = oauthEnv.value;
        authMethod = "oauth";
        authSource = oauthEnv.key;
      }
    }
    if (!apiKey) {
      const keyEnv = readEnv(env, "ANTHROPIC_API_KEY");
      if (keyEnv) {
        apiKey = keyEnv.value;
        authMethod = "api_key";
        authSource = keyEnv.key;
      }
    }
    if (!apiKey) {
      throw new PiProviderAuthError(
        "anthropic",
        "Anthropic credentials are not configured. Set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN (or connect Claude OAuth).",
      );
    }
  } else if (provider === "google") {
    if (input.resolveWebOAuthToken) {
      const webOAuth = await input.resolveWebOAuthToken("google");
      if (webOAuth?.accessToken) {
        googleOAuthBearerToken = webOAuth.accessToken;
        googleQuotaProject = webOAuth.quotaProject;
        authMethod = "oauth";
        authSource = "web_oauth:google";
        webOAuthProvider = "google";
      }
    }
    if (!apiKey && !googleOAuthBearerToken && explicitKey) {
      apiKey = explicitKey;
      authMethod = "api_key";
      authSource = "explicit";
    } else if (
      !apiKey &&
      !googleOAuthBearerToken &&
      (input.oauthCredentials?.google ||
        input.oauthCredentials?.["google-gemini"])
    ) {
      const credKey = input.oauthCredentials.google
        ? "google"
        : "google-gemini";
      if (!input.resolveOAuthApiKey && !getOAuthProvider(credKey)) {
        throw new PiProviderAuthError(
          "google",
          `Google OAuth provider "${credKey}" is not registered in pi-ai. Set GOOGLE_OAUTH_TOKEN, GEMINI_OAUTH_TOKEN, GOOGLE_API_KEY, or register a custom OAuth provider.`,
        );
      }
      const oauth = await resolveOAuth(credKey, input.oauthCredentials);
      if (oauth) {
        googleOAuthBearerToken = oauth.apiKey;
        authMethod = "oauth";
        authSource = `oauth:${credKey}`;
        updatedOAuthCredentials = oauth.newCredentials;
      }
    }
    if (!apiKey && !googleOAuthBearerToken) {
      const oauthEnv = readEnv(env, "GOOGLE_OAUTH_TOKEN", "GEMINI_OAUTH_TOKEN");
      if (oauthEnv) {
        googleOAuthBearerToken = oauthEnv.value;
        authMethod = "oauth";
        authSource = oauthEnv.key;
      }
    }
    if (!apiKey && !googleOAuthBearerToken) {
      const keyEnv = readEnv(env, "GOOGLE_API_KEY", "GEMINI_API_KEY");
      if (keyEnv) {
        apiKey = keyEnv.value;
        authMethod = "api_key";
        authSource = keyEnv.key;
      }
    }
    if (!apiKey && !googleOAuthBearerToken) {
      throw new PiProviderAuthError(
        "google",
        "Google Gemini credentials are not configured. Set GOOGLE_API_KEY, GEMINI_API_KEY, or GOOGLE_OAUTH_TOKEN.",
      );
    }
  } else if (provider === "openai-codex") {
    if (input.resolveWebOAuthToken) {
      const webOAuth = await input.resolveWebOAuthToken("openai-codex");
      if (webOAuth?.accessToken) {
        apiKey = webOAuth.accessToken;
        authMethod = "oauth";
        authSource = "web_oauth:openai-codex";
        webOAuthProvider = "openai-codex";
      }
    }
    if (!apiKey && explicitKey) {
      apiKey = explicitKey;
      authMethod = "oauth";
      authSource = "explicit";
    } else if (!apiKey && input.oauthCredentials?.["openai-codex"]) {
      const oauth = await resolveOAuth("openai-codex", input.oauthCredentials);
      if (oauth) {
        apiKey = oauth.apiKey;
        authMethod = "oauth";
        authSource = "oauth:openai-codex";
        updatedOAuthCredentials = oauth.newCredentials;
      }
    }
    if (!apiKey) {
      const oauthEnv = readEnv(
        env,
        "OPENAI_CODEX_OAUTH_TOKEN",
        "CHATGPT_OAUTH_TOKEN",
        "OPENAI_OAUTH_TOKEN",
      );
      if (oauthEnv) {
        apiKey = oauthEnv.value;
        authMethod = "oauth";
        authSource = oauthEnv.key;
      }
    }
    if (!apiKey) {
      throw new PiProviderAuthError(
        "openai-codex",
        "ChatGPT / OpenAI Codex OAuth credentials are not configured. Set OPENAI_CODEX_OAUTH_TOKEN or connect ChatGPT OAuth.",
      );
    }
  } else if (provider === "openai") {
    const customBase = baseUrl ?? readEnv(env, "OPENAI_BASE_URL")?.value;
    if (customBase) {
      baseUrl = normalizeOpenAICompatibleBaseUrl(customBase);
    }

    const hasOpenAiApiKey = Boolean(
      explicitKey || readEnv(env, "OPENAI_API_KEY"),
    );
    // M3: When the caller explicitly picked an OpenAI model (or requested API key auth) and a valid
    // OpenAI API key is present, keep `provider: "openai"` instead of hijacking to `openai-codex`.
    const keepDirectOpenAi = Boolean(
      hasOpenAiApiKey && (input.preferApiKey || parsed.modelId),
    );
    if (!baseUrl && !keepDirectOpenAi && input.resolveWebOAuthToken) {
      // M10: Web OAuth connected in Vault takes precedence over explicit/Vault/env API keys
      // when no specific direct OpenAI model was selected, matching `resolveMediaProviderStatuses`.
      const webOAuth = await input.resolveWebOAuthToken("openai-codex");
      if (webOAuth?.accessToken) {
        provider = "openai-codex";
        apiKey = webOAuth.accessToken;
        authMethod = "oauth";
        authSource = "web_oauth:openai-codex";
        webOAuthProvider = "openai-codex";
      }
    }
    if (!apiKey && explicitKey) {
      apiKey = explicitKey;
      authMethod = "api_key";
      authSource = "explicit";
    }
    if (!apiKey) {
      const keyEnv = readEnv(env, "OPENAI_API_KEY");
      if (keyEnv) {
        apiKey = keyEnv.value;
        authMethod = "api_key";
        authSource = keyEnv.key;
      }
    }

    // Fall back to ChatGPT / OpenAI Codex OAuth when OpenAI is selected without an API key.
    if (!apiKey && !baseUrl) {
      if (input.oauthCredentials?.["openai-codex"]) {
        const oauth = await resolveOAuth(
          "openai-codex",
          input.oauthCredentials,
        );
        if (oauth) {
          provider = "openai-codex";
          apiKey = oauth.apiKey;
          authMethod = "oauth";
          authSource = "oauth:openai-codex";
          updatedOAuthCredentials = oauth.newCredentials;
        }
      }
      if (!apiKey) {
        const oauthEnv = readEnv(
          env,
          "OPENAI_CODEX_OAUTH_TOKEN",
          "CHATGPT_OAUTH_TOKEN",
          "OPENAI_OAUTH_TOKEN",
        );
        if (oauthEnv) {
          provider = "openai-codex";
          apiKey = oauthEnv.value;
          authMethod = "oauth";
          authSource = oauthEnv.key;
        }
      }
    }

    // Local / custom OpenAI-compatible endpoints (e.g. Ollama, vLLM, LM Studio) may not require a key.
    if (!apiKey && baseUrl) {
      apiKey = "local";
      authMethod = "local";
      authSource = "OPENAI_BASE_URL";
    }

    if (!apiKey) {
      throw new PiProviderAuthError(
        "openai",
        "OpenAI credentials are not configured. Set OPENAI_API_KEY, OPENAI_CODEX_OAUTH_TOKEN, or OPENAI_BASE_URL.",
      );
    }
  } else if (provider === "github-copilot") {
    if (input.resolveWebOAuthToken) {
      const webOAuth = await input.resolveWebOAuthToken("github-copilot");
      if (webOAuth?.accessToken) {
        apiKey = webOAuth.accessToken;
        if (!baseUrl && webOAuth.baseUrl) {
          baseUrl = webOAuth.baseUrl;
        }
        authMethod = "oauth";
        authSource = "web_oauth:github-copilot";
        webOAuthProvider = "github-copilot";
      }
    }
    if (!apiKey && explicitKey) {
      apiKey = explicitKey;
      authMethod = "oauth";
      authSource = "explicit";
    } else if (!apiKey && input.oauthCredentials?.["github-copilot"]) {
      const oauth = await resolveOAuth(
        "github-copilot",
        input.oauthCredentials,
      );
      if (oauth) {
        apiKey = oauth.apiKey;
        authMethod = "oauth";
        authSource = "oauth:github-copilot";
        updatedOAuthCredentials = oauth.newCredentials;
      }
    }
    if (!apiKey) {
      const oauthEnv = readEnv(
        env,
        "GITHUB_COPILOT_OAUTH_TOKEN",
        "COPILOT_GITHUB_TOKEN",
      );
      if (oauthEnv) {
        apiKey = oauthEnv.value;
        authMethod = "oauth";
        authSource = oauthEnv.key;
      }
    }
    if (!apiKey) {
      throw new PiProviderAuthError(
        "github-copilot",
        "GitHub Copilot OAuth credentials are not configured. Connect GitHub Copilot in Settings or set GITHUB_COPILOT_OAUTH_TOKEN.",
      );
    }
  } else if (provider === "openrouter") {
    if (input.resolveWebOAuthToken) {
      const webOAuth = await input.resolveWebOAuthToken("openrouter");
      if (webOAuth?.accessToken) {
        apiKey = webOAuth.accessToken;
        authMethod = "oauth";
        authSource = "web_oauth:openrouter";
        webOAuthProvider = "openrouter";
      }
    }
    if (!apiKey && explicitKey) {
      apiKey = explicitKey;
      authMethod = "api_key";
      authSource = "explicit";
    }
    if (!apiKey) {
      const keyEnv = readEnv(env, "OPENROUTER_API_KEY");
      if (keyEnv) {
        apiKey = keyEnv.value;
        authMethod = "api_key";
        authSource = keyEnv.key;
      }
    }
    if (!apiKey) {
      throw new PiProviderAuthError(
        "openrouter",
        "OpenRouter credentials are not configured. Connect OpenRouter in Settings or set OPENROUTER_API_KEY.",
      );
    }
  } else if (provider === "opencode" || provider === "opencode-go") {
    if (explicitKey) {
      apiKey = explicitKey;
      authMethod = "api_key";
      authSource = "explicit";
    } else {
      const keyEnv =
        provider === "opencode-go"
          ? readEnv(env, "OPENCODE_GO_API_KEY", "OPENCODE_API_KEY")
          : readEnv(env, "OPENCODE_API_KEY");
      if (keyEnv) {
        apiKey = keyEnv.value;
        authMethod = "api_key";
        authSource = keyEnv.key;
      }
    }
    if (!apiKey) {
      throw new PiProviderAuthError(
        provider,
        `OpenCode credentials are not configured. Set ${provider === "opencode-go" ? "OPENCODE_GO_API_KEY or OPENCODE_API_KEY" : "OPENCODE_API_KEY"} (or add an OpenCode key in Settings).`,
      );
    }
  } else if (provider === "xai") {
    if (explicitKey) {
      apiKey = explicitKey;
      authMethod = "api_key";
      authSource = "explicit";
    } else {
      const keyEnv = readEnv(env, "XAI_API_KEY");
      if (keyEnv) {
        apiKey = keyEnv.value;
        authMethod = "api_key";
        authSource = keyEnv.key;
      }
    }
    if (!apiKey) {
      throw new PiProviderAuthError(
        "xai",
        "xAI credentials are not configured. Set XAI_API_KEY (or add an xAI key in Settings).",
      );
    }
  } else if (provider === "ollama") {
    const rawBase =
      baseUrl ??
      readEnv(env, "OLLAMA_BASE_URL", "OLLAMA_HOST", "OPENAI_BASE_URL")
        ?.value ??
      DEFAULT_OLLAMA_BASE_URL;
    baseUrl = normalizeOpenAICompatibleBaseUrl(rawBase);
    const keyEnv = readEnv(env, "OLLAMA_API_KEY");
    apiKey = explicitKey ?? keyEnv?.value ?? "ollama";
    authMethod = "local";
    authSource = explicitKey ? "explicit" : (keyEnv?.key ?? "ollama:local");
  } else {
    const piKeyEntry = getPiKeyProviderEntry(provider);
    if (piKeyEntry) {
      if (provider === "azure-openai-responses" && !baseUrl) {
        const azureBase = readEnv(env, "AZURE_OPENAI_BASE_URL")?.value;
        if (azureBase) {
          baseUrl = azureBase;
        } else {
          const resourceName = readEnv(
            env,
            "AZURE_OPENAI_RESOURCE_NAME",
          )?.value;
          if (resourceName) {
            baseUrl = `https://${resourceName}.openai.azure.com/openai/v1`;
          }
        }
      }
      if (explicitKey) {
        apiKey = explicitKey;
        authMethod = "api_key";
        authSource = "explicit";
      } else {
        const keyEnv = readEnv(
          env,
          ...piKeyEntry.envVars,
          ...(piKeyEntry.runtimeFallbackEnvVars ?? []),
        );
        if (keyEnv) {
          apiKey = keyEnv.value;
          authMethod = "api_key";
          authSource = keyEnv.key;
        }
      }
      if (!apiKey) {
        const envHint = piKeyEntry.envVars.join(" or ");
        throw new PiProviderAuthError(
          provider,
          `${piKeyEntry.displayName} credentials are not configured. Set ${envHint} (or add a ${piKeyEntry.displayName} key in Settings).`,
        );
      }
    }
  }

  const modelId = parsed.modelId || defaultPiModelFor(provider);
  let model = resolvePiModel(provider, modelId, { baseUrl, env });

  if (googleOAuthBearerToken) {
    model = {
      ...model,
      headers: {
        ...model.headers,
        Authorization: `Bearer ${googleOAuthBearerToken}`,
        ...(googleQuotaProject
          ? { "x-goog-user-project": googleQuotaProject }
          : {}),
      },
    };
  }

  return {
    provider,
    modelId: model.id,
    model,
    apiKey,
    authMethod,
    authSource,
    ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
    ...(updatedOAuthCredentials ? { updatedOAuthCredentials } : {}),
    ...(webOAuthProvider ? { webOAuthProvider } : {}),
  };
}
