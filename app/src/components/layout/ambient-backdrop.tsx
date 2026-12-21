import { useEffect, useRef } from "react";
import {
  type AnyBackdropScene,
  BACKDROPS,
  useBackdrop,
} from "@/lib/settings/backdrop";
import {
  MOTION_SCALE,
  useActiveThemePack,
  useMotionLevel,
} from "@/lib/themes/store";
import "./ambient-backdrop.css";

/**
 * The ambient backdrop behind the content panel, under the glass. Mount it as the first child of an
 * `isolate` `SidebarInset`; it sits at z-index -1, so every page paints over it without knowing.
 *
 * An active theme pack picks the engine, its intensity and speed; with none active, the legacy
 * backdrop pick still applies. Motion "Off" or an engine of "none" renders nothing: no element, no
 * animation frame, no observer.
 *
 * Every engine is a texture, not a picture: low alpha, capped at 30fps and 1.5× DPR, faded nearly
 * away behind the reading column by the CSS mask, so a chat on top never has to compete with it.
 */
export function AmbientBackdrop() {
  const legacy = useBackdrop();
  const pack = useActiveThemePack();
  const motion = useMotionLevel();
  if (motion === "off") return null;
  const scene: AnyBackdropScene = pack
    ? pack.backdrop.engine
    : BACKDROPS[legacy].backdrop;
  if (scene === "none") return null;
  const config: EngineConfig = {
    strength: (pack?.backdrop.intensity ?? 0.4) * MOTION_SCALE[motion],
    speed: pack?.backdrop.speed ?? 1,
    secondaryDark: pack?.backdrop.accentHex,
    secondaryLight: pack?.backdrop.accentHexLight ?? pack?.backdrop.accentHex,
  };
  // Re-read the palette whenever the pack's colours change, even if the engine stays the same.
  const paletteKey = pack ? JSON.stringify(pack.tokens) : legacy;
  return (
    <div aria-hidden className="ambient-backdrop" data-backdrop={scene}>
      <BackdropCanvas
        config={config}
        key={scene}
        kind={scene}
        paletteKey={paletteKey}
      />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Canvas engine
 * ---------------------------------------------------------------------------------------------- */

type Rgb = readonly [number, number, number];

type EngineConfig = {
  /** `intensity × motion scale`; 0.26 is the default pack at "Subtle". */
  strength: number;
  /** Time multiplier; 1 is each scene's nominal pace. */
  speed: number;
  secondaryDark?: string;
  secondaryLight?: string;
};

type Palette = {
  dark: boolean;
  /** The theme's most colourful accent: `--primary`, or `--ring` when primary is neutral. */
  accent: Rgb;
  /** A second hue for dual-hue engines; the pack's `accentHex`, else a muted cousin of accent. */
  secondary: Rgb;
  muted: Rgb;
  /** Alpha multiplier: 1 at the default strength, clamped so text always wins. */
  gain: number;
};

type Scene = {
  resize(width: number, height: number): void;
  /** `t` in seconds, `dt` in seconds since the previous drawn frame. */
  draw(ctx: CanvasRenderingContext2D, t: number, dt: number, p: Palette): void;
};

const MAX_DPR = 1.5;
const FRAME_MS = 1000 / 30;
const BASE_STRENGTH = 0.4 * MOTION_SCALE.subtle;
const MAX_GAIN = 3.2;
const MONO =
  'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

function createScene(kind: Exclude<AnyBackdropScene, "none">): Scene {
  switch (kind) {
    case "ascii-wave":
      return waveScene();
    case "ascii-rain":
      return rainScene();
    case "dither":
      return ditherScene();
    case "faulty-terminal":
      return terminalScene();
    case "dark-veil":
      return veilScene();
    case "ferrofluid":
      return ferrofluidScene();
    case "gradient-ascii":
      return gradientAsciiScene();
  }
}

function BackdropCanvas({
  kind,
  config,
  paletteKey,
}: {
  kind: Exclude<AnyBackdropScene, "none">;
  config: EngineConfig;
  paletteKey: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const configRef = useRef(config);
  configRef.current = config;
  const refreshRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const scene = createScene(kind);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let palette = readPalette(configRef.current);
    let width = 0;
    let height = 0;
    let raf = 0;
    let last = 0;
    let elapsed = 0;

    const frame = (now: number) => {
      raf = 0;
      const dt = last ? Math.min((now - last) / 1000, 0.25) : 0;
      if (last && now - last < FRAME_MS) {
        schedule();
        return;
      }
      last = now;
      const scaled = dt * configRef.current.speed;
      elapsed += scaled;
      paint(scaled);
      schedule();
    };

    const paint = (dt: number) => {
      if (!width || !height) return;
      // Strength can change without a remount (motion level, intensity), so it is read per frame.
      palette.gain = gainOf(configRef.current);
      ctx.clearRect(0, 0, width, height);
      scene.draw(ctx, elapsed, dt, palette);
    };

    const schedule = () => {
      if (raf || document.hidden || reduced.matches) return;
      raf = requestAnimationFrame(frame);
    };

    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    };

    /** Reduced motion: one settled, pretty frame and nothing after it. */
    const paintStill = () => {
      elapsed = 6;
      paint(0);
    };

    const refresh = () => {
      if (reduced.matches) {
        stop();
        paintStill();
      } else {
        schedule();
      }
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scene.resize(width, height);
      if (reduced.matches) paintStill();
      else paint(0);
    };

    const rereadPalette = () => {
      palette = readPalette(configRef.current);
      if (reduced.matches) paintStill();
    };
    refreshRef.current = rereadPalette;

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);

    // Skin or light/dark changed: re-read the tokens so the engine follows the theme.
    const themeObserver = new MutationObserver(rereadPalette);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-skin", "style"],
    });

    const onVisibility = () => {
      if (document.hidden) stop();
      else schedule();
    };
    document.addEventListener("visibilitychange", onVisibility);
    reduced.addEventListener("change", refresh);

    resize();
    refresh();

    return () => {
      stop();
      refreshRef.current = null;
      resizeObserver.disconnect();
      themeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reduced.removeEventListener("change", refresh);
    };
  }, [kind]);

  // A different pack on the same engine (or an edited one) swaps colours without a remount.
  useEffect(() => {
    if (paletteKey) refreshRef.current?.();
  }, [paletteKey]);

  return <canvas ref={ref} />;
}

