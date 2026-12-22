import { PROFILE_SAMPLES } from "./profiles";
import {
  hullOfCircles,
  profileFromPolygon,
  regularPolygonProfile,
  superellipseProfile,
  unionOfCirclesProfile,
} from "./shape";

/**
 * Analytical base shapes and BotOS 5B color palette.
 *
 * Unlike animation silhouettes (`profiles.ts`), these profiles are constructed
 * analytically at module load so every shape has exactly `PROFILE_SAMPLES`
 * radial samples and morphs smoothly with linear radial interpolation.
 */

export type BotOSShapeId =
  | "squircle"
  | "dome"
  | "hexagon"
  | "diamond"
  | "cloud"
  | "circle"
  | "galet"
  | "triangle"
  | "goutte"
  | "capsule"
  | "star"
  | "clover"
  | "x-mark"
  | "candle";

/** French aliases kept so persisted/legacy values still resolve. */
export type LegacyShapeId = "cercle" | "hexagone" | "nuage";

export type ShapeId = BotOSShapeId | LegacyShapeId;

export interface BotShape {
  id: ShapeId;
  radii: number[];
}

/** Normalize a radial profile so its peak radius equals `max`. */
function normalize(radii: number[], max = 1): number[] {
  const peak = Math.max(...radii);
  if (peak <= 0) return radii;
  const k = max / peak;
  return radii.map((r) => r * k);
}

const ANGLES = Array.from(
  { length: PROFILE_SAMPLES },
  (_, i) => (i / PROFILE_SAMPLES) * Math.PI * 2,
);

/**
 * BotOS 5B soft squircle — plush rounded square (superellipse n = 4.0)
 * normalized to <= 1.02.
 */
const squircleProfile = normalize(superellipseProfile(4.0), 1.02);

/**
 * BotOS 5B chubby dome — round arch crown on top (y < 0), flat-ish soft
 * rounded base on the bottom (y > 0), smoothly blended across the equator.
 */
const domeProfile = normalize(
  ANGLES.map((a) => {
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Smooth weight from 0 at top (sa = -1) to 1 at bottom (sa = +1)
    const u = 0.5 + 0.5 * sa;
    const smooth = u * u * (3 - 2 * u);
    const n = 2.1 + smooth * 2.9; // 2.1 (round dome top) -> 5.0 (soft flat base)
    const sx = 0.98;
    const sy = 1.02 - smooth * 0.16; // 1.02 crown -> 0.86 base
    const term = Math.abs(ca / sx) ** n + Math.abs(sa / sy) ** n;
    return term ** (-1 / n);
  }),
  1.02,
);

/**
 * BotOS 5B rounded hexagon — flat top/bottom edges, soft rounded corners.
 */
const hexagonProfile = normalize(regularPolygonProfile(6, 1.02, 0.28, 0), 1.02);

/**
 * BotOS 5B soft rounded diamond / cushion — 45°-oriented rounded square.
 */
const diamondProfile = normalize(regularPolygonProfile(4, 1.02, 0.3, 0), 1.02);

/**
 * BotOS 5B scalloped 6-lobe puffy cloud — symmetric union of 6 perimeter puffs
 * around a soft core.
 */
const cloudProfile = normalize(
  unionOfCirclesProfile([
    { x: 0, y: 0, r: 0.72 },
    ...Array.from({ length: 6 }, (_, i) => {
      const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
      return { x: Math.cos(a) * 0.48, y: Math.sin(a) * 0.48, r: 0.52 };
    }),
  ]),
  1.02,
);

/** Clean unit circle. */
const circleProfile = new Array<number>(PROFILE_SAMPLES).fill(1);

/**
 * Plush 4-point sparkle star. Lobes point up/down/left/right; `c^1.6` keeps
 * the tips round and the 45deg valleys shallow (~0.72 of the peak) so the
 * face sits comfortably in the wide centre.
 */
const starProfile = normalize(
  ANGLES.map((a) => {
    const c = (1 + Math.cos(4 * a)) / 2;
    return 0.8 + 0.3 * c ** 1.6;
  }),
  1.02,
);

/**
 * Plush 4-lobe clover cushion: a soft core plus four lobes on the diagonals,
 * so its notches fall on the axes (unlike the 6-lobe `cloud` or the star).
 */
const cloverProfile = normalize(
  unionOfCirclesProfile([
    { x: 0, y: 0, r: 0.72 },
    ...Array.from({ length: 4 }, (_, i) => {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      return { x: Math.cos(a) * 0.42, y: Math.sin(a) * 0.42, r: 0.56 };
    }),
  ]),
  1.02,
);

/** Pebble: gently organic low-harmonic circle. */
const pebbleProfile = normalize(
  ANGLES.map(
    (a) => 1 + 0.075 * Math.cos(2 * a + 0.5) + 0.035 * Math.cos(3 * a + 2.1),
  ),
  1.02,
);

