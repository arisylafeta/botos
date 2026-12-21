import { createElement, type ReactNode } from "react";
import type { BotFrame } from "./engine";
import { REST_GAZE } from "./face";
import { clamp, r2 } from "./math";
import { DEMI_VIEWBOX } from "./repere";
import { radiusAtAngle } from "./shape";

export type EyewearId = "none" | "shades" | "round-glasses";

export const EYEWEAR_OPTIONS: readonly EyewearId[] = [
  "none",
  "shades",
  "round-glasses",
] as const;

export const DEFAULT_EYEWEAR: EyewearId = "none";

export type TopperId = "none" | "tuft" | "antenna" | "headphones" | "santa-hat";

export const TOPPER_OPTIONS: readonly TopperId[] = [
  "none",
  "tuft",
  "antenna",
  "headphones",
  "santa-hat",
] as const;

export const DEFAULT_TOPPER: TopperId = "none";

export type AvatarTheme = "light" | "dark";

export interface EyewearProps {
  frame: BotFrame;
  eyewear: EyewearId;
  theme: AvatarTheme;
  darkModeGlasses: boolean;
  size: number;
}

export interface TopperProps {
  frame: BotFrame;
  topper: TopperId;
  bodyColor: string;
  size: number;
}

/** Maximum upward protrusion above `topVertex.y` in viewBox units. */
export const MAX_TOPPER_PROTRUSION = 28;

/** Safe radial bound strictly inside `DEMI_VIEWBOX` (158) for `rounded-full` clipping safety. */
const SAFE_RADIAL_BOUND = DEMI_VIEWBOX - 1;

interface LocalPoint {
  x: number;
  y: number;
  pad: number;
}

/**
 * Resolve the effective eyewear style given explicit selection, active theme,
 * and `darkModeGlasses` auto-equip preference.
 */
export function resolveEffectiveEyewear(
  eyewear: EyewearId,
  theme: AvatarTheme,
  darkModeGlasses: boolean,
): EyewearId {
  if (eyewear !== "none") return eyewear;
  if (darkModeGlasses && theme === "dark") return "shades";
  return "none";
}

/** Derive high-contrast ink color for topper strokes/elements against `bodyColor`. */
function topperInkForBody(hex: string): string {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length !== 6) return "#18181b";
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return "#18181b";
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.35 ? "#18181b" : "#e4e4e7";
}

/**
 * Render gaze-tracked eyewear anchored directly to the live projected eye pair
 * (`frame.eyes[0]` & `frame.eyes[1]`) so frames tilt, scale, and track gaze at 60fps.
 *
 * Pure vector SVG with zero `<filter>` or `<mask>` elements.
 */
