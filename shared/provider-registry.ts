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
      apiKey: [
        "ANTHROPIC_API_KEY",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_OAUTH_TOKEN",
      ],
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

/**
 * Additional key-first Pi runtime providers beyond the 6 core capability providers.
 *
 * One source of truth shared across:
 * - Backend Vault persistence (`PUT/DELETE /api/providers/keys/:provider`, `GET /api/media/settings`)
 * - Pi runtime auth & model resolution (`server/src/runtime/provider-auth.ts`, `server/src/credentials.ts`)
 * - Model catalogue discovery (`server/src/model-catalogue.ts`)
 * - Settings → AI & Models UI (`app/src/components/settings/ai-models-settings.tsx`)
 */
export const PI_KEY_PROVIDER_IDS = [
  "opencode",
  "opencode-go",
  "openrouter",
  "groq",
  "deepseek",
  "mistral",
  "fireworks",
  "cerebras",
  "together",
  "minimax",
  "moonshotai",
  "kimi-coding",
  "zai",
  "huggingface",
  "vercel-ai-gateway",
  "amazon-bedrock",
  "azure-openai-responses",
  "xiaomi",
] as const;

export type PiKeyProviderId = (typeof PI_KEY_PROVIDER_IDS)[number];

/** Every provider ID whose API key can be stored encrypted in Vault from Settings → AI & Models. */
export type VaultKeyProviderId = CapabilityProviderId | PiKeyProviderId;

export type PiKeyProviderApiKind =
  | "openai-completions"
  | "anthropic-messages"
  | "mistral-conversations"
  | "bedrock-converse-stream"
  | "azure-openai-responses";

export type PiKeyProviderEntry = {
  readonly id: PiKeyProviderId;
  readonly displayName: string;
  /** Short model family hint shown on the card and indexed by search. */
  readonly modelSummary: string;
  /** Search keywords (model families, aliases, capabilities). */
  readonly keywords: readonly string[];
  readonly capabilities: readonly ProviderCapability[];
  /** Primary + fallback environment variable names checked when no Vault key is saved. */
  readonly envVars: readonly string[];
  /**
   * Optional secondary env vars accepted ONLY for explicit runtime fallback (e.g. `opencode-go`
   * falling back to `OPENCODE_API_KEY` at turn time without duplicating OpenCode Go in discovery).
   */
  readonly runtimeFallbackEnvVars?: readonly string[];
  /** Standard encrypted Vault `keyId` under `kind = "model"` for this provider. */
  readonly vaultKeyId: string;
  /** Default Pi model ID when no model is explicitly specified. */
  readonly defaultModel: string;
  /** Default Pi wire API for custom models not in `@mariozechner/pi-ai`'s static catalog. */
  readonly api: PiKeyProviderApiKind;
  /** Default HTTP API base URL (omitted when deployment-specific, e.g. Azure). */
  readonly baseUrl?: string;
  /** Optional live OpenAI-compatible `/models` URL used by `model-catalogue.ts`. */
  readonly modelsUrl?: string;
  /** True when model IDs may contain `/` vendor prefixes (e.g. `anthropic/claude-sonnet-4.5`). */
  readonly slashModelIds?: boolean;
  /** True when provider also supports OAuth sign-in alongside API keys. */
  readonly supportsOAuth?: boolean;
  /** Direct link where a user can generate an API key for this provider. */
  readonly keyUrl?: string;
  /** Human-readable link label for `keyUrl`. */
  readonly keyLabel?: string;
  /** Primary vendor domain used to resolve crisp real logos/favicons. */
  readonly domain: string;
  /** Optional vendored mark id in `shared/marks` (e.g. `aws`, `azure`). */
  readonly vendoredMarkId?: string;
  /** True for dark-on-transparent favicons that need a light plate in dark mode. */
  readonly darkMark?: boolean;
  /** Aliases accepted by `normalizePiProvider`. */
  readonly aliases?: readonly string[];
};

export const PI_KEY_PROVIDER_REGISTRY: Readonly<
  Record<PiKeyProviderId, PiKeyProviderEntry>
