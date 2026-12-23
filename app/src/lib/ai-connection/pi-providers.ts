import type {
  CapabilityProviderId,
  ProviderCapability,
} from "@openbot/shared/provider-registry";

/** Authentication methods a provider can support (extensible for web OAuth). */
export type ProviderAuthMethod = "api-key" | "oauth" | "local";

/**
 * How `@mariozechner/pi-ai` talks to the provider:
 * - `"openai-compatible"`: genuine OpenAI-compatible HTTP endpoint that can be connected via
 *   `PUT /ai-connection` (`provider: "openai-compatible"`) when the workspace supports editable
 *   AI connections.
 * - `"native"`: uses a native Pi transport (e.g. `anthropic-messages`, `bedrock-converse-stream`,
 *   GitHub Copilot OAuth, Azure deployment URLs) rather than a static generic OpenAI-compatible URL.
 */
export type PiProviderTransport = "openai-compatible" | "native";

/**
 * Additional providers supported by `@mariozechner/pi-ai` beyond the 6 core Vault
 * capability providers.
 */
export interface PiProviderSpec {
  id: string;
  displayName: string;
  /** Short model family hint shown on the card and indexed by search. */
  modelSummary: string;
  /** Search keywords (model families, aliases, capabilities). */
  keywords: readonly string[];
  capabilities: readonly ProviderCapability[];
  authModes: readonly ProviderAuthMethod[];
  transport: PiProviderTransport;
  /** Verified OpenAI-compatible endpoint URL (only set when `transport === "openai-compatible"`). */
  baseUrl?: string;
  /** Default model ID for OpenAI-compatible connection presets. */
  defaultModel?: string;
  /** Environment variable recognized by the Pi runtime for this provider. */
  envVar: string;
  keyUrl?: string;
  keyLabel?: string;
  /** Primary vendor domain used to resolve crisp real logos/favicons. */
  domain: string;
  /** Optional vendored mark id in `shared/marks` (e.g. `aws`, `azure`). */
  vendoredMarkId?: string;
  /** True for dark-on-transparent favicons that need a light plate in dark mode. */
  darkMark?: boolean;
  requiresApiKey: boolean;
}

/**
 * Extra search keywords for the 6 core Vault providers so searching model families
 * (e.g. "claude", "gpt", "nano banana", "grok", "flux") matches the right card.
 */
export const CORE_PROVIDER_KEYWORDS: Record<
  CapabilityProviderId,
  readonly string[]
> = {
  anthropic: ["claude", "sonnet", "opus", "haiku", "chat", "api key"],
  openai: [
    "gpt",
    "o3",
    "o4",
    "codex",
    "chatgpt",
    "dall-e",
    "realtime",
    "voice",
    "image",
  ],
  google: ["gemini", "nano banana", "veo", "imagen", "google"],
  xai: ["grok", "imagine", "voice", "image", "x.ai"],
  fal: ["flux", "sdxl", "image", "media", "fal.ai"],
  custom: [
    "openai-compatible",
    "vllm",
    "litellm",
    "proxy",
    "self-hosted",
    "endpoint",
  ],
};

/**
 * Auth methods each core Vault provider can support once OAuth is wired.
 * OAuth badges and filters are only shown when an OAuth flow is actually passed in.
 */
export const CORE_PROVIDER_AUTH_MODES: Record<
  CapabilityProviderId,
  readonly ProviderAuthMethod[]
> = {
  anthropic: ["oauth", "api-key"],
  openai: ["oauth", "api-key"],
  google: ["oauth", "api-key"],
  xai: ["api-key"],
  fal: ["api-key"],
  custom: ["api-key"],
};

/**
 * Curated catalog of additional `@mariozechner/pi-ai` providers surfaced in
 * Settings → AI & Models → Providers.
 */
