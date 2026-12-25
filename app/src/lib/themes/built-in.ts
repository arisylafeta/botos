import type { BotOSThemePack, ThemeTokenSet } from "./schema";

/*
 * The packs BotOS ships. Each one is a full `botos-theme/v1` document, the same shape a person can
 * export, edit and import, so the built-ins double as worked examples. `app/tests/theme-packs.test.ts`
 * holds each to the schema and to WCAG AA (>= 4.5:1) for body text, muted text and primary buttons.
 */

export const alpineDither: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "alpine-dither",
  name: "Alpine Dither",
  author: "Supabots",
  description: "Halftone alpine peak over misty slate blue and frosted glass.",
  tokens: {
    dark: {
      background: "#12171e",
      sidebar: "#0d1218",
      card: "#1b222c",
      foreground: "#eef3f8",
      mutedForeground: "#9aa9ba",
      primary: "#93c5fd",
      primaryForeground: "#0c141d",
      ring: "#93c5fd",
      border: "rgb(190 215 240 / 10%)",
      sidebarAccent: "#212b38",
    },
    light: {
      background: "#eef2f6",
      sidebar: "#e3e9f0",
      card: "#e5ebf2",
      foreground: "#131b24",
      mutedForeground: "#475769",
      primary: "#2563eb",
      primaryForeground: "#ffffff",
      ring: "#2563eb",
      border: "rgb(30 55 85 / 12%)",
      sidebarAccent: "#d3dde8",
    },
  },
  backdrop: { engine: "alpine-dither", intensity: 0.45, speed: 0.5 },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const iosFrost: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "ios-frost",
  name: "iOS Frost",
  author: "Supabots",
  description:
    "Serene iOS-inspired glacial atmosphere over crisp tempered glass.",
  tokens: {
    dark: {
      background: "#0d131c",
      sidebar: "#090e16",
      card: "#151e2b",
      foreground: "#f0f5fb",
      mutedForeground: "#9fb0c5",
      primary: "#60a5fa",
      primaryForeground: "#071324",
      ring: "#60a5fa",
      border: "rgb(200 225 255 / 11%)",
      sidebarAccent: "#1b2636",
    },
    light: {
      background: "#f2f6fb",
      sidebar: "#e7eef7",
      card: "#eaf0f8",
      foreground: "#0f172a",
      mutedForeground: "#435368",
      primary: "#0066cc",
      primaryForeground: "#ffffff",
      ring: "#0066cc",
      border: "rgb(20 50 90 / 11%)",
      sidebarAccent: "#d7e2f0",
    },
  },
  backdrop: {
    engine: "ios-frost",
    intensity: 0.45,
    speed: 0.45,
    accentHex: "#7dd3fc",
    accentHexLight: "#38bdf8",
  },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const pixelRidge: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "pixel-ridge",
  name: "Pixel Ridge",
  author: "Supabots",
  description:
    "Crisp 8-bit dithered mountain skyline under subtle pixel stars.",
  tokens: {
    dark: {
      background: "#101422",
      sidebar: "#0b0e1a",
      card: "#181e30",
      foreground: "#edf2fc",
      mutedForeground: "#9ca8c8",
      primary: "#7dd3fc",
      primaryForeground: "#091522",
      ring: "#7dd3fc",
      border: "rgb(180 205 255 / 11%)",
      sidebarAccent: "#202840",
    },
    light: {
      background: "#eef3fa",
      sidebar: "#e2eaf5",
      card: "#e5edf7",
      foreground: "#141a2b",
      mutedForeground: "#46516d",
      primary: "#1d4ed8",
      primaryForeground: "#ffffff",
      ring: "#1d4ed8",
      border: "rgb(30 45 95 / 12%)",
      sidebarAccent: "#d3ddf0",
    },
  },
  backdrop: {
    engine: "pixel-ridge",
    intensity: 0.48,
    speed: 0.5,
    accentHex: "#a5b4fc",
    accentHexLight: "#6366f1",
  },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const dither: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "dither",
  name: "Dither",
  author: "Supabots",
  description: "Ordered Bayer halftone swells in amber over warm espresso.",
  tokens: {
    dark: {
      background: "#181411",
      sidebar: "#120e0b",
      card: "#221c17",
      foreground: "#f4ede2",
      mutedForeground: "#b0a493",
      primary: "#f59e0b",
      primaryForeground: "#1a1206",
      ring: "#f59e0b",
      border: "rgb(255 230 200 / 9%)",
      sidebarAccent: "#2c231b",
    },
    light: {
      background: "#f5efe4",
      sidebar: "#eae1d0",
      card: "#ebe3d4",
      foreground: "#1d1713",
      mutedForeground: "#5e5242",
      primary: "#b45309",
      primaryForeground: "#ffffff",
      ring: "#b45309",
      border: "rgb(90 60 20 / 13%)",
      sidebarAccent: "#ddd1bb",
    },
  },
  backdrop: { engine: "dither", intensity: 0.4, speed: 0.7 },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const faultyTerminal: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "faulty-terminal",
  name: "Faulty Terminal",
  author: "Supabots",
  description:
    "A phosphor glyph matrix on forest obsidian, swept by a slow scanline.",
  tokens: {
    dark: {
      background: "#0a150f",
      sidebar: "#06100a",
      card: "#0f1f16",
      foreground: "#d6f7e0",
      mutedForeground: "#8fb89c",
      primary: "#22c55e",
      primaryForeground: "#03140a",
      ring: "#22c55e",
      border: "rgb(150 255 190 / 9%)",
      sidebarAccent: "#14301f",
    },
    light: {
      background: "#ecf5ee",
      sidebar: "#ddebe0",
      card: "#dfece2",
      foreground: "#0b2416",
      mutedForeground: "#3b5845",
      primary: "#15803d",
      primaryForeground: "#ffffff",
      ring: "#15803d",
      border: "rgb(20 80 40 / 13%)",
      sidebarAccent: "#cbe0cf",
    },
  },
  backdrop: { engine: "faulty-terminal", intensity: 0.4, speed: 0.7 },
  chrome: { composer: "ascii-lip", agentAccessory: "none" },
};

