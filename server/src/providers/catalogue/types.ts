import { PI_KEY_PROVIDER_REGISTRY } from "@openbot/shared/provider-registry";
import type { PiProviderId } from "../../runtime/provider-auth";

/** Structural subset of `RuntimeModel` so catalogue modules never import `agent-builder.ts`. */
export type CatalogueModelRef = {
  provider: PiProviderId;
  defaultModel: string;
  pinned?: boolean;
  plan?: { provider: "claude" | "chatgpt"; endpoint: URL; token: string };
};

export type ModelOption = {
  id: string;
  label: string;
  provider?: PiProviderId;
  providerLabel?: string;
  /** Brand id (`openai`, `anthropic`, `google`…); absent for gateway aliases like `fast`. */
  vendor?: string;
  /** Thinking efforts weakest first (`none`..`max`); absent when none is sent. */
  efforts?: string[];
  /** Default effort used when none is sent, when reported by the provider. */
  defaultEffort?: string;
};

export const PROVIDER_LABELS: Readonly<Record<PiProviderId, string>> = {
  anthropic: "Anthropic",
  google: "Google Gemini",
  openai: "OpenAI",
  "openai-codex": "ChatGPT",
  openrouter: PI_KEY_PROVIDER_REGISTRY.openrouter.displayName,
  "github-copilot": "GitHub Copilot",
  opencode: PI_KEY_PROVIDER_REGISTRY.opencode.displayName,
  "opencode-go": PI_KEY_PROVIDER_REGISTRY["opencode-go"].displayName,
  xai: "xAI",
  groq: PI_KEY_PROVIDER_REGISTRY.groq.displayName,
  deepseek: PI_KEY_PROVIDER_REGISTRY.deepseek.displayName,
  mistral: PI_KEY_PROVIDER_REGISTRY.mistral.displayName,
  fireworks: PI_KEY_PROVIDER_REGISTRY.fireworks.displayName,
  cerebras: PI_KEY_PROVIDER_REGISTRY.cerebras.displayName,
  together: PI_KEY_PROVIDER_REGISTRY.together.displayName,
  minimax: PI_KEY_PROVIDER_REGISTRY.minimax.displayName,
  moonshotai: PI_KEY_PROVIDER_REGISTRY.moonshotai.displayName,
  "kimi-coding": PI_KEY_PROVIDER_REGISTRY["kimi-coding"].displayName,
  zai: PI_KEY_PROVIDER_REGISTRY.zai.displayName,
  huggingface: PI_KEY_PROVIDER_REGISTRY.huggingface.displayName,
  "vercel-ai-gateway":
    PI_KEY_PROVIDER_REGISTRY["vercel-ai-gateway"].displayName,
  "amazon-bedrock": PI_KEY_PROVIDER_REGISTRY["amazon-bedrock"].displayName,
  "azure-openai-responses":
    PI_KEY_PROVIDER_REGISTRY["azure-openai-responses"].displayName,
  xiaomi: PI_KEY_PROVIDER_REGISTRY.xiaomi.displayName,
  ollama: "Ollama",
};

/** Human-readable provider label for a canonical Pi provider ID. */
export function providerLabelFor(provider: PiProviderId): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

export type ModelSource =
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "gateway"
  | "chatgpt"
  | "claude";

/** `all`: everything listed; `allowed`: narrowed to an admin-enforced allowlist. */
export type ModelExposure = "all" | "allowed";

export type ModelCatalogue = {
  provider: PiProviderId;
  source: ModelSource;
  exposure: ModelExposure;
  default: string;
  /** Newest first. Always holds the default. */
  models: ModelOption[];
  choosable: boolean;
};

/** Whole listing for admin allowlist configuration, before allowlist filtering. */
export type AvailableModels = {
  provider: PiProviderId;
  source: ModelSource;
  exposure: ModelExposure;
  default: string;
  models: ModelOption[];
  listed: boolean;
};

/** What one run answers on: the model, optional cross-provider ID, label, and effort. */
export type RunChoice = {
  model: string;
  provider?: PiProviderId;
  label?: string;
  effort?: string;
  listed: boolean;
};

/** One model as the listing and capability data together describe it. */
export type Entry = {
  id: string;
  label?: string;
  /** Seconds since the epoch. 0 when nothing says. */
  created: number;
  family?: string;
  /** Dollars per million input tokens, for ordering a line. */
  price?: number;
  efforts?: string[];
  defaultEffort?: string;
  reasoningFallback?: boolean;
  chat?: boolean;
  retired?: boolean;
};

export type Allowlist = { enabled: boolean; models: readonly string[] };

/** What models.dev says about one model: only the fields the catalogue reads. */
export type Capability = {
  name?: string;
  family?: string;
  price?: number;
  efforts?: string[];
  tools?: boolean;
  text?: boolean;
  nonChat?: boolean;
  released?: number;
};

/** models.dev's catalogue, by `vendor/id`, for the four vendors a deployment can name directly. */
export type Capabilities = Map<string, Capability>;

export type SecondaryCredential =
  | { kind: "oauth"; token: string; quotaProject?: string; baseUrl?: string }
  | { kind: "api_key"; token: string }
  | { kind: "local"; token: string | null; baseUrl: string };

export type SecondaryListing = {
  provider: PiProviderId;
  entries: Entry[];
};

export type Snapshot = {
  entries: Entry[];
  secondary: SecondaryListing[];
  /** When the listing was read, in ms. */
  at: number;
};

/** Every effort spelling the providers use, weakest first. Unknown ones sort last, kept as given. */
export const EFFORT_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

/** Six hours between scheduled refreshes; rejected models trigger an early refresh instead. */
export const REFRESH_MS = 6 * 60 * 60_000;
