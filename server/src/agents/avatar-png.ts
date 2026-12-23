/**
 * Server-side Bot bloub avatar PNG renderer & HMAC-signed URL endpoint.
 *
 * OS notification centers require PNG URLs (never SVG or `data:` URLs) and often fetch icons
 * without browser cookies. This module renders the exact flat bloub silhouette, palette, face
 * style, eyewear, topper, and contrast ink used by `packages/avatars` (pure TS, zero React
 * dependency so `server/Dockerfile` needs no extra workspace copy), rasterizes to a crisp
 * 192x192 PNG via `@resvg/resvg-js`, caches results in an in-memory LRU cache keyed by a hash
 * of both seed and persisted `BotAvatarDesign`, and gates access behind either a valid
 * HMAC-SHA256 `?sig=<hex>` or an authenticated session.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  type BotAvatarDesign,
  parseStoredBotAvatarDesign,
} from "@openbot/shared/bot-avatar-design";
import { Resvg } from "@resvg/resvg-js";
import { eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { agentProfiles } from "../db/schema";

export const AVATAR_PNG_SIZE = 192;
const MAX_CACHE_ENTRIES = 200;
const PROFILE_SAMPLES = 64;
const RAYON = 100;
const DEMI_VIEWBOX = 158;
const TAU = Math.PI * 2;
const EYE_SPLIT = 15.2;
const EYE_W = 0.195;
const EYE_H = 0.385;
const MAX_EYE_ROLL = 8;
const MAX_EYE_TILT = 12;
const DARK_INK = "#14151D";
const LIGHT_INK = "#fafafa";

type Point = { x: number; y: number };
type Vec3 = [number, number, number];
type HeadGaze = { yaw: number; pitch: number; roll: number };
type EyeCfg = { w: number; h: number; tilt: number; open: number };
type ExpressionId = "neutre" | "attentif" | "curieux";
type ShapeId = BotAvatarDesign["shape"];
type ColorId = BotAvatarDesign["color"];
type EyewearId = BotAvatarDesign["eyewear"];
type TopperId = BotAvatarDesign["topper"];

export type ResolvedBotAvatar = {
  avatarSeed: string;
  avatarDesign: BotAvatarDesign | null;
};

const REST_GAZE: HeadGaze = { yaw: 4, pitch: 4, roll: -1.5 };

const ANGLES = Array.from(
  { length: PROFILE_SAMPLES },
  (_, i) => (i / PROFILE_SAMPLES) * TAU,
);
const COS = ANGLES.map(Math.cos);
const SIN = ANGLES.map(Math.sin);

const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));
const deg = (d: number) => (d * Math.PI) / 180;

function normalizeRadii(radii: number[], max = 1): number[] {
  const peak = Math.max(...radii);
  if (peak <= 0) return radii;
  const k = max / peak;
  return radii.map((r) => r * k);
}

function superellipseProfile(n: number): number[] {
  return ANGLES.map((_, i) => {
    const c = Math.abs(COS[i] ?? 0) ** n;
    const s = Math.abs(SIN[i] ?? 0) ** n;
    return (c + s) ** (-1 / n);
  });
}

function profileFromPolygon(poly: Point[]): number[] {
  const radii = new Array<number>(PROFILE_SAMPLES).fill(0);
  const n = poly.length;
  for (let k = 0; k < PROFILE_SAMPLES; k++) {
    const dx = COS[k] ?? 0;
    const dy = SIN[k] ?? 0;
    let best = 0;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      if (!a || !b) continue;
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = (a.x * ey - a.y * ex) / den;
      const u = (a.x * dy - a.y * dx) / den;
      if (t > best && u >= 0 && u <= 1) best = t;
    }
    radii[k] = best;
  }
  return radii;
}

function hullOfCircles(
  x1: number,
  y1: number,
  r1: number,
  x2: number,
  y2: number,
  r2v: number,
  steps = 96,
): Point[] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy) || 1e-6;
  const base = Math.atan2(dy, dx);
  const spread = Math.acos(clamp((r1 - r2v) / dist, -1, 1));
  const pts: Point[] = [];
  for (let i = 0; i <= steps / 2; i++) {
    const a = base + spread + ((TAU - 2 * spread) * i) / (steps / 2);
    pts.push({ x: x1 + Math.cos(a) * r1, y: y1 + Math.sin(a) * r1 });
  }
  for (let i = 0; i <= steps / 2; i++) {
    const a = base - spread + (2 * spread * i) / (steps / 2);
    pts.push({ x: x2 + Math.cos(a) * r2v, y: y2 + Math.sin(a) * r2v });
  }
  return pts;
}

function regularPolygonProfile(
  sides: number,
  radius: number,
  rc: number,
  rotationDeg = 0,
): number[] {
  const rot = deg(rotationDeg);
  const verts = Array.from({ length: sides }, (_, i) => {
    const a = rot + (i / sides) * TAU;
    return { x: Math.cos(a) * (radius - rc), y: Math.sin(a) * (radius - rc) };
  });
  const normal = (a: Point, b: Point) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return Math.atan2(-dx / len, dy / len);
  };
  const rounded: Point[] = [];
  for (let i = 0; i < verts.length; i++) {
    const prev = verts[(i - 1 + verts.length) % verts.length];
    const cur = verts[i];
    const next = verts[(i + 1) % verts.length];
    if (!prev || !cur || !next) continue;
    const a0 = normal(prev, cur);
    const a1 = normal(cur, next);
    let d = a1 - a0;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    for (let k = 0; k <= 10; k++) {
      const a = a0 + (d * k) / 10;
      rounded.push({
        x: cur.x + Math.cos(a) * rc,
        y: cur.y + Math.sin(a) * rc,
      });
    }
  }
  return profileFromPolygon(rounded);
}

function unionOfCirclesProfile(
  circles: Array<{ x: number; y: number; r: number }>,
): number[] {
  const out = new Array<number>(PROFILE_SAMPLES).fill(0);
  for (let i = 0; i < PROFILE_SAMPLES; i++) {
    const dx = COS[i] ?? 0;
    const dy = SIN[i] ?? 0;
    let best = 0;
    for (const c of circles) {
      const b = dx * c.x + dy * c.y;
      const disc = b * b - (c.x * c.x + c.y * c.y - c.r * c.r);
      if (disc < 0) continue;
      const t = b + Math.sqrt(disc);
      if (t > best) best = t;
    }
    out[i] = best;
  }
  return out;
}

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
  const proj = ax * ix + ay * iy;
  const distSq = ix * ix + iy * iy - cr * cr;
  const disc = proj * proj - distSq;
  if (disc >= 0) {
    best = Math.max(best, proj + Math.sqrt(disc));
  }
  return best;
}

const INV_SQRT2 = Math.SQRT1_2;

const SHAPE_PROFILES: Record<ShapeId, number[]> = {
  squircle: normalizeRadii(superellipseProfile(4.0), 1.02),
  dome: normalizeRadii(
    ANGLES.map((a) => {
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const u = 0.5 + 0.5 * sa;
      const smooth = u * u * (3 - 2 * u);
      const n = 2.1 + smooth * 2.9;
      const sx = 0.98;
      const sy = 1.02 - smooth * 0.16;
      return (Math.abs(ca / sx) ** n + Math.abs(sa / sy) ** n) ** (-1 / n);
    }),
    1.02,
  ),
  hexagon: normalizeRadii(regularPolygonProfile(6, 1.02, 0.28, 0), 1.02),
  diamond: normalizeRadii(regularPolygonProfile(4, 1.02, 0.3, 0), 1.02),
  cloud: normalizeRadii(
    unionOfCirclesProfile([
      { x: 0, y: 0, r: 0.72 },
      ...Array.from({ length: 6 }, (_, i) => {
        const a = (i / 6) * TAU - Math.PI / 2;
        return { x: Math.cos(a) * 0.48, y: Math.sin(a) * 0.48, r: 0.52 };
      }),
    ]),
    1.02,
  ),
  circle: new Array<number>(PROFILE_SAMPLES).fill(1),
  galet: normalizeRadii(
    ANGLES.map(
      (a) => 1 + 0.075 * Math.cos(2 * a + 0.5) + 0.035 * Math.cos(3 * a + 2.1),
    ),
    1.02,
  ),
  triangle: normalizeRadii(regularPolygonProfile(3, 1.02, 0.3, -90), 1.02),
  goutte: normalizeRadii(
    profileFromPolygon(hullOfCircles(0, 0.28, 0.66, 0, -0.96, 0.05)),
    1.02,
  ),
  capsule: normalizeRadii(
    profileFromPolygon(hullOfCircles(-0.42, 0, 0.62, 0.42, 0, 0.62)),
    1.02,
  ),
  star: normalizeRadii(
    ANGLES.map((a) => {
      const c = (1 + Math.cos(4 * a)) / 2;
      return 0.8 + 0.3 * c ** 1.6;
    }),
    1.02,
  ),
  clover: normalizeRadii(
    unionOfCirclesProfile([
      { x: 0, y: 0, r: 0.72 },
      ...Array.from({ length: 4 }, (_, i) => {
        const a = (i / 4) * TAU + Math.PI / 4;
        return { x: Math.cos(a) * 0.42, y: Math.sin(a) * 0.42, r: 0.56 };
      }),
    ]),
    1.02,
  ),
  "x-mark": normalizeRadii(
    ANGLES.map((a) => {
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      return Math.max(
        rayCapsule(dx, dy, INV_SQRT2, INV_SQRT2, 0.66, 0.36),
        rayCapsule(dx, dy, INV_SQRT2, -INV_SQRT2, 0.66, 0.36),
      );
    }),
    1.02,
  ),
  candle: normalizeRadii(
    ANGLES.map((a) => {
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      const body = rayRoundedRect(dx, dy, 0.56, 0.58, 0.14);
      const wick = rayCapsule(dx, dy, 0, 1, 0.9, 0.12);
      return Math.max(body, wick);
    }),
    1.02,
  ),
};

const COLOR_HEX_BY_ID: Record<ColorId, string> = {
  cream: "#FAF6EA",
  mint: "#A8F0D1",
  apricot: "#FFC9A3",
  lilac: "#D7C2FF",
  sky: "#B4C8FF",
  butter: "#FFE89E",
  coral: "#FFAD99",
  ink: "#181A24",
  bull: "#22C55E",
  bear: "#EF4444",
  cobalt: "#3B82F6",
  amber: "#F59E0B",
  magenta: "#EC4899",
  violet: "#8B5CF6",
  teal: "#14B8A6",
  slate: "#475569",
};

const SEED_SHAPES: readonly ShapeId[] = [
  "squircle",
  "dome",
  "hexagon",
  "diamond",
  "cloud",
  "circle",
];

const SEED_COLORS: readonly string[] = [
  COLOR_HEX_BY_ID.cream,
  COLOR_HEX_BY_ID.mint,
  COLOR_HEX_BY_ID.apricot,
  COLOR_HEX_BY_ID.lilac,
  COLOR_HEX_BY_ID.sky,
  COLOR_HEX_BY_ID.butter,
  COLOR_HEX_BY_ID.coral,
];

const EXPRESSION_POOL: readonly ExpressionId[] = [
  "neutre",
  "neutre",
  "attentif",
  "curieux",
];

const EXPRESSIONS: Record<
  ExpressionId,
  { gaze: HeadGaze; split: number; eyes: [EyeCfg, EyeCfg] }
> = {
  neutre: {
    gaze: REST_GAZE,
    split: EYE_SPLIT,
    eyes: [
      { w: EYE_W, h: EYE_H, tilt: 0, open: 1 },
      { w: EYE_W, h: EYE_H, tilt: 0, open: 1 },
    ],
  },
  attentif: {
    gaze: { yaw: 2, pitch: 4, roll: -1 },
    split: 15.2,
    eyes: [
      { w: 0.2, h: 0.39, tilt: 0, open: 1 },
      { w: 0.2, h: 0.39, tilt: 0, open: 1 },
    ],
  },
  curieux: {
    gaze: { yaw: 7, pitch: 2, roll: -3 },
    split: 15.2,
    eyes: [
      { w: 0.2, h: 0.39, tilt: 0, open: 1 },
      { w: 0.2, h: 0.39, tilt: 0, open: 1 },
    ],
  },
};

/** Exact FNV-1a 32-bit hash with Murmur3 avalanche matching `packages/avatars/src/bot/seed.ts`. */
function hashSeed(seed: string): number {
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

function luminance(hex: string): number {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length !== 6) return 0.1;
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return 0.1;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastInkForColor(hex: string): string {
  return luminance(hex) > 0.45 ? DARK_INK : LIGHT_INK;
}

function mixHex(from: string, to: string, t: number): string {
  const k = clamp(t, 0, 1);
  const parse = (hex: string): [number, number, number] => {
    const clean = hex.startsWith("#") ? hex.slice(1) : hex;
    if (clean.length !== 6) return [24, 26, 36];
    const v = Number.parseInt(clean, 16);
    if (Number.isNaN(v)) return [24, 26, 36];
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  };
  const a = parse(from);
  const b = parse(to);
  const byte = (n: number) =>
    clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${byte(a[0] + (b[0] - a[0]) * k)}${byte(a[1] + (b[1] - a[1]) * k)}${byte(a[2] + (b[2] - a[2]) * k)}`;
}

function closedPath(pts: Point[], tension = 1 / 6): string {
  const n = pts.length;
  const first = pts[0];
  if (n < 3 || !first) return "";
  let d = `M${r2(first.x)} ${r2(first.y)}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    if (!p0 || !p1 || !p2 || !p3) continue;
    d += `C${r2(p1.x + (p2.x - p0.x) * tension)} ${r2(p1.y + (p2.y - p0.y) * tension)} ${r2(p2.x - (p3.x - p1.x) * tension)} ${r2(p2.y - (p3.y - p1.y) * tension)} ${r2(p2.x)} ${r2(p2.y)}`;
  }
  return `${d}Z`;
}