export const darkVeil: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "dark-veil",
  name: "Dark Veil",
  author: "Supabots",
  description: "Silky interference veils drifting through midnight indigo.",
  tokens: {
    dark: {
      background: "#101326",
      sidebar: "#0a0d1d",
      card: "#181c35",
      foreground: "#e9ecfc",
      mutedForeground: "#a0a6d0",
      primary: "#818cf8",
      primaryForeground: "#0b0c1f",
      ring: "#818cf8",
      border: "rgb(170 180 255 / 10%)",
      sidebarAccent: "#20264c",
    },
    light: {
      background: "#eff1fb",
      sidebar: "#e1e5f5",
      card: "#e3e6f6",
      foreground: "#141834",
      mutedForeground: "#4a5080",
      primary: "#4f46e5",
      primaryForeground: "#ffffff",
      ring: "#4f46e5",
      border: "rgb(40 45 120 / 12%)",
      sidebarAccent: "#d0d6f1",
    },
  },
  backdrop: {
    engine: "dark-veil",
    intensity: 0.4,
    speed: 0.6,
    accentHex: "#c084fc",
    accentHexLight: "#9333ea",
  },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const ferrofluid: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "ferrofluid",
  name: "Ferrofluid",
  author: "Supabots",
  description: "Liquid-metal lobes on gunmetal with mercury-cyan rims.",
  tokens: {
    dark: {
      background: "#10151d",
      sidebar: "#0b0f16",
      card: "#18202b",
      foreground: "#e7eff8",
      mutedForeground: "#97a6b9",
      primary: "#38bdf8",
      primaryForeground: "#04131c",
      ring: "#38bdf8",
      border: "rgb(190 220 255 / 9%)",
      sidebarAccent: "#1e2a3a",
    },
    light: {
      background: "#eef2f7",
      sidebar: "#e0e7ef",
      card: "#e2e8f0",
      foreground: "#0e1724",
      mutedForeground: "#46566a",
      primary: "#0369a1",
      primaryForeground: "#ffffff",
      ring: "#0369a1",
      border: "rgb(20 45 75 / 12%)",
      sidebarAccent: "#cfdae6",
    },
  },
  backdrop: { engine: "ferrofluid", intensity: 0.4, speed: 0.7 },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const gradientAscii: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "gradient-ascii",
  name: "Gradient ASCII",
  author: "Supabots",
  description:
    "A harmonic character field blending orchid into cyan over plum.",
  tokens: {
    dark: {
      background: "#151022",
      sidebar: "#0e0a19",
      card: "#1f1831",
      foreground: "#f3ecfb",
      mutedForeground: "#ab9fc6",
      primary: "#c084fc",
      primaryForeground: "#170b24",
      ring: "#c084fc",
      border: "rgb(220 195 255 / 10%)",
      sidebarAccent: "#2b2045",
    },
    light: {
      background: "#f5effb",
      sidebar: "#e8ddf5",
      card: "#eae1f6",
      foreground: "#1e122e",
      mutedForeground: "#594972",
      primary: "#7c3aed",
      primaryForeground: "#ffffff",
      ring: "#7c3aed",
      border: "rgb(80 40 130 / 12%)",
      sidebarAccent: "#d9caef",
    },
  },
  backdrop: {
    engine: "gradient-ascii",
    intensity: 0.4,
    speed: 0.7,
    accentHex: "#22d3ee",
    accentHexLight: "#0891b2",
  },
  chrome: { composer: "ascii-lip", agentAccessory: "none" },
};

