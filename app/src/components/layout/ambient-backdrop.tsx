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
 * "none" renders nothing: no element, no animation frame, no observer.
 */
export function AmbientBackdrop() {
  const backdrop = useBackdrop();
  const scene = BACKDROPS[backdrop].backdrop;
  if (scene === "none") return null;
  return (
    <div aria-hidden className="ambient-backdrop" data-backdrop={scene}>
      {scene === "aurora" ? (
        <>
          <div className="ambient-aurora-ribbon" data-ribbon="1" />
          <div className="ambient-aurora-ribbon" data-ribbon="2" />
          <div className="ambient-aurora-ribbon" data-ribbon="3" />
          <div className="ambient-aurora-ribbon" data-ribbon="4" />
          <div className="ambient-aurora-stars" />
        </>
      ) : null}
      {scene === "snowfall" ? <div className="ambient-winter-glow" /> : null}
      {scene === "ascii-wave" ||
      scene === "ascii-rain" ||
      scene === "snowfall" ? (
        <BackdropCanvas key={scene} kind={scene} />
      ) : null}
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

function BackdropCanvas({
  kind,
}: {
  kind: Exclude<BackdropScene, "none" | "aurora">;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const scene =
      kind === "ascii-wave"
        ? waveScene()
        : kind === "ascii-rain"
          ? rainScene()
          : snowScene();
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

/** A slow interference field: bright accent crests, quiet troughs, empty where the waves cancel. */
function waveScene(): Scene {
  const RAMP = ["·", ":", "-", "=", "+", "*", "#", "@"];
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
      ctx.font = `13px ${MONO}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const peak = p.dark ? 0.5 : 0.42;
      // Canvas normalises fillStyle to lowercase hex, so compare against the same form.
      const crest = hex(
        p.dark ? mix(p.accent, [255, 255, 255], 0.28) : p.accent,
      );
      const body = hex(p.accent);
      const trough = hex(mix(p.muted, p.accent, 0.3));
      const cx = cols / 2;
      const cy = rows / 2;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const v =
            Math.sin(x * 0.11 + t * 0.55) +
            Math.sin(y * 0.16 - t * 0.42) +
            Math.sin((x + y) * 0.06 + t * 0.3) +
            Math.sin(Math.hypot(x - cx, y - cy) * 0.12 - t * 0.5);
          const n = (v + 4) / 8; // 0..1
          if (n < 0.36) continue;
          const k = (n - 0.36) / 0.64;
          const glyph =
            RAMP[Math.min(RAMP.length - 1, Math.floor(k * RAMP.length))];
          const color = k > 0.72 ? crest : k > 0.42 ? body : trough;
          if (ctx.fillStyle !== color) ctx.fillStyle = color;
          // Crests climb faster than troughs, so the wave reads as a shape, not a texture.
          ctx.globalAlpha = 0.04 + k * k * peak + k * 0.08;
          ctx.fillText(glyph, x * CELL_W, y * CELL_H);
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}

/** Falling glyph columns at two depths: small and faint far away, crisp with a lit head up close. */
function rainScene(): Scene {
  const GLYPHS = ["0", "1", "·", ":", "+", "∘", "░"];
  type Layer = {
    cell: number;
    font: number;
    density: number;
    speed: [number, number];
    alpha: number;
    glow: boolean;
  };
  const LAYERS: Layer[] = [
    {
      cell: 13,
      font: 11,
      density: 0.3,
      speed: [0.9, 2],
      alpha: 0.45,
      glow: false,
    },
    {
      cell: 20,
      font: 15,
      density: 0.2,
      speed: [1.6, 3.4],
      alpha: 1,
      glow: true,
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
      const peak = p.dark ? 0.55 : 0.42;
      const head = p.dark
        ? mix(p.accent, [255, 255, 255], 0.55)
        : mix(p.accent, [0, 0, 0], 0.1);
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
            if (j === 0) {
              if (L.glow) {
                ctx.shadowColor = rgba(p.accent, p.dark ? 0.9 : 0.5);
                ctx.shadowBlur = 10;
              }
              ctx.fillStyle = rgba(head, Math.min(1, peak * 1.6 * L.alpha));
              ctx.fillText(GLYPHS[pick], x, y);
              ctx.shadowBlur = 0;
            } else {
              const fade = Math.exp((-3.4 * j) / d.length);
              ctx.fillStyle = rgba(p.accent, peak * L.alpha * fade);
              ctx.fillText(GLYPHS[pick], x, y);
            }
          }
        }
      }
    },
  };
}

/** A soft round light, drawn once into a small canvas and stamped for every flake. */
function glowSprite(
  core: Rgb,
  halo: Rgb,
  stops: readonly (readonly [number, number])[],
): HTMLCanvasElement {
  const S = 64;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d");
  if (!g) return c;
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  for (const [at, a] of stops) {
    grad.addColorStop(at, rgba(mix(core, halo, Math.min(1, at * 1.6)), a));
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  return c;
}

/** A four-point glint: two thin tapered beams and a small bright heart. */
function starSprite(color: Rgb): HTMLCanvasElement {
  const S = 64;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d");
  if (!g) return c;
  const m = S / 2;
  const glow = g.createRadialGradient(m, m, 0, m, m, m * 0.5);
  glow.addColorStop(0, rgba(color, 0.55));
  glow.addColorStop(1, rgba(color, 0));
  g.fillStyle = glow;
  g.fillRect(0, 0, S, S);
  g.fillStyle = rgba(color, 1);
  for (const [lx, ly] of [
    [m, 3],
    [3, m],
  ]) {
    const vertical = lx === m;
    g.beginPath();
    if (vertical) {
      g.moveTo(m, ly);
      g.quadraticCurveTo(m + 2.2, m, m, S - ly);
      g.quadraticCurveTo(m - 2.2, m, m, ly);
    } else {
      g.moveTo(lx, m);
      g.quadraticCurveTo(m, m + 2.2, S - lx, m);
      g.quadraticCurveTo(m, m - 2.2, lx, m);
    }
    g.fill();
  }
  return c;
}

/**
 * Snow at three depths, each a pre-rendered soft light: big faint bokeh far away, soft mid flakes,
 * and small crisp near flakes with a halo. All three ride one slow gusting wind, scaled by depth so
 * the layers part as they fall, and a handful of starlight glints come and go above them.
 */
function snowScene(): Scene {
  type Tier = 0 | 1 | 2; // far, mid, near
  type Flake = {
    tier: Tier;
    x: number;
    y: number;
    size: number;
    alpha: number;
    speed: number;
    sway: number;
    freq: number;
    phase: number;
  };
  const TIERS = [
    // share, diameter px, alpha, fall px/s, sway px, wind factor
    {
      share: 0.42,
      size: [8, 16],
      alpha: [0.1, 0.2],
      fall: [7, 13],
      sway: 10,
      wind: 0.35,
    },
    {
      share: 0.36,
      size: [5, 8],
      alpha: [0.4, 0.62],
      fall: [16, 26],
      sway: 16,
      wind: 0.7,
    },
    {
      share: 0.22,
      size: [7, 11],
      alpha: [0.8, 1],
      fall: [30, 46],
      sway: 24,
      wind: 1,
    },
  ] as const;
  const STARS = 7;
  let flakes: Flake[] = [];
  let sprites: HTMLCanvasElement[] = [];
  let star: HTMLCanvasElement | null = null;
  let spriteDark: boolean | null = null;
  let w = 0;
  let h = 0;
  let windX = 0;

  const between = (r: readonly [number, number]) =>
    r[0] + Math.random() * (r[1] - r[0]);

  const make = (tier: Tier, initial: boolean): Flake => {
    const T = TIERS[tier];
    return {
      tier,
      x: Math.random() * w,
      y: initial ? Math.random() * h : -T.size[1],
      size: between(T.size),
      alpha: between(T.alpha),
      speed: between(T.fall),
      sway: T.sway * (0.5 + Math.random()),
      freq: 0.2 + Math.random() * 0.45,
      phase: Math.random() * Math.PI * 2,
    };
  };

  const build = (dark: boolean) => {
    // White light on dark; on a light canvas white vanishes, so the flakes take a cool winter blue.
    const core: Rgb = dark ? [255, 255, 255] : [150, 180, 222];
    const halo: Rgb = dark ? [196, 222, 255] : [170, 198, 236];
    sprites = [
      // Bokeh: a flat soft disc with a feathered edge.
      glowSprite(core, halo, [
        [0, 0.8],
        [0.45, 0.6],
        [0.8, 0.22],
        [1, 0],
      ]),
      // Mid: soft core fading out.
      glowSprite(core, halo, [
        [0, 1],
        [0.3, 0.75],
        [0.65, 0.18],
        [1, 0],
      ]),
      // Near: a crisp bright core inside a wide faint halo.
      glowSprite(core, halo, [
        [0, 1],
        [0.2, 1],
        [0.3, 0.45],
        [0.55, 0.12],
        [1, 0],
      ]),
    ];
    star = starSprite(dark ? [255, 250, 235] : [150, 175, 215]);
    spriteDark = dark;
  };

  return {
    resize(nw, nh) {
      w = nw;
      h = nh;
      const total = Math.min(220, Math.round((w * h) / 6500));
      const next: Flake[] = [];
      TIERS.forEach((T, i) => {
        const count = Math.round(total * T.share);
        const have = flakes.filter((f) => f.tier === i).slice(0, count);
        while (have.length < count) have.push(make(i as Tier, true));
        next.push(...have);
      });
      // Far first, near last, so nearer snow paints over the farther.
      flakes = next;
    },
    draw(ctx, t, dt, p) {
      if (spriteDark !== p.dark) build(p.dark);
      // One wind for the whole scene: a slow drift to the right with gusts on top.
      const gust = 6 + Math.sin(t * 0.07) * 9 + Math.sin(t * 0.23 + 1.3) * 4;
      windX += gust * dt;

      // Starlight glints, each in a new place every time it fades out.
      if (star) {
        for (let i = 0; i < STARS; i++) {
          const period = 4 + (hash(i * 31 + 7) % 400) / 100;
          const phase = (t + (hash(i * 97) % 1000) / 100) / period;
          const cycle = Math.floor(phase);
          const s = Math.sin((phase - cycle) * Math.PI);
          const a = s ** 6;
          if (a < 0.02) continue;
          const seed = hash(i * 7919 + cycle * 104729);
          const sx = (seed % 10000) / 10000;
          const sy = ((seed >>> 8) % 10000) / 10000;
          const size = 9 + (seed % 7);
          ctx.globalAlpha = a * (p.dark ? 0.85 : 0.6);
          ctx.drawImage(
            star,
            sx * w - size / 2,
            sy * h * 0.6 - size / 2,
            size,
            size,
          );
        }
      }

      for (const f of flakes) {
        f.y += f.speed * dt;
        if (f.y > h + f.size) {
          Object.assign(f, make(f.tier, false));
          continue;
        }
        const T = TIERS[f.tier];
        const x =
          ((((f.x + windX * T.wind + Math.sin(t * f.freq + f.phase) * f.sway) %
            (w + 20)) +
            w +
            20) %
            (w + 20)) -
          10;
        ctx.globalAlpha = f.alpha * (p.dark ? 1 : 0.85);
        ctx.drawImage(
          sprites[f.tier],
          x - f.size / 2,
          f.y - f.size / 2,
          f.size,
          f.size,
        );
      }
      ctx.globalAlpha = 1;
    },
  };
}