function capsulePath(w: number, h: number): string {
  const hw = Math.max(w, 0.01) / 2;
  const hh = Math.max(h, 0.01) / 2;
  const r = Math.min(hw, hh);
  return (
    `M${r2(-hw)} ${r2(-hh + r)}` +
    `A${r2(r)} ${r2(r)} 0 0 1 ${r2(-hw + r)} ${r2(-hh)}` +
    `L${r2(hw - r)} ${r2(-hh)}` +
    `A${r2(r)} ${r2(r)} 0 0 1 ${r2(hw)} ${r2(-hh + r)}` +
    `L${r2(hw)} ${r2(hh - r)}` +
    `A${r2(r)} ${r2(r)} 0 0 1 ${r2(hw - r)} ${r2(hh)}` +
    `L${r2(-hw + r)} ${r2(hh)}` +
    `A${r2(r)} ${r2(r)} 0 0 1 ${r2(-hw)} ${r2(hh - r)}Z`
  );
}

function radiusAtAngle(radii: readonly number[], angle: number): number {
  const n = radii.length;
  const t = ((((angle / TAU) % 1) + 1) % 1) * n;
  const i = Math.floor(t);
  const a = radii[i % n] ?? 1;
  const b = radii[(i + 1) % n] ?? 1;
  return a + (b - a) * (t - i);
}

