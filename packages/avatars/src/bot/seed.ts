import {
  deriveSeededBotAvatarDesign,
  hashBotAvatarSeed,
} from "../../../../shared/bot-avatar-core";
import type { EyewearId, TopperId } from "./accessories";
import { type Block, clampDuration } from "./cycles";
import { DEFAULT_EXPRESSION, type ExpressionId } from "./expressions";
import { DEFAULT_FACE_STYLE, type FaceStyleId } from "./face";
import type { FinishId } from "./finishes";
import type { ColorId, ShapeId } from "./skins";
import type { StateId } from "./states";

/** High-level agent lifecycle status mapped to live animation cycles. */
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

/** Friendly resting expressions for seeded bots. */
const EXPRESSION_POOL: readonly ExpressionId[] = [
  "neutre",
  "neutre",
  "attentif",
  "curieux",
];

/**
 * Deterministically derive an avatar style from any seed string (e.g. bot id).
 *
 * Delegates shape, color, `"matte-3d"` finish, eyewear, and topper selection to the
 * single source of truth in `shared/bot-avatar-core.ts` so server persistence and
 * client rendering can never drift.
 */
export function avatarFromSeed(
  seed: string,
  overrides?: Partial<BotAvatarStyle>,
): BotAvatarStyle {
  const normalized = seed || "botos";
  const design = deriveSeededBotAvatarDesign(normalized);
  const h2 = hashBotAvatarSeed(`${normalized}:face`);
  const expression =
    EXPRESSION_POOL[(h2 >>> 12) % EXPRESSION_POOL.length] ??
    (DEFAULT_EXPRESSION as ExpressionId);

  const base: BotAvatarStyle = {
    shape: design.shape,
    color: design.color,
    finish: design.finish,
    faceStyle: DEFAULT_FACE_STYLE,
    expression,
    eyewear: design.eyewear,
    topper: design.topper,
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
