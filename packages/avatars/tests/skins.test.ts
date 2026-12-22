import { describe, expect, test } from "bun:test";
import { PROFILE_SAMPLES } from "../src/bot/profiles";
import { radiusAtAngle } from "../src/bot/shape";
import {
  BOTOS_SEED_COLORS,
  BOTOS_SEED_SHAPES,
  COLOR_BY_ID,
  COLORS,
  mixHex,
  SHAPE_BY_ID,
  SHAPES,
  type ShapeId,
} from "../src/bot/skins";

const HEX6_RE = /^#[0-9a-f]{6}$/i;

function maxDiff(a: number[], b: number[]): number {
  let peak = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > peak) peak = d;
  }
  return peak;
}

describe("BotOS 5B shapes & analytical radial profiles", () => {
  test("every shape in SHAPES has PROFILE_SAMPLES finite positive radii normalized to <= 1.02", () => {
    expect(SHAPES.length).toBeGreaterThanOrEqual(6);

    for (const shape of SHAPES) {
      expect(shape.radii.length).toBe(PROFILE_SAMPLES);
      let maxR = 0;
      for (const r of shape.radii) {
        expect(Number.isFinite(r)).toBe(true);
        expect(r).toBeGreaterThan(0);
        if (r > maxR) maxR = r;
      }
      expect(maxR).toBeLessThanOrEqual(1.02 + 1e-9);
    }
  });

  test("all 6 BotOS 5B shapes exist and every non-circle shape has distinct geometry", () => {
    const circle = SHAPE_BY_ID.get("circle")!;
    expect(circle).toBeDefined();

    const expectedIds = [
      "squircle",
      "dome",
      "hexagon",
      "diamond",
      "cloud",
      "circle",
    ] as const;

    const shapes = expectedIds.map((id) => {
      const s = SHAPE_BY_ID.get(id);
      expect(s).toBeDefined();
      return s!;
    });

    // Non-circle shapes must differ meaningfully from a unit circle
    for (const s of shapes) {
      if (s.id === "circle") continue;
      expect(maxDiff(s.radii, circle.radii)).toBeGreaterThan(0.05);
    }

    // All 6 BotOS shapes must be pairwise distinct
    for (let i = 0; i < shapes.length; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        expect(maxDiff(shapes[i]!.radii, shapes[j]!.radii)).toBeGreaterThan(
          0.04,
        );
      }
    }
  });

  test("dome has a taller arch crown on top (y < 0) than its flatter bottom base (y > 0)", () => {
    const dome = SHAPE_BY_ID.get("dome")!;
    const topR = radiusAtAngle(dome.radii, -Math.PI / 2);
    const bottomR = radiusAtAngle(dome.radii, Math.PI / 2);
    expect(topR).toBeGreaterThan(bottomR + 0.08);
  });

  test("cloud has 6-lobe scalloped radial modulation", () => {
    const cloud = SHAPE_BY_ID.get("cloud")!;
    const peak = radiusAtAngle(cloud.radii, -Math.PI / 2);
    const valley = radiusAtAngle(cloud.radii, -Math.PI / 2 + Math.PI / 6);
    expect(peak).toBeGreaterThan(valley + 0.06);
  });

  test("all 14 selectable shapes exist, with distinct geometry", () => {
    const ids: ShapeId[] = [
      "squircle",
      "dome",
      "hexagon",
      "diamond",
      "cloud",
      "circle",
      "galet",
      "triangle",
      "goutte",
      "capsule",
      "star",
      "clover",
      "x-mark",
      "candle",
    ];
    expect(SHAPES.map((s) => s.id)).toEqual(ids);
    for (let i = 0; i < SHAPES.length; i++) {
      for (let j = i + 1; j < SHAPES.length; j++) {
        expect(maxDiff(SHAPES[i]!.radii, SHAPES[j]!.radii)).toBeGreaterThan(
          0.04,
        );
      }
    }
  });

  test("x-mark has bold diagonal arms and deep cardinal notches", () => {
    const xMark = SHAPE_BY_ID.get("x-mark")!;
    const arm = radiusAtAngle(xMark.radii, Math.PI / 4);
    const notch = radiusAtAngle(xMark.radii, 0);
    expect(arm).toBeCloseTo(1.02, 2);
    expect(arm).toBeGreaterThan(notch + 0.35);
    expect(notch).toBeGreaterThan(0.45);
  });

  test("candle has slender vertical wicks taller than its rectangular body", () => {
    const candle = SHAPE_BY_ID.get("candle")!;
    const topWick = radiusAtAngle(candle.radii, -Math.PI / 2);
    const bottomWick = radiusAtAngle(candle.radii, Math.PI / 2);
    const sideBody = radiusAtAngle(candle.radii, 0);
    expect(topWick).toBeCloseTo(1.02, 2);
    expect(bottomWick).toBeCloseTo(1.02, 2);
    expect(topWick).toBeGreaterThan(sideBody + 0.35);
    expect(sideBody).toBeGreaterThan(0.5);
  });

  test("star is a plush 4-point sparkle: lobes on the axes, shallow round valleys", () => {
    const star = SHAPE_BY_ID.get("star")!;
    const tip = radiusAtAngle(star.radii, -Math.PI / 2);
    const valley = radiusAtAngle(star.radii, -Math.PI / 4);
    expect(tip).toBeCloseTo(1.02, 2);
    expect(tip).toBeGreaterThan(valley + 0.2);
    // chubby enough that the centred face has room
    expect(Math.min(...star.radii)).toBeGreaterThan(0.7);
  });

  test("clover is a 4-lobe cushion with notches on the axes (unlike the 6-lobe cloud)", () => {
    const clover = SHAPE_BY_ID.get("clover")!;
    const lobe = radiusAtAngle(clover.radii, -Math.PI / 4);
    const notch = radiusAtAngle(clover.radii, -Math.PI / 2);
    expect(lobe).toBeGreaterThan(notch + 0.12);
    for (let k = 0; k < 4; k++) {
      const a = -Math.PI / 4 + (k * Math.PI) / 2;
      expect(radiusAtAngle(clover.radii, a)).toBeCloseTo(lobe, 2);
    }
    expect(Math.min(...clover.radii)).toBeGreaterThan(0.7);
  });

  test("French backwards-compatible aliases resolve cleanly in SHAPE_BY_ID", () => {
    expect(SHAPE_BY_ID.get("cercle")).toBe(SHAPE_BY_ID.get("circle"));
    expect(SHAPE_BY_ID.get("hexagone")).toBe(SHAPE_BY_ID.get("hexagon"));
    expect(SHAPE_BY_ID.get("nuage")).toBe(SHAPE_BY_ID.get("cloud"));

    for (const legacyId of ["galet", "triangle", "goutte", "capsule"]) {
      const s = SHAPE_BY_ID.get(legacyId);
      expect(s).toBeDefined();
      expect(s!.radii.length).toBe(PROFILE_SAMPLES);
    }
  });

  test("BOTOS_SEED_SHAPES stays frozen to the 6 curated 5B shapes (deterministic seeds) and never includes capsule", () => {
    expect(BOTOS_SEED_SHAPES).toEqual([
      "squircle",
      "dome",
      "hexagon",
      "diamond",
      "cloud",
      "circle",
    ]);
    expect((BOTOS_SEED_SHAPES as readonly string[]).includes("capsule")).toBe(
      false,
    );
    for (const id of BOTOS_SEED_SHAPES) {
      expect(SHAPE_BY_ID.has(id)).toBe(true);
    }
  });
});