function gainOf(config: EngineConfig) {
  return Math.min(MAX_GAIN, Math.max(0, config.strength / BASE_STRENGTH));
}

/* ------------------------------------------------------------------------------------------------
 * Theme colours
 * ---------------------------------------------------------------------------------------------- */

let probeCtx: CanvasRenderingContext2D | null | undefined;

/** Resolve any CSS colour (hex, rgb, oklch, color-mix…) to sRGB bytes via a 1×1 canvas. */
function toRgb(color: string, fallback: Rgb): Rgb {
  if (probeCtx === undefined) {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    probeCtx = c.getContext("2d", { willReadFrequently: true });
  }
  if (!probeCtx || !color) return fallback;
  probeCtx.clearRect(0, 0, 1, 1);
  probeCtx.fillStyle = "#000";
  probeCtx.fillStyle = color;
  probeCtx.fillRect(0, 0, 1, 1);
  const [r, g, b] = probeCtx.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function chroma([r, g, b]: Rgb) {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function readPalette(config: EngineConfig): Palette {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const dark = root.classList.contains("dark");
  const primary = toRgb(token("--primary"), [50, 145, 255]);
  const ring = toRgb(token("--ring"), [50, 145, 255]);
  const muted = toRgb(token("--muted-foreground"), [120, 120, 130]);
  const accent = chroma(primary) >= 48 ? primary : ring;
  const second = dark ? config.secondaryDark : config.secondaryLight;
  return {
    dark,
    accent,
    secondary: second ? toRgb(second, accent) : mix(accent, muted, 0.55),
    muted,
    gain: gainOf(config),
  };
}

function rgba([r, g, b]: Rgb, a: number) {
  return `rgba(${r},${g},${b},${a})`;
}

function hex([r, g, b]: Rgb) {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

/** Small integer hash (xorshift-multiply), so neighbouring cells don't fall into a visible cycle. */
function hash(n: number) {
  let x = n | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function smoothstep(e0: number, e1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/* A sine lookup table: the field engines evaluate tens of thousands of sines per frame. */
const LUT_SIZE = 4096;
const LUT_SCALE = LUT_SIZE / (Math.PI * 2);
const SIN_LUT = new Float32Array(LUT_SIZE);
for (let i = 0; i < LUT_SIZE; i++) SIN_LUT[i] = Math.sin(i / LUT_SCALE);
/** Fast sine: `& (size - 1)` wraps negatives too, since the table size is a power of two. */
function fsin(x: number) {
  return SIN_LUT[(x * LUT_SCALE) & (LUT_SIZE - 1)];
}

/**
 * A low-resolution RGBA field, one pixel per `cell` CSS pixels, scaled up onto the canvas. Crisp
 * blocks with smoothing off (dither, phosphor dots); soft silk with it on (veil, liquid metal).
 */
function createField(cell: number, smooth: boolean) {
  const off = document.createElement("canvas");
  const octx = off.getContext("2d");
  let image: ImageData | null = null;
  const field = {
    cols: 0,
    rows: 0,
    cell,
    resize(w: number, h: number) {
      field.cols = Math.max(1, Math.ceil(w / cell) + 1);
      field.rows = Math.max(1, Math.ceil(h / cell) + 1);
      off.width = field.cols;
      off.height = field.rows;
      image = octx ? octx.createImageData(field.cols, field.rows) : null;
    },
    /** Fill `data` (RGBA, alpha 0–255), then blit it scaled to the canvas. */
    paint(
      ctx: CanvasRenderingContext2D,
      fill: (data: Uint8ClampedArray, cols: number, rows: number) => void,
    ) {
      if (!image || !octx) return;
      image.data.fill(0);
      fill(image.data, field.cols, field.rows);
      octx.putImageData(image, 0, 0);
      ctx.imageSmoothingEnabled = smooth;
      if (smooth) ctx.imageSmoothingQuality = "high";
      ctx.drawImage(off, 0, 0, field.cols * cell, field.rows * cell);
    },
  };
  return field;
}

function put(data: Uint8ClampedArray, i: number, c: Rgb, alpha: number) {
  const o = i * 4;
  data[o] = c[0];
  data[o + 1] = c[1];
  data[o + 2] = c[2];
  data[o + 3] = alpha * 255;
}

/* ------------------------------------------------------------------------------------------------
 * Theme pack engines
 * ---------------------------------------------------------------------------------------------- */

/** The classic 4×4 Bayer threshold matrix, normalised to (0, 1). */
const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(
  (v) => (v + 0.5) / 16,
);

/**
 * Dither: a slow multi-sine interference wave, quantised through a 4×4 Bayer matrix into crisp
 * pixel cells. Crests take the accent; the shoulders fall back to a muted, accent-tinted ink.
 */
function ditherScene(): Scene {
  const field = createField(4, false);
  let colA = new Float32Array(0);
  let rowA = new Float32Array(0);
  let radial = new Float32Array(0);
  return {
    resize(w, h) {
      field.resize(w, h);
      const { cols, rows, cell } = field;
      colA = new Float32Array(cols);
      rowA = new Float32Array(rows);
      radial = new Float32Array(cols * rows);
      const cx = w * 0.62;
      const cy = h * 0.38;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          radial[y * cols + x] = Math.hypot(x * cell - cx, y * cell - cy);
        }
      }
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows, cell } = field;
      for (let x = 0; x < cols; x++)
        colA[x] = fsin(x * cell * 0.0055 + t * 0.5);
      for (let y = 0; y < rows; y++)
        rowA[y] = fsin(y * cell * 0.0075 - t * 0.38);
      const peak = (p.dark ? 0.15 : 0.1) * p.gain;
      const crest = p.accent;
      const shoulder = mix(p.muted, p.accent, 0.4);
      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const ry = rowA[y];
          const by = (y & 3) * 4;
          for (let x = 0; x < cols; x++) {
            const i = y * cols + x;
            const v =
              0.5 +
              0.5 *
                (colA[x] * 0.34 +
                  ry * 0.26 +
                  fsin((x + y) * cell * 0.0035 + t * 0.27) * 0.22 +
                  fsin(radial[i] * 0.011 - t * 0.55) * 0.18);
            const level = smoothstep(0.38, 0.98, v);
            if (level <= BAYER_4[by + (x & 3)]) continue;
            put(
              data,
              i,
              level > 0.82 ? crest : shoulder,
              peak * (0.4 + 0.45 * level),
            );
          }
        }
      });
    },
  };
}

