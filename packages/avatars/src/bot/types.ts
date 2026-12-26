/**
 * Leaf geometric and frame types shared across `engine`, `face`, `expressions`,
 * `states`, `accessories`, `finishes`, and `gaze` to keep `packages/avatars/src/bot/`
 * strictly acyclic.
 */

import type { ArcRender, DotRender } from "./decor";
import type { Silhouette } from "./shape";

export interface HeadGaze {
  /** lacet, degres, positif = regarde a droite */
  yaw: number;
  /** tangage, degres, positif = regarde en haut */
  pitch: number;
  /** roulis, degres, inclinaison de la tete */
  roll: number;
}

export interface EyeCfg {
  /** largeur locale (axe court de la gelule), en unites de rayon de boule */
  w: number;
  /** hauteur locale (axe long) */
  h: number;
  /** 1 = ouvert, 0 = ferme */
  open: number;
  /**
   * Inclinaison propre de la gelule, en degres, positif = le haut part a
   * droite. Appliquee APRES le repere tangent de la sphere.
   */
  tilt?: number;
}

export interface RenderedEye {
  d: string;
  matrix: string;
  alpha: number;
  /** Screen-space projected center X in viewBox units. */
  x: number;
  /** Screen-space projected center Y in viewBox units. */
  y: number;
  /** Eye width in viewBox units before tangent compression. */
  w: number;
  /** Eye height in viewBox units before blink compression. */
  h: number;
  /** Effective vertical openness after blink/lid compression (0..1). */
  open: number;
  /** Eye tilt angle in degrees. */
  tilt: number;
  /** Sphere normal z-depth (> 0 = visible). */
  depth: number;
  /** -1 for inner/left eye, +1 for outer/right eye. */
  side: -1 | 1;
}

export interface BotFrame {
  bodyPath: string;
  bodyAlpha: number;
  /** Resolved body silhouette used to generate `bodyPath`. */
  silhouette: Silhouette;
  /** Resolved head gaze (yaw, pitch, roll in degrees) for this frame. */
  gaze: HeadGaze;
  /** Deterministic sample time in seconds (for live or frozen secondary motion). */
  time: number;
  /** Radius scale in viewBox units (default 100). */
  scale: number;
  /** Top contour anchor point in viewBox units for toppers. */
  topVertex: { x: number; y: number };
  eyes: RenderedEye[];
  dots: DotRender[];
  /** true = les points passent derriere le corps (particules de l'eclatement) */
  dotsBehind: boolean;
  arcs: ArcRender[];
  notif: { x: number; y: number; r: number } | null;
  notch: { x: number; y: number; r: number } | null;
}

export interface Look {
  yaw: number;
  pitch: number;
  mix: number;
  spin: number;
  wander: number;
}
