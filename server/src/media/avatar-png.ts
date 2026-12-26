import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import * as Av from "@openbot/shared/avatars";
import { Resvg } from "@resvg/resvg-js";
import { eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { agentProfiles } from "../db/schema";

export const AVATAR_PNG_SIZE = 192;
const [MAX_CACHE, SAMPLES, R, HALF_VB, TAU] = [200, 64, 100, 158, Math.PI * 2];
const [DARK_INK, LIGHT_INK] = ["#14151D", "#fafafa"];
type Pt = [number, number];
type Vec3 = [number, number, number];
type ShapeId = Av.BotAvatarDesign["shape"];
type ColorId = Av.BotAvatarDesign["color"];
type Eye = { x: number; y: number; w: number; h: number; m: string };
export type ResolvedBotAvatar = {
  avatarSeed: string;
  avatarDesign: Av.BotAvatarDesign | null;
};

const ANGLES = Array.from({ length: SAMPLES }, (_, i) => (i / SAMPLES) * TAU);
const COS = ANGLES.map(Math.cos);
const SIN = ANGLES.map(Math.sin);
const r2 = (n: number) => Math.round(n * 100) / 100;
const cl = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const deg = (d: number) => (d * Math.PI) / 180;
const norm = (rs: number[], max = 1.02) => {
  const pk = Math.max(...rs);
  return pk > 0 ? rs.map((v) => (v * max) / pk) : rs;
};

const polyProf = (poly: Pt[]) =>
  ANGLES.map((_, k) => {
    const [dx, dy] = [COS[k] ?? 0, SIN[k] ?? 0];
    let best = 0;
    for (let i = 0; i < poly.length; i++) {
      const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
      if (!a || !b) continue;
      const [ex, ey] = [b[0] - a[0], b[1] - a[1]];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = (a[0] * ey - a[1] * ex) / den;
      const u = (a[0] * dy - a[1] * dx) / den;
      if (t > best && u >= 0 && u <= 1) best = t;
    }
    return best;
  });

const hull = ([x1, y1, r1]: Vec3, [x2, y2, r2v]: Vec3): Pt[] => {
  const b = Math.atan2(y2 - y1, x2 - x1);
  const s = Math.acos(
    cl((r1 - r2v) / (Math.hypot(x2 - x1, y2 - y1) || 1e-6), -1, 1),
  );
  const arc = (cx: number, cy: number, rd: number, a0: number, sp: number) =>
    Array.from(
      { length: 49 },
      (_, i): Pt => [
        cx + Math.cos(a0 + (sp * i) / 48) * rd,
        cy + Math.sin(a0 + (sp * i) / 48) * rd,
      ],
    );
  return [
    ...arc(x1, y1, r1, b + s, TAU - 2 * s),
    ...arc(x2, y2, r2v, b - s, 2 * s),
  ];
};

const regPoly = (n: number, rc: number, rot = 0) => {
  const vs: Pt[] = Array.from({ length: n }, (_, i) => [
    Math.cos(deg(rot) + (i / n) * TAU) * (1.02 - rc),
    Math.sin(deg(rot) + (i / n) * TAU) * (1.02 - rc),
  ]);
  const nrm = (a: Pt, b: Pt) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const [p, c, nx] = [vs[(i - 1 + n) % n], vs[i], vs[(i + 1) % n]];
    if (!p || !c || !nx) continue;
    const a0 = nrm(p, c);
    let d = nrm(c, nx) - a0;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    for (let k = 0; k <= 10; k++) {
      const ang = a0 + (d * k) / 10;
      out.push([c[0] + Math.cos(ang) * rc, c[1] + Math.sin(ang) * rc]);
    }
  }
  return polyProf(out);
};

