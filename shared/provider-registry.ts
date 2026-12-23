/**
 * Capability-aware AI provider registry for Supabots.
 *
 * One catalog describing which modalities (`chat`, `voice`, `image`) each provider supports,
 * its display metadata, default models per modality, environment variable hints, and Vault key ID.
 * Shared across the server runtime (image/voice/chat resolution) and the Settings UI.
 */

export type ProviderCapability = "chat" | "voice" | "image";

export const CAPABILITY_PROVIDER_IDS = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "github-copilot",
  "opencode",
  "xai",
  "fal",
  "custom",
] as const;

export type CapabilityProviderId = (typeof CAPABILITY_PROVIDER_IDS)[number];

export const IMAGE_PROVIDER_IDS = [
  "google",
  "xai",
  "openai",
  "fal",
  "custom",
] as const;

export type ImageProviderId = (typeof IMAGE_PROVIDER_IDS)[number];

export const IMAGE_ASPECT_RATIOS = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
] as const;

export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number];

export const IMAGE_RESOLUTIONS = ["1K", "2K"] as const;

export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number];

export const DEFAULT_IMAGE_ASPECT_RATIO: ImageAspectRatio = "1:1";
export const DEFAULT_IMAGE_RESOLUTION: ImageResolution = "1K";
export const DEFAULT_MAX_IMAGES_PER_TURN = 4;
export const MIN_MAX_IMAGES_PER_TURN = 1;
export const MAX_MAX_IMAGES_PER_TURN = 8;

export const VOICE_PROVIDER_IDS = ["openai", "xai", "google"] as const;
export type VoiceProviderId = (typeof VOICE_PROVIDER_IDS)[number];

export const OPENAI_LIVE_VOICES = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
] as const;

export type OpenAiLiveVoice = (typeof OPENAI_LIVE_VOICES)[number];

export const DEFAULT_VOICE_PROVIDER: VoiceProviderId = "openai";
export const DEFAULT_VOICE_MODEL = "gpt-live-1.2";
export const DEFAULT_VOICE_NAME = "marin";

export type ProviderImageModelOption = {
  readonly id: string;
  readonly label: string;
  readonly note?: string;
};

export type ProviderEnvHints = {
  /** Environment variables checked for the provider's API key (in priority order). */
  readonly apiKey?: readonly string[];
  /** Environment variables checked for a custom base URL. */
  readonly baseUrl?: readonly string[];
  /** Environment variables checked for a model override. */
  readonly model?: readonly string[];
};

export type ProviderRegistryEntry = {
  readonly id: CapabilityProviderId;
  readonly displayName: string;
  readonly description: string;
  readonly capabilities: readonly ProviderCapability[];
  readonly defaultModels: Readonly<Partial<Record<ProviderCapability, string>>>;
  /** Curated image models offered in Settings and per-Bot pickers. */
  readonly imageModels?: readonly ProviderImageModelOption[];
  /** Optional model used for reference-image editing when distinct from generation. */
  readonly editModels?: Readonly<Partial<Record<"image", string>>>;
  readonly envVars: ProviderEnvHints;
  /** Standard encrypted Vault `keyId` under `kind = "model"` for this provider. */
  readonly vaultKeyId: string;
  /** Whether an API key is required to activate this provider. */
  readonly requiresApiKey: boolean;
  /** Whether the provider accepts a configurable base URL. */
  readonly supportsBaseUrl: boolean;
  /** Direct link where a user can generate an API key for this provider. */
  readonly keyUrl?: string;
  /** Human-readable link label for `keyUrl`. */
  readonly keyLabel?: string;
};

export const PROVIDER_REGISTRY: Readonly<
  Record<CapabilityProviderId, ProviderRegistryEntry>
