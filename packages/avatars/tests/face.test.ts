import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toPoints } from "../src/bot/shape";
import {
  BotAvatar,
  BotEngine,
  EXPRESSIONS,
  FACE_STYLES,
  RAYON,
  renderFaceLayer,
  SHAPE_BY_ID,
  SHAPES,
  STATES,
} from "../src/index";

describe("renderFaceLayer — expressive face styles", () => {
  test("renders all 4 face styles cleanly with zero filters/masks and no NaN", () => {
    const engine = new BotEngine(RAYON, "idle");
    const frame = engine.sample(0);

    for (const faceStyle of FACE_STYLES) {
      const html = renderToStaticMarkup(
        createElement(
          "svg",
          null,
          renderFaceLayer({
            frame,
            faceStyle,
            expression: "neutre",
            inkColor: "#141418",
            size: 64,
            simplify: false,
          }),
        ),
      );

      expect(html).toContain('data-layer="face"');
      expect(html).toContain(`data-face-style="${faceStyle}"`);
      expect(html).not.toContain("<filter");
      expect(html).not.toContain("<mask");
      expect(html).not.toContain("NaN");
      expect(html).not.toContain("Infinity");
    }
  });

  test("oval renders crisp #14151D pill eyes with #FFFFFF twinkle catchlight and hides catchlight on blink/light-ink", () => {
    const engine = new BotEngine(RAYON, "idle");
    const frame = engine.sample(0);
    const html = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame,
          faceStyle: "oval",
          expression: "neutre",
          inkColor: "#14151D",
          size: 64,
          simplify: false,
        }),
      ),
    );

    expect(html).toContain('data-face-style="oval"');
    expect(html).toContain('fill="#14151D"');
    expect(html).toContain('data-part="catchlight"');
    expect(html).toContain('fill="#FFFFFF"');
    expect((html.match(/<path /g) ?? []).length).toBe(2);
    expect((html.match(/data-part="catchlight"/g) ?? []).length).toBe(2);

    // Blinking hides the catchlight so closed lids stay clean
    const closedFrame = {
      ...frame,
      eyes: frame.eyes.map((e) => ({ ...e, open: 0.08 })),
    };
    const closedHtml = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame: closedFrame,
          faceStyle: "oval",
          expression: "neutre",
          inkColor: "#14151D",
          size: 64,
          simplify: false,
        }),
      ),
    );
    expect(closedHtml).not.toContain('data-part="catchlight"');

    // Light ink (on dark bodies) omits redundant white-on-white catchlight
    const lightInkHtml = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame,
          faceStyle: "oval",
          expression: "neutre",
          inkColor: "#fafafa",
          size: 64,
          simplify: false,
        }),
      ),
    );
    expect(lightInkHtml).toContain('fill="#fafafa"');
    expect(lightInkHtml).not.toContain('data-part="catchlight"');
  });

  test("kaomoji renders curved eyes + w-mouth and omits w-mouth when simplify is true", () => {
    const engine = new BotEngine(RAYON, "idle");
    const frame = engine.sample(0);

    const fullHtml = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame,
          faceStyle: "kaomoji",
          expression: "neutre",
          inkColor: "#141418",
          size: 64,
          simplify: false,
        }),
      ),
    );
    expect(fullHtml).toContain('data-part="curved-eye"');
    expect(fullHtml).toContain('data-part="kaomoji-mouth"');

    const smallHtml = renderToStaticMarkup(
      createElement(BotAvatar, {
        size: 18,
        faceStyle: "kaomoji",
        frozenAt: 0,
      }),
    );
    expect(smallHtml).toContain('data-face-style="kaomoji"');
    expect(smallHtml).toContain('data-part="curved-eye"');
    expect(smallHtml).not.toContain('data-part="kaomoji-mouth"');
  });

  test("kaomoji mouth tracks gaze midpoint and roll when head turns", () => {
    const engine = new BotEngine(RAYON, "idle");
    const leftLook = engine.sample(0);
    engine.setLook(
      { yaw: -30, pitch: -10, mix: 1, spin: 0, wander: 0 },
      0,
      0.01,
    );
    const rightLook = engine.sample(0.5);

    const htmlA = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame: leftLook,
          faceStyle: "kaomoji",
          expression: "neutre",
          inkColor: "#141418",
          size: 64,
          simplify: false,
        }),
      ),
    );
    const htmlB = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame: rightLook,
          faceStyle: "kaomoji",
          expression: "neutre",
          inkColor: "#141418",
          size: 64,
          simplify: false,
        }),
      ),
    );

    const mouthTransformA = htmlA.match(
      /data-part="kaomoji-mouth"[^>]*transform="([^"]+)"/,
    )?.[1];
    const mouthTransformB = htmlB.match(
      /data-part="kaomoji-mouth"[^>]*transform="([^"]+)"/,
    )?.[1];

    expect(mouthTransformA).toBeDefined();
    expect(mouthTransformB).toBeDefined();
    expect(mouthTransformA).not.toBe(mouthTransformB);
  });

  test("terminal renders curved eyes + >_ prompt, respects blink, and omits >_ below 24px", () => {
    const engine = new BotEngine(RAYON, "idle");
    const openFrame = engine.sample(0);

    const fullHtml = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame: openFrame,
          faceStyle: "terminal",
          expression: "neutre",
          inkColor: "#141418",
          size: 64,
          simplify: false,
        }),
      ),
    );
    expect(fullHtml).toContain('data-part="curved-eye"');
    expect(fullHtml).toContain('data-part="terminal-prompt"');

    // Blink frame (t = 1.48s is mid-blink in BLINKS calendar)
    const blinkFrame = engine.sample(1.48);
    expect(blinkFrame.eyes[0]!.open).toBeLessThan(0.5);
    const blinkHtml = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame: blinkFrame,
          faceStyle: "terminal",
          expression: "neutre",
          inkColor: "#141418",
          size: 64,
          simplify: false,
        }),
      ),
    );
    expect(blinkHtml).toContain('data-part="curved-eye"');
    expect(blinkHtml).not.toContain("NaN");

    // Below 24px omits >_ prompt
    const tinyHtml = renderToStaticMarkup(
      createElement(BotAvatar, {
        size: 16,
        faceStyle: "terminal",
        frozenAt: 0,
      }),
    );
    expect(tinyHtml).toContain('data-face-style="terminal"');
    expect(tinyHtml).not.toContain('data-part="terminal-prompt"');
  });

  test("glossy renders crisp white catchlight on open eyes and hides it during blink", () => {
    const engine = new BotEngine(RAYON, "idle");
    const openFrame = engine.sample(0);

    const openHtml = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame: openFrame,
          faceStyle: "glossy",
          expression: "neutre",
          inkColor: "#141418",
          size: 64,
          simplify: false,
        }),
      ),
    );
    expect(openHtml).toContain('data-part="catchlight"');
    expect(openHtml).toContain('fill="#FFFFFF"');
    expect(openHtml).toContain('data-part="catchlight-secondary"');

    // Simplified (< 24px) keeps primary catchlight, drops secondary glint
    const tinyHtml = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame: openFrame,
          faceStyle: "glossy",
          expression: "neutre",
          inkColor: "#141418",
          size: 18,
          simplify: true,
        }),
      ),
    );
    expect(tinyHtml).toContain('data-part="catchlight"');
    expect(tinyHtml).not.toContain('data-part="catchlight-secondary"');

    // Closed eye hides catchlight
    const closedFrame = {
      ...openFrame,
      eyes: openFrame.eyes.map((e) => ({ ...e, open: 0.08 })),
    };
    const closedHtml = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFaceLayer({
          frame: closedFrame,
          faceStyle: "glossy",
          expression: "neutre",
          inkColor: "#141418",
          size: 64,
          simplify: false,
        }),
      ),
    );
    expect(closedHtml).not.toContain('data-part="catchlight"');
  });

  test("returns null for states without eyes (e.g. thinking, sleep)", () => {
    const engine = new BotEngine(RAYON, "sleep");
    const frame = engine.sample(0.5);
    expect(frame.eyes.length).toBe(0);
    for (const faceStyle of FACE_STYLES) {
      const node = renderFaceLayer({
        frame,
        faceStyle,
        expression: "neutre",
        inkColor: "#14151D",
        size: 64,
        simplify: false,
      });
      expect(node).toBeNull();
    }
  });

  test("eye matrices stay shear-free across all expressions, live states, and cursor gazes", () => {
    const checkShear = (matrix: string, open: number) => {
      const m = matrix
        .match(/matrix\(([^)]+)\)/)?.[1]
        ?.split(",")
        .map(Number);
      expect(m).toBeDefined();
      expect(m?.length).toBe(6);
      const [a, b, c, d] = m!;
      // Undo screen-space vertical blink squash `open` before checking 2D orthogonality
      const b0 = b! / open;
      const d0 = d! / open;
      // Orthogonal columns => zero 2D parallelogram shear (within 2-decimal rounding)
      expect(Math.abs(a! * c! + b0 * d0)).toBeLessThan(0.03);
    };

    for (const expr of EXPRESSIONS) {
      const engine = new BotEngine(RAYON, "idle", null, expr);
      const frame = engine.sample(0);
      for (const eye of frame.eyes) {
        checkShear(eye.matrix, eye.open);
        expect(Math.abs(eye.tilt)).toBeLessThanOrEqual(12);
      }
    }

    for (const def of STATES) {
      const engine = new BotEngine(RAYON, def.id);
      const frame = engine.sample(0.4);
      for (const eye of frame.eyes) {
        checkShear(eye.matrix, eye.open);
      }
    }
  });

  test("narrow silhouettes (candle, x-mark, goutte, triangle, capsule) clamp eyes comfortably inside the body at 24px-64px", () => {
    const distToContour = (
      pts: Array<{ x: number; y: number }>,
      x: number,
      y: number,
    ) => {
      let best = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l2 = dx * dx + dy * dy;
        const t =
          l2 > 0
            ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2))
            : 0;
        const d = Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
        if (d < best) best = d;
      }
      return best;
    };

    const circle = SHAPE_BY_ID.get("circle")!;
    const candle = SHAPE_BY_ID.get("candle")!;
    const circleEyes = new BotEngine(RAYON, "idle", circle.radii).sample(
      0,
    ).eyes;
    const candleEyes = new BotEngine(RAYON, "idle", candle.radii).sample(
      0,
    ).eyes;

    // Narrow candle scales eyes down proportionally vs full circle
    expect(candleEyes[0]!.w).toBeLessThan(circleEyes[0]!.w);
    expect(candleEyes[0]!.h).toBeLessThan(circleEyes[0]!.h);
    expect(Math.abs(candleEyes[1]!.x - candleEyes[0]!.x)).toBeLessThan(
      Math.abs(circleEyes[1]!.x - circleEyes[0]!.x),
    );

    // All 14 shapes keep eyes strictly inside the silhouette with positive margin across resting expressions
    for (const shape of SHAPES) {
      for (const exprId of ["neutre", "attentif", "curieux"] as const) {
        const expr = EXPRESSIONS.find((e) => e.id === exprId)!;
        const frame = new BotEngine(RAYON, "idle", shape.radii, expr).sample(0);
        const pts = toPoints(frame.silhouette, RAYON);
        expect(frame.eyes.length).toBe(2);
        for (const eye of frame.eyes) {
          const clearance =
            distToContour(pts, eye.x, eye.y) - Math.max(eye.w, eye.h) / 2;
          expect(clearance).toBeGreaterThan(8);
        }
        // Left & right eyes stay level (no warped asymmetric height offset)
        expect(Math.abs(frame.eyes[1]!.y - frame.eyes[0]!.y)).toBeLessThan(4);
      }
    }

    // Stoki (teal candle) renders crisp dark pill eyes + white twinkle across 24, 28, 32, 64px
    for (const size of [24, 28, 32, 64]) {
      const html = renderToStaticMarkup(
        createElement(BotAvatar, {
          shape: "candle",
          color: "teal",
          finish: "flat",
          size,
          frozenAt: 0,
        }),
      );
      expect(html).toContain('fill="#14151D"');
      expect(html).toContain('data-part="catchlight"');
      expect(html).toContain('fill="#FFFFFF"');
      expect(html).not.toContain("NaN");
    }
  });
});
