import { createElement, type ReactNode } from "react";
import type { BotFrame } from "./engine";
import { REST_GAZE } from "./face";
import { clamp, r2 } from "./math";
import { DEMI_VIEWBOX } from "./repere";
import { radiusAtAngle } from "./shape";
import { mixHex } from "./skins";

export type EyewearId =
  | "none"
  | "shades"
  | "round-glasses"
  | "square-glasses"
  | "visor"
  | "dollar-glasses";

export const EYEWEAR_OPTIONS: readonly EyewearId[] = [
  "none",
  "shades",
  "round-glasses",
  "square-glasses",
  "visor",
  "dollar-glasses",
] as const;

export const DEFAULT_EYEWEAR: EyewearId = "none";

export type TopperId =
  | "none"
  | "beanie"
  | "crown"
  | "halo"
  | "sprout"
  | "headphones"
  | "tuft"
  | "antenna"
  | "santa-hat";

export const TOPPER_OPTIONS: readonly TopperId[] = [
  "none",
  "beanie",
  "crown",
  "halo",
  "sprout",
  "headphones",
  "tuft",
  "antenna",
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
export const SAFE_RADIAL_BOUND = DEMI_VIEWBOX - 1;

interface LocalPoint {
  x: number;
  y: number;
  pad: number;
}

const el = createElement;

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

/** Relative luminance of a `#rrggbb` colour in `[0, 1]` (`0.1` for anything unparsable). */
function luminance(hex: string): number {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length !== 6) return 0.1;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return 0.1;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Head turn mapped to a soft `[-1, 1]` lean: 0 at rest, saturating on hard looks. */
function yawLean(frame: BotFrame): number {
  return Math.tanh((frame.gaze.yaw - REST_GAZE.yaw) / 40);
}

/* -------------------------------------------------------------- eyewear */

const FRAME_INK = "#161822";
const FRAME_INK_DEEP = "#0b0c12";
const LENS_DARK = "#171a26";
const LENS_DARK_BOUNCE = "#272d44";
const GLINT = "#ffffff";
const SILVER_ACCENT = "#cbd5e1";

/**
 * Periodic specular sheen sweep position in `[-1, 1]` driven by `time` (seconds).
 * At `time === 0` (thumbnails / `frozenAt={0}`), parks at `-0.22` for an iconic diagonal glint.
 * During live playback, glides across the lenses smoothly every 3.4s.
 */
function glintSweep(time: number): { pos: number; alpha: number } {
  if (time === 0) return { pos: -0.22, alpha: 0.34 };
  const period = 3.4;
  const phase = (((time % period) + period) % period) / period;
  if (phase < 0.28) {
    const u = phase / 0.28;
    const ease = u * u * (3 - 2 * u);
    const bell = Math.sin(u * Math.PI);
    return { pos: -0.82 + ease * 1.64, alpha: 0.16 + 0.36 * bell };
  }
  return { pos: -0.24, alpha: 0.14 };
}

interface EyewearCtx {
  dist: number;
  half: number;
  detail: boolean;
  /** Signed yaw lean in `[-1, 1]` for 3D foreshortening of lenses & temples. */
  lean: number;
  /** Deterministic elapsed time in seconds for animated glints & scanners. */
  time: number;
}

/**
 * Render gaze-tracked eyewear anchored directly to the live projected eye pair
 * (`frame.eyes[0]` & `frame.eyes[1]`) so frames tilt, scale, foreshorten with yaw,
 * and animate specular glints at 60fps.
 *
 * Pure layered vector SVG: zero `<filter>`, `<mask>` or gradient ids, so any number
 * of avatars can share a page.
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
  const detail = size >= 24;
  const lean = yawLean(frame);
  const time = frame.time ?? 0;
  // Subtle micro-bob during live playback; zero at t = 0 so thumbnails stay locked.
  const bobY = time === 0 ? 0 : Math.sin(time * 2.4) * 0.55;
  const ctx: EyewearCtx = { dist, half, detail, lean, time };

  const group = (...children: ReactNode[]) =>
    el(
      "g",
      {
        "data-layer": "eyewear",
        "data-eyewear": effective,
        transform: `translate(${r2(mx)} ${r2(my + bobY)}) rotate(${r2(angleDeg)})`,
        opacity,
      },
      ...children,
    );

  if (effective === "shades") return group(...shades(ctx));
  if (effective === "round-glasses") return group(...roundGlasses(ctx));
  if (effective === "square-glasses") return group(...squareGlasses(ctx));
  if (effective === "dollar-glasses") return group(...dollarGlasses(ctx));
  return group(...visor(ctx));
}

/** Sculpted modern Wayfarer lens outline around `cx`; `side` points to the temple (+1 right). */
function wayfarerLens(cx: number, side: 1 | -1, hw: number, hh: number) {
  const X = (k: number) => r2(cx + side * hw * k);
  const Y = (k: number) => r2(hh * k);
  return [
    `M ${X(-0.92)} ${Y(-0.96)}`,
    `L ${X(0.96)} ${Y(-1.06)}`,
    `Q ${X(1.12)} ${Y(-1.02)} ${X(1.04)} ${Y(-0.48)}`,
    `C ${X(0.98)} ${Y(0.38)} ${X(0.76)} ${Y(0.92)} ${X(0.28)} ${Y(1.04)}`,
    `Q ${X(-0.24)} ${Y(1.12)} ${X(-0.68)} ${Y(0.84)}`,
    `C ${X(-0.98)} ${Y(0.62)} ${X(-1.04)} ${Y(-0.18)} ${X(-0.98)} ${Y(-0.68)}`,
    `Q ${X(-0.96)} ${Y(-0.92)} ${X(-0.92)} ${Y(-0.96)}`,
    "Z",
  ].join(" ");
}

function shades({ dist, half, detail, lean, time }: EyewearCtx): ReactNode[] {
  const lw = clamp(dist * 0.84, 17, 50);
  const hwBase = lw / 2;
  const hh = lw * 0.36;
  const rim = clamp(dist * 0.075, 2.2, 4.2);
  const browY = -hh * 0.82;
  const leftScale = 1 - lean * 0.1;
  const rightScale = 1 + lean * 0.1;
  const hwL = hwBase * leftScale;
  const hwR = hwBase * rightScale;
  const cxL = -half + lean * 1.4;
  const cxR = half + lean * 1.4;
  const templeLen = clamp(dist * 0.18, 4.5, 12);
  const templeL = templeLen * clamp(1 + lean * 0.7, 0.25, 1.5);
  const templeR = templeLen * clamp(1 - lean * 0.7, 0.25, 1.5);
  const { pos, alpha } = glintSweep(time);

  const sheen = (cx: number, hw: number) => {
    const sx = cx + pos * hw * 0.52;
    return `M ${r2(sx - hw * 0.24)} ${r2(hh * 0.54)} L ${r2(sx + hw * 0.22)} ${r2(-hh * 0.56)}`;
  };
  const sheenThin = (cx: number, hw: number) => {
    const sx = cx + pos * hw * 0.52 + hw * 0.26;
    return `M ${r2(sx - hw * 0.1)} ${r2(hh * 0.44)} L ${r2(sx + hw * 0.14)} ${r2(-hh * 0.34)}`;
  };
  const lowerBounce = (cx: number, side: 1 | -1, hw: number) =>
    `M ${r2(cx - side * hw * 0.62)} ${r2(hh * 0.38)} Q ${r2(cx)} ${r2(hh * 0.74)} ${r2(cx + side * hw * 0.56)} ${r2(hh * 0.32)}`;

  return [
    // foreshortened temple arms
    el("path", {
      d: `M ${r2(cxL - hwL * 0.92)} ${r2(browY)} L ${r2(cxL - hwL * 0.92 - templeL)} ${r2(browY + 1.8)} M ${r2(cxR + hwR * 0.92)} ${r2(browY)} L ${r2(cxR + hwR * 0.92 + templeR)} ${r2(browY + 1.8)}`,
      fill: "none",
      stroke: FRAME_INK,
      strokeWidth: r2(rim * 1.25),
      strokeLinecap: "round",
    }),
    // sculpted keyhole bridge
    el("path", {
      d: `M ${r2(cxL + hwL * 0.76)} ${r2(browY)} Q ${r2(lean * 1.6)} ${r2(browY - hh * 0.34)} ${r2(cxR - hwR * 0.76)} ${r2(browY)}`,
      fill: "none",
      stroke: FRAME_INK,
      strokeWidth: r2(rim * 1.55),
      strokeLinecap: "round",
    }),
    // outer acetate frames
    el("path", {
      "data-part": "frame",
      d: `${wayfarerLens(cxL, -1, hwL, hh)} ${wayfarerLens(cxR, 1, hwR, hh)}`,
      fill: FRAME_INK,
    }),
    // recessed obsidian lenses
    el("path", {
      "data-part": "lens",
      d: `${wayfarerLens(cxL, -1, hwL - rim, hh - rim * 0.95)} ${wayfarerLens(cxR, 1, hwR - rim, hh - rim * 0.95)}`,
      fill: LENS_DARK,
      stroke: FRAME_INK_DEEP,
      strokeWidth: 0.9,
    }),
    // subtle lower sky-bounce arc inside lenses
    detail
      ? el("path", {
          d: `${lowerBounce(cxL, -1, hwL - rim)} ${lowerBounce(cxR, 1, hwR - rim)}`,
          fill: "none",
          stroke: LENS_DARK_BOUNCE,
          strokeWidth: r2(clamp(hh * 0.24, 1.6, 3.8)),
          strokeLinecap: "round",
          opacity: 0.55,
        })
      : null,
    // crisp upper browline catchlight
    detail
      ? el("path", {
          "data-part": "rim-highlight",
          d: `M ${r2(cxL - hwL * 0.78)} ${r2(-hh * 0.96 + rim * 0.4)} L ${r2(cxL + hwL * 0.68)} ${r2(-hh * 0.9 + rim * 0.4)} M ${r2(cxR - hwR * 0.68)} ${r2(-hh * 0.9 + rim * 0.4)} L ${r2(cxR + hwR * 0.78)} ${r2(-hh * 0.96 + rim * 0.4)}`,
          fill: "none",
          stroke: GLINT,
          strokeWidth: r2(rim * 0.34),
          strokeLinecap: "round",
          opacity: 0.32,
        })
      : null,
    // metallic corner hinge rivets
    detail
      ? el(
          "g",
          { fill: SILVER_ACCENT, opacity: 0.85 },
          el("circle", {
            cx: r2(cxL - hwL * 0.86),
            cy: r2(browY + rim * 0.25),
            r: r2(clamp(rim * 0.32, 0.8, 1.4)),
          }),
          el("circle", {
            cx: r2(cxR + hwR * 0.86),
            cy: r2(browY + rim * 0.25),
            r: r2(clamp(rim * 0.32, 0.8, 1.4)),
          }),
        )
      : null,
    // animated sweeping diagonal reflection
    detail
      ? el("path", {
          "data-part": "lens-highlight",
          d: `${sheen(cxL, hwL - rim)} ${sheen(cxR, hwR - rim)}`,
          fill: "none",
          stroke: GLINT,
          strokeWidth: r2(clamp(lw * 0.14, 2.2, 4.8)),
          strokeLinecap: "round",
          opacity: r2(alpha),
        })
      : null,
    detail
      ? el("path", {
          d: `${sheenThin(cxL, hwL - rim)} ${sheenThin(cxR, hwR - rim)}`,
          fill: "none",
          stroke: GLINT,
          strokeWidth: r2(clamp(lw * 0.055, 1.1, 2.1)),
          strokeLinecap: "round",
          opacity: r2(alpha * 0.65),
        })
      : null,
  ];
}

const TORTOISE = "#4a2c18";
const TORTOISE_AMBER = "#d18f4b";
const GOLD_HARDWARE = "#eab308";

function roundGlasses({
  dist,
  half,
  detail,
  lean,
  time,
}: EyewearCtx): ReactNode[] {
  const lr = clamp(dist * 0.42, 9.5, 25);
  const sw = clamp(dist * 0.065, 2.2, 3.9);
  const cxL = -half + lean * 1.3;
  const cxR = half + lean * 1.3;
  const rxL = lr * (1 - lean * 0.1);
  const rxR = lr * (1 + lean * 0.1);
  const bridgeLeft = cxL + rxL * 0.94;
  const bridgeRight = cxR - rxR * 0.94;
  const templeLen = clamp(dist * 0.16, 4, 11);
  const templeL = templeLen * clamp(1 + lean * 0.7, 0.25, 1.45);
  const templeR = templeLen * clamp(1 - lean * 0.7, 0.25, 1.45);
  // Gentle glint angle oscillation driven by live time + gaze
  const glintShift =
    (time === 0 ? 0 : Math.sin(time * 1.8) * 0.16) + lean * 0.14;

  const lens = (cx: number, rx: number) =>
    el("ellipse", {
      cx: r2(cx),
      cy: 0,
      rx: r2(rx),
      ry: r2(lr),
      fill: "#dbeafe",
      fillOpacity: 0.14,
      stroke: TORTOISE,
      strokeWidth: r2(sw),
    });
  const rimLight = (cx: number, rx: number) =>
    `M ${r2(cx - rx * 0.92)} ${r2(-lr * 0.34)} A ${r2(rx)} ${r2(lr)} 0 0 1 ${r2(cx - rx * 0.14)} ${r2(-lr * 0.96)}`;
  const glint = (cx: number, rx: number) => {
    const ox = glintShift * rx * 0.28;
    return `M ${r2(cx - rx * 0.56 + ox)} ${r2(-lr * 0.14)} A ${r2(rx * 0.58)} ${r2(lr * 0.58)} 0 0 1 ${r2(cx - rx * 0.12 + ox)} ${r2(-lr * 0.56)}`;
  };
  return [
    // foreshortened temple arms
    el("path", {
      d: `M ${r2(cxL - rxL)} ${r2(-lr * 0.16)} L ${r2(cxL - rxL - templeL)} ${r2(-lr * 0.04)} M ${r2(cxR + rxR)} ${r2(-lr * 0.16)} L ${r2(cxR + rxR + templeR)} ${r2(-lr * 0.04)}`,
      fill: "none",
      stroke: TORTOISE,
      strokeWidth: r2(sw),
      strokeLinecap: "round",
    }),
    // gold arched nose bridge
    el("path", {
      d: `M ${r2(bridgeLeft)} ${r2(-lr * 0.12)} Q ${r2((bridgeLeft + bridgeRight) / 2)} ${r2(-lr * 0.46)} ${r2(bridgeRight)} ${r2(-lr * 0.12)}`,
      fill: "none",
      stroke: GOLD_HARDWARE,
      strokeWidth: r2(Math.max(1.5, sw * 0.72)),
      strokeLinecap: "round",
    }),
    lens(cxL, rxL),
    lens(cxR, rxR),
    // warm tortoise amber catchlight along upper rim
    detail
      ? el("path", {
          "data-part": "rim-highlight",
          d: `${rimLight(cxL, rxL)} ${rimLight(cxR, rxR)}`,
          fill: "none",
          stroke: TORTOISE_AMBER,
          strokeWidth: r2(sw * 0.46),
          strokeLinecap: "round",
          opacity: 0.92,
        })
      : null,
    // gold temple hinge studs
    detail
      ? el(
          "g",
          { fill: GOLD_HARDWARE },
          el("circle", {
            cx: r2(cxL - rxL),
            cy: r2(-lr * 0.16),
            r: r2(clamp(sw * 0.42, 1, 1.7)),
          }),
          el("circle", {
            cx: r2(cxR + rxR),
            cy: r2(-lr * 0.16),
            r: r2(clamp(sw * 0.42, 1, 1.7)),
          }),
        )
      : null,
    // animated crescent lens glint
    detail
      ? el("path", {
          "data-part": "lens-highlight",
          d: `${glint(cxL, rxL)} ${glint(cxR, rxR)}`,
          fill: "none",
          stroke: GLINT,
          strokeWidth: r2(Math.max(1.5, sw * 0.52)),
          strokeLinecap: "round",
          opacity: 0.62,
        })
      : null,
    detail
      ? el("path", {
          d: `M ${r2(cxL + rxL * 0.38)} ${r2(lr * 0.42)} h 0.01 M ${r2(cxR + rxR * 0.38)} ${r2(lr * 0.42)} h 0.01`,
          stroke: GLINT,
          strokeWidth: r2(Math.max(1.7, sw * 0.58)),
          strokeLinecap: "round",
          opacity: 0.52,
        })
      : null,
  ];
}

const BROWLINE_WIRE = "#94a3b8";

function squareGlasses({
  dist,
  half,
  detail,
  lean,
  time,
}: EyewearCtx): ReactNode[] {
  const wBase = clamp(dist * 0.86, 17, 50);
  const h = wBase * 0.72;
  const rx = h * 0.28;
  const sw = clamp(dist * 0.062, 2.1, 3.8);
  const wL = wBase * (1 - lean * 0.1);
  const wR = wBase * (1 + lean * 0.1);
  const cxL = -half + lean * 1.3;
  const cxR = half + lean * 1.3;
  const bridgeLeft = cxL + wL / 2 - 0.5;
  const bridgeRight = cxR - wR / 2 + 0.5;
  const browY = -h * 0.42;
  const templeLen = clamp(dist * 0.16, 4, 11);
  const templeL = templeLen * clamp(1 + lean * 0.7, 0.25, 1.45);
  const templeR = templeLen * clamp(1 - lean * 0.7, 0.25, 1.45);
  const { pos, alpha } = glintSweep(time === 0 ? 0 : time + 0.7);

  // Two-tone browline: sleek metallic lower rim + bold charcoal upper brow bar
  const lens = (cx: number, w: number) =>
    el("rect", {
      x: r2(cx - w / 2),
      y: r2(-h / 2),
      width: r2(w),
      height: r2(h),
      rx: r2(rx),
      fill: "#e0f2fe",
      fillOpacity: 0.16,
      stroke: BROWLINE_WIRE,
      strokeWidth: r2(sw * 0.85),
    });
  const browBar = (cx: number, w: number) =>
    `M ${r2(cx - w / 2 + rx * 0.2)} ${r2(-h / 2 + sw * 0.1)} Q ${r2(cx)} ${r2(-h / 2 - sw * 0.35)} ${r2(cx + w / 2 - rx * 0.2)} ${r2(-h / 2 + sw * 0.1)}`;
  const glint = (cx: number, w: number) => {
    const sx = cx + pos * w * 0.24;
    return `M ${r2(sx - w * 0.16)} ${r2(h * 0.22)} L ${r2(sx + w * 0.08)} ${r2(-h * 0.24)}`;
  };
  return [
    // temples
    el("path", {
      d: `M ${r2(cxL - wL / 2)} ${r2(browY)} L ${r2(cxL - wL / 2 - templeL)} ${r2(browY + 1.4)} M ${r2(cxR + wR / 2)} ${r2(browY)} L ${r2(cxR + wR / 2 + templeR)} ${r2(browY + 1.4)}`,
      fill: "none",
      stroke: FRAME_INK,
      strokeWidth: r2(sw * 1.1),
      strokeLinecap: "round",
    }),
    // metallic bridge
    el("path", {
      d: `M ${r2(bridgeLeft)} ${r2(browY + h * 0.08)} Q ${r2((bridgeLeft + bridgeRight) / 2)} ${r2(browY - h * 0.1)} ${r2(bridgeRight)} ${r2(browY + h * 0.08)}`,
      fill: "none",
      stroke: BROWLINE_WIRE,
      strokeWidth: r2(sw * 0.85),
      strokeLinecap: "round",
    }),
    lens(cxL, wL),
    lens(cxR, wR),
    // bold dark browline cap on each lens
    el("path", {
      "data-part": "frame",
      d: `${browBar(cxL, wL)} ${browBar(cxR, wR)}`,
      fill: "none",
      stroke: FRAME_INK,
      strokeWidth: r2(sw * 1.75),
      strokeLinecap: "round",
    }),
    detail
      ? el("path", {
          "data-part": "rim-highlight",
          d: `${browBar(cxL, wL)} ${browBar(cxR, wR)}`,
          fill: "none",
          stroke: GLINT,
          strokeWidth: r2(sw * 0.36),
          strokeLinecap: "round",
          opacity: 0.28,
          transform: `translate(0 ${r2(-sw * 0.38)})`,
        })
      : null,
    // animated diagonal glass sheen
    detail
      ? el("path", {
          "data-part": "lens-highlight",
          d: `${glint(cxL, wL)} ${glint(cxR, wR)}`,
          fill: "none",
          stroke: GLINT,
          strokeWidth: r2(Math.max(1.6, sw * 0.62)),
          strokeLinecap: "round",
          opacity: r2(alpha + 0.2),
        })
      : null,
  ];
}

const VISOR_SHELL = "#13151e";
const VISOR_CLASP = "#64748b";
const VISOR_LENS = "#172554";
const VISOR_LENS_LOW = "#3b82f6";
const VISOR_SCAN = "#38bdf8";
const VISOR_SCAN_CORE = "#e0f2fe";

/** Wraparound cyber shield visor outline, centred, `W` = half span, `H` = height. */
function visorPath(W: number, H: number): string {
  const n = (v: number) => r2(v);
  return [
    `M ${n(-W)} ${n(-H * 0.52)}`,
    `Q 0 ${n(-H * 0.86)} ${n(W)} ${n(-H * 0.52)}`,
    `C ${n(W + H * 0.36)} ${n(-H * 0.44)} ${n(W + H * 0.3)} ${n(H * 0.44)} ${n(W - H * 0.1)} ${n(H * 0.5)}`,
    `L ${n(W * 0.24)} ${n(H * 0.56)}`,
    `Q 0 ${n(H * 0.22)} ${n(-W * 0.24)} ${n(H * 0.56)}`,
    `L ${n(-W + H * 0.1)} ${n(H * 0.5)}`,
    `C ${n(-W - H * 0.3)} ${n(H * 0.44)} ${n(-W - H * 0.36)} ${n(-H * 0.44)} ${n(-W)} ${n(-H * 0.52)}`,
    "Z",
  ].join(" ");
}

function visor({ dist, half, detail, lean, time }: EyewearCtx): ReactNode[] {
  const H = clamp(dist * 0.68, 14, 38);
  const W = half + clamp(dist * 0.38, 8.5, 22);
  const rim = clamp(dist * 0.062, 2, 3.6);
  const strap = W + H * 0.28;
  // Smooth back-and-forth cyber scanner sweep across the shield
  const scanNorm = time === 0 ? -0.25 : Math.sin(time * 2.1) * 0.72;
  const scanX = scanNorm * (W - rim * 2.5);
  const shiftX = lean * 1.8;

  return [
    // metallic side-mount clasps
    el("path", {
      d: `M ${r2(-strap + shiftX)} ${r2(-H * 0.08)} L ${r2(-strap - 6 + shiftX)} ${r2(-H * 0.04)} M ${r2(strap + shiftX)} ${r2(-H * 0.08)} L ${r2(strap + 6 + shiftX)} ${r2(-H * 0.04)}`,
      fill: "none",
      stroke: VISOR_CLASP,
      strokeWidth: r2(rim * 1.7),
      strokeLinecap: "round",
    }),
    el(
      "g",
      { transform: `translate(${r2(shiftX)} 0)` },
      el("path", {
        "data-part": "frame",
        d: visorPath(W, H),
        fill: VISOR_SHELL,
      }),
      el("path", {
        "data-part": "lens",
        d: visorPath(W - rim, H - rim * 2),
        fill: VISOR_LENS,
        fillOpacity: 0.92,
      }),
      // lower horizon reflection band
      el("path", {
        d: visorPath(W - rim * 2, H * 0.48),
        transform: `translate(0 ${r2(H * 0.2)})`,
        fill: VISOR_LENS_LOW,
        opacity: 0.34,
      }),
      // animated neon-cyan scanner beam gliding horizontally across the visor
      el("path", {
        "data-part": "visor-scan",
        d: `M ${r2(scanX - H * 0.16)} ${r2(H * 0.28)} L ${r2(scanX + H * 0.22)} ${r2(-H * 0.32)}`,
        fill: "none",
        stroke: VISOR_SCAN,
        strokeWidth: r2(clamp(H * 0.22, 2.4, 6)),
        strokeLinecap: "round",
        opacity: 0.65,
      }),
      detail
        ? el("path", {
            d: `M ${r2(scanX - H * 0.1)} ${r2(H * 0.22)} L ${r2(scanX + H * 0.18)} ${r2(-H * 0.26)}`,
            fill: "none",
            stroke: VISOR_SCAN_CORE,
            strokeWidth: r2(clamp(H * 0.08, 1.1, 2.2)),
            strokeLinecap: "round",
            opacity: 0.92,
          })
        : null,
      // crisp top curved specular highlight
      detail
        ? el("path", {
            "data-part": "lens-highlight",
            d: `M ${r2(-W * 0.72)} ${r2(-H * 0.28)} Q 0 ${r2(-H * 0.54)} ${r2(W * 0.52)} ${r2(-H * 0.3)}`,
            fill: "none",
            stroke: GLINT,
            strokeWidth: r2(clamp(H * 0.11, 1.6, 3.4)),
            strokeLinecap: "round",
            opacity: 0.55,
          })
        : null,
    ),
  ];
}

const DOLLAR_GOLD_DARK = "#a16207";
const DOLLAR_GOLD = "#facc15";
const DOLLAR_GOLD_BRIGHT = "#fef08a";
const DOLLAR_EMERALD = "#064e3b";
const DOLLAR_EMERALD_GLOW = "#10b981";

/** Crisp bold flat-vector `$` glyph centered at `(cx, 0)` with half-width `sx` and half-height `sy`. */
function dollarGlyph(cx: number, sx: number, sy: number): ReactNode[] {
  const sw = r2(clamp(sy * 0.32, 1.8, 4.2));
  const barW = r2(clamp(sy * 0.2, 1.2, 2.6));
  const sPath = [
    `M ${r2(cx + sx * 0.56)} ${r2(-sy * 0.52)}`,
    `C ${r2(cx + sx * 0.45)} ${r2(-sy * 0.88)} ${r2(cx - sx * 0.58)} ${r2(-sy * 0.88)} ${r2(cx - sx * 0.56)} ${r2(-sy * 0.36)}`,
    `C ${r2(cx - sx * 0.54)} ${r2(0.06 * sy)} ${r2(cx + sx * 0.58)} ${r2(-0.04 * sy)} ${r2(cx + sx * 0.56)} ${r2(sy * 0.38)}`,
    `C ${r2(cx + sx * 0.54)} ${r2(sy * 0.88)} ${r2(cx - sx * 0.52)} ${r2(sy * 0.88)} ${r2(cx - sx * 0.6)} ${r2(sy * 0.48)}`,
  ].join(" ");
  return [
    // vertical stem extending past top & bottom of the S
    el("path", {
      d: `M ${r2(cx)} ${r2(-sy * 1.02)} L ${r2(cx)} ${r2(sy * 1.02)}`,
      fill: "none",
      stroke: DOLLAR_GOLD_BRIGHT,
      strokeWidth: barW,
      strokeLinecap: "round",
    }),
    // bold S stroke
    el("path", {
      "data-part": "dollar-sign",
      d: sPath,
      fill: "none",
      stroke: DOLLAR_GOLD,
      strokeWidth: sw,
      strokeLinecap: "round",
    }),
  ];
}

/** 4-point flat-vector twinkle star centered at `(x, y)` with radius `r`. */
function sparkleStar(x: number, y: number, r: number, opacity: number) {
  if (r <= 0.4 || opacity <= 0.05) return null;
  const k = r * 0.28;
  return el("path", {
    d: `M ${r2(x)} ${r2(y - r)} Q ${r2(x + k)} ${r2(y - k)} ${r2(x + r)} ${r2(y)} Q ${r2(x + k)} ${r2(y + k)} ${r2(x)} ${r2(y + r)} Q ${r2(x - k)} ${r2(y + k)} ${r2(x - r)} ${r2(y)} Q ${r2(x - k)} ${r2(y - k)} ${r2(x)} ${r2(y - r)} Z`,
    fill: DOLLAR_GOLD_BRIGHT,
    opacity: r2(opacity),
  });
}

function dollarGlasses({
  dist,
  half,
  detail,
  lean,
  time,
}: EyewearCtx): ReactNode[] {
  const rxBase = clamp(dist * 0.45, 10, 26);
  const ry = rxBase * 0.88;
  const sw = clamp(dist * 0.075, 2.4, 4.4);
  const cxL = -half + lean * 1.4;
  const cxR = half + lean * 1.4;
  const rxL = rxBase * (1 - lean * 0.1);
  const rxR = rxBase * (1 + lean * 0.1);
  const bridgeLeft = cxL + rxL * 0.88;
  const bridgeRight = cxR - rxR * 0.88;
  const templeLen = clamp(dist * 0.17, 4.5, 11);
  const templeL = templeLen * clamp(1 + lean * 0.7, 0.25, 1.45);
  const templeR = templeLen * clamp(1 - lean * 0.7, 0.25, 1.45);

  const { pos, alpha } = glintSweep(time);
  // Subtle gleaming pulse on the `$` signs & corner star twinkles
  const pulse = time === 0 ? 1 : 0.92 + 0.08 * Math.sin(time * 4.2);
  const twinkleL =
    time === 0 ? 0.85 : Math.max(0, Math.sin(time * 3.1 + 0.4)) ** 2;
  const twinkleR =
    time === 0 ? 0.45 : Math.max(0, Math.sin(time * 3.1 + 2.3)) ** 2;

  const frameRing = (cx: number, rx: number) => [
    // outer gold bevel shadow
    el("ellipse", {
      cx: r2(cx),
      cy: r2(sw * 0.18),
      rx: r2(rx + sw * 0.12),
      ry: r2(ry + sw * 0.12),
      fill: DOLLAR_GOLD_DARK,
    }),
    // main gold frame + deep emerald lens
    el("ellipse", {
      "data-part": "frame",
      cx: r2(cx),
      cy: 0,
      rx: r2(rx),
      ry: r2(ry),
      fill: DOLLAR_EMERALD,
      stroke: DOLLAR_GOLD,
      strokeWidth: r2(sw),
    }),
    // inner emerald sheen arc
    detail
      ? el("path", {
          d: `M ${r2(cx - rx * 0.6)} ${r2(ry * 0.34)} Q ${r2(cx)} ${r2(ry * 0.7)} ${r2(cx + rx * 0.6)} ${r2(ry * 0.34)}`,
          fill: "none",
          stroke: DOLLAR_EMERALD_GLOW,
          strokeWidth: r2(clamp(sw * 0.55, 1.2, 2.4)),
          strokeLinecap: "round",
          opacity: 0.35,
        })
      : null,
  ];

  const glint = (cx: number, rx: number) => {
    const sx = cx + pos * rx * 0.44;
    return `M ${r2(sx - rx * 0.22)} ${r2(ry * 0.52)} L ${r2(sx + rx * 0.22)} ${r2(-ry * 0.52)}`;
  };

  return [
    // gold temple arms
    el("path", {
      d: `M ${r2(cxL - rxL)} ${r2(-ry * 0.22)} L ${r2(cxL - rxL - templeL)} ${r2(-ry * 0.08)} M ${r2(cxR + rxR)} ${r2(-ry * 0.22)} L ${r2(cxR + rxR + templeR)} ${r2(-ry * 0.08)}`,
      fill: "none",
      stroke: DOLLAR_GOLD,
      strokeWidth: r2(sw * 1.15),
      strokeLinecap: "round",
    }),
    // double gold aviator bridge
    el("path", {
      d: `M ${r2(bridgeLeft)} ${r2(-ry * 0.36)} L ${r2(bridgeRight)} ${r2(-ry * 0.36)} M ${r2(bridgeLeft)} ${r2(-ry * 0.06)} Q ${r2((bridgeLeft + bridgeRight) / 2)} ${r2(-ry * 0.24)} ${r2(bridgeRight)} ${r2(-ry * 0.06)}`,
      fill: "none",
      stroke: DOLLAR_GOLD,
      strokeWidth: r2(Math.max(1.5, sw * 0.7)),
      strokeLinecap: "round",
    }),
    ...frameRing(cxL, rxL),
    ...frameRing(cxR, rxR),
    // bold animated `$` glyphs inside each lens
    el(
      "g",
      { opacity: r2(pulse) },
      ...dollarGlyph(cxL, rxL * 0.6, ry * 0.68),
      ...dollarGlyph(cxR, rxR * 0.6, ry * 0.68),
    ),
    // animated diagonal golden sheen
    detail
      ? el("path", {
          "data-part": "lens-highlight",
          d: `${glint(cxL, rxL)} ${glint(cxR, rxR)}`,
          fill: "none",
          stroke: DOLLAR_GOLD_BRIGHT,
          strokeWidth: r2(clamp(rxBase * 0.16, 1.8, 3.8)),
          strokeLinecap: "round",
          opacity: r2(alpha * 0.85),
        })
      : null,
    // animated corner star twinkles on the gold rims
    detail
      ? sparkleStar(
          cxL - rxL * 0.78,
          -ry * 0.68,
          clamp(rxBase * 0.28, 3, 6.5) * (0.45 + 0.55 * twinkleL),
          twinkleL,
        )
      : null,
    detail
      ? sparkleStar(
          cxR + rxR * 0.78,
          -ry * 0.68,
          clamp(rxBase * 0.28, 3, 6.5) * (0.45 + 0.55 * twinkleR),
          twinkleR,
        )
      : null,
  ];
}

/* --------------------------------------------------------------- toppers */

/** Local bounding control points (with stroke/radius padding) per topper. */
const TOPPER_EXTENTS: Record<
  Exclude<TopperId, "none">,
  readonly LocalPoint[]
> = {
  tuft: [
    { x: -19, y: -15, pad: 2 },
    { x: -13, y: 4, pad: 2 },
    { x: 8, y: 4, pad: 2 },
    { x: 21, y: -23, pad: 2 },
    { x: 8, y: -30, pad: 2 },
  ],
  antenna: [
    { x: 0, y: -24, pad: 9 },
    { x: -6.5, y: 3, pad: 1.5 },
    { x: 6.5, y: 3, pad: 1.5 },
  ],
  sprout: [
    { x: -18, y: -27, pad: 2 },
    { x: -15, y: -32, pad: 2 },
    { x: 21, y: -26, pad: 2 },
    { x: 17, y: -34, pad: 2 },
    { x: 0, y: 4, pad: 3 },
  ],
  halo: [
    { x: -22, y: -22, pad: 3 },
    { x: 22, y: -22, pad: 3 },
    { x: 0, y: -28, pad: 3 },
    { x: 0, y: -16, pad: 3 },
  ],
  crown: [
    { x: -23, y: 4, pad: 2 },
    { x: 23, y: 4, pad: 2 },
    { x: -21, y: -24, pad: 4 },
    { x: 21, y: -24, pad: 4 },
    { x: 0, y: -31, pad: 4 },
  ],
  // Rough hulls for the contour-traced toppers: their own geometry re-checks the bound.
  beanie: [
    { x: -74, y: 30, pad: 3 },
    { x: 74, y: 30, pad: 3 },
    { x: 0, y: -43, pad: 11 },
  ],
  "santa-hat": [
    { x: -66, y: 26, pad: 3 },
    { x: 66, y: 26, pad: 3 },
    { x: -2, y: -50, pad: 2 },
    { x: 72, y: 2, pad: 2 },
    { x: 70, y: 12, pad: 13 },
  ],
  headphones: [
    { x: 0, y: -12, pad: 5 },
    { x: -100, y: 70, pad: 20 },
    { x: 100, y: 70, pad: 20 },
  ],
};

/**
 * Base size of each rigid topper relative to its drawn local units, so crowns and
 * sprouts read at the same visual weight as the contour-traced hats.
 */
const TOPPER_SIZE: Record<Exclude<TopperId, "none">, number> = {
  tuft: 1.45,
  antenna: 1.45,
  sprout: 1.5,
  halo: 1.6,
  crown: 1.45,
  beanie: 1,
  "santa-hat": 1,
  headphones: 1,
};

/**
 * Secondary sway gains: `roll` follows the body rock (`silhouette.rot`), `yaw` leans
 * with the head turn. Halo counter-sways so it reads as floating, not attached.
 */
const TOPPER_SWAY: Record<
  Exclude<TopperId, "none">,
  { roll: number; yaw: number }
> = {
  tuft: { roll: 0.28, yaw: -0.16 },
  antenna: { roll: 0.32, yaw: -0.24 },
  sprout: { roll: 0.34, yaw: -0.28 },
  halo: { roll: -0.16, yaw: 0.12 },
  crown: { roll: 0.28, yaw: -0.05 },
  beanie: { roll: 0.28, yaw: 0 },
  "santa-hat": { roll: 0.28, yaw: 0 },
  headphones: { roll: 0.28, yaw: 0 },
};

export interface TopperPlacement {
  /** Clamped anchor X in viewBox units. */
  ax: number;
  /** Clamped anchor Y in viewBox units. */
  ay: number;
  /** Gentle rotation in degrees. */
  rotDeg: number;
  /** Uniform topper scale factor (body collapse x per-topper base size). */
  scale: number;
  /** Maximum radial distance `sqrt(x² + y²)` of all topper extents after clamping. */
  maxRadius: number;
  /** Upward protrusion above anchor Y in viewBox units (guaranteed <= 28). */
  protrusion: number;
}

/**
 * Compute radially clamped topper placement anchored to `frame.topVertex`.
 *
 * Guarantees two strict invariants across all animation states & shapes:
 * 1. Protrusion above the anchor is strictly `<= MAX_TOPPER_PROTRUSION` (28 viewBox units).
 * 2. Every rendered point lies strictly within `SAFE_RADIAL_BOUND` (< `DEMI_VIEWBOX`).
 */
export function computeTopperPlacement(
  frame: BotFrame,
  topper: Exclude<TopperId, "none">,
): TopperPlacement {
  const extents = TOPPER_EXTENTS[topper];
  const gain = TOPPER_SWAY[topper];
  // Smooth periodic rock with silhouette rotation (stays gentle even during orbit spins),
  // plus a bounded lean with the head turn.
  const rotRad =
    Math.sin(frame.silhouette.rot) * gain.roll + yawLean(frame) * gain.yaw;
  const cos = Math.cos(rotRad);
  const sin = Math.sin(rotRad);

  // Scale down proportionally when the body collapses (e.g. sleep/thinking dots)
  const bodyCenterX = frame.silhouette.cx * frame.scale;
  const bodyCenterY = frame.silhouette.cy * frame.scale;
  const rTop = Math.hypot(
    frame.topVertex.x - bodyCenterX,
    frame.topVertex.y - bodyCenterY,
  );
  let s = clamp(rTop / Math.max(frame.scale, 1), 0.35, 1) * TOPPER_SIZE[topper];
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

/** Point on the live body outline seen from its centre along screen angle `a`, pushed by `out`. */
function bodyContour(frame: BotFrame): (a: number, out: number) => Vec {
  const sil = frame.silhouette;
  const R = frame.scale;
  const cx = sil.cx * R;
  const cy = sil.cy * R;
  return (a, out) => {
    const r = radiusAtAngle(sil.radii, a - sil.rot);
    return {
      x: cx + Math.cos(a) * (r * sil.sx * R + out),
      y: cy + Math.sin(a) * (r * sil.sy * R + out),
    };
  };
}

/** Rigid local -> world map for a placement (local y up is negative). */
function placementToWorld(p: TopperPlacement): (q: Vec) => Vec {
  const t = (p.rotDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return (q) => ({
    x: p.ax + (q.x * c - q.y * s) * p.scale,
    y: p.ay + (q.x * s + q.y * c) * p.scale,
  });
}

const fmtV = (v: Vec) => `${r2(v.x)} ${r2(v.y)}`;

/**
 * Render top-contour accessories anchored to `frame.topVertex` (or traced on the live
 * body outline) with strict radial clipping bounds `<= SAFE_RADIAL_BOUND`.
 *
 * Returns `null` on tiny thumbnails: chunky hats (`santa-hat`, `beanie`, `crown`)
 * from `size < 20`, everything else from `size < 24`.
 */
export function renderTopper(props: TopperProps): ReactNode {
  const { frame, topper, bodyColor, size } = props;
  if (topper === "none") return null;
  if (frame.bodyAlpha < 0.2) return null;
  const chunky =
    topper === "santa-hat" || topper === "beanie" || topper === "crown";
  if (size < (chunky ? 20 : 24)) return null;
  const simplify = size < 32;
  if (topper === "santa-hat") return renderSantaHat(frame, simplify);
  if (topper === "beanie") return renderBeanie(frame, bodyColor, simplify);
  if (topper === "headphones")
    return renderHeadphones(frame, bodyColor, simplify);

  const placement = computeTopperPlacement(frame, topper);
  const transform = `translate(${r2(placement.ax)} ${r2(placement.ay)}) rotate(${r2(placement.rotDeg)}) scale(${r2(placement.scale)})`;
  const group = (...children: ReactNode[]) =>
    el(
      "g",
      { "data-layer": "topper", "data-topper": topper, transform },
      ...children,
    );

  if (topper === "tuft") return group(...tuft(bodyColor, simplify));
  if (topper === "antenna") return group(...antenna(bodyColor, simplify));
  if (topper === "sprout") return group(...sprout(simplify));
  if (topper === "halo") return group(...halo(simplify));
  return renderCrown(frame, placement, simplify);
}

/* ---- tuft */

function tuft(bodyColor: string, simplify: boolean): ReactNode[] {
  // A clay curl in the body's own hue: a touch deeper than the body, with a soft
  // same-hue contour and a light sculpted highlight (no muddy darkening on coral).
  const dark = luminance(bodyColor) < 0.3;
  const base = dark
    ? mixHex(bodyColor, "#ffffff", 0.16)
    : mixHex(bodyColor, "#000000", 0.06);
  const back = dark
    ? mixHex(bodyColor, "#ffffff", 0.08)
    : mixHex(bodyColor, "#000000", 0.16);
  const edge = dark
    ? mixHex(bodyColor, "#ffffff", 0.42)
    : mixHex(bodyColor, "#000000", 0.3);
  const light = mixHex(bodyColor, "#ffffff", dark ? 0.6 : 0.65);
  const lock = {
    stroke: edge,
    strokeWidth: 1.5,
    strokeLinejoin: "round" as const,
  };
  return [
    // back locks fanning left and right
    el("path", {
      d: "M -2 4 C -10 -1 -17 -7 -16 -17 C -10 -12 -5 -9 2 -6 Z",
      fill: back,
      ...lock,
    }),
    el("path", {
      d: "M 3 4 C 9 -1 15 -4 19 -3 C 16 0 12 3 9 5 Z",
      fill: back,
      ...lock,
    }),
    // main curl hooking over to the right
    el("path", {
      "data-part": "curl",
      d: "M -7 5 C -10 -10 -3 -25 9 -28 C 16.5 -29.5 21 -23.5 17.5 -18.5 C 14.5 -14.5 8.5 -16 9.5 -20.5 C 3 -17 0.5 -8 6 5 Z",
      fill: base,
      ...lock,
    }),
    simplify
      ? null
      : el("path", {
          "data-part": "highlight",
          d: "M -4.5 -2 C -5.5 -12 -1 -20.5 6.5 -24",
          fill: "none",
          stroke: light,
          strokeWidth: 2.6,
          strokeLinecap: "round",
          opacity: 0.9,
        }),
  ];
}

/* ---- antenna */

const ORB = "#ff5a5f";
const ORB_DEEP = "#d23a47";

function antenna(bodyColor: string, simplify: boolean): ReactNode[] {
  const dark = luminance(bodyColor) < 0.3;
  const stem = dark ? "#d4d6de" : "#24252d";
  const stemLight = dark ? "#ffffff" : "#6b6e7b";
  return [
    el("ellipse", { cx: 0, cy: 2.2, rx: 6.5, ry: 3, fill: stem }),
    // tapered stem
    el("path", {
      d: "M -2.8 3 L -1.1 -18 Q 0 -19.2 1.1 -18 L 2.8 3 Z",
      fill: stem,
    }),
    simplify
      ? null
      : el("path", {
          d: "M -1.2 0 L -0.4 -15",
          stroke: stemLight,
          strokeWidth: 0.9,
          strokeLinecap: "round",
          opacity: 0.6,
        }),
    // soft glow, then the orb with a deeper rim and a specular dot
    el("circle", { cx: 0, cy: -24, r: 9, fill: ORB, opacity: 0.2 }),
    el("circle", {
      "data-part": "orb",
      cx: 0,
      cy: -24,
      r: 5.6,
      fill: ORB,
      stroke: ORB_DEEP,
      strokeWidth: 1.4,
    }),
    simplify
      ? null
      : el("circle", {
          cx: 0.9,
          cy: -23,
          r: 3.2,
          fill: "#ff8a8d",
          opacity: 0.6,
        }),
    el("circle", { cx: -1.8, cy: -25.8, r: 1.6, fill: "#ffffff" }),
  ];
}

/* ---- sprout */

const LEAF = "#5cc46a";
const LEAF_DEEP = "#3d9a4b";
const LEAF_LIGHT = "#c3f2b4";
const STEM = "#3f9a4c";

function sprout(simplify: boolean): ReactNode[] {
  return [
    el("path", {
      d: "M 0 4 C 0 -6 -2 -12 1 -20",
      fill: "none",
      stroke: STEM,
      strokeWidth: 3.6,
      strokeLinecap: "round",
    }),
    // left leaf + its shaded underside
    el("path", {
      "data-part": "leaf",
      d: "M 1 -20 C -4 -30 -13 -33 -17 -27 C -13 -20 -5 -18 1 -20 Z",
      fill: LEAF,
    }),
    el("path", {
      d: "M 1 -20 C -5 -22.5 -12 -24 -17 -27 C -13 -20 -5 -18 1 -20 Z",
      fill: LEAF_DEEP,
      opacity: 0.55,
    }),
    // right leaf, a little larger
    el("path", {
      "data-part": "leaf",
      d: "M 1 -20 C 5 -31 15 -34 20 -26 C 15 -19 7 -17 1 -20 Z",
      fill: LEAF,
    }),
    el("path", {
      d: "M 1 -20 C 7 -22 14 -23.5 20 -26 C 15 -19 7 -17 1 -20 Z",
      fill: LEAF_DEEP,
      opacity: 0.55,
    }),
    simplify
      ? null
      : el("path", {
          "data-part": "vein",
          d: "M 0 -21 Q -7 -25.5 -13.5 -27 M 2 -21 Q 9 -25 16 -26.5",
          fill: "none",
          stroke: LEAF_LIGHT,
          strokeWidth: 1.2,
          strokeLinecap: "round",
          opacity: 0.85,
        }),
  ];
}

/* ---- halo */

const GOLD = "#f4c443";
const GOLD_DEEP = "#c98f1c";
const GOLD_LIGHT = "#fff1bf";

function halo(simplify: boolean): ReactNode[] {
  const cy = -22;
  const rx = 20;
  const ry = 5.4;
  return [
    // far half of the ring sits in shade
    el("path", {
      d: `M ${-rx} ${cy} A ${rx} ${ry} 0 0 1 ${rx} ${cy}`,
      fill: "none",
      stroke: GOLD_DEEP,
      strokeWidth: 4,
      strokeLinecap: "round",
    }),
    el("path", {
      "data-part": "ring",
      d: `M ${rx} ${cy} A ${rx} ${ry} 0 0 1 ${-rx} ${cy}`,
      fill: "none",
      stroke: GOLD,
      strokeWidth: 4.4,
      strokeLinecap: "round",
    }),
    simplify
      ? null
      : el("path", {
          "data-part": "highlight",
          d: `M ${-rx * 0.62} ${r2(cy + ry * 0.62)} Q 0 ${r2(cy + ry * 1.18)} ${rx * 0.5} ${r2(cy + ry * 0.74)}`,
          fill: "none",
          stroke: GOLD_LIGHT,
          strokeWidth: 1.4,
          strokeLinecap: "round",
          opacity: 0.9,
        }),
  ];
}

/* ---- crown */

const CROWN_BAND = "#c8891d";
const CROWN_SHADE = "#dc9e2a";
const RUBY = "#e0475b";
const SAPPHIRE = "#4c7be0";

/** Crown band top edge, in crown-local units (y up is negative). */
const CROWN_BAND_TOP = -7;
const CROWN_HALF_W = 22;

export interface CrownGeometry {
  /** World-space band whose lower edge is traced on the live head contour. */
  band: string;
  maxRadius: number;
}

/**
 * The crown's peaks are rigid (they tilt with the head as one piece), but the base
 * band's lower edge is traced on the body outline so it sits flush on a round
 * crown, a flat squircle top or a pointed diamond alike. Where the outline rises
 * above the band (the clover's notch) the band keeps a minimum height instead.
 */
export function crownGeometry(
  frame: BotFrame,
  placement: TopperPlacement = computeTopperPlacement(frame, "crown"),
): CrownGeometry {
  const W = placementToWorld(placement);
  const t = (placement.rotDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const sn = Math.sin(t);
  const sc = placement.scale;
  const toLocal = (w: Vec): Vec => {
    const dx = (w.x - placement.ax) / sc;
    const dy = (w.y - placement.ay) / sc;
    return { x: dx * c + dy * sn, y: -dx * sn + dy * c };
  };
  const contour = bodyContour(frame);
  const cx = frame.silhouette.cx * frame.scale;
  const cy = frame.silhouette.cy * frame.scale;
  const N = 8;
  const top: Vec[] = [];
  const bottom: Vec[] = [];
  let maxRadius = 0;
  for (let k = 0; k <= N; k++) {
    const x = -CROWN_HALF_W + (2 * CROWN_HALF_W * k) / N;
    const tw = W({ x, y: CROWN_BAND_TOP });
    top.push(tw);
    const a = Math.atan2(tw.y - cy, tw.x - cx);
    const local = toLocal(contour(a, -3 * sc));
    // never shorter than 9 units, never deeper than 26 below the band top
    const y = clamp(local.y, CROWN_BAND_TOP + 9, CROWN_BAND_TOP + 26);
    bottom.push(W({ x, y }));
  }
  for (const p of [...top, ...bottom]) {
    maxRadius = Math.max(maxRadius, Math.hypot(p.x, p.y) + 1.5 * sc);
  }
  const d = [
    `M ${fmtV(top[0] as Vec)}`,
    ...top.slice(1).map((p) => `L ${fmtV(p)}`),
    ...bottom
      .slice()
      .reverse()
      .map((p) => `L ${fmtV(p)}`),
    "Z",
  ].join(" ");
  return { band: d, maxRadius: Math.max(maxRadius, placement.maxRadius) };
}

function renderCrown(
  frame: BotFrame,
  placement: TopperPlacement,
  simplify: boolean,
): ReactNode {
  const g = crownGeometry(frame, placement);
  const transform = `translate(${r2(placement.ax)} ${r2(placement.ay)}) rotate(${r2(placement.rotDeg)}) scale(${r2(placement.scale)})`;
  const peaks =
    "M -22 -4 L -21 -22 L -10 -11 L 0 -28 L 10 -11 L 21 -22 L 22 -4 Z";
  return el(
    "g",
    { "data-layer": "topper", "data-topper": "crown" },
    el(
      "g",
      { transform },
      el("path", {
        "data-part": "peaks",
        d: peaks,
        fill: GOLD,
        stroke: GOLD,
        strokeWidth: 2.4,
        strokeLinejoin: "round",
      }),
      // shaded right-hand facets
      el("path", {
        d: "M 0 -28 L 10 -11 L 21 -22 L 22 -4 L 4 -4 Z",
        fill: CROWN_SHADE,
        opacity: 0.55,
      }),
      simplify
        ? null
        : el("path", {
            "data-part": "facet-highlight",
            d: "M -2.5 -22 L -6 -9 M -19 -17 L -18 -8",
            fill: "none",
            stroke: GOLD_LIGHT,
            strokeWidth: 1.6,
            strokeLinecap: "round",
            opacity: 0.95,
          }),
      el("circle", { cx: -21, cy: -22, r: 2.6, fill: GOLD_LIGHT }),
      el("circle", { cx: 0, cy: -28, r: 2.9, fill: GOLD_LIGHT }),
      el("circle", { cx: 21, cy: -22, r: 2.6, fill: GOLD }),
    ),
    el("path", {
      "data-part": "band",
      d: g.band,
      fill: CROWN_BAND,
      stroke: CROWN_BAND,
      strokeWidth: 1.2,
      strokeLinejoin: "round",
    }),
    el(
      "g",
      { transform },
      simplify
        ? null
        : el("path", {
            d: `M -19 ${CROWN_BAND_TOP + 1.6} L 19 ${CROWN_BAND_TOP + 1.6}`,
            stroke: GOLD,
            strokeWidth: 1.4,
            strokeLinecap: "round",
            opacity: 0.85,
          }),
      el("circle", {
        "data-part": "jewel",
        cx: 0,
        cy: CROWN_BAND_TOP + 5,
        r: 3,
        fill: RUBY,
      }),
      el("circle", { cx: -12, cy: CROWN_BAND_TOP + 5, r: 2, fill: SAPPHIRE }),
      el("circle", { cx: 12, cy: CROWN_BAND_TOP + 5, r: 2, fill: SAPPHIRE }),
      simplify
        ? null
        : el("circle", {
            cx: -0.9,
            cy: CROWN_BAND_TOP + 4,
            r: 0.9,
            fill: "#ffffff",
            opacity: 0.9,
          }),
    ),
  );
}

/* ---- beanie */

/** Half-angle of the ribbed cuff around the crown, in radians. */
const BEANIE_SPAN = 0.76;
const BEANIE_THICK = 16;
const BEANIE_SINK = 13;
const BEANIE_POM_R = 10.5;
/** Height of the knit crown above the cuff top, in hat-local units. */
const BEANIE_DOME_H = 40;

export interface BeanieGeometry {
  dome: string;
  shade: string;
  knit: string;
  sheen: string;
  cuff: string;
  ribs: string;
  pom: { x: number; y: number; r: number };
  maxRadius: number;
}

/**
 * Knit beanie geometry for one frame, in viewBox units.
 *
 * Like the santa hat, the folded cuff is TRACED on the live body contour around the
 * crown so it hugs every shape and follows breath/bob/squash. The knit dome lives in a
 * hat-local frame pinned to the top of the cuff and shrinks (never the cuff) until the
 * whole hat sits inside `SAFE_RADIAL_BOUND`. The pom drifts gently against head turns.
 */
export function beanieGeometry(frame: BotFrame): BeanieGeometry {
  const sil = frame.silhouette;
  const placement = computeTopperPlacement(frame, "beanie");
  const roll = Math.sin(sil.rot);
  const tilt = roll * 0.6;
  const up: Vec = { x: Math.sin(tilt), y: -Math.cos(tilt) };
  const right: Vec = { x: Math.cos(tilt), y: Math.sin(tilt) };
  const cuffScale = placement.scale;
  const contour = bodyContour(frame);
  const a0 = -Math.PI / 2 + tilt;
  const thick = BEANIE_THICK * cuffScale;
  const sink = BEANIE_SINK * cuffScale;
  const anchor = contour(a0, thick - sink);
  const lean = yawLean(frame);
  const span = BEANIE_SPAN;

  const build = (s: number) => {
    const W = (p: Vec): Vec => ({
      x: anchor.x + (right.x * p.x - up.x * p.y) * s,
      y: anchor.y + (right.y * p.x - up.y * p.y) * s,
    });
    const L = (w: Vec): Vec => {
      const dx = w.x - anchor.x;
      const dy = w.y - anchor.y;
      return {
        x: (dx * right.x + dy * right.y) / s,
        y: -(dx * up.x + dy * up.y) / s,
      };
    };
    const eL = L(contour(a0 - span * 0.95, thick - sink - 1));
    const eR = L(contour(a0 + span * 0.95, thick - sink - 1));
    const pom: Vec = { x: -lean * 3 + roll * 4, y: -BEANIE_DOME_H - 3 };
    const pts = [
      eL,
      eR,
      { x: eL.x + 2, y: eL.y - 30 },
      { x: -30, y: -BEANIE_DOME_H },
      { x: 0, y: -BEANIE_DOME_H },
      { x: 30, y: -BEANIE_DOME_H },
      { x: eR.x - 2, y: eR.y - 30 },
    ];
    let maxR = 0;
    for (const p of pts) {
      const w = W(p);
      maxR = Math.max(maxR, Math.hypot(w.x, w.y) + 1.5 * s);
    }
    const pw = W(pom);
    maxR = Math.max(maxR, Math.hypot(pw.x, pw.y) + BEANIE_POM_R * s);
    return { W, eL, eR, pom, maxR };
  };

  let s = placement.scale;
  let hat = build(s);
  for (let i = 0; i < 8 && hat.maxR > SAFE_RADIAL_BOUND; i++) {
    s *= 0.92;
    hat = build(s);
  }
  const { W, eL, eR, pom } = hat;
  const P = (p: Vec) => fmtV(W(p));

  // Close the dome along the cuff's outer edge so no knit shows below it.
  const back: string[] = [];
  for (let k = 0; k <= 8; k++) {
    const a = a0 + span * 0.95 - (2 * span * 0.95 * k) / 8;
    back.push(`L ${fmtV(contour(a, thick - sink - 2))}`);
  }
  const dome = [
    `M ${P(eL)}`,
    `C ${P({ x: eL.x + 2, y: eL.y - 30 })} ${P({ x: -30, y: -BEANIE_DOME_H })} ${P({ x: 0, y: -BEANIE_DOME_H })}`,
    `C ${P({ x: 30, y: -BEANIE_DOME_H })} ${P({ x: eR.x - 2, y: eR.y - 30 })} ${P(eR)}`,
    ...back,
    "Z",
  ].join(" ");

  const shade = [
    `M ${P({ x: 10, y: -BEANIE_DOME_H + 1 })}`,
    `C ${P({ x: 30, y: -BEANIE_DOME_H + 1 })} ${P({ x: eR.x - 2, y: eR.y - 30 })} ${P(eR)}`,
    `L ${P({ x: eR.x - 13, y: eR.y })}`,
    `C ${P({ x: eR.x - 15, y: eR.y - 22 })} ${P({ x: 26, y: -28 })} ${P({ x: 10, y: -BEANIE_DOME_H + 1 })}`,
    "Z",
  ].join(" ");

  // Soft vertical knit ribs fanning up the dome.
  const knit = [-27, -9, 9, 27]
    .map(
      (x) =>
        `M ${P({ x, y: 4 })} Q ${P({ x: x * 0.92, y: -18 })} ${P({ x: x * 0.55, y: -BEANIE_DOME_H + 6 + Math.abs(x) * 0.14 })}`,
    )
    .join(" ");
  const sheen = `M ${P({ x: eL.x + 13, y: eL.y - 16 })} Q ${P({ x: -30, y: -30 })} ${P({ x: -13, y: -BEANIE_DOME_H + 4 })}`;

  // Folded cuff: inner edge on the contour, outer edge offset, rounded ends.
  const N = 10;
  const at = (k: number, out: number) =>
    contour(a0 - span + (2 * span * k) / N, out);
  const o0 = at(0, thick - sink);
  const i0 = at(0, -sink);
  const oN = at(N, thick - sink);
  const iN = at(N, -sink);
  const parts: string[] = [`M ${fmtV(i0)}`];
  parts.push(
    `Q ${fmtV({ x: (o0.x + i0.x) / 2 - right.x * thick * 0.5, y: (o0.y + i0.y) / 2 - right.y * thick * 0.5 })} ${fmtV(o0)}`,
  );
  for (let k = 1; k <= N; k++) {
    const mid = a0 - span + (2 * span * (k - 0.5)) / N;
    parts.push(
      `Q ${fmtV(contour(mid, thick - sink + 0.8 * cuffScale))} ${fmtV(at(k, thick - sink))}`,
    );
  }
  parts.push(
    `Q ${fmtV({ x: (oN.x + iN.x) / 2 + right.x * thick * 0.5, y: (oN.y + iN.y) / 2 + right.y * thick * 0.5 })} ${fmtV(iN)}`,
  );
  for (let k = N - 1; k >= 0; k--) parts.push(`L ${fmtV(at(k, -sink))}`);
  parts.push("Z");

  const RIBS = 14;
  const ribParts: string[] = [];
  for (let k = 1; k < RIBS; k++) {
    const a = a0 - span + (2 * span * k) / RIBS;
    ribParts.push(
      `M ${fmtV(contour(a, -sink + 2.5 * cuffScale))} L ${fmtV(contour(a, thick - sink - 2.5 * cuffScale))}`,
    );
  }

  const pomW = W(pom);
  let maxRadius = hat.maxR;
  for (let k = 0; k <= N; k++) {
    const o = at(k, thick - sink);
    maxRadius = Math.max(maxRadius, Math.hypot(o.x, o.y) + 2 * cuffScale);
  }

  return {
    dome,
    shade,
    knit,
    sheen,
    cuff: parts.join(" "),
    ribs: ribParts.join(" "),
    pom: { x: pomW.x, y: pomW.y, r: BEANIE_POM_R * s },
    maxRadius,
  };
}

function renderBeanie(
  frame: BotFrame,
  bodyColor: string,
  simplify: boolean,
): ReactNode {
  const g = beanieGeometry(frame);
  // Denim knit reads on every pastel; an ink body gets warm mustard instead.
  const dark = luminance(bodyColor) < 0.3;
  const knit = dark ? "#e2a43b" : "#43547f";
  const knitDeep = dark ? "#b77d1f" : "#2e3b5e";
  const knitLight = dark ? "#ffd98a" : "#8a9ccc";
  const cuff = dark ? "#cf9230" : "#3a4972";
  const pom = "#f6f1e7";
  const pomShade = "#d8cfbf";
  return el(
    "g",
    { "data-layer": "topper", "data-topper": "beanie" },
    el("path", { "data-part": "dome", d: g.dome, fill: knit }),
    el("path", { d: g.shade, fill: knitDeep, opacity: 0.35 }),
    simplify
      ? null
      : el("path", {
          "data-part": "knit",
          d: g.knit,
          fill: "none",
          stroke: knitDeep,
          strokeWidth: 1.5,
          strokeLinecap: "round",
          opacity: 0.4,
        }),
    simplify
      ? null
      : el("path", {
          d: g.sheen,
          fill: "none",
          stroke: knitLight,
          strokeWidth: 2.6,
          strokeLinecap: "round",
          opacity: 0.5,
        }),
    el("path", { "data-part": "cuff", d: g.cuff, fill: cuff }),
    el("path", {
      "data-part": "ribs",
      d: g.ribs,
      fill: "none",
      stroke: knitDeep,
      strokeWidth: simplify ? 1.8 : 1.4,
      strokeLinecap: "round",
      opacity: simplify ? 0.4 : 0.55,
    }),
    el("circle", {
      "data-part": "pom",
      cx: r2(g.pom.x),
      cy: r2(g.pom.y),
      r: r2(g.pom.r),
      fill: pom,
    }),
    el("circle", {
      cx: r2(g.pom.x + g.pom.r * 0.2),
      cy: r2(g.pom.y + g.pom.r * 0.24),
      r: r2(g.pom.r * 0.62),
      fill: pomShade,
      opacity: 0.5,
    }),
    el("circle", {
      cx: r2(g.pom.x - g.pom.r * 0.12),
      cy: r2(g.pom.y - g.pom.r * 0.14),
      r: r2(g.pom.r * 0.64),
      fill: pom,
    }),
  );
}

/* ---- headphones */

/** Angular offset of each ear cup from the crown, in radians (~74deg). */
const CUP_ANGLE = 1.3;
const BAND_GAP = 5;
const CUP_RX = 12;
const CUP_RY = 23;

export interface HeadphonesGeometry {
  /** Cushioned headband centreline, traced over the smoothed crown. */
  band: string;
  /** Outer highlight line along the band. */
  bandEdge: string;
  cups: Array<{ x: number; y: number; deg: number }>;
  /** Uniform pull-in applied around the origin to honour the bound (<= 1). */
  fit: number;
  maxRadius: number;
}

/**
 * Studio headphones whose cups sit ON the body's side contour (oriented along its
 * normal) and whose band arches over a dilated copy of the crown outline, so it clears
 * squircle corners and cloud bumps without dipping into a clover's notch.
 */
export function headphonesGeometry(frame: BotFrame): HeadphonesGeometry {
  const sil = frame.silhouette;
  const R = frame.scale;
  const placement = computeTopperPlacement(frame, "headphones");
  const s = placement.scale;
  const tilt = Math.sin(sil.rot) * 0.5;
  const a0 = -Math.PI / 2 + tilt;
  const cx = sil.cx * R;
  const cy = sil.cy * R;
  const radiusAt = (a: number) =>
    Math.hypot(
      Math.cos(a) * radiusAtAngle(sil.radii, a - sil.rot) * sil.sx,
      Math.sin(a) * radiusAtAngle(sil.radii, a - sil.rot) * sil.sy,
    ) * R;
  // Morphological dilation of the outline: the band never dips into notches.
  const envelope = (a: number) => {
    let best = 0;
    for (let j = -4; j <= 4; j++) best = Math.max(best, radiusAt(a + j * 0.1));
    return best;
  };
  const at = (a: number, r: number): Vec => ({
    x: cx + Math.cos(a) * r,
    y: cy + Math.sin(a) * r,
  });

  const M = 14;
  const span = CUP_ANGLE * 0.9;
  const band: Vec[] = [];
  const edge: Vec[] = [];
  for (let k = 0; k <= M; k++) {
    const a = a0 - span + (2 * span * k) / M;
    const r = envelope(a) + BAND_GAP * s;
    band.push(at(a, r));
    edge.push(at(a, r + 2.4 * s));
  }
  const cups = [-1, 1].map((side) => {
    const a = a0 + side * CUP_ANGLE;
    const p = at(a, radiusAt(a) + 3 * s);
    return { x: p.x, y: p.y, deg: (a * 180) / Math.PI };
  });

  let maxR = 0;
  for (const p of band) maxR = Math.max(maxR, Math.hypot(p.x, p.y) + 5 * s);
  for (const c of cups)
    maxR = Math.max(maxR, Math.hypot(c.x, c.y) + (CUP_RY + 2) * s);
  const fit = maxR > SAFE_RADIAL_BOUND ? SAFE_RADIAL_BOUND / maxR : 1;

  return {
    band: smoothOpenPath(band),
    bandEdge: smoothOpenPath(edge.slice(2, -2)),
    cups,
    fit,
    maxRadius: maxR * fit,
  };
}

/** Catmull-Rom through `pts`, emitted as cubic segments. */
function smoothOpenPath(pts: Vec[]): string {
  if (pts.length < 2) return "";
  const out = [`M ${fmtV(pts[0] as Vec)}`];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)] as Vec;
    const p1 = pts[i] as Vec;
    const p2 = pts[i + 1] as Vec;
    const p3 = pts[Math.min(pts.length - 1, i + 2)] as Vec;
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    out.push(`C ${fmtV(c1)} ${fmtV(c2)} ${fmtV(p2)}`);
  }
  return out.join(" ");
}

function renderHeadphones(
  frame: BotFrame,
  bodyColor: string,
  simplify: boolean,
): ReactNode {
  const g = headphonesGeometry(frame);
  const s = computeTopperPlacement(frame, "headphones").scale;
  const dark = luminance(bodyColor) < 0.3;
  const shell = dark ? "#d9dbe2" : "#23242c";
  const shellLight = dark ? "#ffffff" : "#5d606d";
  const cushion = dark ? "#a9acb7" : "#3b3d47";
  const accent = dark ? "#8b8f9c" : "#c9ccd6";
  return el(
    "g",
    {
      "data-layer": "topper",
      "data-topper": "headphones",
      transform: g.fit < 1 ? `scale(${r2(g.fit)})` : undefined,
    },
    el("path", {
      "data-part": "band",
      d: g.band,
      fill: "none",
      stroke: shell,
      strokeWidth: r2(7.5 * s),
      strokeLinecap: "round",
    }),
    el("path", {
      d: g.band,
      fill: "none",
      stroke: cushion,
      strokeWidth: r2(3 * s),
      strokeLinecap: "round",
    }),
    simplify
      ? null
      : el("path", {
          d: g.bandEdge,
          fill: "none",
          stroke: shellLight,
          strokeWidth: r2(1.3 * s),
          strokeLinecap: "round",
          opacity: 0.55,
        }),
    ...g.cups.map((c, i) =>
      el(
        "g",
        {
          key: i,
          "data-part": "cup",
          transform: `translate(${r2(c.x)} ${r2(c.y)}) rotate(${r2(c.deg)}) scale(${r2(s)})`,
        },
        // cushion toward the head, shell outside, accent cap, highlight
        el("ellipse", {
          cx: -3,
          cy: 0,
          rx: 8,
          ry: CUP_RY - 2,
          fill: cushion,
        }),
        el("ellipse", { cx: 3, cy: 0, rx: CUP_RX, ry: CUP_RY, fill: shell }),
        el("ellipse", {
          cx: 7,
          cy: 0,
          rx: 5.6,
          ry: CUP_RY * 0.6,
          fill: accent,
          opacity: 0.85,
        }),
        simplify
          ? null
          : el("path", {
              d: `M ${3 + CUP_RX * 0.35} ${-CUP_RY * 0.78} Q ${3 + CUP_RX * 0.95} ${-CUP_RY * 0.45} ${3 + CUP_RX * 0.9} ${-CUP_RY * 0.05}`,
              fill: "none",
              stroke: shellLight,
              strokeWidth: 1.4,
              strokeLinecap: "round",
              opacity: 0.6,
            }),
      ),
    ),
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
