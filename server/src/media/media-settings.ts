/**
 * Workspace-level media defaults (Image & Voice) + capability-aware provider status resolution.
 *
 * Persistence uses the existing `enterprise_settings` key-value JSONB table under key
 * `MEDIA_SETTINGS_KEY = "media_settings"` — zero SQL migration needed.
 */

import {
  CAPABILITY_PROVIDER_IDS,
  type CapabilityProviderId,
  DEFAULT_IMAGE_ASPECT_RATIO,
  DEFAULT_IMAGE_RESOLUTION,
  DEFAULT_MAX_IMAGES_PER_TURN,
  DEFAULT_VOICE_MODEL,
  DEFAULT_VOICE_NAME,
  DEFAULT_VOICE_PROVIDER,
  getProviderEntry,
  IMAGE_ASPECT_RATIOS,
  IMAGE_RESOLUTIONS,
  type ImageAspectRatio,
  type ImageProviderId,
  type ImageResolution,
  isImageProviderId,
  isVoiceProviderId,
  MAX_MAX_IMAGES_PER_TURN,
  type MediaProviderStatus,
  MIN_MAX_IMAGES_PER_TURN,
  PROVIDER_REGISTRY,
  type ProviderKeySource,
  type VoiceProviderId,
  type WorkspaceImageSettings,
  type WorkspaceVoiceSettings,
} from "@openbot/shared/provider-registry";
import { eq } from "drizzle-orm";
import {
  normalizeBotImageModel,
  normalizeBotImageProvider,
} from "../agents/image-settings";
import { normalizeVoiceId } from "../agents/voice-settings";
import type { CredentialStatus, ModelKeyName } from "../credentials";
import type { Database } from "../db/client";
import { enterpriseSettings } from "../db/schema/admin";
import {
  type ImageFetch,
  type ImageProviderAdapter,
  type ImageSecretLookup,
  resolveImageProvider,
  validateCustomImageBaseUrl,
} from "./image-provider";

export const MEDIA_SETTINGS_KEY = "media_settings";
const MAX_API_KEY_CHARS = 512;
const MAX_MODEL_CHARS = 160;
const CONTROL_CHAR_RE = /\p{C}/u;
const SPACE_OR_CONTROL_RE = /[\s\p{C}]/u;

export type WorkspaceMediaSettings = {
  image: WorkspaceImageSettings;
  voice: WorkspaceVoiceSettings;
};

export const DEFAULT_WORKSPACE_IMAGE_SETTINGS: WorkspaceImageSettings = {
  provider: null,
  model: null,
  aspectRatio: DEFAULT_IMAGE_ASPECT_RATIO,
  resolution: DEFAULT_IMAGE_RESOLUTION,
  maxImagesPerTurn: DEFAULT_MAX_IMAGES_PER_TURN,
  customBaseUrl: null,
};

export const DEFAULT_WORKSPACE_VOICE_SETTINGS: WorkspaceVoiceSettings = {
  provider: DEFAULT_VOICE_PROVIDER,
  model: DEFAULT_VOICE_MODEL,
  voice: DEFAULT_VOICE_NAME,
};

export type MediaSettingsStore = {
  read: () => Promise<WorkspaceMediaSettings>;
  write: (
    next: WorkspaceMediaSettings,
    actorUserId?: string,
  ) => Promise<WorkspaceMediaSettings>;
};

function isAspectRatio(value: unknown): value is ImageAspectRatio {
  return (
    typeof value === "string" &&
    (IMAGE_ASPECT_RATIOS as readonly string[]).includes(value)
  );
}

function isResolution(value: unknown): value is ImageResolution {
  return (
    typeof value === "string" &&
    (IMAGE_RESOLUTIONS as readonly string[]).includes(value)
  );
}

function clampMaxImages(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return DEFAULT_MAX_IMAGES_PER_TURN;
  }
  return Math.min(
    MAX_MAX_IMAGES_PER_TURN,
    Math.max(MIN_MAX_IMAGES_PER_TURN, value),
  );
}

