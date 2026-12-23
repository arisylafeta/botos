import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { blockAt, totalDuration } from "../src/bot/cycles";
import { blend, closedPath, toPoints } from "../src/bot/shape";
import {
  type AgentStatus,
  avatarFromSeed,
  BloubBot,
  BotAvatar,
  BotEngine,
  contrastInkForColor,
  DEMI_VIEWBOX,
  FINISHES,
  POSES,
  RAYON,
  SEQUENCE,
  SHAPE_BY_ID,
  SHAPES,
  STATES,
  statusToCycle,
} from "../src/index";

describe("BotEngine — 14 measured animation states & radial morphing", () => {
  test("preserves all 14 measured sequence states plus swirl, busy and ponder", () => {
    expect(SEQUENCE.length).toBe(14);
    expect(STATES.length).toBe(17);
    const ids = new Set(STATES.map((s) => s.id));
    for (const id of SEQUENCE) {
      expect(ids.has(id)).toBe(true);
    }
    expect(ids.has("swirl")).toBe(true);
    expect(ids.has("busy")).toBe(true);
    expect(ids.has("ponder")).toBe(true);
  });

  test("every state samples cleanly with valid path, silhouette, gaze, and topVertex", () => {
    for (const def of STATES) {
      const engine = new BotEngine(RAYON, def.id);
      const t = POSES[def.id] ?? 0;
      const frame = engine.sample(t);

      expect(frame.bodyPath.startsWith("M")).toBe(true);
      expect(frame.bodyPath).not.toContain("NaN");
      expect(frame.bodyPath).not.toContain("Infinity");
      expect(frame.scale).toBe(RAYON);
      expect(Number.isFinite(frame.topVertex.x)).toBe(true);
      expect(Number.isFinite(frame.topVertex.y)).toBe(true);
      expect(Number.isFinite(frame.gaze.yaw)).toBe(true);
      expect(Number.isFinite(frame.gaze.pitch)).toBe(true);
      expect(Number.isFinite(frame.gaze.roll)).toBe(true);
      expect(frame.silhouette.radii.length).toBeGreaterThan(0);

      for (const eye of frame.eyes) {
        expect(eye.d.startsWith("M")).toBe(true);
        expect(eye.matrix).not.toContain("NaN");
        expect(Number.isFinite(eye.x)).toBe(true);
        expect(Number.isFinite(eye.y)).toBe(true);
        expect(eye.open).toBeGreaterThan(0);
        expect(eye.side === -1 || eye.side === 1).toBe(true);
      }
    }
  });

  test("sample(t) is pure and deterministic for identical timestamps", () => {
    const engine = new BotEngine(RAYON, "thinking");
    const a = engine.sample(1.25);
    const b = engine.sample(1.25);
    expect(a.bodyPath).toBe(b.bodyPath);
    expect(a.eyes).toEqual(b.eyes);
    expect(a.topVertex).toEqual(b.topVertex);
  });

  test("radial morphing blends smoothly between shapes and states without NaN", () => {
    const circle = SHAPE_BY_ID.get("cercle")!;
    const squircle = SHAPE_BY_ID.get("squircle")!;
    const engine = new BotEngine(RAYON, "idle", circle.radii);

    engine.setShape(squircle.radii, 0);
    const start = engine.sample(0);
    const mid = engine.sample(BotEngine.SHAPE_MORPH / 2);
    const end = engine.sample(BotEngine.SHAPE_MORPH);

    expect(start.bodyPath).not.toBe(mid.bodyPath);
    expect(mid.bodyPath).not.toBe(end.bodyPath);
    expect(mid.bodyPath).not.toContain("NaN");

    // Direct radial silhouette blend
    const silA = { cx: 0, cy: 0, sx: 1, sy: 1, rot: 0, radii: circle.radii };
    const silB = { cx: 0, cy: 0, sx: 1, sy: 1, rot: 0, radii: squircle.radii };
    const blended = blend(silA, silB, 0.5);
    const path = closedPath(toPoints(blended, RAYON));
    expect(path.startsWith("M")).toBe(true);
    expect(path).not.toContain("NaN");

    // State transition morph
    engine.setState("orbit", 1.0);
    const morphing = engine.sample(1.1);
    expect(morphing.bodyPath).not.toContain("NaN");
    expect(morphing.arcs.length).toBeGreaterThan(0);
  });

  test("all shapes keep topVertex within viewBox bounds", () => {
    for (const shape of SHAPES) {
      const engine = new BotEngine(RAYON, "idle", shape.radii);
      const frame = engine.sample(0);
      const dist = Math.hypot(frame.topVertex.x, frame.topVertex.y);
      expect(dist).toBeLessThanOrEqual(DEMI_VIEWBOX);
    }
  });

  test("busy working state performs a lively bounce, wiggle, squash-and-stretch, and gaze sweep", () => {
    const engine = new BotEngine(RAYON, "busy");
    const frames = [0, 0.18, 0.36, 0.54, 0.72, 1.08].map((t) =>
      engine.sample(t),
    );
    const ys = frames.map((f) => f.silhouette.cy);
    const rots = frames.map((f) => f.silhouette.rot);
    const sys = frames.map((f) => f.silhouette.sy);
    const yaws = frames.map((f) => f.gaze.yaw);

    // Distinct vertical bounce, alternating tilt wiggle, squash/stretch, and lively eyes
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.12);
    expect(Math.max(...rots) - Math.min(...rots)).toBeGreaterThan(0.15);
    expect(Math.max(...sys) - Math.min(...sys)).toBeGreaterThan(0.12);
    expect(Math.max(...yaws) - Math.min(...yaws)).toBeGreaterThan(10);
  });

  test("working Option A cycle starts dancing, morphs into 3 wave-hopping dots, and transitions BACK to dancing", () => {
    const cycle = statusToCycle("working");
    const total = totalDuration(cycle);
    expect(cycle.map((b) => b.state)).toEqual(["busy", "thinking"]);

    const engine = new BotEngine(RAYON, cycle[0]!.state);
    let currentBlock = 0;

    const sampleAt = (t: number) => {
      const { index } = blockAt(cycle, t);
      if (index !== currentBlock) {
        engine.setState(cycle[index]!.state, t);
        currentBlock = index;
      }
      return engine.sample(t);
    };

    const maxEyeAlpha = (frame: ReturnType<BotEngine["sample"]>) =>
      frame.eyes.reduce((best, eye) => Math.max(best, eye.alpha), 0);

    // Phase 1: Dancing bot (0 .. 4.4s)
    const dancingStart = sampleAt(1.0);
    expect(engine.state).toBe("busy");
    expect(dancingStart.eyes.length).toBe(2);
    expect(maxEyeAlpha(dancingStart)).toBeGreaterThan(0.5);
    expect(dancingStart.dots.length).toBe(0);

    // Phase 2: Transition into 3 lively wave-hopping dots (4.4 .. 6.2s)
    const dotsEnter = sampleAt(4.45);
    expect(engine.state).toBe("thinking");
    expect(dotsEnter.bodyPath).not.toContain("NaN");

    // Sample across the settled 3-dot window (after the 0.4s morph)
    const dotSamples = [5.0, 5.15, 5.3, 5.45, 5.6, 5.75, 5.9].map((t) =>
      sampleAt(t),
    );
    for (const frame of dotSamples) {
      expect(maxEyeAlpha(frame)).toBeLessThan(0.1);
      // 2 outer dots + middle body dot = 3 dots
      expect(frame.dots.length).toBe(2);
    }
    // Verify lively vertical wave hop and scale pulse (not flat static y=0)
    const midYs = dotSamples.map((f) => f.silhouette.cy);
    const leftYs = dotSamples.map((f) => f.dots[0]!.y);
    const rightRs = dotSamples.map((f) => f.dots[1]!.r);
    expect(Math.max(...midYs) - Math.min(...midYs)).toBeGreaterThan(0.08);
    expect(Math.max(...leftYs) - Math.min(...leftYs)).toBeGreaterThan(8);
    expect(Math.max(...rightRs) - Math.min(...rightRs)).toBeGreaterThan(3);

    // Phase 3: Transition BACK to dancing bot (after t = total = 6.2s)
    sampleAt(total + 0.05);
    expect(engine.state).toBe("busy");
    const backToDancing = sampleAt(total + 0.7);
    expect(engine.state).toBe("busy");
    expect(backToDancing.eyes.length).toBe(2);
    expect(maxEyeAlpha(backToDancing)).toBeGreaterThan(0.5);
    expect(backToDancing.dots.length).toBe(0);

    // Phase 4: Second cycle morphs into 3 dots again cleanly
    sampleAt(total + 4.45);
    expect(engine.state).toBe("thinking");
    const secondDots = sampleAt(total + 5.2);
    expect(maxEyeAlpha(secondDots)).toBeLessThan(0.1);
    expect(secondDots.dots.length).toBe(2);
  });

  test("sidebar dancing mode stays dancing with visible eyes, bounce/tilt, and NEVER turns into 3 dots", () => {
    const cycle = statusToCycle("dancing");
    expect(cycle.map((b) => b.state)).toEqual(["busy"]);

    const engine = new BotEngine(RAYON, cycle[0]!.state);
    let currentBlock = 0;
    const ys: number[] = [];
    const rots: number[] = [];

    // Step across 15 seconds (multiple full cycle durations)
    for (let t = 0; t <= 15; t += 0.25) {
      const { index } = blockAt(cycle, t);
      if (index !== currentBlock) {
        engine.setState(cycle[index]!.state, t);
        currentBlock = index;
      }
      const frame = engine.sample(t);
      const maxAlpha = frame.eyes.reduce(
        (best, eye) => Math.max(best, eye.alpha),
        0,
      );
      expect(engine.state).toBe("busy");
      expect(frame.eyes.length).toBe(2);
      expect(maxAlpha).toBeGreaterThan(0.5);
      expect(frame.dots.length).toBe(0);
      ys.push(frame.silhouette.cy);
      rots.push(frame.silhouette.rot);
    }

    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.12);
    expect(Math.max(...rots) - Math.min(...rots)).toBeGreaterThan(0.15);
  });
});

