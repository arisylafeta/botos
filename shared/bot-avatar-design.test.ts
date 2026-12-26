import { describe, expect, test } from "bun:test";
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EYEWEAR,
  BOT_AVATAR_FINISHES,
  BOT_AVATAR_SHAPES,
  BOT_AVATAR_TOPPERS,
  type BotAvatarDesign,
  botAvatarDesignSchema,
  DEFAULT_BOT_AVATAR_DESIGN,
  deriveSeededBotAvatarDesign,
  normalizeBotAvatarFinish,
  parseBotAvatarDesignInput,
  parseStoredBotAvatarDesign,
  randomBotAvatarDesign,
} from "./bot-avatar-design";

describe("botAvatarDesignSchema", () => {
  test("accepts the default design and every valid enum value", () => {
    expect(botAvatarDesignSchema.parse(DEFAULT_BOT_AVATAR_DESIGN)).toEqual(
      DEFAULT_BOT_AVATAR_DESIGN,
    );

    for (const shape of BOT_AVATAR_SHAPES) {
      expect(
        botAvatarDesignSchema.safeParse({
          ...DEFAULT_BOT_AVATAR_DESIGN,
          shape,
        }).success,
      ).toBe(true);
    }
    for (const color of BOT_AVATAR_COLORS) {
      expect(
        botAvatarDesignSchema.safeParse({
          ...DEFAULT_BOT_AVATAR_DESIGN,
          color,
        }).success,
      ).toBe(true);
    }
    for (const finish of BOT_AVATAR_FINISHES) {
      expect(
        botAvatarDesignSchema.safeParse({
          ...DEFAULT_BOT_AVATAR_DESIGN,
          finish,
        }).success,
      ).toBe(true);
    }
    for (const eyewear of BOT_AVATAR_EYEWEAR) {
      expect(
        botAvatarDesignSchema.safeParse({
          ...DEFAULT_BOT_AVATAR_DESIGN,
          eyewear,
        }).success,
      ).toBe(true);
    }
    for (const topper of BOT_AVATAR_TOPPERS) {
      expect(
        botAvatarDesignSchema.safeParse({
          ...DEFAULT_BOT_AVATAR_DESIGN,
          topper,
        }).success,
      ).toBe(true);
    }
  });

  test("rejects invalid shapes, colors, finishes, eyewear, toppers, missing fields, and extra keys", () => {
    const cases: unknown[] = [
      { ...DEFAULT_BOT_AVATAR_DESIGN, shape: "octagon" },
      { ...DEFAULT_BOT_AVATAR_DESIGN, color: "neon-green" },
      { ...DEFAULT_BOT_AVATAR_DESIGN, finish: "liquid-glass" },
      { ...DEFAULT_BOT_AVATAR_DESIGN, eyewear: "monocle" },
      { ...DEFAULT_BOT_AVATAR_DESIGN, topper: "santa-hat" },
      { ...DEFAULT_BOT_AVATAR_DESIGN, extra: "forged" },
      { shape: "circle", color: "sky" },
      "circle",
      42,
      [],
      null,
    ];

    for (const candidate of cases) {
      expect(botAvatarDesignSchema.safeParse(candidate).success).toBe(false);
    }
  });
});

