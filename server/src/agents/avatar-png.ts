/**
 * Server-side Bot bloub avatar PNG renderer & HMAC-signed URL endpoint.
 *
 * OS notification centers require PNG URLs (never SVG or `data:` URLs) and often fetch icons
 * without browser cookies. This module renders the exact flat bloub silhouette, palette, face
 * style, and contrast ink used by `packages/avatars` (pure TS, zero React dependency so
 * `server/Dockerfile` needs no extra workspace copy), rasterizes to a crisp 192x192 PNG via
 * `@resvg/resvg-js`, caches results in an in-memory LRU cache, and gates access behind either
 * a valid HMAC-SHA256 `?sig=<hex>` or an authenticated session.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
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
const EYE_SPLIT = 15.46;
const EYE_W = 0.186;
const EYE_H = 0.412;
const DARK_INK = "#141418";
const LIGHT_INK = "#fafafa";

type Point = { x: number; y: number };
type Vec3 = [number, number, number];
type HeadGaze = { yaw: number; pitch: number; roll: number };
type EyeCfg = { w: number; h: number; tilt: number; open: number };
type FaceStyleId = "oval" | "kaomoji" | "terminal" | "glossy";
type ExpressionId = "neutre" | "attentif" | "curieux";
type ShapeId = "squircle" | "dome" | "hexagon" | "diamond" | "cloud" | "circle";

const REST_GAZE: HeadGaze = { yaw: 28.49, pitch: 28.62, roll: -13 };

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

function regularPolygonProfile(
  sides: number,
  radius: number,
  rc: number,
): number[] {
  const verts = Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * TAU;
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
  hexagon: normalizeRadii(regularPolygonProfile(6, 1.02, 0.28), 1.02),
  diamond: normalizeRadii(regularPolygonProfile(4, 1.02, 0.3), 1.02),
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
  "#FAF6EA", // cream
  "#A8F0D1", // mint
  "#FFC9A3", // apricot
  "#D7C2FF", // lilac
  "#B4C8FF", // sky
  "#FFE89E", // butter
  "#FFAD99", // coral
];

const FACE_STYLES: readonly FaceStyleId[] = [
  "oval",
  "kaomoji",
  "terminal",
  "glossy",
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
    gaze: { yaw: 4, pitch: 5, roll: -4 },
    split: 16,
    eyes: [
      { w: 0.21, h: 0.44, tilt: 0, open: 1 },
      { w: 0.21, h: 0.44, tilt: 0, open: 1 },
    ],
  },
  curieux: {
    gaze: { yaw: 16, pitch: -9, roll: -15 },
    split: 16.5,
    eyes: [
      { w: 0.24, h: 0.46, tilt: -8, open: 1 },
      { w: 0.2, h: 0.38, tilt: -8, open: 1 },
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

function contrastInkForColor(hex: string): string {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length !== 6) return LIGHT_INK;
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return LIGHT_INK;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? DARK_INK : LIGHT_INK;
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

function spin(u: Vec3, v: Vec3, angle: number): [Vec3, Vec3] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [
    [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s],
    [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s],
  ];
}

function projectEyes(
  gaze: HeadGaze,
  split: number,
  configs: [EyeCfg, EyeCfg],
): Array<{
  x: number;
  y: number;
  w: number;
  h: number;
  matrix: string;
}> {
  let f: Vec3 = [0, 0, 1];
  let right: Vec3 = [1, 0, 0];
  let down: Vec3 = [0, 1, 0];

  [f, right] = spin(f, right, deg(gaze.yaw));
  [down, f] = spin(down, f, deg(gaze.pitch));
  [right, down] = spin(right, down, deg(gaze.roll));

  return ([-1, 1] as const).map((side, idx) => {
    const [ef, er] = spin(f, right, deg(split * side));
    const cfg = configs[idx] ?? configs[0];
    const w = cfg.w * RAYON;
    const h = cfg.h * RAYON;
    const x = ef[0] * RAYON;
    const y = ef[1] * RAYON;
    const tRad = deg(cfg.tilt);
    const tc = Math.cos(tRad);
    const ts = Math.sin(tRad);
    const a = er[0] * tc + down[0] * ts;
    const b = er[1] * tc + down[1] * ts;
    const c = down[0] * tc - er[0] * ts;
    const d = down[1] * tc - er[1] * ts;
    return {
      x,
      y,
      w,
      h,
      matrix: `matrix(${r2(a)} ${r2(b)} ${r2(c)} ${r2(d)} ${r2(x)} ${r2(y)})`,
    };
  });
}

/** Generate a deterministic flat bloub SVG matching `packages/avatars`'s seeded appearance. */
export function renderFlatBloubSvg(
  seed: string,
  size = AVATAR_PNG_SIZE,
): string {
  const normalized = seed || "botos";
  const h1 = hashSeed(normalized);
  const h2 = hashSeed(`${normalized}:face`);

  const shape = SEED_SHAPES[h1 % SEED_SHAPES.length] ?? "circle";
  const color = SEED_COLORS[(h1 >>> 8) % SEED_COLORS.length] ?? "#B4C8FF";
  const faceStyle = FACE_STYLES[h2 % FACE_STYLES.length] ?? "oval";
  const expressionId =
    EXPRESSION_POOL[(h2 >>> 12) % EXPRESSION_POOL.length] ?? "neutre";
  const expression = EXPRESSIONS[expressionId];
  const ink = contrastInkForColor(color);

  const radii = SHAPE_PROFILES[shape];
  const bodyPoints: Point[] = radii.map((rad, i) => ({
    x: rad * (COS[i] ?? 0) * RAYON,
    y: rad * (SIN[i] ?? 0) * RAYON,
  }));
  const bodyPath = closedPath(bodyPoints);
  const eyes = projectEyes(expression.gaze, expression.split, expression.eyes);

  let faceSvg: string;
  if (faceStyle === "glossy") {
    faceSvg = eyes
      .map((eye) => {
        const wideW = eye.w * 1.16;
        const catchR = clamp(Math.min(wideW, eye.h) * 0.23, 2.0, 7.0);
        return (
          `<g transform="${eye.matrix}">` +
          `<path d="${capsulePath(wideW, eye.h)}" fill="${ink}"/>` +
          `<circle cx="${r2(wideW * 0.17)}" cy="${r2(-eye.h * 0.21)}" r="${r2(catchR)}" fill="#ffffff"/>` +
          `<circle cx="${r2(-wideW * 0.15)}" cy="${r2(eye.h * 0.18)}" r="${r2(catchR * 0.44)}" fill="#ffffff" opacity="0.62"/>` +
          `</g>`
        );
      })
      .join("");
  } else if (faceStyle === "kaomoji" || faceStyle === "terminal") {
    const strokeW = clamp(RAYON * 0.056, 4.2, 7.2);
    const eyeNodes = eyes
      .map((eye) => {
        const rx = clamp(eye.w * 0.62, RAYON * 0.1, RAYON * 0.22);
        const ry = clamp(eye.h * 0.26, RAYON * 0.04, RAYON * 0.12);
        const d = `M ${r2(-rx)} ${r2(ry * 0.55)} Q 0 ${r2(-ry * 1.15)} ${r2(rx)} ${r2(ry * 0.55)}`;
        return `<path d="${d}" transform="${eye.matrix}" fill="none" stroke="${ink}" stroke-width="${r2(strokeW)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      })
      .join("");

    const [e0, e1] = eyes;
    let mark = "";
    if (e0 && e1) {
      const left = e0.x <= e1.x ? e0 : e1;
      const right = e0.x <= e1.x ? e1 : e0;
      const dx = right.x - left.x;
      const dy = right.y - left.y;
      const span = Math.max(Math.hypot(dx, dy), 18);
      const rad =
        Math.hypot(dx, dy) > 1 ? Math.atan2(dy, dx) : deg(expression.gaze.roll);
      const angleDeg = (rad * 180) / Math.PI;
      const downX = -Math.sin(rad);
      const downY = Math.cos(rad);
      const drop = clamp(
        span * (faceStyle === "kaomoji" ? 0.34 : 0.36),
        12,
        23,
      );
      const cx = (left.x + right.x) / 2 + downX * drop;
      const cy = (left.y + right.y) / 2 + downY * drop;
      if (faceStyle === "kaomoji") {
        const mw = clamp(span * 0.22, 7.5, 15);
        const mh = mw * 0.56;
        const mStroke = clamp(mw * 0.34, 3.2, 5.2);
        const d = `M ${r2(-mw)} ${r2(-mh * 0.25)} Q ${r2(-mw * 0.5)} ${r2(mh)} 0 ${r2(-mh * 0.1)} Q ${r2(mw * 0.5)} ${r2(mh)} ${r2(mw)} ${r2(-mh * 0.25)}`;
        mark = `<path d="${d}" transform="translate(${r2(cx)} ${r2(cy)}) rotate(${r2(angleDeg)})" fill="none" stroke="${ink}" stroke-width="${r2(mStroke)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      } else {
        const u = clamp(span * 0.18, 6.2, 12.5);
        const pStroke = clamp(u * 0.38, 3.0, 4.8);
        const d = `M ${r2(-u * 1.05)} ${r2(-u * 0.48)} L ${r2(-u * 0.22)} 0 L ${r2(-u * 1.05)} ${r2(u * 0.48)} M ${r2(u * 0.12)} ${r2(u * 0.48)} L ${r2(u * 1.1)} ${r2(u * 0.48)}`;
        mark = `<path d="${d}" transform="translate(${r2(cx)} ${r2(cy)}) rotate(${r2(angleDeg)})" fill="none" stroke="${ink}" stroke-width="${r2(pStroke)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    }
    faceSvg = eyeNodes + mark;
  } else {
    faceSvg = eyes
      .map(
        (eye) =>
          `<path d="${capsulePath(eye.w, eye.h)}" transform="${eye.matrix}" fill="${ink}"/>`,
      )
      .join("");
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${-DEMI_VIEWBOX} ${-DEMI_VIEWBOX} ${DEMI_VIEWBOX * 2} ${DEMI_VIEWBOX * 2}">` +
    `<path d="${bodyPath}" fill="${color}"/>` +
    faceSvg +
    `</svg>`
  );
}

const pngCache = new Map<string, Buffer>();

export function clearBotAvatarCache(): void {
  pngCache.clear();
}

function avatarConfigHash(seed: string): string {
  return createHash("sha256")
    .update(`bloub-flat-v1\0${seed}`)
    .digest("hex")
    .slice(0, 16);
}

/** Render and LRU-cache a 192x192 PNG buffer for a Bot's flat bloub avatar. */
export function renderBotAvatarPng(botId: string, seed: string): Buffer {
  const key = `${botId}\0${avatarConfigHash(seed)}`;
  const cached = pngCache.get(key);
  if (cached) {
    pngCache.delete(key);
    pngCache.set(key, cached);
    return cached;
  }
  const svg = renderFlatBloubSvg(seed, AVATAR_PNG_SIZE);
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

export function signBotAvatarUrl(botId: string, secret: string): string {
  const sig = signBotAvatarSignature(botId, secret);
  return `/api/bots/${encodeURIComponent(botId)}/avatar.png?sig=${sig}`;
}

export function createBotAvatarSeedResolver(
  database: Database,
): (botId: string) => Promise<string | null> {
  return async (botId: string) => {
    const [row] = await database
      .select({ avatarSeed: agentProfiles.avatarSeed })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, botId))
      .limit(1);
    return row ? row.avatarSeed : null;
  };
}

export function createBotAvatarRoutes(deps: {
  secret: string;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  resolveAvatarSeed: (botId: string) => Promise<string | null>;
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

    const seed = await deps.resolveAvatarSeed(botId);
    if (seed === null) {
      return context.json({ error: "Couldn't find that Bot." }, 404);
    }

    const png = renderBotAvatarPng(botId, seed);
    return new Response(new Uint8Array(png), {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": signedOk
          ? "public, max-age=3600"
          : "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  return routes;
}