describe("BotAvatar — direct layered SVG rendering & invariants", () => {
  test("renders zero <filter> and zero <mask> elements across all finishes and states", () => {
    for (const finish of FINISHES) {
      for (const state of [
        "idle",
        "thinking",
        "notify",
        "orbit",
        "burst",
      ] as const) {
        const html = renderToStaticMarkup(
          createElement(BotAvatar, {
            size: 64,
            state,
            finish,
            frozenAt: POSES[state] ?? 0,
          }),
        );
        expect(html).toContain("<svg");
        expect(html).not.toContain("<filter");
        expect(html).not.toContain("<feDropShadow");
        expect(html).not.toContain("<mask");
        expect(html).toContain('data-layer="body"');
      }
    }
  });

  test("uses contrasting face ink directly on body (dark ink on light body, light ink on dark body)", () => {
    expect(contrastInkForColor("#0a0a0c")).toBe("#fafafa");
    expect(contrastInkForColor("#f1efe9")).toBe("#14151D");

    const darkBodyHtml = renderToStaticMarkup(
      createElement(BotAvatar, { color: "encre", frozenAt: 0 }),
    );
    expect(darkBodyHtml).toContain('data-layer="face"');
    expect(darkBodyHtml).toContain('fill="#fafafa"');
    expect(darkBodyHtml).not.toContain('data-part="catchlight"');

    const lightBodyHtml = renderToStaticMarkup(
      createElement(BotAvatar, { color: "creme", frozenAt: 0 }),
    );
    expect(lightBodyHtml).toContain('data-layer="face"');
    expect(lightBodyHtml).toContain('fill="#14151D"');
    expect(lightBodyHtml).toContain('data-part="catchlight"');
    expect(lightBodyHtml).toContain('fill="#FFFFFF"');
  });

  test("scopes SVG <defs> IDs uniquely with React useId() across multiple instances", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(BotAvatar, { state: "orbit", frozenAt: POSES.orbit }),
        createElement(BotAvatar, { state: "orbit", frozenAt: POSES.orbit }),
      ),
    );
    const ids = [...html.matchAll(/<linearGradient[^>]*id="([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("BloubBot alias renders identically to BotAvatar for a frozen frame", () => {
    const a = renderToStaticMarkup(
      createElement(BotAvatar, { size: 96, shape: "squircle", frozenAt: 0.5 }),
    );
    const b = renderToStaticMarkup(
      createElement(BloubBot, { size: 96, shape: "squircle", frozenAt: 0.5 }),
    );
    expect(a).toBe(b);
  });

  test("avatarFromSeed is deterministic and excludes capsule", () => {
    const first = avatarFromSeed("agent-alpha");
    const second = avatarFromSeed("agent-alpha");
    expect(first).toEqual(second);

    for (let i = 0; i < 64; i++) {
      const style = avatarFromSeed(`seed-${i}`);
      expect(style.shape).not.toBe("capsule");
    }
  });

  test("statusToCycle returns valid blocks for every AgentStatus", () => {
    const statuses: AgentStatus[] = [
      "idle",
      "thinking",
      "working",
      "dancing",
      "speaking",
      "error",
      "sleeping",
    ];
    for (const status of statuses) {
      const blocks = statusToCycle(status);
      expect(blocks.length).toBeGreaterThan(0);
      expect(blocks[0]!.duration).toBeGreaterThan(0);
    }
  });
});