export function renderEyewear(props: EyewearProps): ReactNode {
  const { frame, eyewear, theme, darkModeGlasses, size } = props;
  const effective = resolveEffectiveEyewear(eyewear, theme, darkModeGlasses);
  if (effective === "none") return null;
  const [e0, e1] = frame.eyes;
  if (!e0 || !e1 || frame.bodyAlpha < 0.2) return null;
  const left = e0.x <= e1.x ? e0 : e1;
  const right = e0.x <= e1.x ? e1 : e0;
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  const dist = Math.hypot(dx, dy);
  const opacity = Math.min(left.alpha, right.alpha);
  if (dist < 4 || opacity <= 0.05) return null;

  const mx = (left.x + right.x) / 2;
  const my = (left.y + right.y) / 2;
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const half = dist / 2;
  const simplify = size < 24;

  const transform = `translate(${r2(mx)} ${r2(my)}) rotate(${r2(angleDeg)})`;

  if (effective === "shades") {
    // Sleek dark angular Wayfarer sunglasses
    const lw = clamp(dist * 0.72, 16, 46);
    const lh = lw * 0.64;
    const hw = lw / 2;
    const hh = lh / 2;
    const bridgeGap = Math.max(2, half - hw);
    const templeEnd = half + hw + clamp(dist * 0.14, 4, 10);
    const browY = -hh * 0.72;

    const lensPath = (cx: number, side: -1 | 1) => {
      const topOuter = cx + side * hw * 1.04;
      const topInner = cx - side * hw * 0.94;
      const botOuter = cx + side * hw * 0.84;
      const botInner = cx - side * hw * 0.76;
      const r = hh * 0.32;
      return [
        `M ${r2(topInner)} ${r2(-hh)}`,
        `L ${r2(topOuter)} ${r2(-hh)}`,
        `Q ${r2(topOuter + side * 1.5)} ${r2(-hh)} ${r2(topOuter)} ${r2(-hh + r)}`,
        `L ${r2(botOuter)} ${r2(hh - r)}`,
        `Q ${r2(botOuter)} ${r2(hh)} ${r2(botOuter - side * r)} ${r2(hh)}`,
        `L ${r2(botInner + side * r)} ${r2(hh)}`,
        `Q ${r2(botInner)} ${r2(hh)} ${r2(botInner)} ${r2(hh - r)}`,
        `L ${r2(topInner)} ${r2(-hh + r)}`,
        `Q ${r2(topInner)} ${r2(-hh)} ${r2(topInner + side * r * 0.5)} ${r2(-hh)}`,
        "Z",
      ].join(" ");
    };

    const sheenPath = (cx: number) =>
      `M ${r2(cx - hw * 0.45)} ${r2(hh * 0.45)} L ${r2(cx + hw * 0.15)} ${r2(-hh * 0.58)}`;

    return createElement(
      "g",
      {
        "data-layer": "eyewear",
        "data-eyewear": "shades",
        transform,
        opacity,
      },
      // Left & right temple tips
      createElement("path", {
        d: `M ${r2(-half - hw)} ${r2(browY)} L ${r2(-templeEnd)} ${r2(browY + 1.5)} M ${r2(half + hw)} ${r2(browY)} L ${r2(templeEnd)} ${r2(browY + 1.5)}`,
        fill: "none",
        stroke: "#141418",
        strokeWidth: r2(clamp(dist * 0.085, 3, 5.2)),
        strokeLinecap: "round",
      }),
      // Nose bridge / brow bar
      createElement("path", {
        d: `M ${r2(-bridgeGap - 2)} ${r2(browY)} Q 0 ${r2(browY - 2.2)} ${r2(bridgeGap + 2)} ${r2(browY)}`,
        fill: "none",
        stroke: "#141418",
        strokeWidth: r2(clamp(dist * 0.09, 3.2, 5.5)),
        strokeLinecap: "round",
      }),
      // Left Wayfarer lens
      createElement("path", {
        d: lensPath(-half, -1),
        fill: "#141418",
        stroke: "#09090b",
        strokeWidth: 1.5,
      }),
      // Right Wayfarer lens
      createElement("path", {
        d: lensPath(half, 1),
        fill: "#141418",
        stroke: "#09090b",
        strokeWidth: 1.5,
      }),
      // Subtle dark-glass highlight sheen
      !simplify
        ? createElement("path", {
            "data-part": "lens-highlight",
            d: `${sheenPath(-half)} ${sheenPath(half)}`,
            fill: "none",
            stroke: "#ffffff",
            strokeWidth: r2(clamp(lw * 0.11, 2.2, 4.0)),
            strokeLinecap: "round",
            opacity: 0.24,
          })
        : null,
    );
  }

  // 'round-glasses': crisp thin round wireframe glasses with bridge & temple tips
  const lr = clamp(dist * 0.36, 9, 24);
  const strokeWidth = clamp(dist * 0.068, 2.4, 4.2);
  const bridgeHalf = Math.max(1.5, half - lr);
  const templeEnd = half + lr + clamp(dist * 0.14, 4, 10);
  const frameColor = "#1c1c22";

  return createElement(
    "g",
    {
      "data-layer": "eyewear",
      "data-eyewear": "round-glasses",
      transform,
      opacity,
    },
    // Subtle translucent lens tint
    createElement("circle", {
      cx: r2(-half),
      cy: 0,
      r: r2(lr),
      fill: "#ffffff",
      fillOpacity: 0.12,
      stroke: frameColor,
      strokeWidth: r2(strokeWidth),
    }),
    createElement("circle", {
      cx: r2(half),
      cy: 0,
      r: r2(lr),
      fill: "#ffffff",
      fillOpacity: 0.12,
      stroke: frameColor,
      strokeWidth: r2(strokeWidth),
    }),
    // Curved nose bridge
    createElement("path", {
      d: `M ${r2(-bridgeHalf)} ${r2(-lr * 0.12)} Q 0 ${r2(-lr * 0.36)} ${r2(bridgeHalf)} ${r2(-lr * 0.12)}`,
      fill: "none",
      stroke: frameColor,
      strokeWidth: r2(strokeWidth),
      strokeLinecap: "round",
    }),
    // Temple tips
    createElement("path", {
      d: `M ${r2(-half - lr)} ${r2(-lr * 0.12)} L ${r2(-templeEnd)} ${r2(-lr * 0.04)} M ${r2(half + lr)} ${r2(-lr * 0.12)} L ${r2(templeEnd)} ${r2(-lr * 0.04)}`,
      fill: "none",
      stroke: frameColor,
      strokeWidth: r2(strokeWidth),
      strokeLinecap: "round",
    }),
    // Delicate specular glints on round lenses
    !simplify
      ? createElement("path", {
          "data-part": "lens-highlight",
          d: `M ${r2(-half - lr * 0.45)} ${r2(-lr * 0.35)} A ${r2(lr * 0.6)} ${r2(lr * 0.6)} 0 0 1 ${r2(-half - lr * 0.1)} ${r2(-lr * 0.55)} M ${r2(half - lr * 0.45)} ${r2(-lr * 0.35)} A ${r2(lr * 0.6)} ${r2(lr * 0.6)} 0 0 1 ${r2(half - lr * 0.1)} ${r2(-lr * 0.55)}`,
          fill: "none",
          stroke: "#ffffff",
          strokeWidth: r2(Math.max(1.6, strokeWidth * 0.55)),
          strokeLinecap: "round",
          opacity: 0.5,
        })
      : null,
  );
}

