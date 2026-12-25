import { describe, expect, test } from "bun:test";
import {
  isChatRoute,
  isProseScrimRoute,
} from "../src/components/layout/ambient-backdrop";
import {
  alpineDither,
  amethystRidge,
  BUILT_IN_IDS,
  BUILT_IN_THEME_PACKS,
  findBuiltInPack,
  iosFrost,
  koiAscii,
  LEGACY_THEME_ID_MAP,
  oceanDither,
  pixelRidge,
  sunsetPeak,
} from "../src/lib/themes/built-in";
import { contrastRatio, parseHex } from "../src/lib/themes/color";
import { deriveTokenSet } from "../src/lib/themes/derive";
import {
  BACKDROP_ENGINES,
  type BotOSThemePack,
  BotOSThemePackSchema,
  compileThemePackCss,
  isSafeCssColor,
  parseThemePackJson,
  serializeThemePack,
} from "../src/lib/themes/schema";
import {
  ACTIVE_KEY,
  BOOT_CSS_KEY,
  DEFAULT_CALM_CHAT,
  MOTION_SCALE,
  parseCalmChatBackdrop,
  parseCustomPacks,
  parseMotionLevel,
  readState,
  removeCustomPack,
  resolveActivePackId,
  resolvePack,
  uniquePackId,
  upsertCustomPack,
} from "../src/lib/themes/store";

const withColor = (value: string): string =>
  JSON.stringify({
    ...alpineDither,
    tokens: {
      ...alpineDither.tokens,
      dark: { ...alpineDither.tokens.dark, primary: value },
    },
  });