export const tokyoNight: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "tokyo-night",
  name: "Tokyo Night",
  author: "Supabots",
  description:
    "Indigo night over a quiet skyline of micro-LED windows in blue and violet.",
  tokens: {
    dark: {
      background: "#1a1b26",
      sidebar: "#13141f",
      card: "#222436",
      foreground: "#c0caf5",
      mutedForeground: "#8790bc",
      primary: "#7aa2f7",
      primaryForeground: "#11131d",
      ring: "#7aa2f7",
      border: "rgba(122, 162, 247, 0.14)",
      sidebarAccent: "#24283b",
    },
    light: {
      background: "#e8eaf2",
      sidebar: "#dce0ec",
      card: "#f5f6fa",
      foreground: "#1e2030",
      mutedForeground: "#505878",
      primary: "#2e5ec4",
      primaryForeground: "#ffffff",
      ring: "#3d7eff",
      border: "rgba(30, 32, 48, 0.11)",
      sidebarAccent: "#cfd5e6",
    },
  },
  backdrop: {
    engine: "tokyo-leds",
    intensity: 0.45,
    speed: 0.7,
    accentHex: "#bb9af7",
    accentHexLight: "#7847bd",
  },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const winterSnowfall: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "winter-snowfall",
  name: "Winter Snowfall",
  author: "Supabots",
  description: "Ice-slate calm, snow on the composer, and hats for every Bot.",
  tokens: {
    dark: {
      background: "#0b1016",
      sidebar: "#070b10",
      card: "#121922",
      foreground: "#eaf2fa",
      mutedForeground: "#94a6b8",
      primary: "#7dd3fc",
      primaryForeground: "#062030",
      ring: "#7dd3fc",
      border: "rgb(200 230 255 / 9%)",
      sidebarAccent: "#18212c",
    },
    light: {
      background: "#f5f8fb",
      sidebar: "#eaf0f6",
      card: "#e8eef5",
      foreground: "#0f1a24",
      mutedForeground: "#4c5f75",
      primary: "#0369a1",
      primaryForeground: "#ffffff",
      ring: "#0284c7",
      border: "rgb(20 50 80 / 10%)",
      sidebarAccent: "#dbe4ee",
    },
  },
  backdrop: { engine: "none", intensity: 0.4, speed: 0.7 },
  chrome: { composer: "snow-cap", agentAccessory: "santa-hat" },
};

export const BUILT_IN_THEME_PACKS: readonly BotOSThemePack[] = [
  alpineDither,
  iosFrost,
  pixelRidge,
  dither,
  faultyTerminal,
  darkVeil,
  ferrofluid,
  gradientAscii,
  tokyoNight,
  winterSnowfall,
];

export const BUILT_IN_IDS: ReadonlySet<string> = new Set(
  BUILT_IN_THEME_PACKS.map((pack) => pack.id),
);

export function findBuiltInPack(id: string): BotOSThemePack | undefined {
  return BUILT_IN_THEME_PACKS.find((pack) => pack.id === id);
}

/**
 * The standard palette from `theme.css`, for drawing the "Default" card's swatch. Kept here as
 * data because, while a pack is active, the live CSS tokens are the pack's, not the default's.
 */
export const DEFAULT_PREVIEW: Record<
  "light" | "dark",
  Pick<ThemeTokenSet, "background" | "sidebar" | "ring" | "foreground">
> = {
  light: {
    background: "#ffffff",
    sidebar: "#f6f6f7",
    ring: "#3291ff",
    foreground: "#111114",
  },
  dark: {
    background: "#101013",
    sidebar: "#0a0a0c",
    ring: "#3291ff",
    foreground: "#f4f4f6",
  },
};