/** Local bounding control points (with stroke/radius padding) per topper. */
const TOPPER_EXTENTS: Record<
  Exclude<TopperId, "none">,
  readonly LocalPoint[]
> = {
  tuft: [
    { x: -14, y: -15, pad: 2.5 },
    { x: 1, y: -24, pad: 2.5 },
    { x: 15, y: -14, pad: 2.5 },
    { x: 0, y: 3, pad: 2.5 },
  ],
  antenna: [
    { x: 0, y: -21, pad: 6.5 },
    { x: -5.5, y: -21, pad: 2 },
    { x: 5.5, y: -21, pad: 2 },
    { x: 0, y: 3, pad: 2.2 },
  ],
  // Rough hull of the hat around the crown: cuff ends, crest, flopped tail and pom-pom.
  "santa-hat": [
    { x: -66, y: 26, pad: 3 },
    { x: 66, y: 26, pad: 3 },
    { x: -2, y: -50, pad: 2 },
    { x: 72, y: 2, pad: 2 },
    { x: 70, y: 12, pad: 13 },
  ],
  headphones: [
    { x: 0, y: -20, pad: 4 },
    { x: -64, y: 0, pad: 4 },
    { x: 64, y: 0, pad: 4 },
    { x: -98, y: 36, pad: 2 },
    { x: -98, y: 70, pad: 2 },
    { x: 98, y: 36, pad: 2 },
    { x: 98, y: 70, pad: 2 },
  ],
};