/** Reads stored JSONB defensively, falling back to safe defaults for any missing/invalid field. */
export function normalizeStoredMediaSettings(
  raw: unknown,
): WorkspaceMediaSettings {
  const envelope =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const value =
    envelope.value &&
    typeof envelope.value === "object" &&
    !Array.isArray(envelope.value)
      ? (envelope.value as Record<string, unknown>)
      : envelope;

  const rawImage =
    value.image &&
    typeof value.image === "object" &&
    !Array.isArray(value.image)
      ? (value.image as Record<string, unknown>)
      : {};
  const rawVoice =
    value.voice &&
    typeof value.voice === "object" &&
    !Array.isArray(value.voice)
      ? (value.voice as Record<string, unknown>)
      : {};

  let customBaseUrl: string | null = null;
  if (
    typeof rawImage.customBaseUrl === "string" &&
    rawImage.customBaseUrl.trim()
  ) {
    const checked = validateCustomImageBaseUrl(rawImage.customBaseUrl);
    if (checked.ok) {
      customBaseUrl = checked.baseUrl;
    }
  }

  const image: WorkspaceImageSettings = {
    provider: normalizeBotImageProvider(rawImage.provider),
    model: normalizeBotImageModel(rawImage.model),
    aspectRatio: isAspectRatio(rawImage.aspectRatio)
      ? rawImage.aspectRatio
      : DEFAULT_IMAGE_ASPECT_RATIO,
    resolution: isResolution(rawImage.resolution)
      ? rawImage.resolution
      : DEFAULT_IMAGE_RESOLUTION,
    maxImagesPerTurn: clampMaxImages(rawImage.maxImagesPerTurn),
    customBaseUrl,
  };

  const voiceProvider: VoiceProviderId =
    typeof rawVoice.provider === "string" &&
    isVoiceProviderId(rawVoice.provider)
      ? (rawVoice.provider.trim().toLowerCase() as VoiceProviderId)
      : DEFAULT_VOICE_PROVIDER;
  const voiceModel =
    typeof rawVoice.model === "string" &&
    rawVoice.model.trim().length > 0 &&
    rawVoice.model.trim().length <= MAX_MODEL_CHARS &&
    !SPACE_OR_CONTROL_RE.test(rawVoice.model.trim())
      ? rawVoice.model.trim()
      : (PROVIDER_REGISTRY[voiceProvider].defaultModels.voice ??
        DEFAULT_VOICE_MODEL);
  const voiceName = normalizeVoiceId(rawVoice.voice) ?? DEFAULT_VOICE_NAME;

  return {
    image,
    voice: {
      provider: voiceProvider,
      model: voiceModel,
      voice: voiceName,
    },
  };
}

export function createDatabaseMediaSettingsStore(
  database: Database,
): MediaSettingsStore {
  return {
    read: async () => {
      const [row] = await database
        .select({ value: enterpriseSettings.value })
        .from(enterpriseSettings)
        .where(eq(enterpriseSettings.key, MEDIA_SETTINGS_KEY))
        .limit(1);
      return normalizeStoredMediaSettings(row?.value);
    },
    write: async (next, actorUserId) => {
      const normalized = normalizeStoredMediaSettings({ value: next });
      const now = new Date();
      await database
        .insert(enterpriseSettings)
        .values({
          key: MEDIA_SETTINGS_KEY,
          value: { value: normalized },
          updatedBy: actorUserId ?? null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: enterpriseSettings.key,
          set: {
            value: { value: normalized },
            updatedBy: actorUserId ?? null,
            updatedAt: now,
          },
        });
      return normalized;
    },
  };
}

export function createMemoryMediaSettingsStore(
  initial?: Partial<WorkspaceMediaSettings>,
): MediaSettingsStore {
  let state = normalizeStoredMediaSettings({ value: initial ?? {} });
  return {
    read: async () => ({
      image: { ...state.image },
      voice: { ...state.voice },
    }),
    write: async (next) => {
      state = normalizeStoredMediaSettings({ value: next });
      return {
        image: { ...state.image },
        voice: { ...state.voice },
      };
    },
  };
}

export type ParsedMediaSettingsPatch = {
  image?: Partial<WorkspaceImageSettings>;
  voice?: Partial<WorkspaceVoiceSettings>;
  providerKey?: {
    provider: CapabilityProviderId;
    apiKey: string;
  };
};

