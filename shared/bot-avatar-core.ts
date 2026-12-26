/**
 * Pure zero-dependency Bloub Avatar catalog, deterministic seeding, and collision-avoiding
 * randomization shared as the single source of truth by `@openbot/shared` and `supabots-avatars`.
 */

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

export type BotAvatarShape = (typeof BOT_AVATAR_SHAPES)[number];
export type BotAvatarColor = (typeof BOT_AVATAR_COLORS)[number];
export type BotAvatarFinish = (typeof BOT_AVATAR_FINISHES)[number];
export type BotAvatarEyewear = (typeof BOT_AVATAR_EYEWEAR)[number];
export type BotAvatarTopper = (typeof BOT_AVATAR_TOPPERS)[number];

export interface BotAvatarDesign {
  shape: BotAvatarShape;
  color: BotAvatarColor;
  finish: BotAvatarFinish;
  eyewear: BotAvatarEyewear;
  topper: BotAvatarTopper;
}

export const DEFAULT_BOT_AVATAR_DESIGN: BotAvatarDesign = {
  shape: "squircle",
  color: "sky",
  finish: "matte-3d",
  eyewear: "none",
  topper: "none",
};

/** Non-pill shapes eligible for generated bots when `preferNonPill` is enabled. */
export const BOT_AVATAR_NON_PILL_SHAPES: readonly BotAvatarShape[] =
  BOT_AVATAR_SHAPES.filter((shape) => shape !== "capsule");

/** Frozen curated seed shape pool so existing bot ids preserve their derived look. */
export const BOT_AVATAR_SEED_SHAPES: readonly BotAvatarShape[] = [
  "squircle",
  "dome",
  "hexagon",
  "diamond",
  "cloud",
  "circle",
] as const;

/** Frozen curated pastel seed palette. */
export const BOT_AVATAR_SEED_COLORS: readonly BotAvatarColor[] = [
  "cream",
  "mint",
  "apricot",
  "lilac",
  "sky",
  "butter",
  "coral",
] as const;

/** Weighted topper pool: ~57% clean silhouette, ~43% playful topper. */
export const BOT_AVATAR_SEED_TOPPERS: readonly BotAvatarTopper[] = [
  "none",
  "none",
  "none",
  "none",
  "tuft",
  "antenna",
  "headphones",
] as const;