const lobes = (n: number, dist: number, rad: number, off: number) => {
  const cs = [
    { x: 0, y: 0, r: 0.72 },
    ...Array.from({ length: n }, (_, i) => {
      const ang = (i / n) * TAU + off;
      return { x: Math.cos(ang) * dist, y: Math.sin(ang) * dist, r: rad };
    }),
  ];
  return ANGLES.map((_, i) => {
    let best = 0;
    for (const c of cs) {
      const b = (COS[i] ?? 0) * c.x + (SIN[i] ?? 0) * c.y;
      const d = b * b - (c.x * c.x + c.y * c.y - c.r * c.r);
      if (d >= 0) best = Math.max(best, b + Math.sqrt(d));
    }
    return best;
  });
};

const rayCap = ([dx, dy]: Pt, [ux, uy]: Pt, hl: number, r: number) => {
  const [a, b] = [dx * ux + dy * uy, -dx * uy + dy * ux];
  const ab = Math.abs(b);
  const w = ab > 1e-6 && Math.abs((r / ab) * a) <= hl ? r / ab : 0;
  const d = r * r - (hl * b) ** 2;
  return d >= 0 ? Math.max(w, Math.abs(hl * a) + Math.sqrt(d)) : w;
};

const rayRect = ([dx, dy]: Pt, [hx, hy]: Pt, cr: number) => {
  const [ax, ay, ix, iy] = [Math.abs(dx), Math.abs(dy), hx - cr, hy - cr];
  let best = ax > 1e-6 && (hx / ax) * ay <= iy ? hx / ax : 0;
  if (ay > 1e-6 && (hy / ay) * ax <= ix) best = Math.max(best, hy / ay);
  const p = ax * ix + ay * iy;
  const d = p * p - (ix * ix + iy * iy - cr * cr);
  return d >= 0 ? Math.max(best, p + Math.sqrt(d)) : best;
};

const S2 = Math.SQRT1_2;
const domeR = (a: number) => {
  const u = 0.5 + 0.5 * Math.sin(a);
  const s = u * u * (3 - 2 * u);
  const n = 2.1 + s * 2.9;
  const cx = Math.abs(Math.cos(a) / 0.98) ** n;
  const sy = Math.abs(Math.sin(a) / (1.02 - s * 0.16)) ** n;
  return (cx + sy) ** (-1 / n);
};
const PROFILES: Record<ShapeId, number[]> = {
  squircle: norm(
    ANGLES.map(
      (_, i) =>
        (Math.abs(COS[i] ?? 0) ** 4 + Math.abs(SIN[i] ?? 0) ** 4) ** -0.25,
    ),
  ),
  dome: norm(ANGLES.map(domeR)),
  hexagon: norm(regPoly(6, 0.28)),
  diamond: norm(regPoly(4, 0.3)),
  cloud: norm(lobes(6, 0.48, 0.52, -Math.PI / 2)),
  circle: new Array<number>(SAMPLES).fill(1),
  galet: norm(
    ANGLES.map(
      (a) => 1 + 0.075 * Math.cos(2 * a + 0.5) + 0.035 * Math.cos(3 * a + 2.1),
    ),
  ),
  triangle: norm(regPoly(3, 0.3, -90)),
  goutte: norm(polyProf(hull([0, 0.28, 0.66], [0, -0.96, 0.05]))),
  capsule: norm(polyProf(hull([-0.42, 0, 0.62], [0.42, 0, 0.62]))),
  star: norm(ANGLES.map((a) => 0.8 + 0.3 * ((1 + Math.cos(4 * a)) / 2) ** 1.6)),
  clover: norm(lobes(4, 0.42, 0.56, Math.PI / 4)),
  "x-mark": norm(
    ANGLES.map((_, i) => {
      const p: Pt = [COS[i] ?? 0, SIN[i] ?? 0];
      return Math.max(
        rayCap(p, [S2, S2], 0.66, 0.36),
        rayCap(p, [S2, -S2], 0.66, 0.36),
      );
    }),
  ),
  candle: norm(
    ANGLES.map((_, i) => {
      const p: Pt = [COS[i] ?? 0, SIN[i] ?? 0];
      return Math.max(
        rayRect(p, [0.56, 0.58], 0.14),
        rayCap(p, [0, 1], 0.9, 0.12),
      );
    }),
  ),
};