/**
 * Strictly validates a `PATCH /api/media/settings` body.
 * Rejects out-of-range `maxImagesPerTurn`, invalid aspectRatio/resolution, SSRF `customBaseUrl`,
 * unknown providers, and malformed API keys.
 */
export function parseMediaSettingsPatch(
  raw: unknown,
):
  | { ok: true; value: ParsedMediaSettingsPatch }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Settings payload must be a JSON object." };
  }
  const body = raw as Record<string, unknown>;
  const result: ParsedMediaSettingsPatch = {};

  if (body.image !== undefined) {
    if (
      !body.image ||
      typeof body.image !== "object" ||
      Array.isArray(body.image)
    ) {
      return { ok: false, error: "Image settings must be an object." };
    }
    const img = body.image as Record<string, unknown>;
    const patch: Partial<WorkspaceImageSettings> = {};

    if (img.provider !== undefined) {
      if (img.provider === null || img.provider === "") {
        patch.provider = null;
      } else if (
        typeof img.provider === "string" &&
        isImageProviderId(img.provider)
      ) {
        patch.provider = img.provider.trim().toLowerCase() as ImageProviderId;
      } else {
        return {
          ok: false,
          error:
            "Image provider must be one of google, xai, openai, fal, or custom.",
        };
      }
    }

    if (img.model !== undefined) {
      if (img.model === null || img.model === "") {
        patch.model = null;
      } else if (typeof img.model === "string") {
        const trimmed = img.model.trim();
        if (
          trimmed.length > MAX_MODEL_CHARS ||
          SPACE_OR_CONTROL_RE.test(trimmed)
        ) {
          return {
            ok: false,
            error: `Image model must be at most ${MAX_MODEL_CHARS} characters with no spaces or control characters.`,
          };
        }
        patch.model = trimmed || null;
      } else {
        return { ok: false, error: "Image model must be a string or null." };
      }
    }

    if (img.aspectRatio !== undefined) {
      if (!isAspectRatio(img.aspectRatio)) {
        return {
          ok: false,
          error: `Aspect ratio must be one of ${IMAGE_ASPECT_RATIOS.join(", ")}.`,
        };
      }
      patch.aspectRatio = img.aspectRatio;
    }

    if (img.resolution !== undefined) {
      if (!isResolution(img.resolution)) {
        return {
          ok: false,
          error: `Resolution must be one of ${IMAGE_RESOLUTIONS.join(", ")}.`,
        };
      }
      patch.resolution = img.resolution;
    }

    if (img.maxImagesPerTurn !== undefined) {
      if (
        typeof img.maxImagesPerTurn !== "number" ||
        !Number.isInteger(img.maxImagesPerTurn) ||
        img.maxImagesPerTurn < MIN_MAX_IMAGES_PER_TURN ||
        img.maxImagesPerTurn > MAX_MAX_IMAGES_PER_TURN
      ) {
        return {
          ok: false,
          error: `maxImagesPerTurn must be a whole number between ${MIN_MAX_IMAGES_PER_TURN} and ${MAX_MAX_IMAGES_PER_TURN}.`,
        };
      }
      patch.maxImagesPerTurn = img.maxImagesPerTurn;
    }

    if (img.customBaseUrl !== undefined) {
      if (
        img.customBaseUrl === null ||
        (typeof img.customBaseUrl === "string" && !img.customBaseUrl.trim())
      ) {
        patch.customBaseUrl = null;
      } else if (typeof img.customBaseUrl === "string") {
        const check = validateCustomImageBaseUrl(img.customBaseUrl);
        if (!check.ok) {
          return { ok: false, error: check.reason };
        }
        patch.customBaseUrl = check.baseUrl;
      } else {
        return {
          ok: false,
          error: "Custom base URL must be a valid http or https URL.",
        };
      }
    }

    result.image = patch;
  }

  if (body.voice !== undefined) {
    if (
      !body.voice ||
      typeof body.voice !== "object" ||
      Array.isArray(body.voice)
    ) {
      return { ok: false, error: "Voice settings must be an object." };
    }
    const v = body.voice as Record<string, unknown>;
    const patch: Partial<WorkspaceVoiceSettings> = {};

    if (v.provider !== undefined) {
      if (typeof v.provider === "string" && isVoiceProviderId(v.provider)) {
        patch.provider = v.provider.trim().toLowerCase() as VoiceProviderId;
      } else {
        return {
          ok: false,
          error: "Voice provider must be one of openai, xai, or google.",
        };
      }
    }

    if (v.model !== undefined) {
      if (typeof v.model !== "string") {
        return { ok: false, error: "Voice model must be a string." };
      }
      const trimmed = v.model.trim();
      if (
        !trimmed ||
        trimmed.length > MAX_MODEL_CHARS ||
        SPACE_OR_CONTROL_RE.test(trimmed)
      ) {
        return {
          ok: false,
          error: `Voice model must be 1 to ${MAX_MODEL_CHARS} characters with no spaces or control characters.`,
        };
      }
      patch.model = trimmed;
    }

    if (v.voice !== undefined) {
      if (typeof v.voice !== "string") {
        return { ok: false, error: "Voice name must be a string." };
      }
      const normalized = normalizeVoiceId(v.voice);
      if (!normalized) {
        return {
          ok: false,
          error:
            "Voice must be 1 to 32 letters, digits, dashes, or underscores.",
        };
      }
      patch.voice = normalized;
    }

    result.voice = patch;
  }

  if (body.providerKey !== undefined) {
    if (
      !body.providerKey ||
      typeof body.providerKey !== "object" ||
      Array.isArray(body.providerKey)
    ) {
      return { ok: false, error: "providerKey must be an object." };
    }
    const pk = body.providerKey as Record<string, unknown>;
    const entry =
      typeof pk.provider === "string"
        ? getProviderEntry(pk.provider)
        : undefined;
    if (!entry) {
      return {
        ok: false,
        error: `Unknown provider. Expected one of: ${CAPABILITY_PROVIDER_IDS.join(", ")}.`,
      };
    }
    if (typeof pk.apiKey !== "string") {
      return { ok: false, error: "API key must be a non-empty string." };
    }
    const apiKey = pk.apiKey.trim();
    if (
      !apiKey ||
      apiKey.length > MAX_API_KEY_CHARS ||
      CONTROL_CHAR_RE.test(apiKey)
    ) {
      return {
        ok: false,
        error: `API key must be 1 to ${MAX_API_KEY_CHARS} printable characters.`,
      };
    }
    result.providerKey = {
      provider: entry.id,
      apiKey,
    };
  }

  if (!result.image && !result.voice && !result.providerKey) {
    return {
      ok: false,
      error: "Provide at least one of image, voice, or providerKey to update.",
    };
  }

  return { ok: true, value: result };
}