/** FNV-1a 32-bit hash with Murmur3 avalanche finalizer for uniform slot distribution. */
export function hashBotAvatarSeed(seed: string): number {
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
 * Uses the unified `"matte-3d"` clay finish and non-capsule silhouettes.
 */
export function deriveSeededBotAvatarDesign(seed: string): BotAvatarDesign {
  const normalized = seed || "botos";
  const h1 = hashBotAvatarSeed(normalized);
  const h2 = hashBotAvatarSeed(`${normalized}:face`);
  return {
    shape:
      BOT_AVATAR_SEED_SHAPES[h1 % BOT_AVATAR_SEED_SHAPES.length] ?? "circle",
    color:
      BOT_AVATAR_SEED_COLORS[(h1 >>> 8) % BOT_AVATAR_SEED_COLORS.length] ??
      "sky",
    finish: "matte-3d",
    eyewear: "none",
    topper:
      BOT_AVATAR_SEED_TOPPERS[(h2 >>> 6) % BOT_AVATAR_SEED_TOPPERS.length] ??
      "none",
  };
}

export interface RandomAvatarOptions {
  readonly seed?: string;
  readonly exclude?: readonly BotAvatarDesign[];
  readonly rng?: () => number;
  readonly preferNonPill?: boolean;
  readonly overrides?: Partial<BotAvatarDesign>;
}

function defaultRandomUnit(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return (buf[0] ?? 0) / 0x1_0000_0000;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1 - Number.EPSILON;
  return value;
}

function pickFrom<T>(pool: readonly T[], unit: number, fallback: T): T {
  const index = Math.floor(clampUnit(unit) * pool.length);
  return pool[index] ?? fallback;
}

function pairKey(shape: BotAvatarShape, color: BotAvatarColor): string {
  return `${shape}:${color}`;
}

function fullKey(design: BotAvatarDesign): string {
  return `${design.shape}:${design.color}:${design.finish}:${design.eyewear}:${design.topper}`;
}

/**
 * Generate a vibrant, non-capsule `"matte-3d"` Bloub avatar design with optional
 * collision avoidance against existing org bots (`exclude`) and explicit `overrides`.
 */
export function randomBotAvatarDesign(
  options: RandomAvatarOptions = {},
): BotAvatarDesign {
  const preferNonPill = options.preferNonPill ?? true;
  const overrides = options.overrides;
  const excludedPairs = new Set(
    (options.exclude ?? []).map((d) => pairKey(d.shape, d.color)),
  );
  const excludedFull = new Set((options.exclude ?? []).map(fullKey));

  const primaryShapes: readonly BotAvatarShape[] = preferNonPill
    ? BOT_AVATAR_SEED_SHAPES
    : BOT_AVATAR_SHAPES;
  const fallbackShapes: readonly BotAvatarShape[] = preferNonPill
    ? BOT_AVATAR_NON_PILL_SHAPES
    : BOT_AVATAR_SHAPES;

  const applyOverrides = (base: BotAvatarDesign): BotAvatarDesign =>
    overrides ? { ...base, ...overrides } : base;

  // Seeded mode: start with deterministic derivation, probing cleanly on collisions.
  if (options.seed !== undefined) {
    const initial = applyOverrides(deriveSeededBotAvatarDesign(options.seed));
    if (
      (preferNonPill ? initial.shape !== "capsule" : true) &&
      !excludedPairs.has(pairKey(initial.shape, initial.color))
    ) {
      return initial;
    }
    const startHash = hashBotAvatarSeed(options.seed || "botos");
    for (const [shapes, colors] of [
      [primaryShapes, BOT_AVATAR_SEED_COLORS],
      [fallbackShapes, BOT_AVATAR_COLORS],
    ] as const) {
      const total = shapes.length * colors.length;
      for (let step = 0; step < total; step++) {
        const idx = (startHash + step * 7 + 1) % total;
        const shape = shapes[idx % shapes.length] ?? "squircle";
        const color =
          colors[Math.floor(idx / shapes.length) % colors.length] ?? "sky";
        const topper =
          BOT_AVATAR_SEED_TOPPERS[
            (startHash + step) % BOT_AVATAR_SEED_TOPPERS.length
          ] ?? "none";
        const candidate = applyOverrides({
          shape,
          color,
          finish: "matte-3d",
          eyewear: "none",
          topper,
        });
        if (!excludedPairs.has(pairKey(candidate.shape, candidate.color))) {
          return candidate;
        }
      }
    }
    return initial;
  }

  const nextUnit = options.rng ?? defaultRandomUnit;
  const pickUncollided = (
    shapes: readonly BotAvatarShape[],
    colors: readonly BotAvatarColor[],
  ): BotAvatarDesign | null => {
    const available: { shape: BotAvatarShape; color: BotAvatarColor }[] = [];
    for (const shape of shapes) {
      for (const color of colors) {
        const effectiveShape = overrides?.shape ?? shape;
        const effectiveColor = overrides?.color ?? color;
        if (!excludedPairs.has(pairKey(effectiveShape, effectiveColor))) {
          available.push({ shape, color });
        }
      }
    }
    const first = available[0];
    if (!first) return null;
    const chosen = pickFrom(available, nextUnit(), first);
    const topper = pickFrom(BOT_AVATAR_SEED_TOPPERS, nextUnit(), "none");
    return applyOverrides({
      shape: chosen.shape,
      color: chosen.color,
      finish: "matte-3d",
      eyewear: "none",
      topper,
    });
  };

  const fromPrimary = pickUncollided(primaryShapes, BOT_AVATAR_SEED_COLORS);
  if (fromPrimary) return fromPrimary;

  const fromExpanded = pickUncollided(fallbackShapes, BOT_AVATAR_COLORS);
  if (fromExpanded) return fromExpanded;

  // Every (shape, color) pair is already taken — avoid exact full-tuple collision if possible.
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = applyOverrides({
      shape: pickFrom(fallbackShapes, nextUnit(), "squircle"),
      color: pickFrom(BOT_AVATAR_COLORS, nextUnit(), "sky"),
      finish: "matte-3d",
      eyewear: "none",
      topper: pickFrom(BOT_AVATAR_SEED_TOPPERS, nextUnit(), "none"),
    });
    if (!excludedFull.has(fullKey(candidate))) return candidate;
  }

  return applyOverrides({
    shape: pickFrom(fallbackShapes, nextUnit(), "squircle"),
    color: pickFrom(BOT_AVATAR_COLORS, nextUnit(), "sky"),
    finish: "matte-3d",
    eyewear: "none",
    topper: pickFrom(BOT_AVATAR_SEED_TOPPERS, nextUnit(), "none"),
  });
}

/**
 * Saved finish -> one of the two finishes. `"flat"` stays flat; `"matte-3d"`, the retired
 * `"liquid-glass"` and anything missing or unknown become `"matte-3d"`, so older saves keep
 * their bot instead of being dropped.
 */
export function normalizeBotAvatarFinish(value: unknown): BotAvatarFinish {
  return value === "flat" ? "flat" : "matte-3d";
}
