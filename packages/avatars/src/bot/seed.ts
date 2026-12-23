import type { EyewearId, TopperId } from "./accessories";
import { type Block, clampDuration } from "./cycles";
import { DEFAULT_EXPRESSION, type ExpressionId } from "./expressions";
import { DEFAULT_FACE_STYLE, type FaceStyleId } from "./face";
import type { FinishId } from "./finishes";
import {
  COLOR_BY_ID,
  COLORS,
  type ColorId,
  DEFAULT_COLOR,
  DEFAULT_SHAPE,
  SHAPE_BY_ID,
  SHAPES,
  type ShapeId,
} from "./skins";
import type { StateId } from "./states";

/** High-level BotOS agent lifecycle status mapped to live animation cycles. */
export type AgentStatus =
  | "idle"
  | "thinking"
  | "working"
  | "dancing"
  | "speaking"
  | "error"
  | "sleeping";

/** Complete deterministic avatar appearance derived from a seed string. */
export interface BotAvatarStyle {
  shape: ShapeId;
  color: ColorId;
  finish: FinishId;
  faceStyle: FaceStyleId;
  expression: ExpressionId;
  eyewear: EyewearId;
  topper: TopperId;
}

/**
 * Preferred BotOS 5B non-pill shapes and pastel palette.
 * Resolved dynamically against `SHAPE_BY_ID` / `COLOR_BY_ID` so this module
 * stays type-safe and merges cleanly with AV-2's expanded skin catalog.
 */
const PREFERRED_BOTOS_SHAPES: readonly string[] = [
  "squircle",
  "dome",
  "hexagon",
  "diamond",
  "cloud",
  "circle",
];

const PREFERRED_BOTOS_COLORS: readonly string[] = [
  "cream",
  "mint",
  "apricot",
  "lilac",
  "sky",
  "butter",
  "coral",
];

/** Weighted topper pool: ~57% clean silhouette, ~43% playful topper. */
const TOPPER_POOL: readonly TopperId[] = [
  "none",
  "none",
  "none",
  "none",
  "tuft",
  "antenna",
  "headphones",
];

/** Friendly resting expressions for seeded bots. */
const EXPRESSION_POOL: readonly ExpressionId[] = [
  "neutre",
  "neutre",
  "attentif",
  "curieux",
];

/** FNV-1a 32-bit hash with avalanche finalizer for well-distributed bit slices. */
function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  // Murmur3-style avalanche so adjacent seeds spread cleanly across all slots
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function resolveShapePool(): ShapeId[] {
  const preferred = PREFERRED_BOTOS_SHAPES.map(
    (id) => SHAPE_BY_ID.get(id)?.id,
  ).filter((id): id is ShapeId => Boolean(id) && id !== "capsule");
  if (preferred.length >= 4) return preferred;
  return SHAPES.filter((s) => s.id !== "capsule").map((s) => s.id);
}

function resolveColorPool(): ColorId[] {
  const preferred = PREFERRED_BOTOS_COLORS.map(
    (id) => COLOR_BY_ID.get(id)?.id,
  ).filter((id): id is ColorId => Boolean(id));
  if (preferred.length >= 4) return preferred;
  return COLORS.map((c) => c.id);
}

/**
 * Deterministically derive an avatar style from any seed string (e.g. bot id).
 *
 * - Never selects `'capsule'` (pill).
 * - Selects harmonious combinations of shape, color, expressive face style,
 *   `'matte-3d'` finish, `'none'` eyewear (pair with `darkModeGlasses` for dark mode),
 *   and an occasional topper (`'none' | 'tuft' | 'antenna' | 'headphones'`).
 * - Optional `overrides` cleanly replace any subset of the derived style.
 */
export function avatarFromSeed(
  seed: string,
  overrides?: Partial<BotAvatarStyle>,
): BotAvatarStyle {
  const normalized = seed || "botos";
  const h1 = hashSeed(normalized);
  const h2 = hashSeed(`${normalized}:face`);

  const shapePool = resolveShapePool();
  const colorPool = resolveColorPool();

  const shape = shapePool[h1 % shapePool.length] ?? (DEFAULT_SHAPE as ShapeId);
  const color =
    colorPool[(h1 >>> 8) % colorPool.length] ?? (DEFAULT_COLOR as ColorId);
  // Every seeded Bot shares the consistent Supabots pill + twinkle eye style.
  const faceStyle: FaceStyleId = DEFAULT_FACE_STYLE;
  const topper = TOPPER_POOL[(h2 >>> 6) % TOPPER_POOL.length] ?? "none";
  const expression =
    EXPRESSION_POOL[(h2 >>> 12) % EXPRESSION_POOL.length] ??
    (DEFAULT_EXPRESSION as ExpressionId);

  const base: BotAvatarStyle = {
    shape,
    color,
    finish: "matte-3d",
    faceStyle,
    expression,
    eyewear: "none",
    topper,
  };

  return overrides ? { ...base, ...overrides } : base;
}

function block(state: StateId, seconds: number): Block {
  return {
    state,
    duration: clampDuration(state, seconds),
  };
}

/**
 * Map a Supabots `AgentStatus` to a looping animation block sequence.
 *
 * - `idle`: one long resting block; breathing, drift and natural blinks come from the
 *   engine's liveliness, so no scripted wink interrupts it
 * - `working`: mostly lively dancing bot (`busy`, 4.4s) that briefly morphs into 3 lively
 *   wave-hopping dots (`thinking`, 1.8s) and smoothly morphs back into the dancing bot
 * - `dancing`: pure continuous dancing bot (`busy`) with zero 3-dot morph — keeps the bot's
 *   face and shape recognizable at all times (used in the sidebar)
 * - `thinking`: curious upward/sideways ponder (`ponder`) morphing into 3 wave-hopping dots
 *   (`thinking`) and back
 * - `speaking`: expressive happy/attentive rhythm (`play` / `wink` / `wide`)
 * - `error`: brief surprised/alert state (`alert` / `wide`)
 * - `sleeping`: calm bobbing sleep state (`sleep`)
 */
export function statusToCycle(status: AgentStatus): Block[] {
  switch (status) {
    case "working":
      return [block("busy", 4.4), block("thinking", 1.8)];
    case "dancing":
      return [block("busy", 5.8)];
    case "thinking":
      return [block("ponder", 2.8), block("thinking", 1.8)];
    case "speaking":
      return [block("play", 2.0), block("wink", 1.4), block("wide", 1.4)];
    case "error":
      return [block("alert", 2.4), block("wide", 1.6)];
    case "sleeping":
      return [block("sleep", 2.8)];
    default:
      return [block("idle", 10)];
  }
}
