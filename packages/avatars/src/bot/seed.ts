import type { EyewearId, TopperId } from './accessories';
import { type Block, makeBlock } from './cycles';
import { DEFAULT_EXPRESSION, type ExpressionId } from './expressions';
import { DEFAULT_FACE_STYLE, type FaceStyleId } from './face';
import { DEFAULT_FINISH, type FinishId } from './finishes';
import {
  COLORS,
  type ColorId,
  DEFAULT_COLOR,
  DEFAULT_SHAPE,
  SHAPES,
  type ShapeId,
} from './skins';

/** High-level BotOS agent lifecycle status mapped to live animation cycles. */
export type AgentStatus =
  | 'idle'
  | 'thinking'
  | 'working'
  | 'speaking'
  | 'error'
  | 'sleeping';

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

function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/**
 * Deterministically derive an avatar style from any seed string (e.g. bot id).
 *
 * Excludes `'capsule'` from the shape pool.
 * AV-1 stub: deterministic baseline over available shapes/colors. AV-3 upgrades
 * with the full BotOS 5B shape, palette, finish, face style, and accessory pool.
 */
export function avatarFromSeed(seed: string): BotAvatarStyle {
  const h = hashSeed(seed || 'botos');
  const pool = SHAPES.filter((s) => s.id !== 'capsule');
  const shape = pool[h % pool.length]?.id ?? (DEFAULT_SHAPE as ShapeId);
  const color =
    COLORS[(h >>> 8) % COLORS.length]?.id ?? (DEFAULT_COLOR as ColorId);

  return {
    shape,
    color,
    finish: DEFAULT_FINISH,
    faceStyle: DEFAULT_FACE_STYLE,
    expression: DEFAULT_EXPRESSION as ExpressionId,
    eyewear: 'none',
    topper: 'none',
  };
}

/**
 * Map a BotOS `AgentStatus` to a looping animation block sequence.
 *
 * AV-1 stub: maps each status to a valid upstream state block. AV-3 refines
 * multi-block choreography per status.
 */
export function statusToCycle(status: AgentStatus): Block[] {
  switch (status) {
    case 'thinking':
      return [makeBlock('thinking')];
    case 'working':
      return [makeBlock('orbit')];
    case 'speaking':
      return [makeBlock('play')];
    case 'error':
      return [makeBlock('alert')];
    case 'sleeping':
      return [makeBlock('sleep')];
    case 'idle':
    default:
      return [makeBlock('idle')];
  }
}
