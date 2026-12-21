import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { REST_GAZE } from "../src/bot/face";
import {
  darkenHex,
  FINISHES,
  lightenHex,
  lightFocus,
  normalizeFinish,
  renderBodySurface,
  renderFinishDefs,
} from "../src/bot/finishes";
import { PROFILE_SAMPLES } from "../src/bot/profiles";
import { DEMI_VIEWBOX, RAYON } from "../src/bot/repere";
import type { Silhouette } from "../src/bot/shape";

const SAMPLE_PATH =
  "M100 0C100 55 55 100 0 100C-55 100 -100 55 -100 0C-100 -55 -55 -100 0 -100C55 -100 100 -55 100 0Z";

const REST_SILHOUETTE: Silhouette = {
  radii: new Array<number>(PROFILE_SAMPLES).fill(1),
  rot: 0,
  cx: 0,
  cy: 0,
  sx: 1,
  sy: 1,
};

const HEX6_RE = /^#[0-9a-f]{6}$/i;

function renderFinishSvg(
  finish: (typeof FINISHES)[number],
  color: string,
  idPrefix: string,
  silhouette: Silhouette = REST_SILHOUETTE,
): string {
  return renderToStaticMarkup(
    createElement(
      "svg",
      {
        viewBox: `${-DEMI_VIEWBOX} ${-DEMI_VIEWBOX} ${DEMI_VIEWBOX * 2} ${DEMI_VIEWBOX * 2}`,
      },
      createElement("defs", null, renderFinishDefs(finish, color, idPrefix)),
      renderBodySurface(finish, color, SAMPLE_PATH, idPrefix, silhouette),
    ),
  );
}