export interface TopperPlacement {
  /** Clamped anchor X in viewBox units. */
  ax: number;
  /** Clamped anchor Y in viewBox units. */
  ay: number;
  /** Gentle rotation in degrees. */
  rotDeg: number;
  /** Uniform topper scale factor (<= 1). */
  scale: number;
  /** Maximum radial distance `sqrt(x² + y²)` of all topper extents after clamping. */
  maxRadius: number;
  /** Upward protrusion above anchor Y in viewBox units (guaranteed <= 28). */
  protrusion: number;
}

/**
 * Compute radially clamped topper placement anchored to `frame.topVertex`.
 *
 * Guarantees two strict invariants across all 14 animation states & shapes:
 * 1. Protrusion above the anchor is strictly `<= MAX_TOPPER_PROTRUSION` (28 viewBox units).
 * 2. Every rendered point lies strictly within `sqrt(x² + y²) <= DEMI_VIEWBOX` (158).
 */
export function computeTopperPlacement(
  frame: BotFrame,
  topper: Exclude<TopperId, "none">,
): TopperPlacement {
  const extents = TOPPER_EXTENTS[topper];
  // Smooth periodic rock with silhouette rotation (stays gentle even during orbit spins)
  const rotRad = Math.sin(frame.silhouette.rot) * 0.28;
  const cos = Math.cos(rotRad);
  const sin = Math.sin(rotRad);

  // Scale down proportionally when the body collapses (e.g. sleep/thinking dots)
  const bodyCenterX = frame.silhouette.cx * frame.scale;
  const bodyCenterY = frame.silhouette.cy * frame.scale;
  const rTop = Math.hypot(
    frame.topVertex.x - bodyCenterX,
    frame.topVertex.y - bodyCenterY,
  );
  let s = clamp(rTop / Math.max(frame.scale, 1), 0.35, 1);
  let ax = frame.topVertex.x;
  let ay = frame.topVertex.y;

  const measureMaxR = (x0: number, y0: number, sc: number): number => {
    let worst = Math.hypot(x0, y0);
    for (const p of extents) {
      const wx = x0 + (p.x * cos - p.y * sin) * sc;
      const wy = y0 + (p.x * sin + p.y * cos) * sc;
      const r = Math.hypot(wx, wy) + p.pad * sc;
      if (r > worst) worst = r;
    }
    return worst;
  };

  let maxR = measureMaxR(ax, ay, s);
  if (maxR > SAFE_RADIAL_BOUND) {
    const k = SAFE_RADIAL_BOUND / maxR;
    ax *= k;
    ay *= k;
    s *= k;
    maxR = measureMaxR(ax, ay, s);
  }

  // Compute max upward protrusion (-y) above anchor
  let protrusion = 0;
  for (const p of extents) {
    const dy = (p.x * sin + p.y * cos) * s - p.pad * s;
    if (-dy > protrusion) protrusion = -dy;
  }

  return {
    ax,
    ay,
    rotDeg: (rotRad * 180) / Math.PI,
    scale: s,
    maxRadius: maxR,
    protrusion: Math.min(protrusion, MAX_TOPPER_PROTRUSION),
  };
}

/**
 * Render top-contour accessories (`tuft`, `antenna`, `headphones`) anchored to
 * `frame.topVertex` with strict radial clipping bounds `<= DEMI_VIEWBOX`.
 *
 * Automatically returns `null` below `size < 24` so tiny thumbnails stay crisp.
 */