function hasAnyEnv(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[] | undefined,
): boolean {
  if (!names) return false;
  return names.some((name) => Boolean(env[name]?.trim()));
}

const OAUTH_CREDENTIAL_MATCHERS: Partial<
  Record<CapabilityProviderId, { provider: string; keyId: string }>
> = {
  google: { provider: "google", keyId: "google-oauth" },
  openrouter: { provider: "openrouter", keyId: "openrouter-oauth" },
  "github-copilot": {
    provider: "github-copilot",
    keyId: "github-copilot-oauth",
  },
  openai: { provider: "openai-codex", keyId: "openai-codex-oauth" },
  anthropic: { provider: "anthropic", keyId: "anthropic-oauth" },
};

/**
 * Computes safe connection status across all capability-aware providers.
 * NEVER returns raw API keys, prefixes, or encrypted envelopes.
 */
export function resolveMediaProviderStatuses(input: {
  credentials: readonly CredentialStatus[];
  env: Readonly<Record<string, string | undefined>>;
  imageSettings: WorkspaceImageSettings;
  deploymentModelKey?: ModelKeyName;
}): MediaProviderStatus[] {
  const liveModelCreds = input.credentials.filter(
    (cred) => cred.kind === "model" && cred.revokedAt === null,
  );

  return CAPABILITY_PROVIDER_IDS.map((id) => {
    const entry = PROVIDER_REGISTRY[id];
    const oauthMatch = OAUTH_CREDENTIAL_MATCHERS[id];
    const hasOAuthCred = oauthMatch
      ? liveModelCreds.some(
          (cred) =>
            cred.provider === oauthMatch.provider &&
            cred.keyId === oauthMatch.keyId,
        )
      : false;
    const hasVaultKey =
      id !== "github-copilot" &&
      liveModelCreds.some(
        (cred) =>
          cred.provider === id &&
          (cred.keyId === entry.vaultKeyId ||
            (input.deploymentModelKey?.provider === id &&
              cred.keyId === input.deploymentModelKey.keyId)),
      );
    const hasEnvKey = hasAnyEnv(input.env, entry.envVars.apiKey);
    const hasCustomBaseUrlEnv =
      id === "custom" && hasAnyEnv(input.env, entry.envVars.baseUrl);
    const hasCustomBaseUrlSetting =
      id === "custom" && Boolean(input.imageSettings.customBaseUrl);

    let source: ProviderKeySource = "none";
    let connected = false;

    if (hasOAuthCred) {
      source = "oauth";
      connected = true;
    } else if (hasVaultKey) {
      source = "vault";
      connected = true;
    } else if (hasEnvKey || hasCustomBaseUrlEnv) {
      source = "env";
      connected = true;
    } else if (hasCustomBaseUrlSetting) {
      source = "none";
      connected = true;
    }

    return {
      id: entry.id,
      displayName: entry.displayName,
      description: entry.description,
      connected,
      source,
      capabilities: entry.capabilities,
      defaultModels: entry.defaultModels,
      ...(entry.imageModels ? { imageModels: entry.imageModels } : {}),
      requiresApiKey: entry.requiresApiKey,
      supportsBaseUrl: entry.supportsBaseUrl,
      ...(entry.keyUrl ? { keyUrl: entry.keyUrl } : {}),
      ...(entry.keyLabel ? { keyLabel: entry.keyLabel } : {}),
    };
  });
}