/**
 * Faulty Terminal: a phosphor dot matrix breathing on a slow field, a soft scanline band sweeping
 * down, and now and then a short run of cells on one row shimmering brighter for a beat.
 */
function terminalScene(): Scene {
  // Each terminal cell is 3×3 field pixels at 3 CSS px each: one lit dot with a two-pixel gutter.
  const SUB = 3;
  const field = createField(3, false);
  let gridCols = 0;
  let gridRows = 0;
  return {
    resize(w, h) {
      field.resize(w, h);
      gridCols = Math.ceil(field.cols / SUB);
      gridRows = Math.ceil(field.rows / SUB);
    },
    draw(ctx, t, _dt, p) {
      const { cols } = field;
      const peak = (p.dark ? 0.55 : 0.3) * p.gain;
      const ink = mix(p.muted, p.accent, 0.55);
      const hot = p.dark
        ? mix(p.accent, [255, 255, 255], 0.25)
        : mix(p.accent, [0, 0, 0], 0.15);
      // The band takes ~22s to cross at nominal speed and rests off-screen between passes.
      const bandY = ((t * 0.045) % 1.35) * gridRows * 1 - gridRows * 0.15;
      const bandW = Math.max(3, gridRows * 0.07);
      const flickerStep = Math.floor(t * 3);
      // A glitch is one short run on one row, rolled every quarter second; most rolls are quiet.
      const glitchStep = Math.floor(t * 4);
      const glitchOn = hash(glitchStep * 131) % 9 === 0;
      const glitchRow = hash(glitchStep * 7 + 1) % Math.max(1, gridRows);
      const glitchX0 = hash(glitchStep * 13 + 2) % Math.max(1, gridCols);
      const glitchLen = 4 + (hash(glitchStep * 17 + 3) % 18);
      field.paint(ctx, (data) => {
        for (let gy = 0; gy < gridRows; gy++) {
          const d = (gy - bandY) / bandW;
          const band = Math.exp(-d * d) * 0.6;
          const py = gy * SUB + 1;
          for (let gx = 0; gx < gridCols; gx++) {
            const slow =
              0.5 +
              0.5 * fsin(gx * 0.13 + t * 0.21) * fsin(gy * 0.1 - t * 0.16);
            const flicker =
              ((hash((gx * 73856093) ^ (gy * 19349663) ^ flickerStep) & 255) /
                255 -
                0.5) *
              0.12;
            let b = 0.08 + slow * slow * 0.42 + flicker + band;
            let color = ink;
            if (
              glitchOn &&
              gy === glitchRow &&
              gx >= glitchX0 &&
              gx < glitchX0 + glitchLen
            ) {
              b += 0.55;
              color = hot;
            } else if (band > 0.3) {
              color = hot;
            }
            if (b < 0.14) continue;
            const px = gx * SUB + 1;
            put(data, py * cols + px, color, peak * Math.min(1, b));
          }
        }
      });
    },
  };
}

