import { createElement, type ReactNode } from "react";
import type { BotFrame, RenderedEye } from "./engine";
import { clamp, createRng, loopNoise, r2 } from "./math";
import { capsulePath } from "./shape";

/**
 * Les yeux sont peints sur une sphere, pas poses a plat.
 *
 * Mesure sur la video : l'oeil le plus proche du bord fait 0.69 fois la largeur
 * de l'autre, et son aire 0.663 fois — exactement le facteur de profondeur
 * (z = 0.669) d'un point de sphere a cette distance du centre. On modelise donc
 * une vraie orientation de tete : chaque oeil recupere le repere tangent de la
 * sphere, projete en orthographique. La compression et l'inclinaison en
 * decoulent toutes seules, c'est ce qui donne le volume.
 *
 * Les constantes ci-dessous ne sont pas choisies a la main : elles sortent d'un
 * ajustement du modele sur les positions et tailles relevees image par image
 * (erreur residuelle ~1 px sur un rayon de 190 px).
 */

type Vec3 = [number, number, number];

/** Demi-ecart des yeux sur la sphere, en degres (separation totale ~30deg). */
export const EYE_SPLIT = 15.2;
/** Taille de l'oeil au repos, en unites de rayon de boule. */
export const EYE_W = 0.195;
export const EYE_H = 0.385;

/** Maximum individual eye tilt in degrees so eyes never look crooked or deformed. */
export const MAX_EYE_TILT = 12;

/** Maximum head roll in degrees reflected in eye orientation (keeps pills crisp and upright). */
const MAX_EYE_ROLL = 8;

/** Crisp, gently expressive resting gaze matching the Supabots brand aesthetic. */
export const REST_GAZE: HeadGaze = { yaw: 4, pitch: 4, roll: -1.5 };

export interface EyePose {
  x: number;
  y: number;
  /** matrice tangente 2x2 : [a b c d] au sens SVG matrix(a,b,c,d,e,f) */
  a: number;
  b: number;
  c: number;
  d: number;
  /** composante z de la normale : > 0 = face visible */
  depth: number;
}

export interface HeadGaze {
  /** lacet, degres, positif = regarde a droite */
  yaw: number;
  /** tangage, degres, positif = regarde en haut */
  pitch: number;
  /** roulis, degres, inclinaison de la tete */
  roll: number;
}

const deg = (d: number) => (d * Math.PI) / 180;

/** Fait tourner deux vecteurs d'un repere orthonorme dans leur plan commun. */
function spin(u: Vec3, v: Vec3, angle: number): [Vec3, Vec3] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [
    [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s],
    [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s],
  ];
}

/**
 * Uniform face position and eye-size scaling derived from a silhouette's inscribed radius.
 *
 * Scaling both eyes by the same scalar prevents asymmetric height/spacing distortion on
 * narrow or notched silhouettes (e.g. `candle`, `x-mark`, `goutte`, `triangle`, `capsule`)
 * while guaranteeing comfortable interior padding at every thumbnail size.
 */
export function faceScaleForRadii(radii: readonly number[]): {
  posScale: number;
  sizeScale: number;
} {
  let minR = Infinity;
  for (let i = 0; i < radii.length; i++) {
    const r = radii[i];
    if (r !== undefined && r < minR) minR = r;
  }
  if (!Number.isFinite(minR) || minR <= 0) {
    return { posScale: 0, sizeScale: 0 };
  }
  return {
    posScale: clamp(minR / 0.84, 0.15, 1),
    sizeScale: clamp(minR / 0.78, 0.15, 1),
  };
}

/**
 * Repere de la tete puis des deux yeux.
 * Repere ecran : x a droite, y vers le bas, z vers le spectateur.
 * L'indice 0 est l'oeil interieur, l'indice 1 l'oeil exterieur.
 *
 * Eye centers still travel on the sphere for lively 3D gaze, while each eye's 2x2 basis
 * stays strictly orthogonal (gentle clamped roll + subtle perspective foreshortening, zero
 * 2D parallelogram shear) so pills stay crisp and consistent across every gaze angle.
 */
