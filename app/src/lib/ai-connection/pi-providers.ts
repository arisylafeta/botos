import {
  type CapabilityProviderId,
  PI_KEY_PROVIDER_IDS,
  PI_KEY_PROVIDER_REGISTRY,
  type ProviderCapability,
} from "@openbot/shared/provider-registry";

/** Authentication methods a provider can support (extensible for web OAuth). */
export type ProviderAuthMethod = "api-key" | "oauth" | "local";

/**
 * How `@mariozechner/pi-ai` talks to the provider:
 * - `"openai-compatible"`: genuine OpenAI-compatible HTTP endpoint that can be connected via
 *   `PUT /ai-connection` (`provider: "openai-compatible"`) when the workspace supports editable
 *   AI connections (used for local endpoints like Ollama).
 * - `"native"`: runs directly via Pi's built-in provider registry using a Vault API key, OAuth,
 *   or server environment variable.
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
  /** True when the provider accepts an API key saved write-only into the encrypted Vault. */
  supportsVaultKey: boolean;
  /** Verified OpenAI-compatible endpoint URL (optional). */
  baseUrl?: string;
  /** Default model ID for connection presets. */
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

const PI_KEY_PROVIDER_SPECS: readonly PiProviderSpec[] =
  PI_KEY_PROVIDER_IDS.map((id) => {
    const entry = PI_KEY_PROVIDER_REGISTRY[id];
    const authModes: readonly ProviderAuthMethod[] = entry.supportsOAuth
      ? ["oauth", "api-key"]
      : ["api-key"];
    return {
      id: entry.id,
      displayName: entry.displayName,
      modelSummary: entry.modelSummary,
      keywords: entry.keywords,
      capabilities: entry.capabilities,
      authModes,
      transport: "native",
      supportsVaultKey: true,
      ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
      defaultModel: entry.defaultModel,
      envVar: entry.envVars[0] ?? "",
      ...(entry.keyUrl ? { keyUrl: entry.keyUrl } : {}),
      ...(entry.keyLabel ? { keyLabel: entry.keyLabel } : {}),
      domain: entry.domain,
      ...(entry.vendoredMarkId ? { vendoredMarkId: entry.vendoredMarkId } : {}),
      ...(entry.darkMark ? { darkMark: entry.darkMark } : {}),
      requiresApiKey: true,
    };
  });

const PI_NON_KEY_PROVIDER_SPECS: readonly PiProviderSpec[] = [
  {
    id: "github-copilot",
    displayName: "GitHub Copilot",
    modelSummary: "Copilot · GPT · Claude · Gemini",
    keywords: ["github", "copilot", "gpt", "claude", "gemini"],
    capabilities: ["chat"],
    authModes: ["oauth"],
    transport: "native",
    supportsVaultKey: false,
    envVar: "GITHUB_COPILOT_TOKEN",
    keyUrl: "https://github.com/features/copilot",
    keyLabel: "Manage GitHub Copilot",
    domain: "github.com",
    darkMark: true,
    requiresApiKey: false,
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
    supportsVaultKey: false,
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
 * Curated catalog of additional `@mariozechner/pi-ai` providers surfaced in
 * Settings → AI & Models → Providers.
 */
export const PI_ADDITIONAL_PROVIDERS: readonly PiProviderSpec[] = [
  ...PI_KEY_PROVIDER_SPECS,
  ...PI_NON_KEY_PROVIDER_SPECS,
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