describe("BotOS 5B color palette & mixHex", () => {
  test("includes the full BotOS 5B palette with exact hex values", () => {
    const expected: Record<string, string> = {
      cream: "#FAF6EA",
      mint: "#A8F0D1",
      apricot: "#FFC9A3",
      lilac: "#D7C2FF",
      sky: "#B4C8FF",
      butter: "#FFE89E",
      coral: "#FFAD99",
      ink: "#181A24",
    };

    for (const [id, hex] of Object.entries(expected)) {
      expect(COLOR_BY_ID.get(id)?.hex.toUpperCase()).toBe(hex);
    }
  });

  test("retains backwards-compatible upstream color IDs in COLOR_BY_ID", () => {
    expect(COLOR_BY_ID.get("encre")?.hex).toBe("#0a0a0c");
    expect(COLOR_BY_ID.get("creme")?.hex).toBe("#f1efe9");
    for (const c of COLORS) {
      expect(HEX6_RE.test(c.hex)).toBe(true);
      expect(COLOR_BY_ID.get(c.id)?.hex).toBe(c.hex);
    }
  });

  test("BOTOS_SEED_COLORS contains the 7 pastel BotOS 5B seed colors", () => {
    expect(BOTOS_SEED_COLORS).toEqual([
      "cream",
      "mint",
      "apricot",
      "lilac",
      "sky",
      "butter",
      "coral",
    ]);
    for (const id of BOTOS_SEED_COLORS) {
      expect(COLOR_BY_ID.has(id)).toBe(true);
    }
  });

  test("mixHex blends accurately and clamps out-of-range t cleanly", () => {
    expect(mixHex("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mixHex("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixHex("#FAF6EA", "#181A24", -0.5)).toBe("#faf6ea");
    expect(mixHex("#FAF6EA", "#181A24", 1.5)).toBe("#181a24");
    expect(HEX6_RE.test(mixHex("#FAF6EA", "#181A24", 0.35))).toBe(true);
  });
});