> = {
  opencode: {
    id: "opencode",
    displayName: "OpenCode",
    modelSummary: "OpenCode Zen · Multi-model",
    keywords: [
      "opencode",
      "zen",
      "claude",
      "gpt",
      "gemini",
      "coding",
      "multi-model",
    ],
    capabilities: ["chat"],
    envVars: ["OPENCODE_API_KEY"],
    vaultKeyId: "opencode-api-key",
    defaultModel: "claude-sonnet-4-5",
    api: "openai-completions",
    baseUrl: "https://opencode.ai/zen/v1",
    modelsUrl: "https://opencode.ai/zen/v1/models",
    keyUrl: "https://opencode.ai/auth",
    keyLabel: "Get an OpenCode API key",
    domain: "opencode.ai",
    darkMark: true,
    aliases: ["opencode-zen"],
  },
  "opencode-go": {
    id: "opencode-go",
    displayName: "OpenCode Go",
    modelSummary: "OpenCode Go · GLM · DeepSeek · Qwen",
    keywords: ["opencode", "opencode-go", "go", "glm", "deepseek", "qwen"],
    capabilities: ["chat"],
    envVars: ["OPENCODE_GO_API_KEY"],
    runtimeFallbackEnvVars: ["OPENCODE_API_KEY"],
    vaultKeyId: "opencode-go-api-key",
    defaultModel: "glm-5",
    api: "openai-completions",
    baseUrl: "https://opencode.ai/zen/go/v1",
    modelsUrl: "https://opencode.ai/zen/go/v1/models",
    keyUrl: "https://opencode.ai/auth",
    keyLabel: "Get an OpenCode Go API key",
    domain: "opencode.ai",
    darkMark: true,
  },
  openrouter: {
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
    envVars: ["OPENROUTER_API_KEY"],
    vaultKeyId: "openrouter-api-key",
    defaultModel: "anthropic/claude-sonnet-4.5",
    api: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    modelsUrl: "https://openrouter.ai/api/v1/models",
    slashModelIds: true,
    supportsOAuth: true,
    keyUrl: "https://openrouter.ai/keys",
    keyLabel: "Get an OpenRouter key",
    domain: "openrouter.ai",
    darkMark: true,
  },
  groq: {
    id: "groq",
    displayName: "Groq",
    modelSummary: "Llama · Qwen · GPT-OSS",
    keywords: ["groq", "llama", "qwen", "whisper", "fast", "lpu", "inference"],
    capabilities: ["chat"],
    envVars: ["GROQ_API_KEY"],
    vaultKeyId: "groq-api-key",
    defaultModel: "llama-3.3-70b-versatile",
    api: "openai-completions",
    baseUrl: "https://api.groq.com/openai/v1",
    modelsUrl: "https://api.groq.com/openai/v1/models",
    slashModelIds: true,
    keyUrl: "https://console.groq.com/keys",
    keyLabel: "Get a Groq API key",
    domain: "groq.com",
  },
  deepseek: {
    id: "deepseek",
    displayName: "DeepSeek",
    modelSummary: "DeepSeek R1 · DeepSeek V3",
    keywords: ["deepseek", "r1", "v3", "reasoner", "chat", "coding"],
    capabilities: ["chat"],
    envVars: ["DEEPSEEK_API_KEY"],
    vaultKeyId: "deepseek-api-key",
    defaultModel: "deepseek-chat",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com/v1",
    modelsUrl: "https://api.deepseek.com/v1/models",
    keyUrl: "https://platform.deepseek.com/api_keys",
    keyLabel: "Get a DeepSeek API key",
    domain: "deepseek.com",
  },
  mistral: {
    id: "mistral",
    displayName: "Mistral",
    modelSummary: "Mistral Large · Codestral · Devstral",
    keywords: ["mistral", "codestral", "devstral", "pixtral", "mixtral", "eu"],
    capabilities: ["chat"],
    envVars: ["MISTRAL_API_KEY"],
    vaultKeyId: "mistral-api-key",
    defaultModel: "mistral-large-latest",
    api: "mistral-conversations",
    baseUrl: "https://api.mistral.ai",
    modelsUrl: "https://api.mistral.ai/v1/models",
    keyUrl: "https://console.mistral.ai/api-keys/",
    keyLabel: "Get a Mistral API key",
    domain: "mistral.ai",
  },
  fireworks: {
    id: "fireworks",
    displayName: "Fireworks AI",
    modelSummary: "Llama · DeepSeek · Qwen",
    keywords: ["fireworks", "llama", "deepseek", "qwen", "fast", "serverless"],
    capabilities: ["chat"],
    envVars: ["FIREWORKS_API_KEY"],
    vaultKeyId: "fireworks-api-key",
    defaultModel: "accounts/fireworks/models/deepseek-v3p1",
    api: "anthropic-messages",
    baseUrl: "https://api.fireworks.ai/inference",
    modelsUrl: "https://api.fireworks.ai/inference/v1/models",
    slashModelIds: true,
    keyUrl: "https://fireworks.ai/account/api-keys",
    keyLabel: "Get a Fireworks API key",
    domain: "fireworks.ai",
    aliases: ["fireworks-ai"],
  },
  cerebras: {
    id: "cerebras",
    displayName: "Cerebras",
    modelSummary: "Llama · Qwen ultra-fast",
    keywords: ["cerebras", "llama", "qwen", "fast", "wafer", "inference"],
    capabilities: ["chat"],
    envVars: ["CEREBRAS_API_KEY"],
    vaultKeyId: "cerebras-api-key",
    defaultModel: "llama-3.3-70b",
    api: "openai-completions",
    baseUrl: "https://api.cerebras.ai/v1",
    modelsUrl: "https://api.cerebras.ai/v1/models",
    keyUrl: "https://cloud.cerebras.ai/",
    keyLabel: "Get a Cerebras API key",
    domain: "cerebras.ai",
    darkMark: true,
  },
  together: {
    id: "together",
    displayName: "Together AI",
    modelSummary: "Llama · DeepSeek · Qwen · Kimi",
    keywords: [
      "together",
      "togetherai",
      "llama",
      "deepseek",
      "qwen",
      "open-source",
      "inference",
    ],
    capabilities: ["chat"],
    envVars: ["TOGETHER_API_KEY"],
    vaultKeyId: "together-api-key",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    api: "openai-completions",
    baseUrl: "https://api.together.xyz/v1",
    modelsUrl: "https://api.together.xyz/v1/models",
    slashModelIds: true,
    keyUrl: "https://api.together.xyz/settings/api-keys",
    keyLabel: "Get a Together AI API key",
    domain: "together.ai",
    aliases: ["together-ai", "togetherai"],
  },
  minimax: {
    id: "minimax",
    displayName: "MiniMax",
    modelSummary: "MiniMax M2 · Reasoning & Coding",
    keywords: ["minimax", "m2", "coding", "reasoning"],
    capabilities: ["chat"],
    envVars: ["MINIMAX_API_KEY"],
    vaultKeyId: "minimax-api-key",
    defaultModel: "MiniMax-M2.7",
    api: "anthropic-messages",
    baseUrl: "https://api.minimax.io/anthropic",
    keyUrl:
      "https://platform.minimax.io/user-center/basic-information/interface-key",
    keyLabel: "Get a MiniMax API key",
    domain: "minimax.io",
  },
  moonshotai: {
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
    envVars: ["MOONSHOT_API_KEY"],
    vaultKeyId: "moonshotai-api-key",
    defaultModel: "kimi-k2-0711-preview",
    api: "openai-completions",
    baseUrl: "https://api.moonshot.ai/v1",
    modelsUrl: "https://api.moonshot.ai/v1/models",
    keyUrl: "https://platform.moonshot.ai/console/api-keys",
    keyLabel: "Get a Moonshot API key",
    domain: "moonshot.ai",
    darkMark: true,
    aliases: ["moonshot", "kimi"],
  },
  "kimi-coding": {
    id: "kimi-coding",
    displayName: "Kimi For Coding",
    modelSummary: "Kimi Coding · Agentic",
    keywords: ["kimi", "kimi-coding", "moonshot", "coding"],
    capabilities: ["chat"],
    envVars: ["KIMI_API_KEY"],
    vaultKeyId: "kimi-coding-api-key",
    defaultModel: "kimi-for-coding",
    api: "anthropic-messages",
    baseUrl: "https://api.kimi.com/coding",
    keyUrl: "https://www.kimi.com/code",
    keyLabel: "Get a Kimi Coding key",
    domain: "kimi.com",
    darkMark: true,
  },
  zai: {
    id: "zai",
    displayName: "Z.AI",
    modelSummary: "GLM-4.5 · GLM-5 · Zhipu",
    keywords: ["zai", "z.ai", "z-ai", "zhipu", "glm", "coding"],
    capabilities: ["chat"],
    envVars: ["ZAI_API_KEY"],
    vaultKeyId: "zai-api-key",
    defaultModel: "glm-4.5-air",
    api: "openai-completions",
    baseUrl: "https://api.z.ai/api/coding/paas/v4",
    keyUrl: "https://z.ai/manage-apikey/apikey-list",
    keyLabel: "Get a Z.AI API key",
    domain: "z.ai",
    darkMark: true,
    aliases: ["z-ai", "z.ai", "zhipu"],
  },
  huggingface: {
    id: "huggingface",
    displayName: "Hugging Face",
    modelSummary: "Inference Router · Open Models",
    keywords: [
      "huggingface",
      "hugging-face",
      "hf",
      "router",
      "llama",
      "qwen",
      "deepseek",
      "open-source",
    ],
    capabilities: ["chat"],
    envVars: ["HF_TOKEN", "HUGGINGFACE_API_KEY"],
    vaultKeyId: "huggingface-api-key",
    defaultModel: "MiniMaxAI/MiniMax-M2.1",
    api: "openai-completions",
    baseUrl: "https://router.huggingface.co/v1",
    modelsUrl: "https://router.huggingface.co/v1/models",
    slashModelIds: true,
    keyUrl: "https://huggingface.co/settings/tokens",
    keyLabel: "Get a Hugging Face token",
    domain: "huggingface.co",
    aliases: ["hf", "hugging-face"],
  },
  "vercel-ai-gateway": {
    id: "vercel-ai-gateway",
    displayName: "Vercel AI Gateway",
    modelSummary: "Unified gateway · Multi-model",
    keywords: ["vercel", "gateway", "claude", "gpt", "gemini", "routing"],
    capabilities: ["chat"],
    envVars: ["AI_GATEWAY_API_KEY"],
    vaultKeyId: "vercel-ai-gateway-api-key",
    defaultModel: "anthropic/claude-sonnet-4.5",
    api: "anthropic-messages",
    baseUrl: "https://ai-gateway.vercel.sh",
    modelsUrl: "https://ai-gateway.vercel.sh/v1/models",
    slashModelIds: true,
    keyUrl: "https://vercel.com/dashboard",
    keyLabel: "Open Vercel AI Gateway",
    domain: "vercel.com",
    darkMark: true,
    aliases: ["vercel", "ai-gateway"],
  },
  "amazon-bedrock": {
    id: "amazon-bedrock",
    displayName: "Amazon Bedrock",
    modelSummary: "AWS · Claude · Nova · Llama",
    keywords: ["amazon", "aws", "bedrock", "claude", "nova", "enterprise"],
    capabilities: ["chat"],
    envVars: ["AWS_BEARER_TOKEN_BEDROCK"],
    vaultKeyId: "amazon-bedrock-api-key",
    defaultModel: "amazon.nova-2-lite-v1:0",
    api: "bedrock-converse-stream",
    baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
    keyUrl: "https://console.aws.amazon.com/bedrock/",
    keyLabel: "Open AWS Bedrock console",
    domain: "aws.amazon.com",
    vendoredMarkId: "aws",
    aliases: ["bedrock", "aws-bedrock"],
  },
  "azure-openai-responses": {
    id: "azure-openai-responses",
    displayName: "Azure OpenAI",
    modelSummary: "Azure · GPT · Enterprise",
    keywords: ["azure", "microsoft", "openai", "gpt", "enterprise"],
    capabilities: ["chat"],
    envVars: ["AZURE_OPENAI_API_KEY"],
    vaultKeyId: "azure-openai-responses-api-key",
    defaultModel: "gpt-4.1",
    api: "azure-openai-responses",
    keyUrl: "https://portal.azure.com/",
    keyLabel: "Open Azure Portal",
    domain: "azure.microsoft.com",
    vendoredMarkId: "azure",
    aliases: ["azure", "azure-openai"],
  },
  xiaomi: {
    id: "xiaomi",
    displayName: "Xiaomi MiMo",
    modelSummary: "MiMo V2 · Flash & Pro",
    keywords: ["xiaomi", "mimo", "flash", "coding"],
    capabilities: ["chat"],
    envVars: ["XIAOMI_API_KEY"],
    vaultKeyId: "xiaomi-api-key",
    defaultModel: "mimo-v2-flash",
    api: "anthropic-messages",
    baseUrl: "https://api.xiaomimimo.com/anthropic",
    keyUrl: "https://platform.xiaomimimo.com/",
    keyLabel: "Get a Xiaomi MiMo API key",
    domain: "xiaomimimo.com",
  },
};