function spin(u: Vec3, v: Vec3, angle: number): [Vec3, Vec3] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [
    [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s],
    [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s],
  ];
}

function faceScaleForRadii(radii: readonly number[]): {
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

type ProjectedEye = {
  x: number;
  y: number;
  w: number;
  h: number;
  matrix: string;
};

function projectEyes(
  gaze: HeadGaze,
  split: number,
  configs: [EyeCfg, EyeCfg],
  radii: readonly number[],
): ProjectedEye[] {
  let f: Vec3 = [0, 0, 1];
  let right: Vec3 = [1, 0, 0];
  let down: Vec3 = [0, 1, 0];

  [f, right] = spin(f, right, deg(gaze.yaw));
  [down, f] = spin(down, f, deg(gaze.pitch));
  [right, down] = spin(right, down, deg(gaze.roll));

  const { posScale, sizeScale } = faceScaleForRadii(radii);
  const rollRad = deg(clamp(gaze.roll, -MAX_EYE_ROLL, MAX_EYE_ROLL));
  const cr = Math.cos(rollRad);
  const sr = Math.sin(rollRad);
  const sy = clamp(Math.hypot(down[0], down[1]), 0.88, 1);

  return ([-1, 1] as const).map((side, idx) => {
    const [ef, er] = spin(f, right, deg(split * side));
    const cfg = configs[idx] ?? configs[0];
    const sx = clamp(Math.hypot(er[0], er[1]), 0.84, 1);
    const ea = cr * sx;
    const eb = sr * sx;
    const ec = -sr * sy;
    const ed = cr * sy;

    const w = cfg.w * RAYON * sizeScale;
    const h = cfg.h * RAYON * sizeScale;
    const x = ef[0] * RAYON * posScale;
    const y = ef[1] * RAYON * posScale;
    const tRad = deg(clamp(cfg.tilt, -MAX_EYE_TILT, MAX_EYE_TILT));
    const tc = Math.cos(tRad);
    const ts = Math.sin(tRad);
    const a = ea * tc + ec * ts;
    const b = eb * tc + ed * ts;
    const c = -ea * ts + ec * tc;
    const d = -eb * ts + ed * tc;
    return {
      x,
      y,
      w,
      h,
      matrix: `matrix(${r2(a)} ${r2(b)} ${r2(c)} ${r2(d)} ${r2(x)} ${r2(y)})`,
    };
  });
}

function renderEyewearSvg(
  eyewear: EyewearId,
  eyes: readonly ProjectedEye[],
): string {
  if (eyewear === "none") return "";
  const e0 = eyes[0];
  const e1 = eyes[1];
  if (!e0 || !e1) return "";
  const left = e0.x <= e1.x ? e0 : e1;
  const right = e0.x <= e1.x ? e1 : e0;
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 4) return "";
  const mx = (left.x + right.x) / 2;
  const my = (left.y + right.y) / 2;
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const half = dist / 2;
  const transform = `translate(${r2(mx)} ${r2(my)}) rotate(${r2(angleDeg)})`;

  if (eyewear === "shades") {
    const lw = clamp(dist * 0.68, 22, 42);
    const lh = clamp(dist * 0.44, 15, 27);
    const rx = r2(lh * 0.34);
    const lxL = r2(-half - lw / 2);
    const lxR = r2(half - lw / 2);
    const ly = r2(-lh / 2);
    const bridgeX = r2(half - lw / 2 + 2);
    return (
      `<g data-layer="eyewear" data-eyewear="shades" transform="${transform}">` +
      `<path d="M ${-bridgeX} ${r2(-lh * 0.16)} Q 0 ${r2(-lh * 0.32)} ${bridgeX} ${r2(-lh * 0.16)}" fill="none" stroke="#161822" stroke-width="4" stroke-linecap="round"/>` +
      `<rect x="${lxL}" y="${ly}" width="${r2(lw)}" height="${r2(lh)}" rx="${rx}" fill="#171a26" stroke="#161822" stroke-width="3.2"/>` +
      `<rect x="${lxR}" y="${ly}" width="${r2(lw)}" height="${r2(lh)}" rx="${rx}" fill="#171a26" stroke="#161822" stroke-width="3.2"/>` +
      `<path d="M ${r2(-half - lw * 0.26)} ${r2(-lh * 0.28)} L ${r2(-half + lw * 0.1)} ${r2(lh * 0.24)}" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity="0.34"/>` +
      `<path d="M ${r2(half - lw * 0.26)} ${r2(-lh * 0.28)} L ${r2(half + lw * 0.1)} ${r2(lh * 0.24)}" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity="0.34"/>` +
      `</g>`
    );
  }

  if (eyewear === "round-glasses") {
    const r = clamp(dist * 0.34, 13, 24);
    const gap = Math.max(half - r, 2);
    return (
      `<g data-layer="eyewear" data-eyewear="round-glasses" transform="${transform}">` +
      `<path d="M ${r2(-gap)} -2 Q 0 -6 ${r2(gap)} -2" fill="none" stroke="#161822" stroke-width="3.4" stroke-linecap="round"/>` +
      `<circle cx="${r2(-half)}" cy="0" r="${r2(r)}" fill="#ffffff" fill-opacity="0.16" stroke="#161822" stroke-width="3.6"/>` +
      `<circle cx="${r2(half)}" cy="0" r="${r2(r)}" fill="#ffffff" fill-opacity="0.16" stroke="#161822" stroke-width="3.6"/>` +
      `</g>`
    );
  }

  if (eyewear === "square-glasses") {
    const lw = clamp(dist * 0.66, 22, 40);
    const lh = clamp(dist * 0.48, 16, 29);
    const rx = r2(lh * 0.22);
    const lxL = r2(-half - lw / 2);
    const lxR = r2(half - lw / 2);
    const ly = r2(-lh / 2);
    const gap = Math.max(half - lw / 2, 2);
    return (
      `<g data-layer="eyewear" data-eyewear="square-glasses" transform="${transform}">` +
      `<path d="M ${r2(-gap)} ${r2(-lh * 0.14)} Q 0 ${r2(-lh * 0.28)} ${r2(gap)} ${r2(-lh * 0.14)}" fill="none" stroke="#161822" stroke-width="3.4" stroke-linecap="round"/>` +
      `<rect x="${lxL}" y="${ly}" width="${r2(lw)}" height="${r2(lh)}" rx="${rx}" fill="#ffffff" fill-opacity="0.16" stroke="#161822" stroke-width="3.6"/>` +
      `<rect x="${lxR}" y="${ly}" width="${r2(lw)}" height="${r2(lh)}" rx="${rx}" fill="#ffffff" fill-opacity="0.16" stroke="#161822" stroke-width="3.6"/>` +
      `</g>`
    );
  }

  if (eyewear === "dollar-glasses") {
    const r = clamp(dist * 0.34, 14, 24);
    const gap = Math.max(half - r, 2);
    const dollarAt = (cx: number) =>
      `<g transform="translate(${r2(cx)} 0)">` +
      `<circle cx="0" cy="0" r="${r2(r)}" fill="#12261a" stroke="#e5b840" stroke-width="3.6"/>` +
      `<path d="M 0 ${r2(-r * 0.52)} L 0 ${r2(r * 0.52)} M ${r2(r * 0.26)} ${r2(-r * 0.26)} C ${r2(r * 0.2)} ${r2(-r * 0.44)} ${r2(-r * 0.26)} ${r2(-r * 0.42)} ${r2(-r * 0.24)} ${r2(-r * 0.14)} C ${r2(-r * 0.22)} ${r2(r * 0.08)} ${r2(r * 0.26)} ${r2(r * 0.02)} ${r2(r * 0.24)} ${r2(r * 0.24)} C ${r2(r * 0.22)} ${r2(r * 0.44)} ${r2(-r * 0.22)} ${r2(r * 0.44)} ${r2(-r * 0.28)} ${r2(r * 0.26)}" fill="none" stroke="#34d399" stroke-width="2.6" stroke-linecap="round"/>` +
      `</g>`;
    return (
      `<g data-layer="eyewear" data-eyewear="dollar-glasses" transform="${transform}">` +
      `<path d="M ${r2(-gap)} -2 Q 0 -6 ${r2(gap)} -2" fill="none" stroke="#e5b840" stroke-width="3.4" stroke-linecap="round"/>` +
      dollarAt(-half) +
      dollarAt(half) +
      `</g>`
    );
  }

  // visor
  const w = clamp(dist * 1.48, 56, 98);
  const h = clamp(dist * 0.48, 18, 32);
  const hw = r2(w / 2);
  const hh = r2(h / 2);
  return (
    `<g data-layer="eyewear" data-eyewear="visor" transform="${transform}">` +
    `<rect x="${-hw}" y="${-hh}" width="${r2(w)}" height="${r2(h)}" rx="${r2(h * 0.42)}" fill="#161a2c" stroke="#38bdf8" stroke-width="3"/>` +
    `<path d="M ${r2(-hw * 0.72)} 0 L ${r2(hw * 0.72)} 0" stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round" opacity="0.85"/>` +
    `</g>`
  );
}