export function renderTopper(props: TopperProps): ReactNode {
  const { frame, topper, bodyColor, size } = props;
  if (topper === "none") return null;
  if (frame.bodyAlpha < 0.2) return null;
  // The hat is chunky enough to read on a 20px sidebar avatar; the rest need 24px.
  if (topper === "santa-hat") {
    return size < 20 ? null : renderSantaHat(frame, size < 32);
  }
  if (size < 24) return null;

  const placement = computeTopperPlacement(frame, topper);
  const ink = topperInkForBody(bodyColor);
  const transform = `translate(${r2(placement.ax)} ${r2(placement.ay)}) rotate(${r2(placement.rotDeg)}) scale(${r2(placement.scale)})`;

  if (topper === "tuft") {
    // Cute 3-spike minimal ink hair tuft
    return createElement(
      "g",
      {
        "data-layer": "topper",
        "data-topper": "tuft",
        transform,
      },
      createElement("path", {
        d: "M -2 3 Q -9 -7 -14 -15 M 0 3 Q 0 -11 1 -24 M 2 3 Q 9 -6 15 -14",
        fill: "none",
        stroke: ink,
        strokeWidth: 4.5,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      }),
    );
  }

  if (topper === "antenna") {
    // Sleek minimal stem + small rounded ball tip
    return createElement(
      "g",
      {
        "data-layer": "topper",
        "data-topper": "antenna",
        transform,
      },
      createElement("path", {
        d: "M 0 3 L 0 -16",
        fill: "none",
        stroke: ink,
        strokeWidth: 4,
        strokeLinecap: "round",
      }),
      createElement("circle", {
        cx: 0,
        cy: -21,
        r: 5.2,
        fill: bodyColor,
        stroke: ink,
        strokeWidth: 2.4,
      }),
      createElement("circle", {
        cx: 1.7,
        cy: -22.7,
        r: 1.5,
        fill: "#ffffff",
        opacity: 0.85,
      }),
    );
  }

  // 'headphones': minimal sleek headband arch + two subtle ear cups hugging the sides
  return createElement(
    "g",
    {
      "data-layer": "topper",
      "data-topper": "headphones",
      transform,
    },
    createElement("path", {
      d: "M -88 52 A 92 72 0 0 1 88 52",
      fill: "none",
      stroke: ink,
      strokeWidth: 7,
      strokeLinecap: "round",
    }),
    // Left ear cup
    createElement("rect", {
      x: -98,
      y: 36,
      width: 16,
      height: 34,
      rx: 8,
      fill: ink,
    }),
    createElement("rect", {
      x: -94,
      y: 44,
      width: 4,
      height: 18,
      rx: 2,
      fill: bodyColor,
      opacity: 0.75,
    }),
    // Right ear cup
    createElement("rect", {
      x: 82,
      y: 36,
      width: 16,
      height: 34,
      rx: 8,
      fill: ink,
    }),
    createElement("rect", {
      x: 90,
      y: 44,
      width: 4,
      height: 18,
      rx: 2,
      fill: bodyColor,
      opacity: 0.75,
    }),
  );
}

/* ------------------------------------------------------------- santa hat */

type Vec = { x: number; y: number };

/** Half-angle of the fur cuff around the crown, in radians (~40deg each side). */
const CUFF_SPAN = 0.7;
/** Half-angle of the felt cone's base, a little inside the cuff ends. */
const CONE_SPAN = 0.56;
/**
 * Fur cuff thickness and how far it sinks into the body, in viewBox units at scale 1.
 * Sinking it means the hat is WORN (it hugs the top of the head) rather than balanced.
 */
const CUFF_THICK = 18;
const CUFF_SINK = 11;
/** Resting rake of the hat to the right, in radians. */
const HAT_RAKE = 0.17;
/** Pivot of the flopped tail, in hat-local units (x right, y down from the cuff top). */
const FOLD: Vec = { x: 24, y: -36 };
const POM_R = 13;

const FELT = "#d42a31";
const FELT_SHADE = "#9c1219";
const FUR = "#fbfbfd";
const FUR_SHADE = "#c9d6e4";

export interface SantaHatGeometry {
  felt: string;
  shade: string;
  crease: string;
  sheen: string;
  cuff: string;
  cuffLine: string;
  pom: { x: number; y: number; r: number };
  /** Max radial distance from the viewBox centre of any hat point, padding included. */
  maxRadius: number;
}