/** Droplet: round base tapering softly to a top point. */
const dropletProfile = normalize(
  profileFromPolygon(hullOfCircles(0, 0.28, 0.66, 0, -0.96, 0.05), 0, 0),
  1.02,
);

/** Horizontal pill/capsule (selectable, but excluded from the seed pool). */
const capsuleProfile = normalize(
  profileFromPolygon(hullOfCircles(-0.42, 0, 0.62, 0.42, 0, 0.62), 0, 0),
  1.02,
);

/** Rounded triangle with top vertex. */
const triangleProfile = normalize(
  regularPolygonProfile(3, 1.02, 0.3, -90),
  1.02,
);

/** Ray distance from origin along `(dx, dy)` to a centered capsule rotated by `angle`. */
function rayCapsule(
  dx: number,
  dy: number,
  ux: number,
  uy: number,
  halfLen: number,
  radius: number,
): number {
  const a = dx * ux + dy * uy;
  const b = -dx * uy + dy * ux;
  let best = 0;
  if (Math.abs(b) > 1e-6) {
    const rWall = radius / Math.abs(b);
    if (Math.abs(rWall * a) <= halfLen) best = Math.max(best, rWall);
  }
  const disc = radius * radius - (halfLen * b) ** 2;
  if (disc >= 0) {
    best = Math.max(best, Math.abs(halfLen * a) + Math.sqrt(disc));
  }
  return best;
}

/** Ray distance from origin along `(dx, dy)` to an axis-aligned rounded rectangle. */
function rayRoundedRect(
  dx: number,
  dy: number,
  hx: number,
  hy: number,
  cr: number,
): number {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const ix = hx - cr;
  const iy = hy - cr;
  let best = 0;
  if (ax > 1e-6) {
    const r = hx / ax;
    if (r * ay <= iy) best = Math.max(best, r);
  }
  if (ay > 1e-6) {
    const r = hy / ay;
    if (r * ax <= ix) best = Math.max(best, r);
  }
  // Corner circle in the first quadrant (symmetric across all 4 quadrants)
  const proj = ax * ix + ay * iy;
  const distSq = ix * ix + iy * iy - cr * cr;
  const disc = proj * proj - distSq;
  if (disc >= 0) {
    best = Math.max(best, proj + Math.sqrt(disc));
  }
  return best;
}

/**
 * Bold, chunky rounded X: union of two orthogonal capsules at ±45°.
 * Deep 90° notches on the cardinal axes make the X silhouette unmistakable even at 24px
 * while keeping the central hub wide enough for the eyes.
 */
const INV_SQRT2 = Math.SQRT1_2;
const xMarkProfile = normalize(
  ANGLES.map((a) => {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    return Math.max(
      rayCapsule(dx, dy, INV_SQRT2, INV_SQRT2, 0.66, 0.36),
      rayCapsule(dx, dy, INV_SQRT2, -INV_SQRT2, 0.66, 0.36),
    );
  }),
  1.02,
);

/**
 * Stock market candlestick: a crisp rounded vertical rectangle body with slender
 * upper and lower wicks extending along the vertical axis.
 */
const candleProfile = normalize(
  ANGLES.map((a) => {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const body = rayRoundedRect(dx, dy, 0.56, 0.58, 0.14);
    const wick = rayCapsule(dx, dy, 0, 1, 0.9, 0.12);
    return Math.max(body, wick);
  }),
  1.02,
);

const SHAPE_CIRCLE: BotShape = { id: "circle", radii: circleProfile };
const SHAPE_SQUIRCLE: BotShape = { id: "squircle", radii: squircleProfile };
const SHAPE_DOME: BotShape = { id: "dome", radii: domeProfile };
const SHAPE_HEXAGON: BotShape = { id: "hexagon", radii: hexagonProfile };
const SHAPE_DIAMOND: BotShape = { id: "diamond", radii: diamondProfile };
const SHAPE_CLOUD: BotShape = { id: "cloud", radii: cloudProfile };

export const SHAPES: BotShape[] = [
  SHAPE_SQUIRCLE,
  SHAPE_DOME,
  SHAPE_HEXAGON,
  SHAPE_DIAMOND,
  SHAPE_CLOUD,
  SHAPE_CIRCLE,
  { id: "galet", radii: pebbleProfile },
  { id: "triangle", radii: triangleProfile },
  { id: "goutte", radii: dropletProfile },
  { id: "capsule", radii: capsuleProfile },
  { id: "star", radii: starProfile },
  { id: "clover", radii: cloverProfile },
  { id: "x-mark", radii: xMarkProfile },
  { id: "candle", radii: candleProfile },
];

/**
 * Curated BotOS 5B seed shape pool. Deliberately frozen to the original six so
 * existing bot ids keep their derived avatar when new shapes become selectable.
 */
