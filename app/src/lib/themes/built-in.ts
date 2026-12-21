import type { BotOSThemePack, ThemeTokenSet } from "./schema";

/*
 * The packs BotOS ships. Each one is a full `botos-theme/v1` document, the same shape a person can
 * export, edit and import, so the built-ins double as worked examples. `app/tests/theme-packs.test.ts`
 * holds each to the schema and to WCAG AA (>= 4.5:1) for body text, muted text and primary buttons.
 */

export const dither: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "dither",
  name: "Dither",
  author: "BotOS",
  description: "Ordered Bayer halftone waves in warm amber over graphite.",
  tokens: {
    dark: {
      background: "#0e0d0c",
      sidebar: "#090807",
      card: "#171513",
      foreground: "#f2ede6",
      mutedForeground: "#a39b91",
      primary: "#f59e0b",
      primaryForeground: "#1a1206",
      ring: "#f59e0b",
      border: "rgb(255 244 230 / 8%)",
      sidebarAccent: "#1f1c19",
    },
    light: {
      background: "#f6f4ef",
      sidebar: "#edeae2",
      card: "#ece8df",
      foreground: "#1c1917",
      mutedForeground: "#625a51",
      primary: "#b45309",
      primaryForeground: "#ffffff",
      ring: "#b45309",
      border: "rgb(60 40 20 / 10%)",
      sidebarAccent: "#e2ddd2",
    },
  },
  backdrop: { engine: "dither", intensity: 0.4, speed: 0.7 },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const faultyTerminal: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "faulty-terminal",
  name: "Faulty Terminal",
  author: "BotOS",
  description: "A quiet phosphor matrix with a slow CRT scanline sweep.",
  tokens: {
    dark: {
      background: "#060a07",
      sidebar: "#040705",
      card: "#0d140f",
      foreground: "#e6f2e9",
      mutedForeground: "#8fa596",
      primary: "#22c55e",
      primaryForeground: "#03140a",
      ring: "#22c55e",
      border: "rgb(180 255 200 / 8%)",
      sidebarAccent: "#132019",
    },
    light: {
      background: "#f2f6f3",
      sidebar: "#e7efe9",
      card: "#e6eee8",
      foreground: "#0f1a13",
      mutedForeground: "#4a5d51",
      primary: "#15803d",
      primaryForeground: "#ffffff",
      ring: "#15803d",
      border: "rgb(20 70 40 / 11%)",
      sidebarAccent: "#d9e6dc",
    },
  },
  backdrop: { engine: "faulty-terminal", intensity: 0.4, speed: 0.7 },
  chrome: { composer: "ascii-lip", agentAccessory: "none" },
};

export const darkVeil: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "dark-veil",
  name: "Dark Veil",
  author: "BotOS",
  description: "Silky interference veils drifting through midnight indigo.",
  tokens: {
    dark: {
      background: "#090a14",
      sidebar: "#06070f",
      card: "#10121f",
      foreground: "#eceefb",
      mutedForeground: "#9a9fc4",
      primary: "#818cf8",
      primaryForeground: "#0b0c1f",
      ring: "#818cf8",
      border: "rgb(180 190 255 / 9%)",
      sidebarAccent: "#181b31",
    },
    light: {
      background: "#f3f4fa",
      sidebar: "#e9ebf6",
      card: "#e8eaf5",
      foreground: "#14162b",
      mutedForeground: "#525779",
      primary: "#4f46e5",
      primaryForeground: "#ffffff",
      ring: "#4f46e5",
      border: "rgb(40 45 110 / 10%)",
      sidebarAccent: "#dcdff0",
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
  author: "BotOS",
  description: "Liquid-metal contours with cool steel-cyan highlights.",
  tokens: {
    dark: {
      background: "#0a0c10",
      sidebar: "#07080b",
      card: "#12151b",
      foreground: "#eef2f6",
      mutedForeground: "#96a1ae",
      primary: "#38bdf8",
      primaryForeground: "#04131c",
      ring: "#38bdf8",
      border: "rgb(200 225 255 / 8%)",
      sidebarAccent: "#1a1e25",
    },
    light: {
      background: "#f4f6f8",
      sidebar: "#e9edf1",
      card: "#e8ecf0",
      foreground: "#0f1419",
      mutedForeground: "#505e6c",
      primary: "#0369a1",
      primaryForeground: "#ffffff",
      ring: "#0284c7",
      border: "rgb(20 40 60 / 10%)",
      sidebarAccent: "#dce2e8",
    },
  },
  backdrop: { engine: "ferrofluid", intensity: 0.4, speed: 0.7 },
  chrome: { composer: "none", agentAccessory: "none" },
};

export const gradientAscii: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "gradient-ascii",
  name: "Gradient ASCII",
  author: "BotOS",
  description: "A drifting character field blending violet into cyan.",
  tokens: {
    dark: {
      background: "#0b0a12",
      sidebar: "#07060d",
      card: "#14121f",
      foreground: "#f0ecfa",
      mutedForeground: "#a49cba",
      primary: "#c084fc",
      primaryForeground: "#170b24",
      ring: "#c084fc",
      border: "rgb(220 200 255 / 9%)",
      sidebarAccent: "#1c1929",
    },
    light: {
      background: "#f6f4fa",
      sidebar: "#ece8f5",
      card: "#ebe7f4",
      foreground: "#1a1426",
      mutedForeground: "#5c5372",
      primary: "#7c3aed",
      primaryForeground: "#ffffff",
      ring: "#7c3aed",
      border: "rgb(70 40 120 / 10%)",
      sidebarAccent: "#dfd8ee",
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

export const winterSnowfall: BotOSThemePack = {
  $schema: "botos-theme/v1",
  id: "winter-snowfall",
  name: "Winter Snowfall",
  author: "BotOS",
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
  dither,
  faultyTerminal,
  darkVeil,
  ferrofluid,
  gradientAscii,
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
