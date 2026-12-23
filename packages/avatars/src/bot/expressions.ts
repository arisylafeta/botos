import { EYE_H, EYE_SPLIT, EYE_W, type HeadGaze, REST_GAZE } from "./face";
import { lerp } from "./math";
import type { EyeCfg } from "./states";

/**
 * Expression de repos du bot.
 *
 * Le visage ne tient qu'à deux gélules, donc tout se joue sur quatre leviers :
 * l'orientation de la tête, l'écart des yeux, leurs proportions, et
 * l'inclinaison propre de chaque œil. C'est ce dernier qui permet la colère et
 * la tristesse : elles demandent des inclinaisons EN MIROIR (les hauts qui
 * convergent ou divergent), impossible avec le seul roulis de tête qui incline
 * les deux yeux du même côté.
 *
 * Seul l'état de repos porte cette expression. Les états expressifs de la vidéo
 * (clin d'œil, yeux écarquillés, notification) gardent la leur : c'est elle
 * qu'on est venu reproduire.
 *
 * Les amplitudes s'appuient sur bible-strong-avatar-lab, qui expose le même
 * modèle (tête X/Y/Z, largeur et hauteur par œil, écart, angle par œil) : chez
 * eux la largeur va de 0,8 à 2,7 fois le neutre, la hauteur de 0,3 à 1,5, et
 * les angles jusqu'à ±80°. On reste dans cette enveloppe.
 */
/** Enumeres pour que la couche i18n verifie leurs traductions a la compilation. */
export type ExpressionId =
  | "neutre"
  | "attentif"
  | "surpris"
  | "excite"
  | "heureux"
  | "hilare"
  | "colere"
  | "triste"
  | "effraye"
  | "mefiant"
  | "confus"
  | "curieux"
  | "fier"
  | "timide"
  | "blase"
  | "somnolent";

export interface BotExpression {
  id: ExpressionId;
  gaze: HeadGaze;
  split: number;
  eyes: [EyeCfg, EyeCfg];
}

/** `tilt` en degrés, positif = le haut de la gélule part vers la droite. */
const eye = (w: number, h: number, tilt = 0, open = 1): EyeCfg => ({
  w,
  h,
  tilt,
  open,
});

/** Les deux yeux identiques, inclinaisons en miroir si `tilt` est fourni. */
const pair = (w: number, h: number, tilt = 0, open = 1): [EyeCfg, EyeCfg] => [
  eye(w, h, tilt, open),
  eye(w, h, -tilt, open),
];

export const EXPRESSIONS: BotExpression[] = [
  {
    // Crisp, friendly Supabots resting expression
    id: "neutre",
    gaze: { ...REST_GAZE },
    split: EYE_SPLIT,
    eyes: [eye(EYE_W, EYE_H), eye(EYE_W, EYE_H)],
  },
  {
    id: "attentif",
    gaze: { yaw: 2, pitch: 4, roll: -1 },
    split: 15.2,
    eyes: pair(0.2, 0.39),
  },
  {
    id: "surpris",
    gaze: { yaw: 2, pitch: 4, roll: 0 },
    split: 16.5,
    eyes: pair(0.26, 0.42),
  },
  {
    id: "excite",
    gaze: { yaw: 4, pitch: 6, roll: -2 },
    split: 16.5,
    eyes: pair(0.24, 0.42),
  },
  {
    // Gentle happy eyes with subtle upward warmth
    id: "heureux",
    gaze: { yaw: 4, pitch: 7, roll: -2 },
    split: 15.5,
    eyes: pair(0.21, 0.32, 4),
  },
  {
    id: "hilare",
    gaze: { yaw: 3, pitch: 9, roll: 0 },
    split: 16,
    eyes: pair(0.24, 0.16, 6),
  },
  {
    // Determined inward tilt, kept balanced and readable
    id: "colere",
    gaze: { yaw: 3, pitch: 4, roll: 0 },
    split: 15.5,
    eyes: pair(0.24, 0.2, 10),
  },
  {
    // Soft downward gaze and gentle outward tilt
    id: "triste",
    gaze: { yaw: 2, pitch: -8, roll: 0 },
    split: 15,
    eyes: pair(0.195, 0.36, -10),
  },
  {
    id: "effraye",
    gaze: { yaw: 2, pitch: -8, roll: 0 },
    split: 17,
    eyes: pair(0.26, 0.43),
  },
  {
    // One eye softly narrowed
    id: "mefiant",
    gaze: { yaw: 8, pitch: 3, roll: -3 },
    split: 15.2,
    eyes: [eye(0.195, 0.38), eye(0.205, 0.2)],
  },
  {
    // Subtle asymmetric gaze without crooked distortion
    id: "confus",
    gaze: { yaw: -8, pitch: 2, roll: 4 },
    split: 15.5,
    eyes: [eye(0.195, 0.39, -4), eye(0.215, 0.24, 4)],
  },
  {
    // Gentle head tilt carries curiosity while keeping eyes symmetrical and crisp
    id: "curieux",
    gaze: { yaw: 7, pitch: 2, roll: -3 },
    split: 15.2,
    eyes: pair(0.2, 0.39),
  },
  {
    id: "fier",
    gaze: { yaw: 4, pitch: 8, roll: -2 },
    split: 15.5,
    eyes: pair(0.21, 0.3, 4),
  },
  {
    id: "timide",
    gaze: { yaw: -10, pitch: -4, roll: -3 },
    split: 14.5,
    eyes: pair(0.18, 0.34),
  },
  {
    // Cool half-lidded look to the side
    id: "blase",
    gaze: { yaw: -10, pitch: 2, roll: 0 },
    split: 15.2,
    eyes: pair(0.23, 0.16),
  },
  {
    // Half-closed sleepy lids via `open`
    id: "somnolent",
    gaze: { yaw: 4, pitch: -5, roll: -2 },
    split: 15.2,
    eyes: pair(0.195, 0.38, 0, 0.45),
  },
];

export const EXPRESSION_BY_ID = new Map<string, BotExpression>(
  EXPRESSIONS.map((e) => [e.id, e]),
);
export const DEFAULT_EXPRESSION = "neutre";

const lerpEyeCfg = (a: EyeCfg, b: EyeCfg, t: number): EyeCfg => ({
  w: lerp(a.w, b.w, t),
  h: lerp(a.h, b.h, t),
  tilt: lerp(a.tilt ?? 0, b.tilt ?? 0, t),
  open: lerp(a.open, b.open, t),
});

/** Interpolation de deux expressions : le changement se fait en glissant. */
export function blendExpression(
  a: BotExpression,
  b: BotExpression,
  t: number,
): BotExpression {
  return {
    id: b.id,
    gaze: {
      yaw: lerp(a.gaze.yaw, b.gaze.yaw, t),
      pitch: lerp(a.gaze.pitch, b.gaze.pitch, t),
      roll: lerp(a.gaze.roll, b.gaze.roll, t),
    },
    split: lerp(a.split, b.split, t),
    eyes: [
      lerpEyeCfg(a.eyes[0], b.eyes[0], t),
      lerpEyeCfg(a.eyes[1], b.eyes[1], t),
    ],
  };
}
