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
  /** Optional model used for reference-image editing when distinct from generation. */
  readonly editModels?: Readonly<Partial<Record<"image", string>>>;
  readonly envVars: ProviderEnvHints;
  /** Standard encrypted Vault `keyId` under `kind = "model"` for this provider. */
  readonly vaultKeyId: string;
  /** Whether an API key is required to activate this provider. */
  readonly requiresApiKey: boolean;
  /** Whether the provider accepts a configurable base URL. */
  readonly supportsBaseUrl: boolean;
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
    envVars: {
      apiKey: ["OPENAI_API_KEY"],
      baseUrl: ["OPENAI_BASE_URL"],
    },
    vaultKeyId: "openai-api-key",
    requiresApiKey: true,
    supportsBaseUrl: true,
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
    envVars: {
      apiKey: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
      baseUrl: ["GOOGLE_GENERATIVE_AI_BASE_URL"],
    },
    vaultKeyId: "google-api-key",
    requiresApiKey: true,
    supportsBaseUrl: true,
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
    envVars: {
      apiKey: ["XAI_API_KEY"],
    },
    vaultKeyId: "xai-api-key",
    requiresApiKey: true,
    supportsBaseUrl: false,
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
    editModels: {
      image: "fal-ai/flux-kontext/pro",
    },
    envVars: {
      apiKey: ["FAL_KEY", "FAL_API_KEY"],
    },
    vaultKeyId: "fal-api-key",
    requiresApiKey: true,
    supportsBaseUrl: false,
  },
  custom: {
    id: "custom",
    displayName: "Custom OpenAI-Compatible",
    description:
      "Any OpenAI-compatible image endpoint (OpenRouter, Together, Fireworks, LiteLLM, or local Flux/ComfyUI proxies).",
    capabilities: ["image"],
    defaultModels: {
      image: "gpt-image-1",
    },
    envVars: {
      apiKey: ["BOTOS_IMAGE_API_KEY"],
      baseUrl: ["BOTOS_IMAGE_BASE_URL"],
      model: ["BOTOS_IMAGE_MODEL"],
    },
    vaultKeyId: "custom-image-api-key",
    requiresApiKey: false,
    supportsBaseUrl: true,
  },
};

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
