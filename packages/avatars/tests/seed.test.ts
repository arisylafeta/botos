import { describe, expect, test } from "bun:test";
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
});

describe("statusToCycle — all 6 AgentStatus choreographies", () => {
  const ALL_STATUSES: AgentStatus[] = [
    "idle",
    "thinking",
    "working",
    "speaking",
    "error",
    "sleeping",
  ];

  test("returns valid, engine-safe blocks for all 6 AgentStatus values", () => {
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

  test("idle, working and thinking keep the bot's own shape (baseBody only) and idle never forces a wink", () => {
    for (const status of ["idle", "working", "thinking"] as const) {
      for (const b of statusToCycle(status)) {
        expect(STATE_BY_ID.get(b.state)?.baseBody).toBe(true);
      }
    }
    expect(statusToCycle("idle").map((b) => b.state)).toEqual(["idle"]);

    const workingStates = statusToCycle("working").map((b) => b.state);
    expect(workingStates).toContain("busy");
    expect(workingStates).not.toContain("thinking");

    const thinkingStates = statusToCycle("thinking").map((b) => b.state);
    expect(thinkingStates).toContain("ponder");

    const sleepingStates = statusToCycle("sleeping").map((b) => b.state);
    expect(sleepingStates).toEqual(["sleep"]);

    const errorStates = statusToCycle("error").map((b) => b.state);
    expect(errorStates).toContain("alert");
  });
});
