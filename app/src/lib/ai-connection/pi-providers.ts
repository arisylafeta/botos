import type {
  CapabilityProviderId,
  ProviderCapability,
} from "@openbot/shared/provider-registry";

/** Authentication methods a provider can support (extensible for web OAuth). */
export type ProviderAuthMethod = "api-key" | "oauth" | "local";

/**
 * Additional providers supported by `@mariozechner/pi-ai` beyond the 6 core Vault
 * capability providers. Each entry connects through an OpenAI-compatible endpoint
 * preset (`baseUrl`, `defaultModel`, `keyUrl`) so users can configure them in one click.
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
  baseUrl: string;
  defaultModel: string;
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
  google: ["gemini", "nano banana", "veo", "imagen", "oauth", "google"],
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
 * Auth methods supported by each core Vault provider.
 * Google Gemini supports OAuth in addition to API keys (wired by `feat/web-provider-oauth`).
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
    baseUrl: "https://opencode.ai/zen/v1",
    defaultModel: "claude-sonnet-4",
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
      "oauth",
    ],
    capabilities: ["chat"],
    authModes: ["oauth", "api-key"],
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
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
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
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
    baseUrl: "https://api.mistral.ai/v1",
    defaultModel: "mistral-large-latest",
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
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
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
    baseUrl: "https://api.fireworks.ai/inference/v1",
    defaultModel: "accounts/fireworks/models/deepseek-v3",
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
    baseUrl: "https://api.cerebras.ai/v1",
    defaultModel: "llama-3.3-70b",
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
    baseUrl: "https://api.moonshot.ai/v1",
    defaultModel: "kimi-k2-0711-preview",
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
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    defaultModel: "anthropic/claude-sonnet-4",
    keyUrl: "https://vercel.com/dashboard",
    keyLabel: "Open Vercel AI Gateway",
    domain: "vercel.com",
    darkMark: true,
    requiresApiKey: true,
  },
  {
    id: "github-copilot",
    displayName: "GitHub Copilot",
    modelSummary: "Copilot · GPT · Claude · Llama",
    keywords: [
      "github",
      "copilot",
      "models",
      "oauth",
      "gpt",
      "claude",
      "llama",
    ],
    capabilities: ["chat"],
    authModes: ["oauth", "api-key"],
    baseUrl: "https://models.inference.ai.azure.com",
    defaultModel: "gpt-4o",
    keyUrl: "https://github.com/settings/tokens",
    keyLabel: "Create a GitHub token",
    domain: "github.com",
    darkMark: true,
    requiresApiKey: true,
  },
  {
    id: "amazon-bedrock",
    displayName: "Amazon Bedrock",
    modelSummary: "AWS · Claude · Nova · Llama",
    keywords: ["amazon", "aws", "bedrock", "claude", "nova", "enterprise"],
    capabilities: ["chat"],
    authModes: ["api-key"],
    baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1",
    defaultModel: "anthropic.claude-sonnet-4-20250514-v1:0",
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
    baseUrl: "https://YOUR-RESOURCE.openai.azure.com/openai/v1",
    defaultModel: "gpt-4o",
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
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "llama3.3",
    keyUrl: "https://ollama.com/library",
    keyLabel: "Browse Ollama models",
    domain: "ollama.com",
    darkMark: true,
    requiresApiKey: false,
  },
];

/** Short human label for a provider's auth method badge. */
export function authModeBadgeLabel(
  modes: readonly ProviderAuthMethod[],
): string {
  if (modes.includes("oauth") && modes.includes("api-key")) {
    return "OAuth · API Key";
  }
  if (modes.includes("oauth")) return "OAuth";
  if (modes.includes("local")) return "Local";
  return "API Key";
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