function renderTopperSvg(
  topper: TopperId,
  radii: readonly number[],
  bodyColor: string,
): string {
  if (topper === "none") return "";
  const rTop = radiusAtAngle(radii, -Math.PI / 2) * RAYON;
  const ay = -rTop;

  if (topper === "halo") {
    return (
      `<g data-layer="topper" data-topper="halo" transform="translate(0 ${r2(ay)}) scale(1.45)">` +
      `<path d="M -20 -20 A 20 5.4 0 0 1 20 -20" fill="none" stroke="#c98f1c" stroke-width="4" stroke-linecap="round"/>` +
      `<path d="M 20 -20 A 20 5.4 0 0 1 -20 -20" fill="none" stroke="#f4c443" stroke-width="4.4" stroke-linecap="round"/>` +
      `<path d="M -12.4 -16.6 Q 0 -13.6 10 -16" fill="none" stroke="#fff1bf" stroke-width="1.4" stroke-linecap="round" opacity="0.9"/>` +
      `</g>`
    );
  }

  if (topper === "crown") {
    return (
      `<g data-layer="topper" data-topper="crown" transform="translate(0 ${r2(ay + 6)}) scale(1.38)">` +
      `<path d="M -22 -4 L -21 -22 L -10 -11 L 0 -28 L 10 -11 L 21 -22 L 22 -4 Z" fill="#f4c443" stroke="#f4c443" stroke-width="2.4" stroke-linejoin="round"/>` +
      `<path d="M 0 -28 L 10 -11 L 21 -22 L 22 -4 L 4 -4 Z" fill="#dc9e2a" opacity="0.55"/>` +
      `<rect x="-22" y="-7" width="44" height="10" rx="3" fill="#c8891d"/>` +
      `<circle cx="0" cy="-2" r="3" fill="#e0475b"/>` +
      `<circle cx="-12" cy="-2" r="2" fill="#4c7be0"/>` +
      `<circle cx="12" cy="-2" r="2" fill="#4c7be0"/>` +
      `<circle cx="-21" cy="-22" r="2.6" fill="#fff1bf"/>` +
      `<circle cx="0" cy="-28" r="2.9" fill="#fff1bf"/>` +
      `<circle cx="21" cy="-22" r="2.6" fill="#f4c443"/>` +
      `</g>`
    );
  }

  if (topper === "beanie") {
    const dark = luminance(bodyColor) < 0.3;
    const knit = dark ? "#e2a43b" : "#43547f";
    const cuff = dark ? "#cf9230" : "#3a4972";
    const pom = dark ? "#f5c469" : "#566898";
    return (
      `<g data-layer="topper" data-topper="beanie" transform="translate(0 ${r2(ay + 12)})">` +
      `<path d="M -52 6 C -48 -30 -24 -42 0 -42 C 24 -42 48 -30 52 6 Z" fill="${knit}"/>` +
      `<rect x="-56" y="-2" width="112" height="18" rx="9" fill="${cuff}"/>` +
      `<circle cx="0" cy="-46" r="10.5" fill="${pom}"/>` +
      `</g>`
    );
  }

  if (topper === "sprout") {
    return (
      `<g data-layer="topper" data-topper="sprout" transform="translate(0 ${r2(ay + 2)}) scale(1.42)">` +
      `<path d="M 0 3 C 0 -8 -1 -14 0 -22" fill="none" stroke="#2f9e52" stroke-width="3.6" stroke-linecap="round"/>` +
      `<path d="M 0 -17 C -8 -27 -20 -24 -21 -14 C -14 -10 -5 -11 0 -17 Z" fill="#45c46b"/>` +
      `<path d="M 0 -20 C 9 -30 21 -26 21 -16 C 14 -12 5 -14 0 -20 Z" fill="#35b35c"/>` +
      `</g>`
    );
  }

  if (topper === "headphones") {
    const dark = luminance(bodyColor) < 0.3;
    const band = dark ? "#e2e8f0" : "#1f2433";
    const cup = dark ? "#cbd5e1" : "#2d3548";
    const pad = dark ? "#94a3b8" : "#4b5563";
    const rLeft = radiusAtAngle(radii, Math.PI) * RAYON;
    const rRight = radiusAtAngle(radii, 0) * RAYON;
    return (
      `<g data-layer="topper" data-topper="headphones">` +
      `<path d="M ${r2(-rLeft - 2)} -4 C ${r2(-rLeft - 6)} ${r2(ay - 22)} ${r2(rRight + 6)} ${r2(ay - 22)} ${r2(rRight + 2)} -4" fill="none" stroke="${band}" stroke-width="11" stroke-linecap="round"/>` +
      `<rect x="${r2(-rLeft - 16)}" y="-22" width="18" height="44" rx="9" fill="${cup}"/>` +
      `<rect x="${r2(-rLeft - 4)}" y="-18" width="8" height="36" rx="4" fill="${pad}"/>` +
      `<rect x="${r2(rRight - 2)}" y="-22" width="18" height="44" rx="9" fill="${cup}"/>` +
      `<rect x="${r2(rRight - 4)}" y="-18" width="8" height="36" rx="4" fill="${pad}"/>` +
      `</g>`
    );
  }

  if (topper === "tuft") {
    const dark = luminance(bodyColor) < 0.3;
    const fill = dark
      ? mixHex(bodyColor, "#ffffff", 0.16)
      : mixHex(bodyColor, "#181a24", 0.12);
    return (
      `<g data-layer="topper" data-topper="tuft" transform="translate(0 ${r2(ay + 4)}) scale(1.42)">` +
      `<path d="M -10 2 C -14 -12 -6 -24 5 -26 C 2 -18 6 -13 13 -16 C 12 -6 6 1 -10 2 Z" fill="${fill}"/>` +
      `</g>`
    );
  }

  // antenna
  const dark = luminance(bodyColor) < 0.3;
  const stem = dark ? "#cbd5e1" : "#334155";
  const bulb = dark ? "#38bdf8" : "#f97316";
  return (
    `<g data-layer="topper" data-topper="antenna" transform="translate(0 ${r2(ay + 2)}) scale(1.42)">` +
    `<path d="M 0 2 C 0 -8 2 -14 0 -22" fill="none" stroke="${stem}" stroke-width="3.6" stroke-linecap="round"/>` +
    `<circle cx="0" cy="-25" r="6" fill="${bulb}"/>` +
    `<circle cx="-1.8" cy="-26.8" r="1.8" fill="#ffffff" opacity="0.8"/>` +
    `</g>`
  );
}