export function eyePoses(
  gaze: HeadGaze,
  scale: number,
  split = EYE_SPLIT,
): [EyePose, EyePose] {
  let f: Vec3 = [0, 0, 1];
  let right: Vec3 = [1, 0, 0];
  let down: Vec3 = [0, 1, 0];

  // lacet : forward bascule vers right
  [f, right] = spin(f, right, deg(gaze.yaw));
  // tangage : forward bascule vers le haut (donc a l'oppose de down)
  [down, f] = spin(down, f, deg(gaze.pitch));
  // roulis : la tete penche dans son propre plan
  [right, down] = spin(right, down, deg(gaze.roll));

  const rollRad = deg(clamp(gaze.roll, -MAX_EYE_ROLL, MAX_EYE_ROLL));
  const cr = Math.cos(rollRad);
  const sr = Math.sin(rollRad);
  const sy = clamp(Math.hypot(down[0], down[1]), 0.88, 1);

  const build = (side: number): EyePose => {
    const [ef, er] = spin(f, right, deg(split * side));
    const sx = clamp(Math.hypot(er[0], er[1]), 0.84, 1);
    return {
      x: ef[0] * scale,
      y: ef[1] * scale,
      a: cr * sx,
      b: sr * sx,
      c: -sr * sy,
      d: cr * sy,
      depth: ef[2],
    };
  };

  return [build(-1), build(1)];
}

/**
 * Vie au repos : derive lente du regard, saccades, clignements.
 *
 * Fonction pure du temps (aucun etat interne), donc pause, reprise et saut a
 * une date arbitraire donnent toujours la meme image. Les valeurs sont des
 * ECARTS a ajouter a la pose de l'etat courant.
 */
export interface Liveliness {
  dYaw: number;
  dPitch: number;
  dRoll: number;
  /** 1 = oeil ouvert, 0 = ferme (ecrasement vertical en repere ecran) */
  lid: number;
  driftX: number;
  driftY: number;
  /** vertical body scale (inhale = taller) */
  breath: number;
  /** horizontal body scale, opposite of `breath` so the volume reads as constant */
  breathX: number;
}

/** Breathing period in seconds: slow enough to read as calm, never as panting. */
export const BREATH_PERIOD = 3.8;
/** Peak vertical stretch of a breath, as a fraction of the body height. */
const BREATH_AMP = 0.014;

/**
 * Breathing wave in -1..1 with a soft, asymmetric shape: the inhale rises a little
 * faster than the exhale settles, then lingers at the bottom — like a sleeping pet,
 * not a metronome.
 */
function breathWave(t: number): number {
  const p = (t / BREATH_PERIOD) * Math.PI * 2;
  return Math.sin(p) * 0.82 + Math.sin(2 * p - 0.9) * 0.18;
}

const BLINK_RNG = createRng(0x5eed);
/** Calendrier de clignements pre-tire : deterministe et sans etat. */
const BLINKS: number[] = (() => {
  const out: number[] = [];
  let t = 1.4;
  while (t < 900) {
    out.push(t);
    // 1.9 a 4.6 s entre deux clignements, plus un double clignement parfois
    t += 1.9 + BLINK_RNG() * 2.7;
    if (BLINK_RNG() < 0.18) {
      out.push(t);
      t += 0.24;
    }
  }
  return out;
})();

/** Mesure : 1 a 2 frames a 10 fps. */
const BLINK_DUR = 0.18;

function blinkLid(t: number): number {
  for (const start of BLINKS) {
    if (t < start) break;
    const k = (t - start) / BLINK_DUR;
    if (k >= 0 && k <= 1) {
      // fermeture rapide, reouverture un peu plus lente
      return k < 0.45 ? 1 - k / 0.45 : (k - 0.45) / 0.55;
    }
  }
  return 1;
}

export interface LivelinessOptions {
  wander?: number;
  blink?: boolean;
  float?: boolean;
}