> = {
  anthropic: {
    id: "anthropic",
    displayName: "Anthropic",
    description: "Claude models for reasoning, coding, and tool-using Bots.",
    capabilities: ["chat"],
    defaultModels: {
      chat: "claude-sonnet-5-5",
    },
    envVars: {
      apiKey: ["ANTHROPIC_API_KEY"],
      baseUrl: ["ANTHROPIC_BASE_URL"],
    },
    vaultKeyId: "anthropic-api-key",
    requiresApiKey: true,
    supportsBaseUrl: true,
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyLabel: "Get an Anthropic API key",
  },
  openai: {
    id: "openai",
    displayName: "OpenAI",
    description:
      "GPT models for chat, real-time voice, and native image generation.",
    capabilities: ["chat", "voice", "image"],
    defaultModels: {
      chat: "gpt-5.5",
      voice: "gpt-live-1.2",
      image: "gpt-image-1",
    },
    imageModels: [
      {
        id: "gpt-image-1",
        label: "GPT Image 1",
        note: "Strong typography and instruction following",
      },
    ],
    envVars: {
      apiKey: ["OPENAI_API_KEY"],
      baseUrl: ["OPENAI_BASE_URL"],
    },
    vaultKeyId: "openai-api-key",
    requiresApiKey: true,
    supportsBaseUrl: true,
    keyUrl: "https://platform.openai.com/api-keys",
    keyLabel: "Get an OpenAI API key",
  },
  google: {
    id: "google",
    displayName: "Google Gemini",
    description:
      "Gemini models for chat, native voice, and Nano Banana image generation and editing.",
    capabilities: ["chat", "voice", "image"],
    defaultModels: {
      chat: "gemini-2.5-flash",
      voice: "gemini-2.5-flash-native-audio",
      image: "gemini-2.5-flash-image",
    },
    imageModels: [
      {
        id: "gemini-2.5-flash-image",
        label: "Nano Banana (gemini-2.5-flash-image)",
        note: "Fast generation and multi-image editing",
      },
      {
        id: "gemini-3.1-flash-image",
        label: "Nano Banana Pro (gemini-3.1-flash-image)",
        note: "Higher detail and 2K output",
      },
    ],
    envVars: {
      apiKey: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
      baseUrl: ["GOOGLE_GENERATIVE_AI_BASE_URL"],
    },
    vaultKeyId: "google-api-key",
    requiresApiKey: true,
    supportsBaseUrl: true,
    keyUrl: "https://aistudio.google.com/apikey",
    keyLabel: "Get a Google Gemini API key",
  },
  openrouter: {
    id: "openrouter",
    displayName: "OpenRouter",
    description:
      "One unified endpoint for Claude, GPT, Gemini, DeepSeek, and open-weight models.",
    capabilities: ["chat"],
    defaultModels: {
      chat: "anthropic/claude-sonnet-4.5",
    },
    envVars: {
      apiKey: ["OPENROUTER_API_KEY"],
    },
    vaultKeyId: "openrouter-api-key",
    requiresApiKey: true,
    supportsBaseUrl: false,
    keyUrl: "https://openrouter.ai/keys",
    keyLabel: "Get an OpenRouter API key",
  },
  "github-copilot": {
    id: "github-copilot",
    displayName: "GitHub Copilot",
    description:
      "Use your GitHub Copilot subscription models via OAuth device sign-in.",
    capabilities: ["chat"],
    defaultModels: {
      chat: "claude-sonnet-4",
    },
    envVars: {
      apiKey: ["GITHUB_COPILOT_OAUTH_TOKEN", "COPILOT_GITHUB_TOKEN"],
    },
    vaultKeyId: "github-copilot-oauth",
    requiresApiKey: false,
    supportsBaseUrl: false,
  },
  opencode: {
    id: "opencode",
    displayName: "OpenCode",
    description:
      "OpenCode Zen curated coding & reasoning models (Claude, GPT, Gemini, GLM, DeepSeek).",
    capabilities: ["chat"],
    defaultModels: {
      chat: "claude-sonnet-4-5",
    },
    envVars: {
      apiKey: ["OPENCODE_API_KEY"],
    },
    vaultKeyId: "opencode-api-key",
    requiresApiKey: true,
    supportsBaseUrl: false,
    keyUrl: "https://opencode.ai/zen",
    keyLabel: "Get an OpenCode API key",
  },
  xai: {
    id: "xai",
    displayName: "xAI",
    description: "Grok real-time voice and Grok Imagine image generation.",
    capabilities: ["voice", "image"],
    defaultModels: {
      voice: "grok-realtime",
      image: "grok-imagine-image-2.0",
    },
    imageModels: [
      {
        id: "grok-imagine-image-2.0",
        label: "Grok Imagine 2.0",
        note: "Photorealistic generation and edits",
      },
    ],
    envVars: {
      apiKey: ["XAI_API_KEY"],
    },
    vaultKeyId: "xai-api-key",
    requiresApiKey: true,
    supportsBaseUrl: false,
    keyUrl: "https://console.x.ai/",
    keyLabel: "Get an xAI API key",
  },
  fal: {
    id: "fal",
    displayName: "Fal.ai",
    description:
      "Fast Flux image generation and Flux Kontext reference-based image editing.",
    capabilities: ["image"],
    defaultModels: {
      image: "fal-ai/flux-pro/v1.1",
    },
    imageModels: [
      {
        id: "fal-ai/flux-pro/v1.1",
        label: "Flux Pro v1.1",
        note: "Fast photorealistic generation",
      },
      {
        id: "fal-ai/flux-kontext/pro",
        label: "Flux Kontext Pro",
        note: "Reference-based image editing",
      },
    ],
    editModels: {
      image: "fal-ai/flux-kontext/pro",
    },
    envVars: {
      apiKey: ["FAL_KEY", "FAL_API_KEY"],
    },
    vaultKeyId: "fal-api-key",
    requiresApiKey: true,
    supportsBaseUrl: false,
    keyUrl: "https://fal.ai/dashboard/keys",
    keyLabel: "Get a Fal.ai API key",
  },
  custom: {
    id: "custom",
    displayName: "Custom Endpoint",
    description:
      "Any OpenAI-compatible image endpoint (OpenRouter, Together, Fireworks, LiteLLM, or local Flux/ComfyUI proxies).",
    capabilities: ["image"],
    defaultModels: {
      image: "gpt-image-1",
    },
    imageModels: [
      {
        id: "gpt-image-1",
        label: "OpenAI-compatible default",
        note: "Override with any model ID supported by your endpoint",
      },
    ],
    envVars: {
      apiKey: ["SUPABOTS_IMAGE_API_KEY"],
      baseUrl: ["SUPABOTS_IMAGE_BASE_URL"],
      model: ["SUPABOTS_IMAGE_MODEL"],
    },
    vaultKeyId: "custom-image-api-key",
    requiresApiKey: false,
    supportsBaseUrl: true,
  },
};