/**
 * Generate a flat bloub SVG matching `packages/avatars`'s seeded appearance,
 * honoring any persisted `BotAvatarDesign` (`shape`, `color`, `eyewear`, `topper`, `finish`).
 */
export function renderFlatBloubSvg(
  seed: string,
  size = AVATAR_PNG_SIZE,
  design?: BotAvatarDesign | null,
): string {
  const normalized = seed || "botos";
  const h1 = hashSeed(normalized);
  const h2 = hashSeed(`${normalized}:face`);

  const shape: ShapeId =
    design?.shape ?? SEED_SHAPES[h1 % SEED_SHAPES.length] ?? "circle";
  const color =
    (design?.color ? COLOR_HEX_BY_ID[design.color] : undefined) ??
    SEED_COLORS[(h1 >>> 8) % SEED_COLORS.length] ??
    "#B4C8FF";
  const eyewear: EyewearId = design?.eyewear ?? "none";
  const topper: TopperId = design?.topper ?? "none";
  const expressionId =
    EXPRESSION_POOL[(h2 >>> 12) % EXPRESSION_POOL.length] ?? "neutre";
  const expression = EXPRESSIONS[expressionId];
  const ink = contrastInkForColor(color);
  const isDarkEye = ink === DARK_INK;

  const radii = SHAPE_PROFILES[shape] ?? SHAPE_PROFILES.circle;
  const bodyPoints: Point[] = radii.map((rad, i) => ({
    x: rad * (COS[i] ?? 0) * RAYON,
    y: rad * (SIN[i] ?? 0) * RAYON,
  }));
  const bodyPath = closedPath(bodyPoints);
  const eyes = projectEyes(
    expression.gaze,
    expression.split,
    expression.eyes,
    radii,
  );

  // Standardized Supabots pill eyes with clean upper-left `#FFFFFF` twinkle catchlight
  const faceSvg = eyes
    .map((eye) => {
      const catchR = clamp(Math.min(eye.w, eye.h) * 0.21, 2.0, 5.2);
      const glint = isDarkEye
        ? `<circle cx="${r2(-eye.w * 0.15)}" cy="${r2(-eye.h * 0.19)}" r="${r2(catchR)}" fill="#FFFFFF"/>`
        : "";
      return (
        `<g transform="${eye.matrix}">` +
        `<path d="${capsulePath(eye.w, eye.h)}" fill="${ink}"/>` +
        glint +
        `</g>`
      );
    })
    .join("");

  const eyewearSvg = renderEyewearSvg(eyewear, eyes);
  const topperSvg = renderTopperSvg(topper, radii, color);

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${-DEMI_VIEWBOX} ${-DEMI_VIEWBOX} ${DEMI_VIEWBOX * 2} ${DEMI_VIEWBOX * 2}">` +
    `<path d="${bodyPath}" fill="${color}"/>` +
    faceSvg +
    eyewearSvg +
    topperSvg +
    `</svg>`
  );
}