export function liveliness(t: number, opt: LivelinessOptions = {}): Liveliness {
  const { wander = 1, blink = true, float = true } = opt;

  const b = float ? breathWave(t) : 0;
  // Periodes premieres entre elles : la derive ne se repete jamais a l'oeil.
  return {
    dYaw:
      (loopNoise(t, 11.3, 0.4) * 5.5 + loopNoise(t, 3.7, 2.1) * 1.6) * wander,
    dPitch:
      (loopNoise(t, 9.1, 1.3) * 4.2 + loopNoise(t, 4.3, 0.7) * 1.3) * wander +
      // the head lifts a hair on each inhale
      b * 0.9,
    dRoll: loopNoise(t, 13.7, 3.2) * 2.2 * wander,
    lid: blink ? blinkLid(t) : 1,
    // Slow head float on two coprime periods, plus a small rise on the inhale.
    // Small enough to stay calm; large enough that the bot never looks frozen.
    driftX: float ? loopNoise(t, 7.9, 1.9) * 0.011 : 0,
    driftY: float ? loopNoise(t, 5.3, 0.3) * 0.009 - b * 0.006 : 0,
    // Volume-preserving breath: taller on the inhale, a touch narrower.
    breath: 1 + b * BREATH_AMP,
    breathX: 1 - b * BREATH_AMP * 0.55,
  };
}

/**
 * Le clignement est un ecrasement VERTICAL en repere ecran autour du centre de
 * l'oeil (mesure : la largeur de bbox est conservee, la hauteur tombe a ~0.35),
 * pas un retrecissement le long de l'axe incline de la gelule. On le compose
 * donc apres la matrice tangente, en n'affectant que les sorties en y.
 */
export function blinkScale(lid: number): number {
  return 0.06 + 0.94 * clamp(lid);
}

/** Supported face rendering styles painted directly over the body surface. */
export type FaceStyleId = "oval" | "kaomoji" | "terminal" | "glossy";

export const FACE_STYLES: readonly FaceStyleId[] = [
  "oval",
  "kaomoji",
  "terminal",
  "glossy",
] as const;

export const DEFAULT_FACE_STYLE: FaceStyleId = "oval";

export interface FaceLayerProps {
  frame: BotFrame;
  faceStyle: FaceStyleId;
  expression: string;
  inkColor: string;
  size: number;
  simplify: boolean;
}

interface EyePairMetrics {
  mx: number;
  my: number;
  span: number;
  angleDeg: number;
  /** Unit vector pointing "down" relative to the tilted eye line. */
  downX: number;
  downY: number;
  alpha: number;
}

/**
 * Compute midpoint, span, roll-projected angle, and downward normal from the
 * two projected eyes so mouths and marks track gaze and head roll smoothly.
 */
function eyePairMetrics(
  eyes: RenderedEye[],
  fallbackRoll: number,
): EyePairMetrics | null {
  const [e0, e1] = eyes;
  if (!e0 || !e1) return null;
  const left = e0.x <= e1.x ? e0 : e1;
  const right = e0.x <= e1.x ? e1 : e0;
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  const span = Math.hypot(dx, dy);
  const rad = span > 1 ? Math.atan2(dy, dx) : (fallbackRoll * Math.PI) / 180;
  return {
    mx: (left.x + right.x) / 2,
    my: (left.y + right.y) / 2,
    span: Math.max(span, 18),
    angleDeg: (rad * 180) / Math.PI,
    downX: -Math.sin(rad),
    downY: Math.cos(rad),
    alpha: Math.min(left.alpha, right.alpha),
  };
}

