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
export type BotAvatarDesign = {
  shape: BotAvatarShape;
  color: BotAvatarColor;
  finish: BotAvatarFinish;
  eyewear: BotAvatarEyewear;
  topper: BotAvatarTopper;
};
export interface RandomAvatarOptions {
  readonly seed?: string;
  readonly exclude?: readonly BotAvatarDesign[];
  readonly rng?: () => number;
  readonly preferNonPill?: boolean;
  readonly overrides?: Partial<BotAvatarDesign>;
}

export const DEFAULT_BOT_AVATAR_DESIGN: BotAvatarDesign = {
  shape: "squircle",
  color: "sky",
  finish: "matte-3d",
  eyewear: "none",
  topper: "none",
};
export const BOT_AVATAR_NON_PILL_SHAPES: readonly BotAvatarShape[] =
  BOT_AVATAR_SHAPES.filter((s) => s !== "capsule");
export const BOT_AVATAR_SEED_SHAPES: readonly BotAvatarShape[] = [
  "squircle",
  "dome",
  "hexagon",
  "diamond",
  "cloud",
  "circle",
] as const;
export const BOT_AVATAR_SEED_COLORS: readonly BotAvatarColor[] = [
  "cream",
  "mint",
  "apricot",
  "lilac",
  "sky",
  "butter",
  "coral",
] as const;
export const BOT_AVATAR_SEED_TOPPERS: readonly BotAvatarTopper[] = [
  "none",
  "none",
  "none",
  "none",
  "tuft",
  "antenna",
  "headphones",
] as const;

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

const makeDesign = (
  shape: BotAvatarShape,
  color: BotAvatarColor,
  topper: BotAvatarTopper,
  overrides?: Partial<BotAvatarDesign>,
): BotAvatarDesign => ({
  shape,
  color,
  finish: "matte-3d",
  eyewear: "none",
  topper,
  ...overrides,
});

export function deriveSeededBotAvatarDesign(seed: string): BotAvatarDesign {
  const normalized = seed || "botos";
  const h1 = hashBotAvatarSeed(normalized);
  const h2 = hashBotAvatarSeed(`${normalized}:face`);
  return makeDesign(
    BOT_AVATAR_SEED_SHAPES[h1 % BOT_AVATAR_SEED_SHAPES.length] ?? "circle",
    BOT_AVATAR_SEED_COLORS[(h1 >>> 8) % BOT_AVATAR_SEED_COLORS.length] ?? "sky",
    BOT_AVATAR_SEED_TOPPERS[(h2 >>> 6) % BOT_AVATAR_SEED_TOPPERS.length] ??
      "none",
  );
}

function cryptoUnit(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return (buf[0] ?? 0) / 0x1_0000_0000;
}

function pickFrom<T>(pool: readonly T[], unit: number, fallback: T): T {
  const u =
    !Number.isFinite(unit) || unit <= 0
      ? 0
      : Math.min(unit, 1 - Number.EPSILON);
  return pool[Math.floor(u * pool.length)] ?? fallback;
}

const pairKey = (s: BotAvatarShape, c: BotAvatarColor) => `${s}:${c}`;
const fullKey = (d: BotAvatarDesign) =>
  `${d.shape}:${d.color}:${d.finish}:${d.eyewear}:${d.topper}`;

export function randomBotAvatarDesign(
  options: RandomAvatarOptions = {},
): BotAvatarDesign {
  const preferNonPill = options.preferNonPill ?? true;
  const ov = options.overrides;
  const exPairs = new Set(
    (options.exclude ?? []).map((d) => pairKey(d.shape, d.color)),
  );
  const exFull = new Set((options.exclude ?? []).map(fullKey));
  const expanded = preferNonPill
    ? BOT_AVATAR_NON_PILL_SHAPES
    : BOT_AVATAR_SHAPES;
  const tiers = [
    [
      preferNonPill ? BOT_AVATAR_SEED_SHAPES : BOT_AVATAR_SHAPES,
      BOT_AVATAR_SEED_COLORS,
    ],
    [expanded, BOT_AVATAR_COLORS],
  ] as const;

  if (options.seed !== undefined) {
    const base = deriveSeededBotAvatarDesign(options.seed);
    const initial = ov ? { ...base, ...ov } : base;
    if (
      (!preferNonPill || initial.shape !== "capsule") &&
      !exPairs.has(pairKey(initial.shape, initial.color))
    ) {
      return initial;
    }
    const h = hashBotAvatarSeed(options.seed || "botos");
    for (const [shapes, colors] of tiers) {
      const total = shapes.length * colors.length;
      for (let step = 0; step < total; step++) {
        // Stride 11 is coprime to all tier sizes (42, 98, 208, 224) so every pair is visited.
        const idx = (h + step * 11 + 1) % total;
        const c = makeDesign(
          shapes[idx % shapes.length] ?? "squircle",
          colors[Math.floor(idx / shapes.length) % colors.length] ?? "sky",
          BOT_AVATAR_SEED_TOPPERS[
            (h + step) % BOT_AVATAR_SEED_TOPPERS.length
          ] ?? "none",
          ov,
        );
        if (!exPairs.has(pairKey(c.shape, c.color))) return c;
      }
    }
    return initial;
  }

  const next = options.rng ?? cryptoUnit;
  for (const [shapes, colors] of tiers) {
    const open = shapes.flatMap((shape) =>
      colors
        .filter(
          (color) =>
            !exPairs.has(pairKey(ov?.shape ?? shape, ov?.color ?? color)),
        )
        .map((color) => ({ shape, color })),
    );
    if (open[0]) {
      const { shape, color } = pickFrom(open, next(), open[0]);
      return makeDesign(
        shape,
        color,
        pickFrom(BOT_AVATAR_SEED_TOPPERS, next(), "none"),
        ov,
      );
    }
  }
  const draw = () =>
    makeDesign(
      pickFrom(expanded, next(), "squircle"),
      pickFrom(BOT_AVATAR_COLORS, next(), "sky"),
      pickFrom(BOT_AVATAR_SEED_TOPPERS, next(), "none"),
      ov,
    );
  let fallback = draw();
  for (let i = 0; i < 16 && exFull.has(fullKey(fallback)); i++)
    fallback = draw();
  return fallback;
}

export const normalizeBotAvatarFinish = (value: unknown): BotAvatarFinish =>
  value === "flat" ? "flat" : "matte-3d";