const pngCache = new Map<string, Buffer>();

export function clearBotAvatarCache(): void {
  pngCache.clear();
}

export function avatarConfigHash(
  seed: string,
  design?: BotAvatarDesign | null,
): string {
  // `finish` is intentionally excluded because the server PNG renderer always renders flat.
  const designPart = design
    ? `${design.shape}|${design.color}|${design.eyewear}|${design.topper}`
    : "seed-default";
  return createHash("sha256")
    .update(`bloub-flat-v4\0${seed}\0${designPart}`)
    .digest("hex")
    .slice(0, 16);
}

/** Render and LRU-cache a 192x192 PNG buffer for a Bot's bloub avatar. */
export function renderBotAvatarPng(
  botId: string,
  seed: string,
  design?: BotAvatarDesign | null,
): Buffer {
  const key = `${botId}\0${avatarConfigHash(seed, design)}`;
  const cached = pngCache.get(key);
  if (cached) {
    pngCache.delete(key);
    pngCache.set(key, cached);
    return cached;
  }
  const svg = renderFlatBloubSvg(seed, AVATAR_PNG_SIZE, design);
  const rendered = new Resvg(svg, {
    fitTo: { mode: "width", value: AVATAR_PNG_SIZE },
  })
    .render()
    .asPng();
  const buffer = Buffer.from(rendered);
  pngCache.set(key, buffer);
  if (pngCache.size > MAX_CACHE_ENTRIES) {
    const oldest = pngCache.keys().next().value;
    if (oldest !== undefined) pngCache.delete(oldest);
  }
  return buffer;
}

