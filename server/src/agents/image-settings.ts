/**
 * A Bot's optional image generation settings, kept in `agents.configuration` next to its voice
 * and run settings (no column, no migration).
 *
 * - `imageProvider`: explicit image provider override (`google` | `xai` | `openai` | `fal` | `custom`),
 *   or null to inherit the workspace default.
 * - `imageModel`: explicit image model ID override, or null to inherit the workspace/provider default.
 */

import {
  type ImageProviderId,
  isImageProviderId,
} from "@openbot/shared/provider-registry";

export const IMAGE_MODEL_MAX_CHARS = 160;
const CONTROL_OR_SPACE_RE = /[\s\p{C}]/u;

export function normalizeBotImageProvider(
  value: unknown,
): ImageProviderId | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return isImageProviderId(normalized) ? normalized : null;
}

export function normalizeBotImageModel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > IMAGE_MODEL_MAX_CHARS ||
    CONTROL_OR_SPACE_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export type BotImageSettingsInput = {
  /** Absent leaves it as it is; null clears it (inherit workspace default). */
  imageProvider?: ImageProviderId | null;
  /** Absent leaves it as it is; null clears it (inherit workspace/provider default). */
  imageModel?: string | null;
};

/**
 * Validates optional per-Bot image overrides on create/update.
 * Absent stays absent ("leave it alone"), null or blank clears, invalid values fail closed.
 */
export function parseBotImageSettings(input: {
  imageProvider?: unknown;
  imageModel?: unknown;
}): { ok: true; value: BotImageSettingsInput } | { ok: false; error: string } {
  const value: BotImageSettingsInput = {};

  if (input.imageProvider !== undefined) {
    if (input.imageProvider === null) {
      value.imageProvider = null;
    } else if (typeof input.imageProvider !== "string") {
      return {
        ok: false,
        error:
          "Image provider must be one of google, xai, openai, fal, or custom.",
      };
    } else if (input.imageProvider.trim() === "") {
      value.imageProvider = null;
    } else {
      const normalized = normalizeBotImageProvider(input.imageProvider);
      if (!normalized) {
        return {
          ok: false,
          error:
            "Image provider must be one of google, xai, openai, fal, or custom.",
        };
      }
      value.imageProvider = normalized;
    }
  }

  if (input.imageModel !== undefined) {
    if (input.imageModel === null) {
      value.imageModel = null;
    } else if (typeof input.imageModel !== "string") {
      return { ok: false, error: "Image model must be a valid model ID." };
    } else if (input.imageModel.trim() === "") {
      value.imageModel = null;
    } else {
      const normalized = normalizeBotImageModel(input.imageModel);
      if (!normalized) {
        return {
          ok: false,
          error: `Image model must be 1 to ${IMAGE_MODEL_MAX_CHARS} characters with no spaces or control characters.`,
        };
      }
      value.imageModel = normalized;
    }
  }

  return { ok: true, value };
}

/** Reads per-Bot image overrides defensively from `agents.configuration`. */
export function botImageSettingsOf(configuration: unknown): {
  imageProvider: ImageProviderId | null;
  imageModel: string | null;
} {
  if (!configuration || typeof configuration !== "object") {
    return { imageProvider: null, imageModel: null };
  }
  const record = configuration as Record<string, unknown>;
  return {
    imageProvider: normalizeBotImageProvider(record.imageProvider),
    imageModel: normalizeBotImageModel(record.imageModel),
  };
}

/** Writes per-Bot image overrides into a configuration object: value sets, null deletes. */
export function applyBotImageSettings(
  configuration: Record<string, unknown>,
  input: BotImageSettingsInput,
): void {
  if (input.imageProvider !== undefined) {
    if (input.imageProvider === null) delete configuration.imageProvider;
    else configuration.imageProvider = input.imageProvider;
  }
  if (input.imageModel !== undefined) {
    if (input.imageModel === null) delete configuration.imageModel;
    else configuration.imageModel = input.imageModel;
  }
}

/** The image settings a new Bot is created with: only the ones given a value. */
export function botImageConfigurationOf(
  input: BotImageSettingsInput,
): Record<string, string> {
  const configuration: Record<string, unknown> = {};
  applyBotImageSettings(configuration, input);
  return configuration as Record<string, string>;
}