describe("parseBotAvatarDesignInput", () => {
  test("distinguishes absent (undefined), explicit clear (null), valid object, and invalid input", () => {
    expect(parseBotAvatarDesignInput(undefined)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(parseBotAvatarDesignInput(null)).toEqual({
      ok: true,
      value: null,
    });

    const valid: BotAvatarDesign = {
      shape: "candle",
      color: "bull",
      finish: "flat",
      eyewear: "dollar-glasses",
      topper: "crown",
    };
    expect(parseBotAvatarDesignInput(valid)).toEqual({
      ok: true,
      value: valid,
    });

    const invalid = parseBotAvatarDesignInput({
      ...valid,
      shape: "not-a-shape",
    });
    expect(invalid.ok).toBe(false);
  });
});

describe("parseStoredBotAvatarDesign", () => {
  test("normalizes retired liquid-glass finish to matte-3d and drops corrupt entries", () => {
    expect(normalizeBotAvatarFinish("flat")).toBe("flat");
    expect(normalizeBotAvatarFinish("liquid-glass")).toBe("matte-3d");
    expect(normalizeBotAvatarFinish(undefined)).toBe("matte-3d");

    expect(
      parseStoredBotAvatarDesign({
        shape: "cloud",
        color: "mint",
        finish: "liquid-glass",
        eyewear: "visor",
        topper: "halo",
      }),
    ).toEqual({
      shape: "cloud",
      color: "mint",
      finish: "matte-3d",
      eyewear: "visor",
      topper: "halo",
    });

    expect(
      parseStoredBotAvatarDesign({
        shape: "cloud",
        color: "mint",
        finish: "flat",
        eyewear: "monocle",
        topper: "halo",
      }),
    ).toBeNull();
    expect(parseStoredBotAvatarDesign(null)).toBeNull();
    expect(parseStoredBotAvatarDesign("bad")).toBeNull();
  });
});

describe("deriveSeededBotAvatarDesign", () => {
  test("produces deterministic valid matte-3d non-capsule BotAvatarDesign objects across seeds", () => {
    for (const seed of ["knowledge", "stoki", "agent_123", ""]) {
      const a = deriveSeededBotAvatarDesign(seed);
      const b = deriveSeededBotAvatarDesign(seed);
      expect(a).toEqual(b);
      expect(botAvatarDesignSchema.safeParse(a).success).toBe(true);
      expect(a.shape).not.toBe("capsule");
      expect(a.finish).toBe("matte-3d");
      expect(a.eyewear).toBe("none");
    }
  });
});

describe("randomBotAvatarDesign", () => {
  test("defaults to matte-3d non-capsule designs with Web Crypto randomness", () => {
    for (let i = 0; i < 60; i++) {
      const design = randomBotAvatarDesign();
      expect(botAvatarDesignSchema.safeParse(design).success).toBe(true);
      expect(design.shape).not.toBe("capsule");
      expect(design.finish).toBe("matte-3d");
      expect(design.eyewear).toBe("none");
    }
  });

  test("avoids (shape, color) collisions against exclude even across 48 bots", () => {
    const existing: BotAvatarDesign[] = [];
    const pairs = new Set<string>();
    let step = 0;
    const rng = () => {
      step = (step + 37) % 997;
      return step / 997;
    };

    for (let i = 0; i < 48; i++) {
      const next = randomBotAvatarDesign({ exclude: existing, rng });
      expect(botAvatarDesignSchema.safeParse(next).success).toBe(true);
      expect(next.shape).not.toBe("capsule");
      expect(next.finish).toBe("matte-3d");
      const key = `${next.shape}:${next.color}`;
      expect(pairs.has(key)).toBe(false);
      pairs.add(key);
      existing.push(next);
    }
  });

  test("supports seeded deterministic collision avoidance, overrides, and preferNonPill=false", () => {
    const first = randomBotAvatarDesign({ seed: "ops-bot" });
    expect(first).toEqual(deriveSeededBotAvatarDesign("ops-bot"));

    const second = randomBotAvatarDesign({
      seed: "ops-bot",
      exclude: [first],
    });
    expect(`${second.shape}:${second.color}`).not.toBe(
      `${first.shape}:${first.color}`,
    );
    expect(second.finish).toBe("matte-3d");
    expect(second.shape).not.toBe("capsule");

    const overridden = randomBotAvatarDesign({
      seed: "ops-bot",
      overrides: { color: "bull", topper: "crown" },
    });
    expect(overridden.color).toBe("bull");
    expect(overridden.topper).toBe("crown");
    expect(overridden.finish).toBe("matte-3d");

    const capsuleIndex = BOT_AVATAR_SHAPES.indexOf("capsule");
    const allowCapsule = randomBotAvatarDesign({
      preferNonPill: false,
      rng: () => (capsuleIndex + 0.01) / BOT_AVATAR_SHAPES.length,
    });
    expect(allowCapsule.shape).toBe("capsule");
  });

  test("seeded collision avoidance exhausts all 42 curated Tier-1 pairs before spilling to Tier 2", () => {
    const excluded: BotAvatarDesign[] = [];
    const seenPairs = new Set<string>();
    for (let i = 0; i < 42; i++) {
      const next = randomBotAvatarDesign({
        seed: "same-seed",
        exclude: excluded,
      });
      const key = `${next.shape}:${next.color}`;
      expect(seenPairs.has(key)).toBe(false);
      seenPairs.add(key);
      excluded.push(next);
    }
    expect(seenPairs.size).toBe(42);
  });
});
