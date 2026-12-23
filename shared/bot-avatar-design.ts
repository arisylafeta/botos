import { z } from "zod";

export const BOT_AVATAR_SHAPES = [
  "squircle",
  "dome",
  "hexagon",
  "diamond",
  "cloud",
  "circle",
  "galet",
  "triangle",
  "goutte",
  "capsule",
  "star",
  "clover",
  "x-mark",
  "candle",
] as const;

export const BOT_AVATAR_COLORS = [
  "cream",
  "mint",
  "apricot",
  "lilac",
  "sky",
  "butter",
  "coral",
  "ink",
  "bull",
  "bear",
  "cobalt",
  "amber",
  "magenta",
  "violet",
  "teal",
  "slate",
] as const;

/** Two finishes only: soft-lit `3D` clay and solid `Flat`. */
export const BOT_AVATAR_FINISHES = ["matte-3d", "flat"] as const;

export const BOT_AVATAR_EYEWEAR = [
  "none",
  "shades",
  "round-glasses",
  "square-glasses",
  "visor",
  "dollar-glasses",
] as const;

export const BOT_AVATAR_TOPPERS = [
  "none",
  "beanie",
  "crown",
  "halo",
  "sprout",
  "headphones",
  "tuft",
  "antenna",
] as const;

export const botAvatarDesignSchema = z
  .object({
    shape: z.enum(BOT_AVATAR_SHAPES),
    color: z.enum(BOT_AVATAR_COLORS),
    finish: z.enum(BOT_AVATAR_FINISHES),
    eyewear: z.enum(BOT_AVATAR_EYEWEAR),
    topper: z.enum(BOT_AVATAR_TOPPERS),
  })
  .strict();

export type BotAvatarDesign = z.infer<typeof botAvatarDesignSchema>;

export const DEFAULT_BOT_AVATAR_DESIGN: BotAvatarDesign = {
  shape: "squircle",
  color: "sky",
  finish: "matte-3d",
  eyewear: "none",
  topper: "none",
};

const SEED_SHAPES: readonly BotAvatarDesign["shape"][] = [
  "squircle",
  "dome",
  "hexagon",
  "diamond",
  "cloud",
  "circle",
];

const SEED_COLORS: readonly BotAvatarDesign["color"][] = [
  "cream",
  "mint",
  "apricot",
  "lilac",
  "sky",
  "butter",
  "coral",
];

const SEED_TOPPERS: readonly BotAvatarDesign["topper"][] = [
  "none",
  "none",
  "none",
  "none",
  "tuft",
  "antenna",
  "headphones",
];

/** Exact FNV-1a 32-bit hash with Murmur3 avalanche matching `packages/avatars/src/bot/seed.ts`. */
function hashAvatarSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Deterministically derive the concrete `BotAvatarDesign` for a seed string.
 * Used when duplicating a Bot whose source has no explicit `avatarDesign` so the copy preserves
 * the source's look while receiving its own independent `avatarSeed`.
 */
export function deriveSeededBotAvatarDesign(seed: string): BotAvatarDesign {
  const normalized = seed || "botos";
  const h1 = hashAvatarSeed(normalized);
  const h2 = hashAvatarSeed(`${normalized}:face`);
  return {
    shape: SEED_SHAPES[h1 % SEED_SHAPES.length] ?? "circle",
    color: SEED_COLORS[(h1 >>> 8) % SEED_COLORS.length] ?? "sky",
    finish: "flat",
    eyewear: "none",
    topper: SEED_TOPPERS[(h2 >>> 6) % SEED_TOPPERS.length] ?? "none",
  };
}

const VALID_SHAPES = new Set<string>(BOT_AVATAR_SHAPES);
const VALID_COLORS = new Set<string>(BOT_AVATAR_COLORS);
const VALID_EYEWEAR = new Set<string>(BOT_AVATAR_EYEWEAR);
const VALID_TOPPERS = new Set<string>(BOT_AVATAR_TOPPERS);

/**
 * Saved finish -> one of the two finishes. `"flat"` stays flat; `"matte-3d"`, the retired
 * `"liquid-glass"` and anything missing or unknown become `"matte-3d"`, so older saves keep
 * their bot instead of being dropped.
 */
export function normalizeBotAvatarFinish(
  value: unknown,
): BotAvatarDesign["finish"] {
  return value === "flat" ? "flat" : "matte-3d";
}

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
    shape: v.shape as BotAvatarDesign["shape"],
    color: v.color as BotAvatarDesign["color"],
    finish: normalizeBotAvatarFinish(v.finish),
    eyewear: v.eyewear as BotAvatarDesign["eyewear"],
    topper: v.topper as BotAvatarDesign["topper"],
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