const HEX: Record<ColorId, string> = Object.fromEntries(
  "cream:#FAF6EA mint:#A8F0D1 apricot:#FFC9A3 lilac:#D7C2FF sky:#B4C8FF butter:#FFE89E coral:#FFAD99 ink:#181A24 bull:#22C55E bear:#EF4444 cobalt:#3B82F6 amber:#F59E0B magenta:#EC4899 violet:#8B5CF6 teal:#14B8A6 slate:#475569"
    .split(" ")
    .map((p) => p.split(":") as [ColorId, string]),
) as Record<ColorId, string>;

const EXPRS = [
  [4, 4, -1.5, 0.195, 0.385],
  [4, 4, -1.5, 0.195, 0.385],
  [2, 4, -1, 0.2, 0.39],
  [7, 2, -3, 0.2, 0.39],
] as const;
const rgb = (h: string): Vec3 => {
  const v = Number.parseInt(h.replace(/^#/, ""), 16);
  return Number.isNaN(v)
    ? [24, 26, 36]
    : [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
const lum = (h: string) => {
  const [r, g, b] = rgb(h);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};
const mix = (f: string, t: string, k: number) => {
  const [a, b] = [rgb(f), rgb(t)];
  const p = (n: number) =>
    cl(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${p(a[0] + (b[0] - a[0]) * k)}${p(a[1] + (b[1] - a[1]) * k)}${p(a[2] + (b[2] - a[2]) * k)}`;
};
const rAt = (rs: readonly number[], a: number) => {
  const t = ((((a / TAU) % 1) + 1) % 1) * rs.length;
  const i = Math.floor(t);
  const v = rs[i % rs.length] ?? 1;
  return v + ((rs[(i + 1) % rs.length] ?? 1) - v) * (t - i);
};
const spin = (u: Vec3, v: Vec3, a: number): [Vec3, Vec3] => {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [
    [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s],
    [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s],
  ];
};
const closedPath = (pts: Pt[]) => {
  const f = pts[0];
  if (pts.length < 3 || !f) return "";
  let d = `M${r2(f[0])} ${r2(f[1])}`;
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[(i - 1 + pts.length) % pts.length];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    const p3 = pts[(i + 2) % pts.length];
    if (p0 && p1 && p2 && p3)
      d += `C${r2(p1[0] + (p2[0] - p0[0]) / 6)} ${r2(p1[1] + (p2[1] - p0[1]) / 6)} ${r2(p2[0] - (p3[0] - p1[0]) / 6)} ${r2(p2[1] - (p3[1] - p1[1]) / 6)} ${r2(p2[0])} ${r2(p2[1])}`;
  }
  return `${d}Z`;
};
const capPath = (w: number, h: number) => {
  const [hw, hh] = [Math.max(w, 0.01) / 2, Math.max(h, 0.01) / 2];
  const r = Math.min(hw, hh);
  return `M${r2(-hw)} ${r2(-hh + r)}A${r2(r)} ${r2(r)} 0 0 1 ${r2(-hw + r)} ${r2(-hh)}L${r2(hw - r)} ${r2(-hh)}A${r2(r)} ${r2(r)} 0 0 1 ${r2(hw)} ${r2(-hh + r)}L${r2(hw)} ${r2(hh - r)}A${r2(r)} ${r2(r)} 0 0 1 ${r2(hw - r)} ${r2(hh)}L${r2(-hw + r)} ${r2(hh)}A${r2(r)} ${r2(r)} 0 0 1 ${r2(-hw)} ${r2(hh - r)}Z`;
};

function projectEyes(ex: (typeof EXPRS)[number], rs: readonly number[]): Eye[] {
  let f: Vec3 = [0, 0, 1];
  let rt: Vec3 = [1, 0, 0];
  let dn: Vec3 = [0, 1, 0];
  [f, rt] = spin(f, rt, deg(ex[0]));
  [dn, f] = spin(dn, f, deg(ex[1]));
  [rt, dn] = spin(rt, dn, deg(ex[2]));
  const mr = Math.min(...rs);
  const ps = mr > 0 ? cl(mr / 0.84, 0.15, 1) : 0;
  const ss = mr > 0 ? cl(mr / 0.78, 0.15, 1) : 0;
  const roll = deg(cl(ex[2], -8, 8));
  const [cr, sr, sy] = [
    Math.cos(roll),
    Math.sin(roll),
    cl(Math.hypot(dn[0], dn[1]), 0.88, 1),
  ];
  return ([-1, 1] as const).map((side) => {
    const [ef, er] = spin(f, rt, deg(15.2 * side));
    const sx = cl(Math.hypot(er[0], er[1]), 0.84, 1);
    const [x, y] = [ef[0] * R * ps, ef[1] * R * ps];
    const m = `matrix(${r2(cr * sx)} ${r2(sr * sx)} ${r2(-sr * sy)} ${r2(cr * sy)} ${r2(x)} ${r2(y)})`;
    return { x, y, w: ex[3] * R * ss, h: ex[4] * R * ss, m };
  });
}

function eyewearSvg(
  ew: Av.BotAvatarDesign["eyewear"],
  eyes: readonly Eye[],
): string {
  const [e0, e1] = eyes;
  if (ew === "none" || !e0 || !e1) return "";
  const [L, R0] = e0.x <= e1.x ? [e0, e1] : [e1, e0];
  const d = Math.hypot(R0.x - L.x, R0.y - L.y);
  if (d < 4) return "";
  const h = d / 2;
  const tr = `translate(${r2((L.x + R0.x) / 2)} ${r2((L.y + R0.y) / 2)}) rotate(${r2((Math.atan2(R0.y - L.y, R0.x - L.x) * 180) / Math.PI)})`;
  if (ew === "shades" || ew === "square-glasses") {
    const dk = ew === "shades";
    const [lw, lh] = [
      cl(d * (dk ? 0.68 : 0.66), 22, dk ? 42 : 40),
      cl(d * (dk ? 0.44 : 0.48), dk ? 15 : 16, dk ? 27 : 29),
    ];
    const g = dk ? h - lw / 2 + 2 : Math.max(h - lw / 2, 2);
    const fill = dk
      ? 'fill="#171a26" stroke="#161822" stroke-width="3.2"'
      : 'fill="#ffffff" fill-opacity="0.16" stroke="#161822" stroke-width="3.6"';
    const sh = dk
      ? `<path d="M ${r2(-h - lw * 0.26)} ${r2(-lh * 0.28)} L ${r2(-h + lw * 0.1)} ${r2(lh * 0.24)}" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity="0.34"/><path d="M ${r2(h - lw * 0.26)} ${r2(-lh * 0.28)} L ${r2(h + lw * 0.1)} ${r2(lh * 0.24)}" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity="0.34"/>`
      : "";
    return `<g data-layer="eyewear" data-eyewear="${ew}" transform="${tr}"><path d="M ${r2(-g)} ${r2(-lh * 0.15)} Q 0 ${r2(-lh * 0.3)} ${r2(g)} ${r2(-lh * 0.15)}" fill="none" stroke="#161822" stroke-width="${dk ? 4 : 3.4}" stroke-linecap="round"/><rect x="${r2(-h - lw / 2)}" y="${r2(-lh / 2)}" width="${r2(lw)}" height="${r2(lh)}" rx="${r2(lh * (dk ? 0.34 : 0.22))}" ${fill}/><rect x="${r2(h - lw / 2)}" y="${r2(-lh / 2)}" width="${r2(lw)}" height="${r2(lh)}" rx="${r2(lh * (dk ? 0.34 : 0.22))}" ${fill}/>${sh}</g>`;
  }
  if (ew === "round-glasses" || ew === "dollar-glasses") {
    const rad = cl(d * 0.34, ew === "dollar-glasses" ? 14 : 13, 24);
    const g = Math.max(h - rad, 2);
    const lens = (cx: number) =>
      ew === "round-glasses"
        ? `<circle cx="${r2(cx)}" cy="0" r="${r2(rad)}" fill="#ffffff" fill-opacity="0.16" stroke="#161822" stroke-width="3.6"/>`
        : `<g transform="translate(${r2(cx)} 0)"><circle cx="0" cy="0" r="${r2(rad)}" fill="#12261a" stroke="#e5b840" stroke-width="3.6"/><path d="M 0 ${r2(-rad * 0.52)} L 0 ${r2(rad * 0.52)} M ${r2(rad * 0.26)} ${r2(-rad * 0.26)} C ${r2(rad * 0.2)} ${r2(-rad * 0.44)} ${r2(-rad * 0.26)} ${r2(-rad * 0.42)} ${r2(-rad * 0.24)} ${r2(-rad * 0.14)} C ${r2(-rad * 0.22)} ${r2(rad * 0.08)} ${r2(rad * 0.26)} ${r2(rad * 0.02)} ${r2(rad * 0.24)} ${r2(rad * 0.24)} C ${r2(rad * 0.22)} ${r2(rad * 0.44)} ${r2(-rad * 0.22)} ${r2(rad * 0.44)} ${r2(-rad * 0.28)} ${r2(rad * 0.26)}" fill="none" stroke="#34d399" stroke-width="2.6" stroke-linecap="round"/></g>`;
    return `<g data-layer="eyewear" data-eyewear="${ew}" transform="${tr}"><path d="M ${r2(-g)} -2 Q 0 -6 ${r2(g)} -2" fill="none" stroke="${ew === "dollar-glasses" ? "#e5b840" : "#161822"}" stroke-width="3.4" stroke-linecap="round"/>${lens(-h)}${lens(h)}</g>`;
  }
  const [vw, vh] = [cl(d * 1.48, 56, 98), cl(d * 0.48, 18, 32)];
  return `<g data-layer="eyewear" data-eyewear="visor" transform="${tr}"><rect x="${r2(-vw / 2)}" y="${r2(-vh / 2)}" width="${r2(vw)}" height="${r2(vh)}" rx="${r2(vh * 0.42)}" fill="#161a2c" stroke="#38bdf8" stroke-width="3"/><path d="M ${r2(-vw * 0.36)} 0 L ${r2(vw * 0.36)} 0" stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round" opacity="0.85"/></g>`;
}

function topperSvg(
  tp: Av.BotAvatarDesign["topper"],
  rs: readonly number[],
  body: string,
): string {
  if (tp === "none") return "";
  const [ay, dk] = [-rAt(rs, -Math.PI / 2) * R, lum(body) < 0.3];
  if (tp === "halo")
    return `<g data-layer="topper" data-topper="halo" transform="translate(0 ${r2(ay)}) scale(1.45)"><path d="M -20 -20 A 20 5.4 0 0 1 20 -20" fill="none" stroke="#c98f1c" stroke-width="4" stroke-linecap="round"/><path d="M 20 -20 A 20 5.4 0 0 1 -20 -20" fill="none" stroke="#f4c443" stroke-width="4.4" stroke-linecap="round"/><path d="M -12.4 -16.6 Q 0 -13.6 10 -16" fill="none" stroke="#fff1bf" stroke-width="1.4" stroke-linecap="round" opacity="0.9"/></g>`;
  if (tp === "crown")
    return `<g data-layer="topper" data-topper="crown" transform="translate(0 ${r2(ay + 6)}) scale(1.38)"><path d="M -22 -4 L -21 -22 L -10 -11 L 0 -28 L 10 -11 L 21 -22 L 22 -4 Z" fill="#f4c443" stroke="#f4c443" stroke-width="2.4" stroke-linejoin="round"/><path d="M 0 -28 L 10 -11 L 21 -22 L 22 -4 L 4 -4 Z" fill="#dc9e2a" opacity="0.55"/><rect x="-22" y="-7" width="44" height="10" rx="3" fill="#c8891d"/><circle cx="0" cy="-2" r="3" fill="#e0475b"/><circle cx="-12" cy="-2" r="2" fill="#4c7be0"/><circle cx="12" cy="-2" r="2" fill="#4c7be0"/><circle cx="-21" cy="-22" r="2.6" fill="#fff1bf"/><circle cx="0" cy="-28" r="2.9" fill="#fff1bf"/><circle cx="21" cy="-22" r="2.6" fill="#f4c443"/></g>`;
  if (tp === "beanie")
    return `<g data-layer="topper" data-topper="beanie" transform="translate(0 ${r2(ay + 12)})"><path d="M -52 6 C -48 -30 -24 -42 0 -42 C 24 -42 48 -30 52 6 Z" fill="${dk ? "#e2a43b" : "#43547f"}"/><rect x="-56" y="-2" width="112" height="18" rx="9" fill="${dk ? "#cf9230" : "#3a4972"}"/><circle cx="0" cy="-46" r="10.5" fill="${dk ? "#f5c469" : "#566898"}"/></g>`;
  if (tp === "sprout")
    return `<g data-layer="topper" data-topper="sprout" transform="translate(0 ${r2(ay + 2)}) scale(1.42)"><path d="M 0 3 C 0 -8 -1 -14 0 -22" fill="none" stroke="#2f9e52" stroke-width="3.6" stroke-linecap="round"/><path d="M 0 -17 C -8 -27 -20 -24 -21 -14 C -14 -10 -5 -11 0 -17 Z" fill="#45c46b"/><path d="M 0 -20 C 9 -30 21 -26 21 -16 C 14 -12 5 -14 0 -20 Z" fill="#35b35c"/></g>`;
  if (tp === "headphones") {
    const [rL, rR] = [rAt(rs, Math.PI) * R, rAt(rs, 0) * R];
    return `<g data-layer="topper" data-topper="headphones"><path d="M ${r2(-rL - 2)} -4 C ${r2(-rL - 6)} ${r2(ay - 22)} ${r2(rR + 6)} ${r2(ay - 22)} ${r2(rR + 2)} -4" fill="none" stroke="${dk ? "#e2e8f0" : "#1f2433"}" stroke-width="11" stroke-linecap="round"/><rect x="${r2(-rL - 16)}" y="-22" width="18" height="44" rx="9" fill="${dk ? "#cbd5e1" : "#2d3548"}"/><rect x="${r2(-rL - 4)}" y="-18" width="8" height="36" rx="4" fill="${dk ? "#94a3b8" : "#4b5563"}"/><rect x="${r2(rR - 2)}" y="-22" width="18" height="44" rx="9" fill="${dk ? "#cbd5e1" : "#2d3548"}"/><rect x="${r2(rR - 4)}" y="-18" width="8" height="36" rx="4" fill="${dk ? "#94a3b8" : "#4b5563"}"/></g>`;
  }
  if (tp === "tuft")
    return `<g data-layer="topper" data-topper="tuft" transform="translate(0 ${r2(ay + 4)}) scale(1.42)"><path d="M -10 2 C -14 -12 -6 -24 5 -26 C 2 -18 6 -13 13 -16 C 12 -6 6 1 -10 2 Z" fill="${dk ? mix(body, "#ffffff", 0.16) : mix(body, "#181a24", 0.12)}"/></g>`;
  return `<g data-layer="topper" data-topper="antenna" transform="translate(0 ${r2(ay + 2)}) scale(1.42)"><path d="M 0 2 C 0 -8 2 -14 0 -22" fill="none" stroke="${dk ? "#cbd5e1" : "#334155"}" stroke-width="3.6" stroke-linecap="round"/><circle cx="0" cy="-25" r="6" fill="${dk ? "#38bdf8" : "#f97316"}"/><circle cx="-1.8" cy="-26.8" r="1.8" fill="#ffffff" opacity="0.8"/></g>`;
}

export function renderFlatBloubSvg(
  seed: string,
  size = AVATAR_PNG_SIZE,
  design?: Av.BotAvatarDesign | null,
): string {
  const s = seed || "botos";
  const [h1, h2] = [Av.hashBotAvatarSeed(s), Av.hashBotAvatarSeed(`${s}:face`)];
  const sIdx = h1 % Av.BOT_AVATAR_SEED_SHAPES.length;
  const cIdx = (h1 >>> 8) % Av.BOT_AVATAR_SEED_COLORS.length;
  const shape: ShapeId =
    design?.shape ?? Av.BOT_AVATAR_SEED_SHAPES[sIdx] ?? "circle";
  const color = HEX[design?.color ?? Av.BOT_AVATAR_SEED_COLORS[cIdx] ?? "sky"];
  const ink = lum(color) > 0.45 ? DARK_INK : LIGHT_INK;
  const rs = PROFILES[shape] ?? PROFILES.circle;
  const pts: Pt[] = rs.map((rad, i) => [
    rad * (COS[i] ?? 0) * R,
    rad * (SIN[i] ?? 0) * R,
  ]);
  const eyes = projectEyes(EXPRS[(h2 >>> 12) % EXPRS.length] ?? EXPRS[0], rs);
  const face = eyes
    .map((e) => {
      const r = r2(cl(Math.min(e.w, e.h) * 0.21, 2, 5.2));
      const gl =
        ink === DARK_INK
          ? `<circle cx="${r2(-e.w * 0.15)}" cy="${r2(-e.h * 0.19)}" r="${r}" fill="#FFFFFF"/>`
          : "";
      return `<g transform="${e.m}"><path d="${capPath(e.w, e.h)}" fill="${ink}"/>${gl}</g>`;
    })
    .join("");
  const ew = eyewearSvg(design?.eyewear ?? "none", eyes);
  const tp = topperSvg(design?.topper ?? "none", rs, color);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${-HALF_VB} ${-HALF_VB} ${HALF_VB * 2} ${HALF_VB * 2}"><path d="${closedPath(pts)}" fill="${color}"/>${face}${ew}${tp}</svg>`;
}

const pngCache = new Map<string, Buffer>();
export const clearBotAvatarCache = () => pngCache.clear();
export const avatarConfigHash = (
  seed: string,
  d?: Av.BotAvatarDesign | null,
) => {
  const tag = d
    ? `${d.shape}|${d.color}|${d.eyewear}|${d.topper}`
    : "seed-default";
  const h = createHash("sha256").update(`bloub-flat-v4\0${seed}\0${tag}`);
  return h.digest("hex").slice(0, 16);
};

export function renderBotAvatarPng(
  botId: string,
  seed: string,
  design?: Av.BotAvatarDesign | null,
): Buffer {
  const key = `${botId}\0${avatarConfigHash(seed, design)}`;
  const hit = pngCache.get(key);
  if (hit) {
    pngCache.delete(key);
    pngCache.set(key, hit);
    return hit;
  }
  const svg = renderFlatBloubSvg(seed, AVATAR_PNG_SIZE, design);
  const opts = { fitTo: { mode: "width" as const, value: AVATAR_PNG_SIZE } };
  const buf = Buffer.from(new Resvg(svg, opts).render().asPng());
  pngCache.set(key, buf);
  const first =
    pngCache.size > MAX_CACHE ? pngCache.keys().next().value : undefined;
  if (first !== undefined) pngCache.delete(first);
  return buf;
}

export const signBotAvatarSignature = (botId: string, secret: string) =>
  createHmac("sha256", secret).update(`bot-avatar\0${botId}`).digest("hex");

export function verifyBotAvatarSignature(
  botId: string,
  sig: string | undefined,
  secret: string,
): boolean {
  if (!sig || !/^[0-9a-f]{64}$/i.test(sig) || !secret) return false;
  const [a, b] = [
    Buffer.from(sig, "hex"),
    Buffer.from(signBotAvatarSignature(botId, secret), "hex"),
  ];
  return a.length === b.length && timingSafeEqual(a, b);
}

export const signBotAvatarUrl = (botId: string, secret: string, v?: string) =>
  `/api/bots/${encodeURIComponent(botId)}/avatar.png?sig=${signBotAvatarSignature(botId, secret)}${v ? `&v=${encodeURIComponent(v)}` : ""}`;

export const createBotAvatarResolver =
  (db: Database) =>
  async (botId: string): Promise<ResolvedBotAvatar | null> => {
    const q = db
      .select({ s: agentProfiles.avatarSeed, d: agentProfiles.avatarDesign })
      .from(agentProfiles);
    const [row] = await q.where(eq(agentProfiles.agentId, botId)).limit(1);
    return row
      ? {
          avatarSeed: row.s,
          avatarDesign: Av.parseStoredBotAvatarDesign(row.d),
        }
      : null;
  };

const createBotAvatarSeedResolver = (db: Database) => {
  const resolve = createBotAvatarResolver(db);
  return async (botId: string) => (await resolve(botId))?.avatarSeed ?? null;
};

export { createBotAvatarSeedResolver };

export function createBotAvatarRoutes(deps: {
  secret: string;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  resolveAvatar?: (botId: string) => Promise<ResolvedBotAvatar | null>;
  resolveAvatarSeed?: (botId: string) => Promise<string | null>;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.get("/:botId/avatar.png", async (ctx) => {
    const botId = ctx.req.param("botId") ?? "";
    if (!botId.trim() || botId.length > 256)
      return ctx.json({ error: "A valid Bot id is required." }, 400);
    const signedOk = verifyBotAvatarSignature(
      botId,
      ctx.req.query("sig"),
      deps.secret,
    );
    if (!signedOk) {
      let ok = false;
      const denied = await deps.requireUser(ctx, async () => {
        ok = true;
      });
      if (!ok)
        return denied ?? ctx.json({ error: "Authentication required." }, 401);
    }
    const seed =
      !deps.resolveAvatar && deps.resolveAvatarSeed
        ? await deps.resolveAvatarSeed(botId)
        : null;
    const res = deps.resolveAvatar
      ? await deps.resolveAvatar(botId)
      : seed === null
        ? null
        : { avatarSeed: seed, avatarDesign: null };
    if (res === null)
      return ctx.json({ error: "Couldn't find that Bot." }, 404);
    const etag = `"${avatarConfigHash(res.avatarSeed, res.avatarDesign)}"`;
    const cc = signedOk ? "public, no-cache" : "private, no-cache";
    const headers = {
      "Cache-Control": cc,
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    };
    const inm = ctx.req.header("if-none-match")?.trim();
    const nt = (t: string) => t.trim().replace(/^W\//i, "");
    if (inm && (inm === "*" || inm.split(",").some((p) => nt(p) === nt(etag))))
      return new Response(null, { status: 304, headers });
    const png = renderBotAvatarPng(botId, res.avatarSeed, res.avatarDesign);
    const h2 = { "Content-Type": "image/png", ...headers };
    return new Response(new Uint8Array(png), { status: 200, headers: h2 });
  });
  return routes;
}