export function signBotAvatarSignature(botId: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`bot-avatar\0${botId}`)
    .digest("hex");
}

export function verifyBotAvatarSignature(
  botId: string,
  sig: string | undefined,
  secret: string,
): boolean {
  if (!sig || !/^[0-9a-f]{64}$/i.test(sig) || !secret) return false;
  const given = Buffer.from(sig, "hex");
  const expected = Buffer.from(signBotAvatarSignature(botId, secret), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function signBotAvatarUrl(
  botId: string,
  secret: string,
  versionHash?: string,
): string {
  const sig = signBotAvatarSignature(botId, secret);
  const version = versionHash ? `&v=${encodeURIComponent(versionHash)}` : "";
  return `/api/bots/${encodeURIComponent(botId)}/avatar.png?sig=${sig}${version}`;
}

function matchesIfNoneMatch(
  headerValue: string | undefined,
  etag: string,
): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === "*") return true;
  const normalize = (tag: string) => tag.trim().replace(/^W\//i, "");
  const target = normalize(etag);
  return trimmed.split(",").some((part) => normalize(part) === target);
}

export function createBotAvatarResolver(
  database: Database,
): (botId: string) => Promise<ResolvedBotAvatar | null> {
  return async (botId: string) => {
    const [row] = await database
      .select({
        avatarSeed: agentProfiles.avatarSeed,
        avatarDesign: agentProfiles.avatarDesign,
      })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, botId))
      .limit(1);
    if (!row) return null;
    return {
      avatarSeed: row.avatarSeed,
      avatarDesign: parseStoredBotAvatarDesign(row.avatarDesign),
    };
  };
}