/**
 * Dark Veil: two families of silky interference ribbons, warped by slow sines so they fold and
 * drift, over one soft roaming light. The accent carries one family; the second hue the other.
 */
function veilScene(): Scene {
  const field = createField(10, true);
  let aspect = 1;
  return {
    resize(w, h) {
      field.resize(w, h);
      aspect = w / Math.max(1, h);
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows } = field;
      const peak = (p.dark ? 0.3 : 0.18) * p.gain;
      const gx = 0.5 + 0.32 * Math.sin(t * 0.07);
      const gy = 0.45 + 0.25 * Math.cos(t * 0.05);
      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const v = y / Math.max(1, rows - 1);
          for (let x = 0; x < cols; x++) {
            const u = (x / Math.max(1, cols - 1)) * aspect;
            const warp =
              fsin(v * 2.3 + t * 0.22) * 0.7 + fsin(u * 1.4 - t * 0.17) * 0.45;
            const r1 = fsin(u * 2.6 + v * 1.6 + warp - t * 0.28);
            const r2 = fsin(u * 1.8 - v * 2.4 - warp * 0.8 + t * 0.21 + 1.7);
            const a1 = (1 - Math.abs(r1)) ** 5;
            const a2 = (1 - Math.abs(r2)) ** 6;
            const du = u - gx * aspect;
            const dv = v - gy;
            const glow = Math.exp(-(du * du + dv * dv) * 3.2) * 0.35;
            const total = a1 * 0.8 + a2 * 0.6 + glow;
            if (total < 0.02) continue;
            const blend = (a2 * 0.6) / (a1 * 0.8 + a2 * 0.6 + 1e-4);
            put(
              data,
              y * cols + x,
              mix(p.accent, p.secondary, blend),
              peak * Math.min(1, total),
            );
          }
        }
      });
    },
  };
}