describe("Surface finishes — pure-vector SVG invariants", () => {
  test("both finishes render valid SVG with ZERO <filter> / <feDropShadow> elements", () => {
    const colors = ["#FAF6EA", "#A8F0D1", "#FFC9A3", "#D7C2FF", "#181A24"];

    for (const finish of FINISHES) {
      for (const color of colors) {
        const html = renderFinishSvg(finish, color, "av-test");
        expect(html).toContain("<svg");
        expect(html).toContain('data-layer="body"');
        expect(html).not.toContain("<filter");
        expect(html).not.toContain("<feDropShadow");
        expect(html).not.toContain("<feGaussianBlur");
        expect(html).not.toContain("NaN");
        expect(html).not.toContain("Infinity");
      }
    }
  });

  test("scopes every gradient <defs> ID with idPrefix and avoids collisions across instances", () => {
    for (const finish of ["matte-3d"] as const) {
      const a = renderFinishSvg(finish, "#A8F0D1", "inst-a");
      const b = renderFinishSvg(finish, "#A8F0D1", "inst-b");

      const idsA = [...a.matchAll(/id="([^"]+)"/g)].map((m) => m[1]!);
      const idsB = [...b.matchAll(/id="([^"]+)"/g)].map((m) => m[1]!);

      expect(idsA.length).toBeGreaterThanOrEqual(3);
      expect(idsB.length).toBeGreaterThanOrEqual(3);
      for (const id of idsA) expect(id.startsWith("inst-a-")).toBe(true);
      for (const id of idsB) expect(id.startsWith("inst-b-")).toBe(true);

      const combined = [...idsA, ...idsB];
      expect(new Set(combined).size).toBe(combined.length);

      // Every url(#...) reference in the SVG must match a defined ID
      const refsA = [...a.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!);
      expect(refsA.length).toBeGreaterThanOrEqual(3);
      for (const ref of refsA) {
        expect(idsA).toContain(ref);
      }
    }
  });

  test("emits valid 6-digit hex stop-colors across light (#FAF6EA) and dark (#181A24) colors", () => {
    for (const finish of ["matte-3d"] as const) {
      for (const color of ["#FAF6EA", "#181A24", "#FFC9A3", "#14161E"]) {
        const html = renderFinishSvg(finish, color, "hex-check");
        const stops = [...html.matchAll(/stop-color="([^"]+)"/g)].map(
          (m) => m[1]!,
        );
        expect(stops.length).toBeGreaterThanOrEqual(6);
        for (const stop of stops) {
          expect(HEX6_RE.test(stop)).toBe(true);
        }
      }
    }
  });

  test("matte-3d renders body radialGradient, specular rim, and pure-gradient contact shadow", () => {
    const html = renderFinishSvg("matte-3d", "#FAF6EA", "m3d");
    expect(html).toContain('id="m3d-body-grad"');
    expect(html).toContain('id="m3d-rim-grad"');
    expect(html).toContain('id="m3d-shadow-grad"');
    expect(html).toContain("<ellipse");
    expect(html).toContain('data-layer="shadow"');
    expect(html).toContain('fill="url(#m3d-body-grad)"');
    expect(html).toContain('stroke="url(#m3d-rim-grad)"');
    expect(html).toContain('stroke-width="2.5"');
    expect(html).toContain('opacity="0.65"');

    // Contact shadow stays inside DEMI_VIEWBOX even under downward translation
    const lowSil: Silhouette = { ...REST_SILHOUETTE, cy: 0.9 };
    const lowHtml = renderFinishSvg("matte-3d", "#FAF6EA", "m3d-low", lowSil);
    const cyMatch = lowHtml.match(/<ellipse[^>]*cy="([^"]+)"/);
    const ryMatch = lowHtml.match(/<ellipse[^>]*ry="([^"]+)"/);
    expect(cyMatch).not.toBeNull();
    expect(ryMatch).not.toBeNull();
    expect(Number(cyMatch![1]) + Number(ryMatch![1])).toBeLessThanOrEqual(
      DEMI_VIEWBOX,
    );
  });

  test("exactly two finishes: 3D (matte-3d) and Flat; legacy liquid-glass normalizes to matte-3d", () => {
    expect([...FINISHES]).toEqual(["matte-3d", "flat"]);
    expect(normalizeFinish("liquid-glass")).toBe("matte-3d");
    expect(normalizeFinish("flat")).toBe("flat");
    expect(normalizeFinish(undefined)).toBe("matte-3d");
  });

  test("matte-3d highlight rolls with the head: rest is unchanged, turns shift the focal point smoothly", () => {
    const rest = lightFocus(REST_GAZE);
    expect(rest).toEqual({ cx: 34, cy: 28, fx: 28, fy: 22 });
    const right = lightFocus({ ...REST_GAZE, yaw: REST_GAZE.yaw + 30 });
    const left = lightFocus({ ...REST_GAZE, yaw: REST_GAZE.yaw - 30 });
    const up = lightFocus({ ...REST_GAZE, pitch: REST_GAZE.pitch + 20 });
    expect(right.fx).toBeGreaterThan(rest.fx);
    expect(left.fx).toBeLessThan(rest.fx);
    expect(up.fy).toBeLessThan(rest.fy);
    // subtle: even a huge turn moves the light by a few percent at most
    const extreme = lightFocus({ yaw: 400, pitch: -400, roll: 0 });
    expect(Math.abs(extreme.fx - rest.fx)).toBeLessThanOrEqual(10);
    expect(Math.abs(extreme.fy - rest.fy)).toBeLessThanOrEqual(8.5);

    const html = renderToStaticMarkup(
      createElement(
        "svg",
        null,
        renderFinishDefs("matte-3d", "#B4C8FF", "g", { ...REST_GAZE, yaw: 0 }),
      ),
    );
    expect(html).toContain('id="g-body-grad"');
    expect(html).not.toContain('fx="28%"');
    expect(html).not.toContain("<filter");
  });

  test("flat renders null defs and a single solid path with no gradients or shadow", () => {
    expect(renderFinishDefs("flat", "#FAF6EA", "flat-id")).toBeNull();
    const html = renderFinishSvg("flat", "#FAF6EA", "flat-id");
    expect(html).not.toContain("<radialGradient");
    expect(html).not.toContain("<linearGradient");
    expect(html).not.toContain("<ellipse");
    expect(html).toContain('fill="#faf6ea"');
  });

  test("lightenHex and darkenHex produce valid distinct tones on both cream and dark ink", () => {
    const creamLight = lightenHex("#FAF6EA", 0.5);
    const creamDark = darkenHex("#FAF6EA", 0.85);
    expect(HEX6_RE.test(creamLight)).toBe(true);
    expect(HEX6_RE.test(creamDark)).toBe(true);
    expect(creamLight).not.toBe("#faf6ea");
    expect(creamDark).not.toBe("#faf6ea");

    // Warm cream shadow should stay warm (R > B), not collapse to cold/muddy gray
    const cr = parseInt(creamDark.slice(1, 3), 16);
    const cb = parseInt(creamDark.slice(5, 7), 16);
    expect(cr).toBeGreaterThan(cb);

    const inkLight = lightenHex("#181A24", 0.5);
    const inkDark = darkenHex("#181A24", 0.85);
    expect(HEX6_RE.test(inkLight)).toBe(true);
    expect(HEX6_RE.test(inkDark)).toBe(true);
    expect(inkLight).not.toBe("#181a24");
    expect(inkDark).not.toBe("#181a24");

    // Highlight on dark ink should be visibly lighter than base
    const inkBaseR = 0x18;
    const inkLightR = parseInt(inkLight.slice(1, 3), 16);
    expect(inkLightR).toBeGreaterThan(inkBaseR + 16);

    // Malformed hex falls back safely without throwing or emitting NaN
    expect(HEX6_RE.test(lightenHex("not-a-hex", 0.4))).toBe(true);
    expect(HEX6_RE.test(darkenHex("", 0.4))).toBe(true);
  });

  test("contact shadow rx responds to silhouette squash/stretch", () => {
    const wide = renderFinishSvg("matte-3d", "#A8F0D1", "wide", {
      ...REST_SILHOUETTE,
      sx: 1.2,
    });
    const narrow = renderFinishSvg("matte-3d", "#A8F0D1", "narrow", {
      ...REST_SILHOUETTE,
      sx: 0.7,
    });
    const rxWide = Number(wide.match(/<ellipse[^>]*rx="([^"]+)"/)?.[1]);
    const rxNarrow = Number(narrow.match(/<ellipse[^>]*rx="([^"]+)"/)?.[1]);
    expect(rxWide).toBeGreaterThan(rxNarrow);
    expect(rxWide).toBeLessThanOrEqual(RAYON);
  });
});
