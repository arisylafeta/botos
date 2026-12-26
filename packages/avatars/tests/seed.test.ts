import { describe, expect, test } from "bun:test";
import { deriveSeededBotAvatarDesign } from "../../../shared/bot-avatar-design";
import {
  type AgentStatus,
  avatarFromSeed,
  BotEngine,
  FACE_STYLES,
  minDurationOf,
  RAYON,
  STATE_BY_ID,
  statusToCycle,
  TOPPER_OPTIONS,
} from "../src/index";

describe("avatarFromSeed — deterministic styling & non-pill invariant", () => {
  test("is 100% deterministic for identical seeds", () => {
    for (const seed of ["bot-alpha", "researcher-1", "", "unicode-🤖-seed"]) {
      expect(avatarFromSeed(seed)).toEqual(avatarFromSeed(seed));
    }
  });

  test("never outputs capsule across 200 seeds and uses the consistent Supabots oval eye style", () => {
    const shapes = new Set<string>();
    const colors = new Set<string>();
    const faceStyles = new Set<string>();
    const toppers = new Set<string>();

    for (let i = 0; i < 200; i++) {
      const style = avatarFromSeed(`botos-agent-${i}-${i * 37}`);
      expect(style.shape).not.toBe("capsule");
      expect(style.finish).toBe("matte-3d");
      expect(style.eyewear).toBe("none");
      expect(FACE_STYLES).toContain(style.faceStyle);
      expect(style.faceStyle).toBe("oval");
      expect(TOPPER_OPTIONS).toContain(style.topper);

      shapes.add(style.shape);
      colors.add(style.color);
      faceStyles.add(style.faceStyle);
      toppers.add(style.topper);
    }

    expect(shapes.size).toBeGreaterThanOrEqual(4);
    expect(colors.size).toBeGreaterThanOrEqual(4);
    expect([...faceStyles]).toEqual(["oval"]);
    // the Santa hat is seasonal (Christmas atmosphere), never seeded
    expect(toppers.has("santa-hat")).toBe(false);
    // the seed pool is frozen so existing bot ids keep their derived look as new
    // toppers become selectable
    expect([...toppers].sort()).toEqual(
      ["antenna", "headphones", "none", "tuft"].sort(),
    );
  });

  test("supports partial overrides cleanly", () => {
    const base = avatarFromSeed("planner-bot");
    const overridden = avatarFromSeed("planner-bot", {
      faceStyle: "terminal",
      topper: "tuft",
      eyewear: "shades",
    });

    expect(overridden.shape).toBe(base.shape);
    expect(overridden.color).toBe(base.color);
    expect(overridden.faceStyle).toBe("terminal");
    expect(overridden.topper).toBe("tuft");
    expect(overridden.eyewear).toBe("shades");
  });

  test("stays in exact 1:1 parity with shared/bot-avatar-design across 200 seeds", () => {
    for (let i = 0; i < 200; i++) {
      const seed = `parity-bot-${i}-${i * 19}`;
      const fromAvatars = avatarFromSeed(seed);
      const fromShared = deriveSeededBotAvatarDesign(seed);
      expect(fromAvatars.shape).toBe(fromShared.shape);
      expect(fromAvatars.color).toBe(fromShared.color);
      expect(fromAvatars.finish).toBe(fromShared.finish);
      expect(fromAvatars.eyewear).toBe(fromShared.eyewear);
      expect(fromAvatars.topper).toBe(fromShared.topper);
    }
  });
});

describe("statusToCycle — all 7 AgentStatus choreographies", () => {
  const ALL_STATUSES: AgentStatus[] = [
    "idle",
    "thinking",
    "working",
    "dancing",
    "speaking",
    "error",
    "sleeping",
  ];

  test("returns valid, engine-safe blocks for all 7 AgentStatus values", () => {
    for (const status of ALL_STATUSES) {
      const blocks = statusToCycle(status);
      expect(blocks.length).toBeGreaterThan(0);

      for (const b of blocks) {
        expect(STATE_BY_ID.has(b.state)).toBe(true);
        expect(b.duration).toBeGreaterThanOrEqual(minDurationOf(b.state));

        // Every state in the cycle samples cleanly without NaN
        const engine = new BotEngine(RAYON, b.state);
        const frame = engine.sample(0.4);
        expect(frame.bodyPath.startsWith("M")).toBe(true);
        expect(frame.bodyPath).not.toContain("NaN");
      }
    }
  });

  test("idle and dancing keep the bot's own shape while working and thinking alternate into the 3-dot morph", () => {
    for (const b of statusToCycle("idle")) {
      expect(STATE_BY_ID.get(b.state)?.baseBody).toBe(true);
    }
    expect(statusToCycle("idle").map((b) => b.state)).toEqual(["idle"]);

    const workingBlocks = statusToCycle("working");
    expect(workingBlocks.map((b) => b.state)).toEqual(["busy", "thinking"]);
    expect(workingBlocks[0]?.duration).toBeCloseTo(4.4, 2);
    expect(workingBlocks[1]?.duration).toBeCloseTo(1.8, 2);

    const dancingBlocks = statusToCycle("dancing");
    expect(dancingBlocks.map((b) => b.state)).toEqual(["busy"]);
    for (const b of dancingBlocks) {
      expect(STATE_BY_ID.get(b.state)?.baseBody).toBe(true);
    }

    const thinkingStates = statusToCycle("thinking").map((b) => b.state);
    expect(thinkingStates).toEqual(["ponder", "thinking"]);

    const sleepingStates = statusToCycle("sleeping").map((b) => b.state);
    expect(sleepingStates).toEqual(["sleep"]);

    const errorStates = statusToCycle("error").map((b) => b.state);
    expect(errorStates).toContain("alert");
  });
});