/**
 * Ferrofluid: five soft blobs orbit on slow Lissajous paths; their metaball field is drawn as thin
 * concentric contour rings, a faint body where the fluid pools, and a cool specular highlight
 * off each blob's upper-left shoulder.
 */
function ferrofluidScene(): Scene {
  const field = createField(4, true);
  const BLOBS = [
    { r: 0.15, ax: 0.32, ay: 0.22, wx: 0.11, wy: 0.09, px: 0, py: 1.1 },
    { r: 0.11, ax: 0.26, ay: 0.3, wx: 0.08, wy: 0.13, px: 2.1, py: 0.4 },
    { r: 0.13, ax: 0.36, ay: 0.18, wx: 0.07, wy: 0.1, px: 4.2, py: 2.7 },
    { r: 0.09, ax: 0.2, ay: 0.32, wx: 0.14, wy: 0.06, px: 1.3, py: 5.1 },
    { r: 0.12, ax: 0.3, ay: 0.26, wx: 0.1, wy: 0.12, px: 3.6, py: 3.3 },
  ];
  const bx = new Float32Array(BLOBS.length);
  const by = new Float32Array(BLOBS.length);
  const br2 = new Float32Array(BLOBS.length);
  let unit = 1;
  return {
    resize(w, h) {
      field.resize(w, h);
      unit = Math.max(1, Math.min(w, h));
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows, cell } = field;
      const w = cols * cell;
      const h = rows * cell;
      for (let k = 0; k < BLOBS.length; k++) {
        const b = BLOBS[k];
        bx[k] = (w * 0.5 + Math.sin(t * b.wx + b.px) * b.ax * w) / unit;
        by[k] = (h * 0.5 + Math.cos(t * b.wy + b.py) * b.ay * h) / unit;
        br2[k] = b.r * b.r;
      }
      const peak = (p.dark ? 0.28 : 0.2) * p.gain;
      const ring = mix(p.muted, p.accent, 0.6);
      const body = mix(p.muted, p.accent, 0.35);
      const spec = p.dark
        ? mix(p.accent, [255, 255, 255], 0.65)
        : mix(p.accent, [255, 255, 255], 0.2);
      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const fy = (y * cell) / unit;
          for (let x = 0; x < cols; x++) {
            const fx = (x * cell) / unit;
            let f = 0;
            let s = 0;
            for (let k = 0; k < BLOBS.length; k++) {
              const dx = fx - bx[k];
              const dy = fy - by[k];
              const d2 = dx * dx + dy * dy;
              f += br2[k] / (d2 + 1e-4);
              // Specular: a small soft dot offset up-left of each blob's centre.
              const r = BLOBS[k].r;
              const sx = dx + r * 0.35;
              const sy = dy + r * 0.35;
              const s2 = sx * sx + sy * sy;
              const sigma = r * 0.22;
              if (s2 < sigma * sigma * 9) {
                s += Math.exp(-s2 / (sigma * sigma));
              }
            }
            if (f < 0.22) continue;
            const bands = f * 2.6;
            const frac = bands - Math.floor(bands);
            const dist = (frac - 0.5) / 0.07;
            // Rings fade out where the field gets steep near a core, so they never alias into moiré.
            const line =
              Math.exp(-dist * dist) *
              smoothstep(0.22, 0.7, f) *
              (1 - smoothstep(1.6, 2.6, f));
            const pool = smoothstep(1, 2.2, f) * 0.35;
            const sheen = Math.min(1, s) * smoothstep(0.9, 1.4, f);
            const total = line * 0.9 + pool + sheen * 0.9;
            if (total < 0.02) continue;
            const color =
              sheen > 0.25
                ? mix(ring, spec, Math.min(1, sheen))
                : line > pool
                  ? ring
                  : body;
            put(data, y * cols + x, color, peak * Math.min(1, total));
          }
        }
      });
    },
  };
}