export function createBotAvatarSeedResolver(
  database: Database,
): (botId: string) => Promise<string | null> {
  const resolveAvatar = createBotAvatarResolver(database);
  return async (botId: string) => {
    const resolved = await resolveAvatar(botId);
    return resolved ? resolved.avatarSeed : null;
  };
}

export function createBotAvatarRoutes(deps: {
  secret: string;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  resolveAvatar?: (botId: string) => Promise<ResolvedBotAvatar | null>;
  resolveAvatarSeed?: (botId: string) => Promise<string | null>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/:botId/avatar.png", async (context) => {
    const botId = context.req.param("botId") ?? "";
    if (!botId.trim() || botId.length > 256) {
      return context.json({ error: "A valid Bot id is required." }, 400);
    }

    const signedOk = verifyBotAvatarSignature(
      botId,
      context.req.query("sig"),
      deps.secret,
    );

    if (!signedOk) {
      let authenticated = false;
      const denied = await deps.requireUser(context, async () => {
        authenticated = true;
      });
      if (!authenticated) {
        return (
          denied ?? context.json({ error: "Authentication required." }, 401)
        );
      }
    }

    const resolved: ResolvedBotAvatar | null = deps.resolveAvatar
      ? await deps.resolveAvatar(botId)
      : deps.resolveAvatarSeed
        ? await deps
            .resolveAvatarSeed(botId)
            .then((seed) =>
              seed === null ? null : { avatarSeed: seed, avatarDesign: null },
            )
        : null;
    if (resolved === null) {
      return context.json({ error: "Couldn't find that Bot." }, 404);
    }

    const etag = `"${avatarConfigHash(resolved.avatarSeed, resolved.avatarDesign)}"`;
    const cacheControl = signedOk ? "public, no-cache" : "private, no-cache";
    if (matchesIfNoneMatch(context.req.header("if-none-match"), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          "Cache-Control": cacheControl,
          ETag: etag,
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const png = renderBotAvatarPng(
      botId,
      resolved.avatarSeed,
      resolved.avatarDesign,
    );
    return new Response(new Uint8Array(png), {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": cacheControl,
        ETag: etag,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  return routes;
}