describe("built-in theme packs", () => {
  test("ship only the 7 curated next-gen generative packs with unique ids", () => {
    expect(BUILT_IN_THEME_PACKS.map((p) => p.id)).toEqual([
      "alpine-dither",
      "sunset-peak",
      "amethyst-ridge",
      "koi-ascii",
      "ocean-dither",
      "pixel-ridge",
      "ios-frost",
    ]);
    expect(BUILT_IN_IDS.size).toBe(BUILT_IN_THEME_PACKS.length);
  });

  test("retains legacy backdrop engine ids in BACKDROP_ENGINES for custom pack compatibility", () => {
    for (const engine of [
      "alpine-dither",
      "sunset-peak",
      "amethyst-ridge",
      "koi-ascii",
      "ocean-dither",
      "pixel-ridge",
      "ios-frost",
      "dither",
      "faulty-terminal",
      "dark-veil",
      "ferrofluid",
      "gradient-ascii",
      "ascii-wave",
      "ascii-rain",
      "tokyo-leds",
    ] as const) {
      expect(BACKDROP_ENGINES).toContain(engine);
    }
  });

  test("migrates all 7 retired built-in theme IDs via findBuiltInPack() and readState()", () => {
    const expectedEntries: ReadonlyArray<readonly [string, string]> = [
      ["dither", "sunset-peak"],
      ["faulty-terminal", "koi-ascii"],
      ["dark-veil", "amethyst-ridge"],
      ["ferrofluid", "ocean-dither"],
      ["gradient-ascii", "pixel-ridge"],
      ["tokyo-night", "amethyst-ridge"],
      ["winter-snowfall", "alpine-dither"],
    ];

    expect(Object.entries(LEGACY_THEME_ID_MAP)).toEqual(
      expectedEntries.map(([k, v]) => [k, v]),
    );

    const storage = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storage.set(key, value);
          },
          removeItem: (key: string) => {
            storage.delete(key);
          },
        },
      },
    });

    try {
      for (const [legacyId, targetId] of expectedEntries) {
        const found = findBuiltInPack(legacyId);
        expect(found?.id).toBe(targetId);
        expect(resolvePack(legacyId, [])?.id).toBe(targetId);

        storage.clear();
        storage.set(ACTIVE_KEY, legacyId);
        const migratedState = readState();
        expect(migratedState.activePackId).toBe(targetId);
        expect(storage.get(ACTIVE_KEY)).toBe(targetId);
        expect(storage.get(BOOT_CSS_KEY)).toContain(
          `/* botos-theme/v1: ${targetId} */`,
        );
      }
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: prevWindow,
      });
    }
  });

  test("custom pack with a retired built-in ID takes precedence over legacy alias map", () => {
    const customTokyo = {
      ...alpineDither,
      id: "tokyo-night",
      name: "Tokyo Night",
      author: "Custom",
    };
    expect(resolvePack("tokyo-night", [customTokyo])?.name).toBe("Tokyo Night");
    expect(resolveActivePackId("tokyo-night", [customTokyo])).toBe(
      "tokyo-night",
    );
  });

  test("exports each of the 7 curated packs with its expected engine and colorway", () => {
    expect(alpineDither.backdrop.engine).toBe("alpine-dither");
    expect(sunsetPeak.backdrop.engine).toBe("sunset-peak");
    expect(sunsetPeak.tokens.dark.background).toBe("#14121b");
    expect(sunsetPeak.tokens.dark.primary).toBe("#fb923c");
    expect(sunsetPeak.tokens.light.background).toBe("#fdf5ee");
    expect(sunsetPeak.tokens.light.primary).toBe("#c2410c");

    expect(amethystRidge.backdrop.engine).toBe("amethyst-ridge");
    expect(amethystRidge.tokens.dark.background).toBe("#13101e");
    expect(amethystRidge.tokens.dark.primary).toBe("#c084fc");
    expect(amethystRidge.tokens.light.background).toBe("#f4f1fa");
    expect(amethystRidge.tokens.light.primary).toBe("#7e22ce");

    expect(koiAscii.backdrop.engine).toBe("koi-ascii");
    expect(koiAscii.name).toBe("Koi Pond");
    expect(koiAscii.tokens.dark.background).toBe("#0c171a");
    expect(koiAscii.tokens.dark.primary).toBe("#2dd4bf");
    expect(koiAscii.tokens.light.background).toBe("#eef6f5");
    expect(koiAscii.tokens.light.primary).toBe("#0f766e");

    expect(oceanDither.backdrop.engine).toBe("ocean-dither");
    expect(oceanDither.name).toBe("Ocean Swell");
    expect(oceanDither.tokens.dark.background).toBe("#0b1420");
    expect(oceanDither.tokens.dark.primary).toBe("#38bdf8");
    expect(oceanDither.tokens.light.background).toBe("#edf4fa");
    expect(oceanDither.tokens.light.primary).toBe("#0369a1");

    expect(pixelRidge.backdrop.engine).toBe("pixel-ridge");
    expect(iosFrost.backdrop.engine).toBe("ios-frost");
  });

  for (const pack of BUILT_IN_THEME_PACKS) {
    test(`${pack.id} passes BotOSThemePackSchema and round-trips cleanly`, () => {
      expect(BACKDROP_ENGINES).toContain(pack.backdrop.engine);
      expect(BotOSThemePackSchema.safeParse(pack).success).toBe(true);
      const roundTrip = parseThemePackJson(serializeThemePack(pack));
      expect(roundTrip.ok).toBe(true);
      if (roundTrip.ok) expect(roundTrip.pack).toEqual(pack);
    });

    for (const mode of ["dark", "light"] as const) {
      test(`${pack.id} (${mode}) meets WCAG AA >= 4.5:1 for text and primary buttons`, () => {
        const t = pack.tokens[mode];
        for (const surface of [
          t.background,
          t.sidebar,
          t.card,
          t.sidebarAccent,
        ]) {
          expect(contrastRatio(t.foreground, surface)).toBeGreaterThanOrEqual(
            4.5,
          );
          expect(
            contrastRatio(t.mutedForeground, surface),
          ).toBeGreaterThanOrEqual(4.5);
        }
        expect(
          contrastRatio(t.primaryForeground, t.primary),
        ).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe("parseThemePackJson", () => {
  test("accepts a serialized pack and fills defaults", () => {
    const { author: _author, chrome: _chrome, ...bare } = alpineDither;
    const result = parseThemePackJson(JSON.stringify(bare));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pack.author).toBe("Custom");
      expect(result.pack.chrome).toEqual({
        composer: "none",
        agentAccessory: "none",
      });
    }
  });

  test("rejects malformed JSON and the wrong schema", () => {
    expect(parseThemePackJson("{ not json").ok).toBe(false);
    expect(parseThemePackJson("").ok).toBe(false);
    expect(
      parseThemePackJson(
        JSON.stringify({ ...alpineDither, $schema: "botos-theme/v2" }),
      ).ok,
    ).toBe(false);
    expect(
      parseThemePackJson(JSON.stringify({ ...alpineDither, id: "Bad Id!" })).ok,
    ).toBe(false);
  });

  test("rejects CSS injection payloads in any colour", () => {
    const payloads = [
      "url(https://evil.example/x.png)",
      "#fff; } body { display: none",
      "red}; body {",
      "@import url(evil.css)",
      "rgb(0 0 0); background: url(x)",
      "expression(alert(1))",
      "</style><script>alert(1)</script>",
      "rgb(0 0 0 /* */)",
      "var(--anything)",
      "red",
    ];
    for (const payload of payloads) {
      const result = parseThemePackJson(withColor(payload));
      expect(result.ok).toBe(false);
      expect(isSafeCssColor(payload)).toBe(false);
    }
  });

  test("accepts every supported colour syntax", () => {
    for (const color of [
      "#abc",
      "#a1b2c3",
      "#a1b2c3cc",
      "rgb(10 20 30)",
      "rgba(10, 20, 30, 0.5)",
      "rgb(255 255 255 / 8%)",
      "hsl(210deg 40% 50%)",
      "oklch(0.7 0.1 250)",
    ]) {
      expect(isSafeCssColor(color)).toBe(true);
      expect(parseThemePackJson(withColor(color)).ok).toBe(true);
    }
  });
});

describe("compileThemePackCss", () => {
  test("emits a :root light block and an html.dark block with every token", () => {
    const css = compileThemePackCss(alpineDither);
    expect(css).toContain(":root");
    expect(css).toContain("html.dark");
    const [light, dark] = css.split("html.dark,");
    expect(light).toContain(
      `--background: ${alpineDither.tokens.light.background};`,
    );
    expect(dark).toContain(
      `--background: ${alpineDither.tokens.dark.background};`,
    );
    for (const token of [
      "--background",
      "--sidebar",
      "--card",
      "--popover",
      "--foreground",
      "--card-foreground",
      "--popover-foreground",
      "--sidebar-foreground",
      "--muted-foreground",
      "--primary",
      "--primary-foreground",
      "--ring",
      "--border",
      "--sidebar-border",
      "--sidebar-accent",
      "--sidebar-accent-foreground",
      "--surface-hover",
      "--surface-pressed",
      "--surface-selected",
      "--glass-float-fill",
    ]) {
      expect(light).toContain(`${token}:`);
      expect(dark).toContain(`${token}:`);
    }
    // Outranks a classic skin's `:root[data-skin]` selectors.
    expect(css).toContain("html:root[data-skin]");
    expect(css).toContain("html.dark:root[data-skin]");
    // Light, dark, and the Matte-glass float fill: three rule blocks, nothing else.
    expect(css.match(/\{/g)?.length).toBe(3);
    expect(css.match(/\}/g)?.length).toBe(3);
    expect(css).toContain('[data-glass-level="matte"]');
  });

  test("refuses to compile a pack with an unsafe colour, even built in code", () => {
    const evil = {
      ...alpineDither,
      tokens: {
        ...alpineDither.tokens,
        light: { ...alpineDither.tokens.light, ring: "red} *{" },
      },
    } as BotOSThemePack;
    expect(() => compileThemePackCss(evil)).toThrow();
  });
});

describe("custom packs", () => {
  const mine: BotOSThemePack = {
    ...alpineDither,
    id: "my-theme",
    name: "My theme",
    author: "Custom",
  };

  test("save, update, delete and export round-trip", () => {
    let list = upsertCustomPack([], mine);
    expect(list.map((p) => p.id)).toEqual(["my-theme"]);

    const renamed = { ...mine, name: "Renamed" };
    list = upsertCustomPack(list, renamed);
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("Renamed");

    // Stored and read back, as localStorage would.
    const restored = parseCustomPacks(JSON.stringify(list));
    expect(restored).toEqual(list);
    expect(resolvePack("my-theme", restored)?.name).toBe("Renamed");
    expect(resolvePack("alpine-dither", restored)?.id).toBe("alpine-dither");
    expect(resolvePack("gone", restored)).toBeNull();

    // Export → import gives the same pack back.
    const json = serializeThemePack(restored[0]);
    const reimported = parseThemePackJson(json);
    expect(reimported.ok).toBe(true);
    if (reimported.ok) expect(reimported.pack).toEqual(restored[0]);

    list = removeCustomPack(list, "my-theme");
    expect(list).toEqual([]);
  });

  test("stored lists drop invalid entries, duplicates and built-in ids", () => {
    const stored = JSON.stringify([
      mine,
      mine,
      { ...mine, id: "alpine-dither" },
      {
        ...mine,
        id: "evil",
        tokens: {
          ...mine.tokens,
          dark: { ...mine.tokens.dark, card: "url(x)" },
        },
      },
      "nonsense",
    ]);
    expect(parseCustomPacks(stored).map((p) => p.id)).toEqual(["my-theme"]);
    expect(parseCustomPacks("{not json")).toEqual([]);
    expect(parseCustomPacks(null)).toEqual([]);
  });

  test("ids are unique against built-ins and other custom packs", () => {
    expect(uniquePackId("Alpine Dither", [])).toBe("alpine-dither-2");
    expect(uniquePackId("My Theme!", [mine])).toBe("my-theme-2");
    expect(uniquePackId("My Theme", [mine], "my-theme")).toBe("my-theme");
    expect(uniquePackId("***", [])).toBe("custom-theme");
  });

  test("Subtle is a whisper and Vivid stays expressive", () => {
    expect(MOTION_SCALE).toEqual({ off: 0, subtle: 0.35, vivid: 0.95 });
  });

  test("motion level falls back to subtle", () => {
    expect(parseMotionLevel("vivid")).toBe("vivid");
    expect(parseMotionLevel("off")).toBe("off");
    expect(parseMotionLevel("loud")).toBe("subtle");
    expect(parseMotionLevel(null)).toBe("subtle");
  });

  test("calm chat backdrop defaults to false and parses stored booleans", () => {
    expect(DEFAULT_CALM_CHAT).toBe(false);
    expect(parseCalmChatBackdrop(null)).toBe(false);
    expect(parseCalmChatBackdrop("true")).toBe(true);
    expect(parseCalmChatBackdrop("false")).toBe(false);
    expect(parseCalmChatBackdrop("invalid")).toBe(false);
  });

  test("isChatRoute matches chat conversations without hiding Home or bot management", () => {
    expect(isChatRoute("/channel/general")).toBe(true);
    expect(isChatRoute("/bot")).toBe(true);
    expect(isChatRoute("/bot/123")).toBe(true);
    expect(isChatRoute("/group/team")).toBe(true);
    expect(isChatRoute("/board")).toBe(false);
    expect(isChatRoute("/bots")).toBe(false);
    expect(isChatRoute("/bots/alpha/setup")).toBe(false);
    expect(isChatRoute("/settings/appearance")).toBe(false);
  });

  test("isProseScrimRoute applies readability scrim on all non-Home routes while keeping Home unmasked", () => {
    expect(isProseScrimRoute("/board")).toBe(false);
    expect(isProseScrimRoute("/")).toBe(false);
    expect(isProseScrimRoute("/channel/ch_1")).toBe(true);
    expect(isProseScrimRoute("/channel/general")).toBe(true);
    expect(isProseScrimRoute("/bot")).toBe(true);
    expect(isProseScrimRoute("/group/team")).toBe(true);
    expect(isProseScrimRoute("/settings")).toBe(true);
    expect(isProseScrimRoute("/settings/appearance")).toBe(true);
    expect(isProseScrimRoute("/skills")).toBe(true);
    expect(isProseScrimRoute("/connections")).toBe(true);
    expect(isProseScrimRoute("/routines")).toBe(true);
    expect(isProseScrimRoute("/memory")).toBe(true);
    expect(isProseScrimRoute("/voice-chats")).toBe(true);
    expect(isProseScrimRoute("/background-agents")).toBe(true);
    expect(isProseScrimRoute("/bots")).toBe(true);
  });
});

describe("visual builder", () => {
  test("derived tokens clear AA and pass the schema for any base", () => {
    const bases = [
      { canvas: "#101013", sidebar: "#0a0a0c", accent: "#3291ff" },
      { canvas: "#ffffff", sidebar: "#f6f6f7", accent: "#ffee00" },
      { canvas: "#777777", sidebar: "#666666", accent: "#888888" },
    ];
    for (const base of bases) {
      for (const mode of ["dark", "light"] as const) {
        const t = deriveTokenSet(base, mode);
        expect(parseHex(t.foreground)).not.toBeNull();
        expect(
          contrastRatio(t.foreground, t.background),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(t.primaryForeground, t.primary),
        ).toBeGreaterThanOrEqual(4.5);
        const pack = {
          ...alpineDither,
          tokens: { ...alpineDither.tokens, [mode]: t },
        };
        expect(BotOSThemePackSchema.safeParse(pack).success).toBe(true);
      }
    }
  });
});
