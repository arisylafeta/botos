import { createElement, Fragment, type ReactNode } from "react";
import { r2 } from "./math";
import { DEMI_VIEWBOX, RAYON } from "./repere";
import { radiusAtAngle, type Silhouette } from "./shape";

/**
 * Pure-vector surface finish identifier.
 *
 * All finishes MUST be rendered using pure SVG vector primitives (`<radialGradient>`,
 * `<linearGradient>`, `<path>`, `<ellipse>`) with ZERO `<filter>` / `<feDropShadow>`
 * elements so 60fps animations stay smooth on iOS Safari and low-power GPUs.
 */
export type FinishId = "matte-3d" | "liquid-glass" | "flat";

export const FINISHES: readonly FinishId[] = [
  "matte-3d",
  "liquid-glass",
  "flat",
] as const;

export const DEFAULT_FINISH: FinishId = "matte-3d";

const FALLBACK_HEX = "#181a24";

function parseHexRgb(hex: string): [number, number, number] {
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
  return [24, 26, 36];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clampByte(r), clampByte(g), clampByte(b)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("")}`;
}

function normalizeHex(hex: string): string {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean.toLowerCase()}`;
  }
  if (clean.length === 3 && /^[0-9a-fA-F]{3}$/.test(clean)) {
    const [r, g, b] = parseHexRgb(hex);
    return rgbToHex(r, g, b);
  }
  return FALLBACK_HEX;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = Math.max(0, Math.min(1, s));
  const ln = Math.max(0, Math.min(1, l));
  if (sn === 0) {
    const v = ln * 255;
    return [v, v, v];
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  return [
    hue2rgb(hn + 1 / 3) * 255,
    hue2rgb(hn) * 255,
    hue2rgb(hn - 1 / 3) * 255,
  ];
}

/**
 * Compute a luminous top-left highlight tint for any 6-digit hex color.
 * Lifts dark inks enough to read as soft satin clay while keeping light
 * pastels clean and airy.
 */
export function lightenHex(hex: string, amount: number): string {
  const k = Math.max(0, Math.min(1, amount));
  const [r, g, b] = parseHexRgb(normalizeHex(hex));
  const [h, s, l] = rgbToHsl(r, g, b);
  // Dark inks need a stronger lightness floor so the top-left matte highlight is visible.
  const nextL =
    l < 0.22
      ? Math.min(0.98, Math.max(l + (1 - l) * k, l + k * 0.26))
      : Math.min(0.995, l + (1 - l) * k);
  const nextS = l > 0.75 ? s * (1 - k * 0.25) : s * (1 - k * 0.12);
  const [nr, ng, nb] = hslToRgb(h, nextS, nextL);
  return rgbToHex(nr, ng, nb);
}

/**
 * Compute a tactile shaded edge tone for any 6-digit hex color without turning
 * warm pastels into muddy gray. Slightly enriches saturation and shifts hue
 * subtly toward warm/cool shadow depth.
 */
export function darkenHex(hex: string, amount: number): string {
  const k = Math.max(0, Math.min(1, amount));
  const [r, g, b] = parseHexRgb(normalizeHex(hex));
  const [h, s, l] = rgbToHsl(r, g, b);

  // Warm hues (red..yellow, 0..80 or 330..360) shift slightly warmer/deeper;
  // cool hues shift slightly cooler toward indigo/teal for natural clay shading.
  const isWarm = h <= 80 || h >= 330;
  const hueShift = s > 0.08 ? (isWarm ? -5 * k : 6 * k) : 0;

  let nextL: number;
  let nextS: number;
  if (l > 0.72) {
    // Pastels & cream: drop lightness cleanly and gently boost chroma so it
    // never clamps to muddy gray.
    nextL = Math.max(0.06, l - k * 0.16);
    nextS = s > 0.04 ? Math.min(0.92, s + k * 0.12) : s;
  } else if (l < 0.18) {
    // Deep inks: deepen subtly without collapsing to flat #000000 everywhere.
    nextL = Math.max(0.03, l * (1 - k * 0.55));
    nextS = Math.min(0.9, s + k * 0.04);
  } else {
    nextL = Math.max(0.05, l * (1 - k * 0.34));
    nextS = s > 0.05 ? Math.min(0.94, s + k * 0.08) : s;
  }

  const [nr, ng, nb] = hslToRgb(h + hueShift, nextS, nextL);
  return rgbToHex(nr, ng, nb);
}

/**
 * Return `<defs>` children (pure-vector gradients — NEVER `<filter>`) scoped
 * with `idPrefix` for the given finish and base hex color.
 */