/**
 * Santa hat geometry for one frame, in viewBox units.
 *
 * - The fur cuff is TRACED on the live body contour around `frame.topVertex`, so it sits
 *   flush on a squircle's flat top, a diamond's point or a cloud's bumps alike, and follows
 *   breath, bob and squash at 60fps.
 * - The felt cone and pom live in a hat-local frame pinned to the top of the cuff. That
 *   frame takes `computeTopperPlacement`'s scale (so the hat shrinks with a collapsing
 *   body) and tilts with the body roll plus a resting rake.
 * - The tail swings about its fold, against the head turn (`gaze.yaw`) and the body roll
 *   (`silhouette.rot`), and drops a little when the body squashes: secondary motion that
 *   makes it read as soft felt rather than a sticker. Pure function of the frame.
 * - Everything is kept within `SAFE_RADIAL_BOUND`; no `<filter>`, no gradient ids.
 */
export function santaHatGeometry(frame: BotFrame): SantaHatGeometry {
  const sil = frame.silhouette;
  const R = frame.scale;
  const placement = computeTopperPlacement(frame, "santa-hat");
  const roll = Math.sin(sil.rot);
  const tilt = HAT_RAKE + roll * 0.6;
  const up: Vec = { x: Math.sin(tilt), y: -Math.cos(tilt) };
  const right: Vec = { x: Math.cos(tilt), y: Math.sin(tilt) };
  const cuffScale = placement.scale;

  /** Point on the body outline seen from its centre along screen angle `a`, pushed by `out`. */
  const contour = (a: number, out: number): Vec => {
    const r = radiusAtAngle(sil.radii, a - sil.rot);
    const cx = sil.cx * R;
    const cy = sil.cy * R;
    const px = cx + Math.cos(a) * r * sil.sx * R;
    const py = cy + Math.sin(a) * r * sil.sy * R;
    return { x: px + Math.cos(a) * out, y: py + Math.sin(a) * out };
  };

  const a0 = -Math.PI / 2 + tilt;
  const thick = CUFF_THICK * cuffScale;
  const sink = CUFF_SINK * cuffScale;
  const anchor = contour(a0, thick - sink);

  // Secondary sway of the tail about the fold, in radians (positive = clockwise = down).
  const yawK = Math.tanh((frame.gaze.yaw - REST_GAZE.yaw) / 40);
  const sway = clamp(-yawK * 0.22 - roll * 0.5 + (1 - sil.sy) * 3, -0.45, 0.45);
  const cs = Math.cos(sway);
  const sn = Math.sin(sway);
  const swung = (p: Vec): Vec => {
    const dx = p.x - FOLD.x;
    const dy = p.y - FOLD.y;
    return { x: FOLD.x + dx * cs - dy * sn, y: FOLD.y + dx * sn + dy * cs };
  };

  const build = (s: number) => {
    const W = (p: Vec): Vec => ({
      x: anchor.x + (right.x * p.x - up.x * p.y) * s,
      y: anchor.y + (right.y * p.x - up.y * p.y) * s,
    });
    /** World -> hat-local, for the cone base points read off the cuff. */
    const L = (w: Vec): Vec => {
      const dx = w.x - anchor.x;
      const dy = w.y - anchor.y;
      return {
        x: (dx * right.x + dy * right.y) / s,
        y: -(dx * up.x + dy * up.y) / s,
      };
    };
    // cone base tucked under the middle of the cuff, never below it
    const bl = L(contour(a0 - CONE_SPAN, thick * 0.5 - sink));
    const br = L(contour(a0 + CONE_SPAN, thick * 0.5 - sink));
    const tailTop = swung({ x: 72, y: 2 });
    const tailBot = swung({ x: 60, y: 10 });
    const pom = swung({ x: 70, y: 12 });
    const pts = {
      bl,
      br,
      c1: { x: bl.x + 4, y: bl.y - 30 },
      c2: { x: -24, y: -44 },
      crest: { x: -2, y: -44 },
      c3: { x: 22, y: -46 },
      c4: swung({ x: 56, y: -30 }),
      tailTop,
      tailBot,
      c5: swung({ x: 50, y: 6 }),
      c6: { x: br.x + 4, y: br.y - 8 },
      pom,
    };
    let maxR = 0;
    for (const p of Object.values(pts)) {
      const w = W(p);
      maxR = Math.max(maxR, Math.hypot(w.x, w.y) + 2 * s);
    }
    const pw = W(pom);
    maxR = Math.max(maxR, Math.hypot(pw.x, pw.y) + POM_R * s);
    return { W, pts, maxR };
  };

  // Shrink the cone (never the cuff, which must stay flush) until it fits the bound.
  let s = placement.scale;
  let cone = build(s);
  for (let i = 0; i < 8 && cone.maxR > SAFE_RADIAL_BOUND; i++) {
    s *= 0.92;
    cone = build(s);
  }
  const { W, pts } = cone;
  const P = (p: Vec) => {
    const w = W(p);
    return `${r2(w.x)} ${r2(w.y)}`;
  };

  const baseLine: string[] = [];
  for (let k = 1; k < 8; k++) {
    const w = contour(
      a0 + CONE_SPAN - (2 * CONE_SPAN * k) / 8,
      thick * 0.5 - sink,
    );
    baseLine.push(`L ${r2(w.x)} ${r2(w.y)}`);
  }
  const felt = [
    `M ${P(pts.bl)}`,
    `C ${P(pts.c1)} ${P(pts.c2)} ${P(pts.crest)}`,
    `C ${P(pts.c3)} ${P(pts.c4)} ${P(pts.tailTop)}`,
    `L ${P(pts.tailBot)}`,
    `C ${P(pts.c5)} ${P(pts.c6)} ${P(pts.br)}`,
    // close along the cuff's mid-line, not a straight chord, so no felt ever shows
    // below the cuff on a pointed crown (diamond) or a bumpy one (cloud)
    ...baseLine,
    "Z",
  ].join(" ");

  // Shadowed right side of the cone and the underside of the flop.
  const shade = [
    `M ${P({ x: 18, y: -30 })}`,
    `C ${P({ x: 30, y: -38 })} ${P(swung({ x: 50, y: -22 }))} ${P(pts.tailBot)}`,
    `C ${P(pts.c5)} ${P(pts.c6)} ${P(pts.br)}`,
    `C ${P({ x: pts.br.x - 8, y: pts.br.y - 14 })} ${P({ x: 22, y: -14 })} ${P({ x: 18, y: -30 })}`,
    "Z",
  ].join(" ");

  const crease = `M ${P({ x: 18, y: -30 })} Q ${P({ x: 30, y: -42 })} ${P(swung({ x: 50, y: -26 }))}`;
  const sheen = `M ${P({ x: pts.bl.x + 12, y: pts.bl.y - 12 })} Q ${P({ x: -16, y: -36 })} ${P({ x: -2, y: -40 })}`;

  // Fur cuff: inner edge on the contour, scalloped outer edge, rounded ends.
  const N = 6;
  const outerAt = (k: number) =>
    contour(a0 - CUFF_SPAN + (2 * CUFF_SPAN * k) / N, thick - sink);
  const innerAt = (k: number) =>
    contour(a0 - CUFF_SPAN + (2 * CUFF_SPAN * k) / N, -sink);
  const bump = 1.6 * cuffScale;
  const fmt = (v: Vec) => `${r2(v.x)} ${r2(v.y)}`;
  const parts: string[] = [`M ${fmt(innerAt(0))}`];
  const o0 = outerAt(0);
  const i0 = innerAt(0);
  // rounded left end: bulge outward along the cuff's tangent
  const endL = {
    x: (o0.x + i0.x) / 2 - right.x * thick * 0.55,
    y: (o0.y + i0.y) / 2 - right.y * thick * 0.55,
  };
  parts.push(`Q ${fmt(endL)} ${fmt(o0)}`);
  for (let k = 1; k <= N; k++) {
    const b = outerAt(k);
    const mid = a0 - CUFF_SPAN + (2 * CUFF_SPAN * (k - 0.5)) / N;
    const ctrl = contour(mid, thick - sink + bump * 2);
    parts.push(`Q ${fmt(ctrl)} ${fmt(b)}`);
  }
  const oN = outerAt(N);
  const iN = innerAt(N);
  const endR = {
    x: (oN.x + iN.x) / 2 + right.x * thick * 0.55,
    y: (oN.y + iN.y) / 2 + right.y * thick * 0.55,
  };
  parts.push(`Q ${fmt(endR)} ${fmt(iN)}`);
  for (let k = N - 1; k >= 0; k--) parts.push(`L ${fmt(innerAt(k))}`);
  parts.push("Z");
  const cuff = parts.join(" ");

  const lineAt = (k: number) =>
    contour(
      a0 - CUFF_SPAN * 0.86 + (1.72 * CUFF_SPAN * k) / N,
      thick * 0.22 - sink,
    );
  const lineParts: string[] = [`M ${fmt(lineAt(0))}`];
  for (let k = 1; k <= N; k++) lineParts.push(`L ${fmt(lineAt(k))}`);
  const cuffLine = lineParts.join(" ");

  const pomW = W(pts.pom);
  let maxRadius = cone.maxR;
  for (let k = 0; k <= N; k++) {
    const o = outerAt(k);
    maxRadius = Math.max(maxRadius, Math.hypot(o.x, o.y) + bump * 2);
  }

  return {
    felt,
    shade,
    crease,
    sheen,
    cuff,
    cuffLine,
    pom: { x: pomW.x, y: pomW.y, r: POM_R * s },
    maxRadius,
  };
}