/** Happy upward-curving `^` arc in local eye coordinates (squashes cleanly on blink). */
function renderCurvedEye(
  eye: RenderedEye,
  index: number,
  inkColor: string,
  scale: number,
): ReactNode {
  const rx = clamp(eye.w * 0.62, scale * 0.1, scale * 0.22);
  const ry = clamp(eye.h * 0.26, scale * 0.04, scale * 0.12);
  const strokeWidth = clamp(scale * 0.056, 4.2, 7.2);
  const d = `M ${r2(-rx)} ${r2(ry * 0.55)} Q 0 ${r2(-ry * 1.15)} ${r2(rx)} ${r2(ry * 0.55)}`;

  return createElement("path", {
    key: `eye-${index}`,
    "data-part": "curved-eye",
    d,
    transform: eye.matrix,
    opacity: eye.alpha,
    fill: "none",
    stroke: inkColor,
    strokeWidth: r2(strokeWidth),
    strokeLinecap: "round",
    strokeLinejoin: "round",
  });
}

/** Returns true when `inkColor` is dark enough for a white catchlight to contrast cleanly. */
function isDarkInk(hex: string): boolean {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length !== 6) return true;
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return true;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.55;
}

/** Crisp Supabots pill eye with clean upper-left `#FFFFFF` twinkle catchlight (fades on blink). */
function renderPillEye(
  eye: RenderedEye,
  index: number,
  inkColor: string,
): ReactNode {
  const showCatchlight =
    eye.open > 0.35 && eye.h >= eye.w * 0.75 && isDarkInk(inkColor);
  const catchR = clamp(Math.min(eye.w, eye.h) * 0.21, 2.0, 5.2);
  const cx = -eye.w * 0.15;
  const cy = -eye.h * 0.19;

  return createElement(
    "g",
    {
      key: `eye-${index}`,
      transform: eye.matrix,
      opacity: eye.alpha,
    },
    createElement("path", {
      d: eye.d,
      fill: inkColor,
    }),
    showCatchlight
      ? createElement("circle", {
          "data-part": "catchlight",
          cx: r2(cx),
          cy: r2(cy),
          r: r2(catchR),
          fill: "#FFFFFF",
        })
      : null,
  );
}

/** Glossy wide eye with crisp upper-left white catchlight dot (fades on blink). */
function renderGlossyEye(
  eye: RenderedEye,
  index: number,
  inkColor: string,
  simplify: boolean,
): ReactNode {
  const wideW = eye.w * 1.06;
  const d = capsulePath(wideW, eye.h);
  const showCatchlight =
    eye.open > 0.35 && eye.h >= wideW * 0.7 && isDarkInk(inkColor);
  const catchR = clamp(Math.min(wideW, eye.h) * 0.22, 2.0, 5.6);
  const cx = -wideW * 0.15;
  const cy = -eye.h * 0.19;

  return createElement(
    "g",
    {
      key: `eye-${index}`,
      transform: eye.matrix,
      opacity: eye.alpha,
    },
    createElement("path", {
      d,
      fill: inkColor,
    }),
    showCatchlight
      ? createElement("circle", {
          "data-part": "catchlight",
          cx: r2(cx),
          cy: r2(cy),
          r: r2(catchR),
          fill: "#FFFFFF",
        })
      : null,
    showCatchlight && !simplify
      ? createElement("circle", {
          "data-part": "catchlight-secondary",
          cx: r2(wideW * 0.15),
          cy: r2(eye.h * 0.18),
          r: r2(catchR * 0.42),
          fill: "#FFFFFF",
          opacity: 0.62,
        })
      : null,
  );
}

/**
 * Direct layered face renderer painted on top of the body surface.
 *
 * Supports four styles:
 * - `oval`: classic bloub capsule eyes in `inkColor`
 * - `kaomoji`: curved `^ ^` eyes (or glossy wide eyes) + gaze-tracked `ω` mouth
 * - `terminal`: curved `^ ^` eyes + gaze-tracked `>_` prompt mark
 * - `glossy`: bright wide eyes with upper-right white catchlight dots
 *
 * When `simplify` (`size < 24`) is true, tiny mouth/prompt marks are omitted
 * so small thumbnails stay crisp.
 */
