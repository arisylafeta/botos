import type { Look } from "./engine";

/**
 * Regard qui suit le pointeur — regle pure, sans DOM.
 * Les scripts d'arrivee / humeurs studio vivent cote website.
 */

export const YAW_MAX = 16;
export const PITCH_MAX = 13;
export const PITCH = 10;
/** Direction de la tete en mode suivi (vers le panneau / a gauche). */
export const TURN = 26;
export const SPIN = 360;
/** Duree du demi-tour vers la cible de suivi. */
export const TURN_TIME = 1.1;

/** Regard scripte : evalue avec le temps ecoule depuis le debut, en secondes. */
export type GazeScript = (t: number) => Look;

export interface Aim {
  /** ecart horizontal du pointeur au centre du bot, -1 a 1 (droite positive) */
  nx: number;
  /** ecart vertical, -1 a 1, dans le sens de l'ecran (bas positif) */
  ny: number;
  /** avancement de l'arrivee, 0 a 1 */
  tour: number;
  /** false = aucun pointeur connu : la tete reste tournee, mais elle revit */
  pointer: boolean;
}

/**
 * Cible de regard pour le suivi du pointeur.
 * `tour` mene tout : emprise (`mix`) et tour parcouru (`spin`) en meme temps.
 */
export function lookTarget({ nx, ny, tour, pointer }: Aim): Look {
  return {
    yaw: -TURN + nx * YAW_MAX,
    pitch: PITCH - ny * PITCH_MAX,
    mix: tour,
    spin: SPIN * (1 - tour),
    wander: pointer ? 0 : 1,
  };
}

/** Yaw range of the in-app cursor follow, in degrees at the edge of the window. */
export const FOLLOW_YAW = 24;
/** Pitch range of the in-app cursor follow, in degrees. */
export const FOLLOW_PITCH = 14;
/**
 * Share of the follow that stays with the bot's own resting gaze, so a bot
 * watching the cursor still looks like itself (its signature head tilt and
 * glance) instead of snapping to a dead-centre stare.
 */
const FOLLOW_REST_BLEND = 0.35;

/**
 * Cursor follow for avatars living in the app (profiles, carousels, sheets).
 *
 * Unlike `lookTarget` there is no arrival spin and no turn toward a side panel:
 * the bot simply looks where the pointer is. Pointer offsets are softened with
 * `tanh` so small movements near the bot read clearly while far ones saturate
 * gently instead of craning the head.
 *
 * `restYaw` / `restPitch` are the bot's own resting direction (usually its
 * expression's gaze); a share of it is kept so the follow stays in character.
 */
export function followTarget(
  { nx, ny, tour, pointer }: Aim,
  restYaw: number,
  restPitch: number,
): Look {
  const sx = Math.tanh(nx * 2.2);
  const sy = Math.tanh(ny * 2.2);
  return {
    yaw: restYaw * FOLLOW_REST_BLEND + sx * FOLLOW_YAW,
    pitch: restPitch * FOLLOW_REST_BLEND - sy * FOLLOW_PITCH,
    mix: pointer ? tour : 0,
    spin: 0,
    wander: pointer ? 0.25 : 1,
  };
}