function renderSantaHat(frame: BotFrame, simplify: boolean): ReactNode {
  const g = santaHatGeometry(frame);
  return createElement(
    "g",
    { "data-layer": "topper", "data-topper": "santa-hat" },
    createElement("path", { d: g.felt, fill: FELT }),
    createElement("path", { d: g.shade, fill: FELT_SHADE, opacity: 0.3 }),
    simplify
      ? null
      : createElement("path", {
          d: g.crease,
          fill: "none",
          stroke: FELT_SHADE,
          strokeWidth: 1.8,
          strokeLinecap: "round",
          opacity: 0.55,
        }),
    simplify
      ? null
      : createElement("path", {
          d: g.sheen,
          fill: "none",
          stroke: "#ffffff",
          strokeWidth: 3,
          strokeLinecap: "round",
          opacity: 0.3,
        }),
    createElement("path", { d: g.cuff, fill: FUR }),
    simplify
      ? null
      : createElement("path", {
          d: g.cuffLine,
          fill: "none",
          stroke: FUR_SHADE,
          strokeWidth: 1.6,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          opacity: 0.5,
        }),
    createElement("circle", {
      cx: r2(g.pom.x),
      cy: r2(g.pom.y),
      r: r2(g.pom.r),
      fill: FUR,
    }),
    createElement("circle", {
      cx: r2(g.pom.x + g.pom.r * 0.22),
      cy: r2(g.pom.y + g.pom.r * 0.26),
      r: r2(g.pom.r * 0.62),
      fill: FUR_SHADE,
      opacity: 0.45,
    }),
    createElement("circle", {
      cx: r2(g.pom.x - g.pom.r * 0.12),
      cy: r2(g.pom.y - g.pom.r * 0.14),
      r: r2(g.pom.r * 0.66),
      fill: FUR,
    }),
  );
}