export type ResolvedTurnImageConfig = {
  provider: ImageProviderAdapter;
  defaultAspectRatio: ImageAspectRatio;
  defaultResolution: ImageResolution;
  maxImagesPerTurn: number;
};

/**
 * Resolves the effective image provider adapter and default generation parameters for a turn by
 * combining:
 * 1. Optional per-Bot `imageProvider` / `imageModel` pin (`agents.configuration`)
 * 2. Workspace Image defaults (`media_settings`)
 * 3. Deployment environment variables + encrypted Vault credentials
 */
export async function resolveTurnImageConfig(input: {
  workspaceImage: WorkspaceImageSettings;
  botOverride?: {
    imageProvider?: ImageProviderId | null;
    imageModel?: string | null;
  };
  env?: Readonly<Record<string, string | undefined>>;
  lookupSecret?: ImageSecretLookup;
  fetchImpl?: ImageFetch;
  timeoutMs?: number;
}): Promise<ResolvedTurnImageConfig | null> {
  const botProvider = input.botOverride?.imageProvider ?? null;
  const botModel = input.botOverride?.imageModel ?? null;

  const effectiveProvider =
    botProvider ?? input.workspaceImage.provider ?? undefined;

  // If a Bot pins a different provider without pinning a model, don't carry over the workspace's
  // model ID from a different provider — let the pinned provider use its own default model.
  const effectiveModel =
    botModel ??
    (botProvider && botProvider !== input.workspaceImage.provider
      ? undefined
      : (input.workspaceImage.model ?? undefined));

  const provider = await resolveImageProvider({
    env: input.env,
    lookupSecret: input.lookupSecret,
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs,
    ...(effectiveProvider ? { providerOverride: effectiveProvider } : {}),
    ...(effectiveModel ? { modelOverride: effectiveModel } : {}),
    ...(input.workspaceImage.customBaseUrl
      ? { customBaseUrlOverride: input.workspaceImage.customBaseUrl }
      : {}),
  });

  if (!provider) return null;

  return {
    provider,
    defaultAspectRatio: input.workspaceImage.aspectRatio,
    defaultResolution: input.workspaceImage.resolution,
    maxImagesPerTurn: input.workspaceImage.maxImagesPerTurn,
  };
}