export type PiProviderKeyStatus = {
  id: PiKeyProviderId;
  displayName: string;
  connected: boolean;
  source: ProviderKeySource;
  hasVaultKey: boolean;
  hasEnvKey: boolean;
  envVar: string;
};

export type ProviderKeyStatusItem = {
  id: VaultKeyProviderId;
  displayName: string;
  connected: boolean;
  source: ProviderKeySource;
  hasVaultKey: boolean;
  hasEnvKey: boolean;
  envVar?: string;
};

export type ProviderKeysStatusResponse = {
  providers: ProviderKeyStatusItem[];
  canEdit: boolean;
};

export type ProviderKeyMutationResponse = {
  provider: ProviderKeyStatusItem;
  removed?: boolean;
};

export type MediaProviderStatus = {
  id: CapabilityProviderId;
  displayName: string;
  description: string;
  connected: boolean;
  source: ProviderKeySource;
  hasVaultKey?: boolean;
  hasEnvKey?: boolean;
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
  /** Live key/OAuth/env connection status for all key-first Pi providers. */
  piProviders?: PiProviderKeyStatus[];
  image: WorkspaceImageSettings;
  voice: WorkspaceVoiceSettings;
  canEdit: boolean;
};

export type UpdateMediaSettingsRequest = {
  image?: Partial<WorkspaceImageSettings>;
  voice?: Partial<WorkspaceVoiceSettings>;
  providerKey?: {
    provider: VaultKeyProviderId;
    apiKey: string;
  };
};

