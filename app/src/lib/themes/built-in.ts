import type { BotOSThemePack, ThemeTokenSet } from "./schema";

/*
 * The curated generative theme packs BotOS ships. Each one is a full `botos-theme/v1` document,
 * the same shape a person can export, edit and import, so the built-ins double as worked examples.
 * `app/tests/theme-packs.test.ts` holds each to the schema and to WCAG AA (>= 4.5:1) for body text,
 * muted text and primary buttons in both dark and light modes.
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

export const sunsetPeak: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "sunset-peak",
  name: "Sunset Peak",
  author: "Supabots",
  description:
    "Warm amber and coral sunset sky dithering into a twilight indigo alpine peak.",
  tokens: {
    dark: {
      background: "#14121b",
      sidebar: "#0e0c14",
      card: "#1e1a28",
      foreground: "#faf2ea",
      mutedForeground: "#b9a69f",
      primary: "#fb923c",
      primaryForeground: "#1a0c04",
      ring: "#fb923c",
      border: "rgb(255 180 120 / 11%)",
      sidebarAccent: "#292235",
    },
    light: {
      background: "#fdf5ee",
      sidebar: "#f6e9dd",
      card: "#f5e9de",
      foreground: "#1e1624",
      mutedForeground: "#5e4c56",
      primary: "#c2410c",
      primaryForeground: "#ffffff",
      ring: "#c2410c",
      border: "rgb(120 55 30 / 12%)",
      sidebarAccent: "#ead8c8",
    },
  },
  backdrop: {
    engine: "sunset-peak",
    intensity: 0.48,
    speed: 0.5,
    accentHex: "#818cf8",
    accentHexLight: "#4338ca",
  },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const amethystRidge: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "amethyst-ridge",
  name: "Amethyst Ridge",
  author: "Supabots",
  description:
    "Deep velvet violet halftone mountains beneath subtle drifting aurora mist.",
  tokens: {
    dark: {
      background: "#13101e",
      sidebar: "#0d0a16",
      card: "#1d182d",
      foreground: "#f4eefc",
      mutedForeground: "#afa2c9",
      primary: "#c084fc",
      primaryForeground: "#160a24",
      ring: "#c084fc",
      border: "rgb(210 175 255 / 11%)",
      sidebarAccent: "#27203d",
    },
    light: {
      background: "#f4f1fa",
      sidebar: "#e9e3f5",
      card: "#ebe6f6",
      foreground: "#1a132b",
      mutedForeground: "#52466e",
      primary: "#7e22ce",
      primaryForeground: "#ffffff",
      ring: "#7e22ce",
      border: "rgb(88 45 140 / 12%)",
      sidebarAccent: "#dcd3ef",
    },
  },
  backdrop: {
    engine: "amethyst-ridge",
    intensity: 0.46,
    speed: 0.5,
    accentHex: "#f0abfc",
    accentHexLight: "#a855f7",
  },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const koiAscii: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "koi-ascii",
  name: "Koi Pond",
  author: "Supabots",
  description:
    "Serene ASCII koi fish gliding along curved paths with expanding water ripples.",
  tokens: {
    dark: {
      background: "#0c171a",
      sidebar: "#081114",
      card: "#132328",
      foreground: "#eaf7f6",
      mutedForeground: "#8fb3b5",
      primary: "#2dd4bf",
      primaryForeground: "#041a18",
      ring: "#2dd4bf",
      border: "rgb(140 230 220 / 11%)",
      sidebarAccent: "#192e34",
    },
    light: {
      background: "#eef6f5",
      sidebar: "#e1efed",
      card: "#e4f0ee",
      foreground: "#0f2326",
      mutedForeground: "#3e5c5e",
      primary: "#0f766e",
      primaryForeground: "#ffffff",
      ring: "#0f766e",
      border: "rgb(20 85 85 / 12%)",
      sidebarAccent: "#d0e4e1",
    },
  },
  backdrop: {
    engine: "koi-ascii",
    intensity: 0.45,
    speed: 0.6,
    accentHex: "#fb7185",
    accentHexLight: "#ea580c",
  },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const oceanDither: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "ocean-dither",
  name: "Ocean Swell",
  author: "Supabots",
  description:
    "Undulating 4x4 Bayer-dithered cobalt and cerulean ocean waves with foam crests.",
  tokens: {
    dark: {
      background: "#0b1420",
      sidebar: "#070f19",
      card: "#122032",
      foreground: "#ebf4fc",
      mutedForeground: "#92acc4",
      primary: "#38bdf8",
      primaryForeground: "#041624",
      ring: "#38bdf8",
      border: "rgb(150 215 255 / 11%)",
      sidebarAccent: "#182a40",
    },
    light: {
      background: "#edf4fa",
      sidebar: "#e0ecf6",
      card: "#e3eef7",
      foreground: "#0e1d2e",
      mutedForeground: "#405870",
      primary: "#0369a1",
      primaryForeground: "#ffffff",
      ring: "#0369a1",
      border: "rgb(20 65 110 / 12%)",
      sidebarAccent: "#cfe0ef",
    },
  },
  backdrop: {
    engine: "ocean-dither",
    intensity: 0.46,
    speed: 0.55,
    accentHex: "#7dd3fc",
    accentHexLight: "#0284c7",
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

export const BUILT_IN_THEME_PACKS: readonly BotOSThemePack[] = [
  alpineDither,
  sunsetPeak,
  amethystRidge,
  koiAscii,
  oceanDither,
  pixelRidge,
  iosFrost,
];

export const BUILT_IN_IDS: ReadonlySet<string> = new Set(
  BUILT_IN_THEME_PACKS.map((pack) => pack.id),
);

/**
 * Retired built-in theme IDs mapped to their closest curated next-gen replacement so saved
 * localStorage selections migrate seamlessly instead of snapping back to Default.
 */
export const LEGACY_THEME_ID_MAP: Readonly<Record<string, string>> = {
  dither: "sunset-peak",
  "faulty-terminal": "koi-ascii",
  "dark-veil": "amethyst-ridge",
  ferrofluid: "ocean-dither",
  "gradient-ascii": "pixel-ridge",
  "tokyo-night": "amethyst-ridge",
  "winter-snowfall": "alpine-dither",
};

export function findBuiltInPack(id: string): BotOSThemePack | undefined {
  const canonicalId = LEGACY_THEME_ID_MAP[id] ?? id;
  return BUILT_IN_THEME_PACKS.find((pack) => pack.id === canonicalId);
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