/**
 * Gradient ASCII: a harmonic density field rendered through ` .:-=+*#%@`, its colour drifting
 * along a diagonal gradient from the accent to the second hue.
 */
function gradientAsciiScene(): Scene {
  const RAMP = [".", ":", "-", "=", "+", "*", "#", "%", "@"];
  const CELL_W = 11;
  const CELL_H = 15;
  const STEPS = 16;
  let cols = 0;
  let rows = 0;
  return {
    resize(w, h) {
      cols = Math.ceil(w / CELL_W) + 1;
      rows = Math.ceil(h / CELL_H) + 1;
    },
    draw(ctx, t, _dt, p) {
      ctx.font = `11px ${MONO}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const peak = (p.dark ? 0.26 : 0.15) * p.gain;
      // A short palette of gradient stops, so each glyph sets a cached string, not a new one.
      const inks: string[] = [];
      for (let i = 0; i < STEPS; i++) {
        inks.push(hex(mix(p.accent, p.secondary, i / (STEPS - 1))));
      }
      const cx = cols * 0.4;
      const cy = rows * 0.55;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const v =
            fsin(x * 0.09 + t * 0.35) * 0.3 +
            fsin(y * 0.14 - t * 0.27) * 0.25 +
            fsin((x - y) * 0.05 + t * 0.19) * 0.25 +
            fsin(Math.hypot(x - cx, (y - cy) * 1.4) * 0.15 - t * 0.42) * 0.2;
          const n = 0.5 + 0.5 * v;
          if (n < 0.42) continue;
          const k = (n - 0.42) / 0.58;
          const glyph =
            RAMP[Math.min(RAMP.length - 1, Math.floor(k * RAMP.length))];
          const g = 0.5 + 0.5 * fsin(x * 0.035 + y * 0.05 + t * 0.12);
          ctx.fillStyle = inks[Math.min(STEPS - 1, Math.floor(g * STEPS))];
          ctx.globalAlpha = peak * (0.2 + 0.8 * k * k);
          ctx.fillText(glyph, x * CELL_W, y * CELL_H);
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Legacy glyph scenes
 * ---------------------------------------------------------------------------------------------- */

/** A slow interference field in muted ink: crests a shade firmer, troughs gone. */
function waveScene(): Scene {
  const RAMP = ["·", ":", "-", "=", "+", "*"];
  const CELL_W = 14;
  const CELL_H = 18;
  let cols = 0;
  let rows = 0;
  return {
    resize(w, h) {
      cols = Math.ceil(w / CELL_W) + 1;
      rows = Math.ceil(h / CELL_H) + 1;
    },
    draw(ctx, t, _dt, p) {
      ctx.font = `12px ${MONO}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const peak = (p.dark ? 0.09 : 0.07) * p.gain;
      // Muted ink with only a breath of the accent, so the field reads as grain, not colour.
      ctx.fillStyle = hex(mix(p.muted, p.accent, 0.12));
      const cx = cols / 2;
      const cy = rows / 2;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const v =
            Math.sin(x * 0.11 + t * 0.4) +
            Math.sin(y * 0.16 - t * 0.3) +
            Math.sin((x + y) * 0.06 + t * 0.22) +
            Math.sin(Math.hypot(x - cx, y - cy) * 0.12 - t * 0.36);
          const n = (v + 4) / 8; // 0..1
          if (n < 0.45) continue;
          const k = (n - 0.45) / 0.55;
          const glyph =
            RAMP[Math.min(RAMP.length - 1, Math.floor(k * RAMP.length))];
          ctx.globalAlpha = (0.012 + k * k * peak) * 1;
          ctx.fillText(glyph, x * CELL_W, y * CELL_H);
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}

/** Sparse falling glyph columns at two depths, in muted ink: a quiet drift, no glow. */
function rainScene(): Scene {
  const GLYPHS = ["0", "1", "·", ":", "+", "∘"];
  type Layer = {
    cell: number;
    font: number;
    density: number;
    speed: [number, number];
    alpha: number;
  };
  const LAYERS: Layer[] = [
    {
      cell: 13,
      font: 11,
      density: 0.16,
      speed: [0.7, 1.5],
      alpha: 0.55,
    },
    {
      cell: 20,
      font: 15,
      density: 0.1,
      speed: [1.1, 2.4],
      alpha: 1,
    },
  ];
  type Drop = {
    layer: number;
    col: number;
    active: boolean;
    y: number;
    speed: number;
    length: number;
    wait: number;
    seed: number;
  };
  let drops: Drop[] = [];
  const rowsOf = [0, 0];
  const spawn = (d: Drop, initial: boolean) => {
    const L = LAYERS[d.layer];
    d.speed = L.speed[0] + Math.random() * (L.speed[1] - L.speed[0]); // cells per second
    d.length = 7 + Math.floor(Math.random() * 12);
    d.wait = initial ? Math.random() * 5 : 0.5 + Math.random() * 6;
    d.y = initial ? Math.random() * rowsOf[d.layer] : -1;
    d.seed = Math.floor(Math.random() * 1e6);
  };
  return {
    resize(w, h) {
      const next: Drop[] = [];
      LAYERS.forEach((L, layer) => {
        rowsOf[layer] = Math.ceil(h / L.cell) + 1;
        const cols = Math.ceil(w / L.cell);
        for (let col = 0; col < cols; col++) {
          const old = drops.find((d) => d.layer === layer && d.col === col);
          if (old) {
            next.push(old);
            continue;
          }
          const d: Drop = {
            layer,
            col,
            active: Math.random() < L.density,
            y: 0,
            speed: 0,
            length: 0,
            wait: 0,
            seed: 0,
          };
          spawn(d, true);
          next.push(d);
        }
      });
      drops = next;
    },
    draw(ctx, t, dt, p) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const peak = (p.dark ? 0.08 : 0.06) * p.gain;
      const ink = mix(p.muted, p.accent, 0.12);
      // The leading glyph is only a step firmer than its tail.
      const head = p.dark
        ? mix(ink, [255, 255, 255], 0.25)
        : mix(ink, [0, 0, 0], 0.15);
      for (let layer = 0; layer < LAYERS.length; layer++) {
        const L = LAYERS[layer];
        const rows = rowsOf[layer];
        ctx.font = `${L.font}px ${MONO}`;
        for (const d of drops) {
          if (d.layer !== layer || !d.active) continue;
          if (d.wait > 0) {
            d.wait -= dt;
            continue;
          }
          d.y += d.speed * dt;
          if (d.y - d.length > rows) {
            spawn(d, false);
            continue;
          }
          const top = Math.floor(d.y);
          const x = d.col * L.cell + L.cell / 2;
          for (let j = d.length - 1; j >= 0; j--) {
            const row = top - j;
            if (row < 0 || row >= rows) continue;
            // Glyphs flicker slowly: each cell re-rolls about twice a second.
            const pick =
              hash(d.seed + row * 7919 + Math.floor(t * 2 + row * 0.37)) %
              GLYPHS.length;
            const y = row * L.cell + L.cell / 2;
            const fade = j === 0 ? 1.25 : Math.exp((-3.4 * j) / d.length);
            ctx.fillStyle = rgba(j === 0 ? head : ink, peak * L.alpha * fade);
            ctx.fillText(GLYPHS[pick], x, y);
          }
        }
      }
    },
  };
}