export function isPiKeyProviderId(
  id: string | undefined,
): id is PiKeyProviderId {
  if (!id) return false;
  return (PI_KEY_PROVIDER_IDS as readonly string[]).includes(
    id.trim().toLowerCase(),
  );
}

export function getPiKeyProviderEntry(
  id: string | undefined,
): PiKeyProviderEntry | undefined {
  if (!id) return undefined;
  const normalized = id.trim().toLowerCase();
  if (!Object.hasOwn(PI_KEY_PROVIDER_REGISTRY, normalized)) return undefined;
  return PI_KEY_PROVIDER_REGISTRY[normalized as PiKeyProviderId];
}

export function isVaultKeyProviderId(
  id: string | undefined,
): id is VaultKeyProviderId {
  if (!id) return false;
  const normalized = id.trim().toLowerCase();
  return (
    Object.hasOwn(PROVIDER_REGISTRY, normalized) ||
    Object.hasOwn(PI_KEY_PROVIDER_REGISTRY, normalized)
  );
}

/** Returns the canonical encrypted Vault `keyId` for any core or Pi key-first provider. */
export function vaultKeyIdForProvider(id: string): string {
  const normalized = id.trim().toLowerCase();
  if (Object.hasOwn(PROVIDER_REGISTRY, normalized)) {
    return PROVIDER_REGISTRY[normalized as CapabilityProviderId].vaultKeyId;
  }
  if (Object.hasOwn(PI_KEY_PROVIDER_REGISTRY, normalized)) {
    return PI_KEY_PROVIDER_REGISTRY[normalized as PiKeyProviderId].vaultKeyId;
  }
  return `${normalized}-api-key`;
}

/** Returns environment variable names checked for a core or Pi key-first provider. */
export function envVarsForVaultProvider(
  id: VaultKeyProviderId,
): readonly string[] {
  if (Object.hasOwn(PROVIDER_REGISTRY, id)) {
    return PROVIDER_REGISTRY[id as CapabilityProviderId].envVars.apiKey ?? [];
  }
  return PI_KEY_PROVIDER_REGISTRY[id as PiKeyProviderId].envVars;
}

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