export const PI_ADDITIONAL_PROVIDERS: readonly PiProviderSpec[] = [
  {
    id: "opencode",
    displayName: "OpenCode",
    modelSummary: "OpenCode Zen · Multi-model",
    keywords: [
      "opencode",
      "opencode-go",
      "zen",
      "claude",
      "gpt",
      "gemini",
      "coding",
    ],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "native",
    envVar: "OPENCODE_API_KEY",
    keyUrl: "https://opencode.ai/auth",
    keyLabel: "Get an OpenCode API key",
    domain: "opencode.ai",
    darkMark: true,
    requiresApiKey: true,
  },
  {
    id: "openrouter",
    displayName: "OpenRouter",
    modelSummary: "Claude · GPT · Llama · DeepSeek",
    keywords: [
      "openrouter",
      "claude",
      "gpt",
      "llama",
      "deepseek",
      "gemini",
      "router",
      "aggregator",
    ],
    capabilities: ["chat"],
    authModes: ["oauth", "api-key"],
    transport: "native",
    envVar: "OPENROUTER_API_KEY",
    keyUrl: "https://openrouter.ai/keys",
    keyLabel: "Get an OpenRouter key",
    domain: "openrouter.ai",
    darkMark: true,
    requiresApiKey: true,
  },
  {
    id: "groq",
    displayName: "Groq",
    modelSummary: "Llama · Qwen · Whisper",
    keywords: ["groq", "llama", "qwen", "whisper", "fast", "lpu", "inference"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "openai-compatible",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    envVar: "GROQ_API_KEY",
    keyUrl: "https://console.groq.com/keys",
    keyLabel: "Get a Groq API key",
    domain: "groq.com",
    requiresApiKey: true,
  },
  {
    id: "mistral",
    displayName: "Mistral",
    modelSummary: "Mistral Large · Codestral · Devstral",
    keywords: ["mistral", "codestral", "devstral", "pixtral", "mixtral", "eu"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "openai-compatible",
    baseUrl: "https://api.mistral.ai/v1",
    defaultModel: "mistral-large-latest",
    envVar: "MISTRAL_API_KEY",
    keyUrl: "https://console.mistral.ai/api-keys/",
    keyLabel: "Get a Mistral API key",
    domain: "mistral.ai",
    requiresApiKey: true,
  },
  {
    id: "deepseek",
    displayName: "DeepSeek",
    modelSummary: "DeepSeek R1 · DeepSeek V3",
    keywords: ["deepseek", "r1", "v3", "reasoner", "chat", "coding"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    envVar: "DEEPSEEK_API_KEY",
    keyUrl: "https://platform.deepseek.com/api_keys",
    keyLabel: "Get a DeepSeek API key",
    domain: "deepseek.com",
    requiresApiKey: true,
  },
  {
    id: "fireworks",
    displayName: "Fireworks AI",
    modelSummary: "Llama · DeepSeek · Qwen",
    keywords: ["fireworks", "llama", "deepseek", "qwen", "fast", "serverless"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "openai-compatible",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    defaultModel: "accounts/fireworks/models/deepseek-v3",
    envVar: "FIREWORKS_API_KEY",
    keyUrl: "https://fireworks.ai/account/api-keys",
    keyLabel: "Get a Fireworks API key",
    domain: "fireworks.ai",
    requiresApiKey: true,
  },
  {
    id: "cerebras",
    displayName: "Cerebras",
    modelSummary: "Llama · Qwen ultra-fast",
    keywords: ["cerebras", "llama", "qwen", "fast", "wafer", "inference"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "openai-compatible",
    baseUrl: "https://api.cerebras.ai/v1",
    defaultModel: "llama-3.3-70b",
    envVar: "CEREBRAS_API_KEY",
    keyUrl: "https://cloud.cerebras.ai/",
    keyLabel: "Get a Cerebras API key",
    domain: "cerebras.ai",
    darkMark: true,
    requiresApiKey: true,
  },
  {
    id: "moonshotai",
    displayName: "Moonshot / Kimi",
    modelSummary: "Kimi K2 · Moonshot",
    keywords: [
      "moonshot",
      "moonshotai",
      "kimi",
      "k2",
      "coding",
      "long-context",
    ],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "openai-compatible",
    baseUrl: "https://api.moonshot.ai/v1",
    defaultModel: "kimi-k2-0711-preview",
    envVar: "MOONSHOT_API_KEY",
    keyUrl: "https://platform.moonshot.ai/console/api-keys",
    keyLabel: "Get a Moonshot API key",
    domain: "moonshot.ai",
    darkMark: true,
    requiresApiKey: true,
  },
  {
    id: "vercel-ai-gateway",
    displayName: "Vercel AI Gateway",
    modelSummary: "Unified gateway · Multi-model",
    keywords: ["vercel", "gateway", "claude", "gpt", "gemini", "routing"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "native",
    envVar: "AI_GATEWAY_API_KEY",
    keyUrl: "https://vercel.com/dashboard",
    keyLabel: "Open Vercel AI Gateway",
    domain: "vercel.com",
    darkMark: true,
    requiresApiKey: true,
  },
  {
    id: "github-copilot",
    displayName: "GitHub Copilot",
    modelSummary: "Copilot · GPT · Claude · Gemini",
    keywords: ["github", "copilot", "gpt", "claude", "gemini"],
    capabilities: ["chat"],
    authModes: ["oauth"],
    transport: "native",
    envVar: "GITHUB_COPILOT_TOKEN",
    keyUrl: "https://github.com/features/copilot",
    keyLabel: "Manage GitHub Copilot",
    domain: "github.com",
    darkMark: true,
    requiresApiKey: false,
  },
  {
    id: "amazon-bedrock",
    displayName: "Amazon Bedrock",
    modelSummary: "AWS · Claude · Nova · Llama",
    keywords: ["amazon", "aws", "bedrock", "claude", "nova", "enterprise"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "native",
    envVar: "AWS_BEARER_TOKEN_BEDROCK",
    keyUrl: "https://console.aws.amazon.com/bedrock/",
    keyLabel: "Open AWS Bedrock console",
    domain: "aws.amazon.com",
    vendoredMarkId: "aws",
    requiresApiKey: true,
  },
  {
    id: "azure-openai-responses",
    displayName: "Azure OpenAI",
    modelSummary: "Azure · GPT · Enterprise",
    keywords: ["azure", "microsoft", "openai", "gpt", "enterprise"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    transport: "native",
    envVar: "AZURE_OPENAI_API_KEY",
    keyUrl: "https://portal.azure.com/",
    keyLabel: "Open Azure Portal",
    domain: "azure.microsoft.com",
    vendoredMarkId: "azure",
    requiresApiKey: true,
  },
  {
    id: "ollama",
    displayName: "Ollama",
    modelSummary: "Local · Llama · Qwen · DeepSeek",
    keywords: [
      "ollama",
      "local",
      "self-hosted",
      "llama",
      "qwen",
      "deepseek",
      "private",
    ],
    capabilities: ["chat"],
    authModes: ["local"],
    transport: "openai-compatible",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "llama3.3",
    envVar: "OLLAMA_HOST",
    keyUrl: "https://ollama.com/library",
    keyLabel: "Browse Ollama models",
    domain: "ollama.com",
    darkMark: true,
    requiresApiKey: false,
  },
];

/**
 * Effective auth modes shown to the user: strips `"oauth"` unless an OAuth flow
 * is actually wired in this build so we never advertise an unavailable sign-in.
 */
export function visibleAuthModes(
  modes: readonly ProviderAuthMethod[],
  oauthEnabled: boolean,
): readonly ProviderAuthMethod[] {
  if (oauthEnabled) return modes;
  const filtered = modes.filter((m) => m !== "oauth");
  return filtered.length > 0 ? filtered : modes;
}

/** Short human label for a provider's auth method badge. */
export function authModeBadgeLabel(
  modes: readonly ProviderAuthMethod[],
  oauthEnabled = false,
): string {
  const effective = visibleAuthModes(modes, oauthEnabled);
  if (effective.includes("oauth") && effective.includes("api-key")) {
    return "OAuth · API Key";
  }
  if (effective.includes("oauth")) {
    return oauthEnabled ? "OAuth" : "Via env";
  }
  if (effective.includes("local")) return "Local";
  return "API Key";
}

/** Rejects unfilled template hostnames (e.g. `YOUR-RESOURCE.openai.azure.com`). */
export function hasPlaceholderHost(address: string): boolean {
  try {
    const host = new URL(address.trim()).hostname;
    return /(?:^|[.-])your[-_]/i.test(host) || /[{}]/.test(address);
  } catch {
    return false;
  }
}

/**
 * Multi-token case-insensitive match against a provider's searchable fields
 * (id, displayName, capabilities, model families, auth modes).
 */
export function matchesProviderSearch(
  query: string,
  fields: readonly (string | undefined)[],
): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const haystack = fields
    .filter((f): f is string => Boolean(f))
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}