export function renderFaceLayer(props: FaceLayerProps): ReactNode {
  const { frame, faceStyle, expression, inkColor, simplify } = props;
  if (!frame.eyes.length) return null;

  if (faceStyle === "glossy") {
    return createElement(
      "g",
      { "data-layer": "face", "data-face-style": "glossy" },
      frame.eyes.map((eye, i) => renderGlossyEye(eye, i, inkColor, simplify)),
    );
  }

  if (faceStyle === "kaomoji") {
    const pair = eyePairMetrics(frame.eyes, frame.gaze.roll);
    const useWideDots = expression === "surpris" || expression === "excite";

    const eyeNodes = frame.eyes.map((eye, i) =>
      useWideDots || eye.w > frame.scale * 0.34
        ? renderGlossyEye(eye, i, inkColor, simplify)
        : renderCurvedEye(eye, i, inkColor, frame.scale),
    );

    let mouthNode: ReactNode = null;
    if (!simplify && pair && pair.alpha > 0.1) {
      const drop = clamp(pair.span * 0.34, 12, 22);
      const cx = pair.mx + pair.downX * drop;
      const cy = pair.my + pair.downY * drop;
      const mw = clamp(pair.span * 0.22, 7.5, 15);
      const mh = mw * 0.56;
      const strokeWidth = clamp(mw * 0.34, 3.2, 5.2);
      const d = `M ${r2(-mw)} ${r2(-mh * 0.25)} Q ${r2(-mw * 0.5)} ${r2(mh)} 0 ${r2(-mh * 0.1)} Q ${r2(mw * 0.5)} ${r2(mh)} ${r2(mw)} ${r2(-mh * 0.25)}`;

      mouthNode = createElement("path", {
        key: "kaomoji-mouth",
        "data-part": "kaomoji-mouth",
        d,
        transform: `translate(${r2(cx)} ${r2(cy)}) rotate(${r2(pair.angleDeg)})`,
        fill: "none",
        stroke: inkColor,
        strokeWidth: r2(strokeWidth),
        strokeLinecap: "round",
        strokeLinejoin: "round",
        opacity: pair.alpha,
      });
    }

    return createElement(
      "g",
      { "data-layer": "face", "data-face-style": "kaomoji" },
      eyeNodes,
      mouthNode,
    );
  }

  if (faceStyle === "terminal") {
    const pair = eyePairMetrics(frame.eyes, frame.gaze.roll);
    const eyeNodes = frame.eyes.map((eye, i) =>
      renderCurvedEye(eye, i, inkColor, frame.scale),
    );

    let promptNode: ReactNode = null;
    if (!simplify && pair && pair.alpha > 0.1) {
      const drop = clamp(pair.span * 0.36, 13, 23);
      const cx = pair.mx + pair.downX * drop;
      const cy = pair.my + pair.downY * drop;
      const u = clamp(pair.span * 0.18, 6.2, 12.5);
      const strokeWidth = clamp(u * 0.38, 3.0, 4.8);
      // Crisp `>_` chevron + underscore centered at (0, 0)
      const d = `M ${r2(-u * 1.05)} ${r2(-u * 0.48)} L ${r2(-u * 0.22)} 0 L ${r2(-u * 1.05)} ${r2(u * 0.48)} M ${r2(u * 0.12)} ${r2(u * 0.48)} L ${r2(u * 1.1)} ${r2(u * 0.48)}`;

      promptNode = createElement("path", {
        key: "terminal-prompt",
        "data-part": "terminal-prompt",
        d,
        transform: `translate(${r2(cx)} ${r2(cy)}) rotate(${r2(pair.angleDeg)})`,
        fill: "none",
        stroke: inkColor,
        strokeWidth: r2(strokeWidth),
        strokeLinecap: "round",
        strokeLinejoin: "round",
        opacity: pair.alpha,
      });
    }

    return createElement(
      "g",
      { "data-layer": "face", "data-face-style": "terminal" },
      eyeNodes,
      promptNode,
    );
  }

  // Default: 'oval' — crisp Supabots pill eyes with clean white twinkle catchlight
  return createElement(
    "g",
    { "data-layer": "face", "data-face-style": "oval" },
    frame.eyes.map((eye, i) => renderPillEye(eye, i, inkColor)),
  );
}
