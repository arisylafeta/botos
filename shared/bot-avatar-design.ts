import { z } from "zod";
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EYEWEAR,
  BOT_AVATAR_FINISHES,
  BOT_AVATAR_NON_PILL_SHAPES,
  BOT_AVATAR_SEED_COLORS,
  BOT_AVATAR_SEED_SHAPES,
  BOT_AVATAR_SEED_TOPPERS,
  BOT_AVATAR_SHAPES,
  BOT_AVATAR_TOPPERS,
  type BotAvatarColor,
  type BotAvatarDesign,
  type BotAvatarEyewear,
  type BotAvatarFinish,
  type BotAvatarShape,
  type BotAvatarTopper,
  DEFAULT_BOT_AVATAR_DESIGN,
  deriveSeededBotAvatarDesign,
  hashBotAvatarSeed,
  normalizeBotAvatarFinish,
  type RandomAvatarOptions,
  randomBotAvatarDesign,
} from "./bot-avatar-core";

export {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EYEWEAR,
  BOT_AVATAR_FINISHES,
  BOT_AVATAR_NON_PILL_SHAPES,
  BOT_AVATAR_SEED_COLORS,
  BOT_AVATAR_SEED_SHAPES,
  BOT_AVATAR_SEED_TOPPERS,
  BOT_AVATAR_SHAPES,
  BOT_AVATAR_TOPPERS,
  type BotAvatarColor,
  type BotAvatarDesign,
  type BotAvatarEyewear,
  type BotAvatarFinish,
  type BotAvatarShape,
  type BotAvatarTopper,
  DEFAULT_BOT_AVATAR_DESIGN,
  deriveSeededBotAvatarDesign,
  hashBotAvatarSeed,
  normalizeBotAvatarFinish,
  type RandomAvatarOptions,
  randomBotAvatarDesign,
};

export const botAvatarDesignSchema = z
  .object({
    shape: z.enum(BOT_AVATAR_SHAPES),
    color: z.enum(BOT_AVATAR_COLORS),
    finish: z.enum(BOT_AVATAR_FINISHES),
    eyewear: z.enum(BOT_AVATAR_EYEWEAR),
    topper: z.enum(BOT_AVATAR_TOPPERS),
  })
  .strict();

const VALID_SHAPES = new Set<string>(BOT_AVATAR_SHAPES);
const VALID_COLORS = new Set<string>(BOT_AVATAR_COLORS);
const VALID_EYEWEAR = new Set<string>(BOT_AVATAR_EYEWEAR);
const VALID_TOPPERS = new Set<string>(BOT_AVATAR_TOPPERS);

/**
 * Defensive reader for persisted DB or browser-cache values.
 * Normalizes legacy finishes (such as `"liquid-glass"`) to `"matte-3d"`, and returns `null` when
 * shape, color, eyewear, or topper is invalid.
 */
export function parseStoredBotAvatarDesign(
  value: unknown,
): BotAvatarDesign | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const v = value as Record<string, unknown>;
  if (
    typeof v.shape !== "string" ||
    !VALID_SHAPES.has(v.shape) ||
    typeof v.color !== "string" ||
    !VALID_COLORS.has(v.color) ||
    typeof v.eyewear !== "string" ||
    !VALID_EYEWEAR.has(v.eyewear) ||
    typeof v.topper !== "string" ||
    !VALID_TOPPERS.has(v.topper)
  ) {
    return null;
  }
  return {
    shape: v.shape as BotAvatarShape,
    color: v.color as BotAvatarColor,
    finish: normalizeBotAvatarFinish(v.finish),
    eyewear: v.eyewear as BotAvatarEyewear,
    topper: v.topper as BotAvatarTopper,
  };
}

/**
 * Strict API request parser for `avatarDesign` on Bot create/update.
 * - `undefined`: absent (leave existing value untouched on update, null on create)
 * - `null`: explicitly clear persisted design (fall back to seed-derived default)
 * - object: must strictly match `botAvatarDesignSchema` with no extra keys
 */
export function parseBotAvatarDesignInput(
  value: unknown,
):
  | { ok: true; value: BotAvatarDesign | null | undefined }
  | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (value === null) {
    return { ok: true, value: null };
  }
  const parsed = botAvatarDesignSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        "Avatar design must be a valid object with shape, color, finish, eyewear, and topper.",
    };
  }
  return { ok: true, value: parsed.data };
}