export function renderFinishDefs(
  finish: FinishId,
  color: string,
  idPrefix: string,
): ReactNode {
  if (finish === "flat") return null;

  const base = normalizeHex(color);

  if (finish === "matte-3d") {
    const highlight = lightenHex(base, 0.52);
    const midShade = darkenHex(base, 0.45);
    const edgeShade = darkenHex(base, 0.85);

    return createElement(
      Fragment,
      null,
      createElement(
        "radialGradient",
        {
          id: `${idPrefix}-body-grad`,
          cx: "34%",
          cy: "28%",
          r: "76%",
          fx: "28%",
          fy: "22%",
        },
        createElement("stop", { offset: "0%", stopColor: highlight }),
        createElement("stop", { offset: "46%", stopColor: base }),
        createElement("stop", { offset: "84%", stopColor: midShade }),
        createElement("stop", { offset: "100%", stopColor: edgeShade }),
      ),
      createElement(
        "linearGradient",
        {
          id: `${idPrefix}-rim-grad`,
          x1: "12%",
          y1: "8%",
          x2: "88%",
          y2: "92%",
        },
        createElement("stop", {
          offset: "0%",
          stopColor: "#ffffff",
          stopOpacity: 0.78,
        }),
        createElement("stop", {
          offset: "42%",
          stopColor: "#ffffff",
          stopOpacity: 0.16,
        }),
        createElement("stop", {
          offset: "76%",
          stopColor: midShade,
          stopOpacity: 0.14,
        }),
        createElement("stop", {
          offset: "100%",
          stopColor: edgeShade,
          stopOpacity: 0.36,
        }),
      ),
      createElement(
        "radialGradient",
        {
          id: `${idPrefix}-shadow-grad`,
          cx: "50%",
          cy: "50%",
          r: "50%",
        },
        createElement("stop", {
          offset: "0%",
          stopColor: "#0f172a",
          stopOpacity: 0.18,
        }),
        createElement("stop", {
          offset: "55%",
          stopColor: "#0f172a",
          stopOpacity: 0.07,
        }),
        createElement("stop", {
          offset: "100%",
          stopColor: "#0f172a",
          stopOpacity: 0,
        }),
      ),
    );
  }

  // `liquid-glass`: translucent smoked/frosted Apple Liquid Glass finish
  const glassTop = lightenHex(base, 0.42);
  const glassBottom = darkenHex(base, 0.65);
  const rimTint = lightenHex(base, 0.25);

  return createElement(
    Fragment,
    null,
    createElement(
      "linearGradient",
      {
        id: `${idPrefix}-glass-grad`,
        x1: "14%",
        y1: "8%",
        x2: "86%",
        y2: "94%",
      },
      createElement("stop", {
        offset: "0%",
        stopColor: glassTop,
        stopOpacity: 0.88,
      }),
      createElement("stop", {
        offset: "50%",
        stopColor: base,
        stopOpacity: 0.76,
      }),
      createElement("stop", {
        offset: "100%",
        stopColor: glassBottom,
        stopOpacity: 0.86,
      }),
    ),
    createElement(
      "radialGradient",
      {
        id: `${idPrefix}-sheen-grad`,
        cx: "30%",
        cy: "24%",
        r: "56%",
        fx: "24%",
        fy: "18%",
      },
      createElement("stop", {
        offset: "0%",
        stopColor: "#ffffff",
        stopOpacity: 0.64,
      }),
      createElement("stop", {
        offset: "42%",
        stopColor: "#ffffff",
        stopOpacity: 0.18,
      }),
      createElement("stop", {
        offset: "100%",
        stopColor: "#ffffff",
        stopOpacity: 0,
      }),
    ),
    createElement(
      "linearGradient",
      {
        id: `${idPrefix}-rim-grad`,
        x1: "10%",
        y1: "6%",
        x2: "90%",
        y2: "94%",
      },
      createElement("stop", {
        offset: "0%",
        stopColor: "#ffffff",
        stopOpacity: 0.92,
      }),
      createElement("stop", {
        offset: "35%",
        stopColor: "#ffffff",
        stopOpacity: 0.36,
      }),
      createElement("stop", {
        offset: "72%",
        stopColor: rimTint,
        stopOpacity: 0.18,
      }),
      createElement("stop", {
        offset: "100%",
        stopColor: "#ffffff",
        stopOpacity: 0.52,
      }),
    ),
  );
}

/**
 * Render the pure-vector body surface layers for the given finish.
 */
export function renderBodySurface(
  finish: FinishId,
  color: string,
  bodyPathD: string,
  idPrefix: string,
  silhouette: Silhouette,
): ReactNode {
  if (finish === "flat") {
    return createElement("path", {
      "data-layer": "body",
      d: bodyPathD,
      fill: normalizeHex(color),
    });
  }

  if (finish === "matte-3d") {
    const bottomR =
      silhouette.radii.length > 0
        ? radiusAtAngle(silhouette.radii, Math.PI / 2 - silhouette.rot)
        : 1;
    const shadowCx = r2(silhouette.cx * RAYON);
    const shadowRy = 13;
    const rawShadowCy = (silhouette.cy + bottomR * silhouette.sy) * RAYON + 10;
    const shadowCy = r2(Math.min(DEMI_VIEWBOX - shadowRy - 2, rawShadowCy));
    const shadowRx = r2(Math.max(24, 68 * Math.abs(silhouette.sx)));

    return createElement(
      Fragment,
      null,
      createElement("ellipse", {
        "data-layer": "shadow",
        cx: shadowCx,
        cy: shadowCy,
        rx: shadowRx,
        ry: shadowRy,
        fill: `url(#${idPrefix}-shadow-grad)`,
      }),
      createElement("path", {
        "data-layer": "body",
        d: bodyPathD,
        fill: `url(#${idPrefix}-body-grad)`,
      }),
      createElement("path", {
        "data-layer": "rim",
        d: bodyPathD,
        fill: "none",
        stroke: `url(#${idPrefix}-rim-grad)`,
        strokeWidth: 2.5,
        opacity: 0.65,
      }),
    );
  }

  // `liquid-glass`
  return createElement(
    Fragment,
    null,
    createElement("path", {
      "data-layer": "body",
      d: bodyPathD,
      fill: `url(#${idPrefix}-glass-grad)`,
      fillOpacity: 0.78,
    }),
    createElement("path", {
      "data-layer": "sheen",
      d: bodyPathD,
      fill: `url(#${idPrefix}-sheen-grad)`,
    }),
    createElement("path", {
      "data-layer": "rim",
      d: bodyPathD,
      fill: "none",
      stroke: `url(#${idPrefix}-rim-grad)`,
      strokeWidth: 3.5,
    }),
  );
}
