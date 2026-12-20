import { useEffect, useRef } from "react";
import {
  BACKDROPS,
  type BackdropScene,
  useBackdrop,
} from "@/lib/settings/backdrop";
import "./ambient-backdrop.css";

/**
 * The ambient backdrop picked in Settings → Appearance, drawn behind the content panel and under
 * the glass. Mount it as the first child of an `isolate` `SidebarInset`; it sits at z-index -1, so
 * every page paints over it without knowing it exists.
 *
 * "none" renders nothing: no element, no animation frame, no observer. Winter snowfall has no
 * scene here at all; its snow lives in a band above the composer (`<ComposerAtmosphere />`).
 *
 * The glyph fields are a texture, not a picture: muted ink at a whisper of alpha, so a chat on top
 * never has to compete with them.
 */
export function AmbientBackdrop() {
  const backdrop = useBackdrop();
  const scene = BACKDROPS[backdrop].backdrop;
  if (scene === "none") return null;
  return (
    <div aria-hidden className="ambient-backdrop" data-backdrop={scene}>
      <BackdropCanvas key={scene} kind={scene} />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Canvas engine
 * ---------------------------------------------------------------------------------------------- */

type Rgb = readonly [number, number, number];

type Palette = {
  dark: boolean;
  /** The theme's most colourful accent: `--primary`, or `--ring` when primary is neutral. */
  accent: Rgb;
  muted: Rgb;
};

type Scene = {
  resize(width: number, height: number): void;
  /** `t` in seconds, `dt` in seconds since the previous drawn frame. */
  draw(ctx: CanvasRenderingContext2D, t: number, dt: number, p: Palette): void;
};

const MAX_DPR = 1.5;
const FRAME_MS = 1000 / 30;
const MONO =
  'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

function BackdropCanvas({ kind }: { kind: Exclude<BackdropScene, "none"> }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const scene = kind === "ascii-wave" ? waveScene() : rainScene();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let palette = readPalette();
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
      elapsed += dt;
      paint(dt);
      schedule();
    };

    const paint = (dt: number) => {
      if (!width || !height) return;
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

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);

    // Skin or light/dark changed: re-read the tokens so the glyphs follow the theme.
    const themeObserver = new MutationObserver(() => {
      palette = readPalette();
      if (reduced.matches) paintStill();
    });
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
      resizeObserver.disconnect();
      themeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reduced.removeEventListener("change", refresh);
    };
  }, [kind]);

  return <canvas ref={ref} />;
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

function readPalette(): Palette {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const dark = root.classList.contains("dark");
  const primary = toRgb(token("--primary"), [50, 145, 255]);
  const ring = toRgb(token("--ring"), [50, 145, 255]);
  const muted = toRgb(token("--muted-foreground"), [120, 120, 130]);
  return {
    dark,
    accent: chroma(primary) >= 48 ? primary : ring,
    muted,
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

/* ------------------------------------------------------------------------------------------------
 * Scenes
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
      const peak = p.dark ? 0.09 : 0.07;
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
          ctx.globalAlpha = 0.012 + k * k * peak;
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
      const peak = p.dark ? 0.08 : 0.06;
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
