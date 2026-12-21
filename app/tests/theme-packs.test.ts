import { describe, expect, test } from "bun:test";
import {
  BUILT_IN_IDS,
  BUILT_IN_THEME_PACKS,
  dither,
  tokyoNight,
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
  MOTION_SCALE,
  parseCustomPacks,
  parseMotionLevel,
  removeCustomPack,
  resolvePack,
  uniquePackId,
  upsertCustomPack,
} from "../src/lib/themes/store";

const withColor = (value: string): string =>
  JSON.stringify({
    ...dither,
    tokens: {
      ...dither.tokens,
      dark: { ...dither.tokens.dark, primary: value },
    },
  });

describe("built-in theme packs", () => {
  test("ship the six engines plus Winter Snowfall, with unique ids", () => {
    expect(BUILT_IN_THEME_PACKS.map((p) => p.id)).toEqual([
      "dither",
      "faulty-terminal",
      "dark-veil",
      "ferrofluid",
      "gradient-ascii",
      "tokyo-night",
      "winter-snowfall",
    ]);
    expect(BUILT_IN_IDS.size).toBe(BUILT_IN_THEME_PACKS.length);
  });

  test("Tokyo Night draws the tokyo-leds engine with a violet second hue per mode", () => {
    expect(BACKDROP_ENGINES).toContain("tokyo-leds");
    expect(tokyoNight.name).toBe("Tokyo Night");
    expect(tokyoNight.backdrop).toEqual({
      engine: "tokyo-leds",
      intensity: 0.45,
      speed: 0.7,
      accentHex: "#bb9af7",
      accentHexLight: "#7847bd",
    });
    expect(tokyoNight.tokens.dark.background).toBe("#1a1b26");
    expect(tokyoNight.tokens.light.background).toBe("#e8eaf2");
    const result = parseThemePackJson(serializeThemePack(tokyoNight));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.pack).toEqual(tokyoNight);
  });

  test("Tokyo Night clears 4.5:1 for every text pair in dark and light", () => {
    for (const mode of ["dark", "light"] as const) {
      const t = tokyoNight.tokens[mode];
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
    }
  });

  for (const pack of BUILT_IN_THEME_PACKS) {
    test(`${pack.id} passes BotOSThemePackSchema`, () => {
      const result = BotOSThemePackSchema.safeParse(pack);
      expect(result.success).toBe(true);
    });

    for (const mode of ["dark", "light"] as const) {
      test(`${pack.id} (${mode}) meets WCAG AA for text and buttons`, () => {
        const t = pack.tokens[mode];
        for (const surface of [t.background, t.sidebar, t.card]) {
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
    const { author: _author, chrome: _chrome, ...bare } = dither;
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
        JSON.stringify({ ...dither, $schema: "botos-theme/v2" }),
      ).ok,
    ).toBe(false);
    expect(
      parseThemePackJson(JSON.stringify({ ...dither, id: "Bad Id!" })).ok,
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
    const css = compileThemePackCss(dither);
    expect(css).toContain(":root");
    expect(css).toContain("html.dark");
    const [light, dark] = css.split("html.dark,");
    expect(light).toContain(`--background: ${dither.tokens.light.background};`);
    expect(dark).toContain(`--background: ${dither.tokens.dark.background};`);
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
      ...dither,
      tokens: {
        ...dither.tokens,
        light: { ...dither.tokens.light, ring: "red} *{" },
      },
    } as BotOSThemePack;
    expect(() => compileThemePackCss(evil)).toThrow();
  });
});

describe("custom packs", () => {
  const mine: BotOSThemePack = {
    ...dither,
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
    expect(resolvePack("dither", restored)?.id).toBe("dither");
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
      { ...mine, id: "dither" },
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
    expect(uniquePackId("Dither", [])).toBe("dither-2");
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
        const pack = { ...dither, tokens: { ...dither.tokens, [mode]: t } };
        expect(BotOSThemePackSchema.safeParse(pack).success).toBe(true);
      }
    }
  });
});