export const BOTOS_SEED_SHAPES: readonly BotOSShapeId[] = [
  "squircle",
  "dome",
  "hexagon",
  "diamond",
  "cloud",
  "circle",
] as const;

// Keyed by `string` so callers can pass unvalidated props or persisted values.
// Includes French aliases (`cercle`, `hexagone`, `nuage`) pointing to the same
// BotShape reference so `eyefit.ts` offset lookups match by `radii` identity.
export const SHAPE_BY_ID = new Map<string, BotShape>([
  ...SHAPES.map((s): [string, BotShape] => [s.id, s]),
  ["cercle", SHAPE_CIRCLE],
  ["hexagone", SHAPE_HEXAGON],
  ["nuage", SHAPE_CLOUD],
]);

export const DEFAULT_SHAPE: ShapeId = "circle";

export type BotOSColorId =
  | "cream"
  | "mint"
  | "apricot"
  | "lilac"
  | "sky"
  | "butter"
  | "coral"
  | "ink"
  | "bull"
  | "bear"
  | "cobalt"
  | "amber"
  | "magenta"
  | "violet"
  | "teal"
  | "slate";

export type LegacyColorId =
  | "encre"
  | "creme"
  | "brun"
  | "rouge"
  | "orange"
  | "ambre"
  | "vert"
  | "turquoise"
  | "bleu"
  | "rose"
  | "gris";

export type ColorId = BotOSColorId | LegacyColorId;

export interface BotColor {
  id: ColorId;
  hex: string;
}

/** BotOS 5B pastel/editorial palette + backwards-compatible upstream colors. */
export const COLORS: BotColor[] = [
  // BotOS 5B palette
  { id: "cream", hex: "#FAF6EA" },
  { id: "mint", hex: "#A8F0D1" },
  { id: "apricot", hex: "#FFC9A3" },
  { id: "lilac", hex: "#D7C2FF" },
  { id: "sky", hex: "#B4C8FF" },
  { id: "butter", hex: "#FFE89E" },
  { id: "coral", hex: "#FFAD99" },
  { id: "ink", hex: "#181A24" },
  // Supabots vivid & market palette
  { id: "bull", hex: "#22C55E" },
  { id: "bear", hex: "#EF4444" },
  { id: "cobalt", hex: "#3B82F6" },
  { id: "amber", hex: "#F59E0B" },
  { id: "magenta", hex: "#EC4899" },
  { id: "violet", hex: "#8B5CF6" },
  { id: "teal", hex: "#14B8A6" },
  { id: "slate", hex: "#475569" },
  // Legacy bloub-react palette retained for backwards compatibility
  { id: "encre", hex: "#0a0a0c" },
  { id: "creme", hex: "#f1efe9" },
  { id: "brun", hex: "#8b5e3c" },
  { id: "rouge", hex: "#e8483f" },
  { id: "orange", hex: "#f08a24" },
  { id: "ambre", hex: "#f0b429" },
  { id: "vert", hex: "#3ecf8e" },
  { id: "turquoise", hex: "#2fbfa0" },
  { id: "bleu", hex: "#3b93f0" },
  { id: "rose", hex: "#e152b0" },
  { id: "gris", hex: "#a3a3a3" },
];

/** Curated BotOS 5B seed color pool (light tactile pastels). */
export const BOTOS_SEED_COLORS: readonly Exclude<BotOSColorId, "ink">[] = [
  "cream",
  "mint",
  "apricot",
  "lilac",
  "sky",
  "butter",
  "coral",
] as const;

export const COLOR_BY_ID = new Map<string, BotColor>(
  COLORS.map((c) => [c.id, c]),
);

export const DEFAULT_COLOR: ColorId = "encre";

/** Parse a 3- or 6-digit hex string into RGB `[0..255]` channels. */
function parseHexChannels(hex: string): [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length === 3) {
    const c0 = clean.charAt(0);
    const c1 = clean.charAt(1);
    const c2 = clean.charAt(2);
    const r = parseInt(c0 + c0, 16);
    const g = parseInt(c1 + c1, 16);
    const b = parseInt(c2 + c2, 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r, g, b];
    }
  }
  if (clean.length === 6) {
    const v = parseInt(clean, 16);
    if (!Number.isNaN(v)) {
      return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
    }
  }
  return [24, 26, 36]; // fallback to #181a24
}

/** Format RGB `[0..255]` channels into a lowercase 6-digit `#rrggbb` string. */
function formatHexChannels(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clampByte(r), clampByte(g), clampByte(b)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * Blend two hex colors linearly in sRGB space (`t` clamped to `[0, 1]`).
 * Used for particle depth fog and surface tinting.
 */
export function mixHex(from: string, to: string, t: number): string {
  const k = Math.max(0, Math.min(1, t));
  const a = parseHexChannels(from);
  const b = parseHexChannels(to);
  return formatHexChannels(
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  );
}