export type ProviderKeySource = "vault" | "oauth" | "env" | "none";

export type MediaProviderStatus = {
  id: CapabilityProviderId;
  displayName: string;
  description: string;
  connected: boolean;
  source: ProviderKeySource;
  capabilities: readonly ProviderCapability[];
  defaultModels: Readonly<Partial<Record<ProviderCapability, string>>>;
  imageModels?: readonly ProviderImageModelOption[];
  requiresApiKey: boolean;
  supportsBaseUrl: boolean;
  keyUrl?: string;
  keyLabel?: string;
};

export type WorkspaceImageSettings = {
  /** Explicit default provider, or `null` to auto-detect from connected providers. */
  provider: ImageProviderId | null;
  /** Explicit default model ID, or `null` to use the provider's default model. */
  model: string | null;
  aspectRatio: ImageAspectRatio;
  resolution: ImageResolution;
  maxImagesPerTurn: number;
  customBaseUrl: string | null;
};

export type WorkspaceVoiceSettings = {
  provider: VoiceProviderId;
  model: string;
  voice: string;
};

export type MediaSettingsResponse = {
  providers: MediaProviderStatus[];
  image: WorkspaceImageSettings;
  voice: WorkspaceVoiceSettings;
  canEdit: boolean;
};

export type UpdateMediaSettingsRequest = {
  image?: Partial<WorkspaceImageSettings>;
  voice?: Partial<WorkspaceVoiceSettings>;
  providerKey?: {
    provider: CapabilityProviderId;
    apiKey: string;
  };
};

export function isVoiceProviderId(
  id: string | undefined,
): id is VoiceProviderId {
  if (!id) return false;
  return (VOICE_PROVIDER_IDS as readonly string[]).includes(
    id.trim().toLowerCase(),
  );
}

export function getProviderEntry(
  id: string | undefined,
): ProviderRegistryEntry | undefined {
  if (!id) return undefined;
  const normalized = id.trim().toLowerCase();
  if (!Object.hasOwn(PROVIDER_REGISTRY, normalized)) return undefined;
  return PROVIDER_REGISTRY[normalized as CapabilityProviderId];
}

export function providersWithCapability(
  capability: ProviderCapability,
): ProviderRegistryEntry[] {
  return CAPABILITY_PROVIDER_IDS.map((id) => PROVIDER_REGISTRY[id]).filter(
    (entry) => entry.capabilities.includes(capability),
  );
}

export function providerSupportsCapability(
  providerId: CapabilityProviderId,
  capability: ProviderCapability,
): boolean {
  return PROVIDER_REGISTRY[providerId].capabilities.includes(capability);
}

export function isImageProviderId(
  id: string | undefined,
): id is ImageProviderId {
  if (!id) return false;
  return (IMAGE_PROVIDER_IDS as readonly string[]).includes(
    id.trim().toLowerCase(),
  );
}
